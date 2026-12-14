/**
 * 会话间消息工具（`session_send`）的 Host 半边。
 *
 * 宿主原本只有「创建会话时可带首轮提示」这一条跨会话入口（`session_create`）；给一个
 * **已经存在**的会话发消息没有工具入口。这里用 `sessionController.prompt` 补上：目标
 * 可以是运行中、空闲或已结束的会话，投递语义由 `mode` 决定——
 * - `steer`（默认）：在目标的下一个步骤边界插入；目标空闲或未加载时直接唤醒新一轮；
 * - `queue`：排到目标的下一轮，等当前轮做完。
 *
 * 取舍：
 * - 目标收到的是普通用户消息（`source.kind = 'user'`），Host 没有「发送方」字段，所以
 *   来源只能写在正文首行 `[来自会话 <id>]`；目标要回信就把消息发回这个 id。
 * - 这不改变目标的沙箱与审批：消息按目标自己的策略执行，发送方不会获得对方的权限。
 * - 对冷会话调用会恢复 Agent 并唤醒它，等于把历史会话叫醒；工具描述必须写明这一点。
 * - 限流只防死循环（见 `send-limiter.ts`），不是配额；协作完成后双方应停止互发。
 * - 拒绝自发自收与已归档目标；子代理也能调用（独立会话之间的通信口，委派仍走 subagent /
 *   send_message）。目标若是子代理会话，`prompt` 会以 `session/agent-busy` 拒绝，
 *   原样透传。
 * @module host/session-send
 */
import { randomUUID } from 'node:crypto'
import { fail } from './tool-errors.ts'
import type { SendLimitDecision } from './send-limiter.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'

/** 工具用到的宿主面：可选服务 `get` 与限流判定。 */
export interface SessionSendHost {
  get(service: string): unknown
  checkLimit(from: string, to: string): SendLimitDecision
}

/** `sessionController` 的最小面。 */
interface SessionControllerLike {
  prompt?(request: {
    requestId: string
    sessionId: string
    mode: 'queue' | 'steer'
    content: Array<{ type: 'text'; text: string }>
  }, signal: AbortSignal): Promise<{ accepted: true }>
}

/** 正文上限：足够长，只挡住明显的误用。 */
const MAX_TEXT_LENGTH = 32_000

/** 投递模式。 */
export type SessionSendMode = 'queue' | 'steer'

/** 返回给模型的结果。 */
export interface SessionSendResult {
  accepted: true
  target_session_id: string
  mode: SessionSendMode
  message: string
}

/** 读取可选文本参数：空白串视为省略。 */
function readText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw fail(`${field} 必须是字符串`, 'SESSION_SEND_INVALID_ARGS')
  const text = value.trim()
  return text.length === 0 ? undefined : text
}

/**
 * 目标已归档时先拒绝。
 *
 * 宿主的归档闸门在 `agent/pre-step`，消息会被接受后再挡成 blocked——调用方却拿到了
 * 「已投递」，等于报了个假消息。官方 `session_send_message` 同样在投递前拒绝归档目标，
 * 这里对齐到同一语义；判定放在限流之前，被拒的这次不占限流记账。
 * @param host - 宿主面。
 * @param target - 目标会话 id。
 */
function assertUnarchived(host: SessionSendHost, target: string): void {
  const registry = host.get('workspaceRegistry') as { archivedSessionIds?: unknown } | undefined
  const archived = Array.isArray(registry?.archivedSessionIds) ? registry.archivedSessionIds : []
  if (archived.includes(target)) {
    throw fail(`会话 ${target} 已归档；先取消归档再发消息`, 'SESSION_SEND_ARCHIVED')
  }
}

/** 读取投递模式；缺省为 steer（插队）。 */
function readMode(value: unknown): SessionSendMode {
  if (value === undefined || value === null) return 'steer'
  if (value === 'steer' || value === 'queue') return value
  throw fail('mode 只能是 steer 或 queue', 'SESSION_SEND_INVALID_ARGS')
}

/**
 * 执行一次会话间发送。
 * @param host - 宿主面（sessionController 与限流）。
 * @param args - `session_id`、`text`、`mode`。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 目标会话 id、投递模式与给模型看的一句话。
 */
export async function executeSessionSend(
  host: SessionSendHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SessionSendResult> {
  exec?.signal?.throwIfAborted()
  const caller = exec?.agent?.session
  const callerId = typeof caller?.id === 'string' ? caller.id : undefined
  if (callerId === undefined) {
    throw fail('session_send 需要一个调用会话（exec.agent）', 'SESSION_SEND_MISSING_AGENT')
  }
  const target = readText(args?.['session_id'], 'session_id')
  if (target === undefined) throw fail('session_id 不能为空', 'SESSION_SEND_INVALID_ARGS')
  if (target === callerId) throw fail('不能把消息发给自己；换一个目标会话', 'SESSION_SEND_SELF_TARGET')
  const text = readText(args?.['text'], 'text')
  if (text === undefined) throw fail('text 不能为空', 'SESSION_SEND_INVALID_ARGS')
  if (text.length > MAX_TEXT_LENGTH) {
    throw fail(`text 超过 ${String(MAX_TEXT_LENGTH)} 个字符；请拆成多条或精简内容`, 'SESSION_SEND_INVALID_ARGS')
  }
  const mode = readMode(args?.['mode'])
  assertUnarchived(host, target)

  const limit = host.checkLimit(callerId, target)
  if (!limit.ok) {
    throw fail(
      `同一对会话在 ${String(limit.windowSeconds)} 秒内已互发 ${String(limit.maxMessages)} 条，已拒绝本次发送。`
        + '这说明双方可能在来回应答；协作已经结束就停止互发，需要继续时先等窗口过去。',
      'SESSION_SEND_LOOP_SUSPECTED',
    )
  }

  const controller = host.get('sessionController') as SessionControllerLike | undefined
  if (typeof controller?.prompt !== 'function') {
    throw fail('这个 Host 不能向会话发送消息（sessionController 缺失）', 'SESSION_SEND_UNAVAILABLE')
  }

  // 来源只能进正文：SessionPromptRequest 没有发送方字段，source 会被记成 user。
  const body = `[来自会话 ${callerId}]\n${text}`
  try {
    await controller.prompt.call(controller, {
      requestId: randomUUID(),
      sessionId: target,
      mode,
      content: [{ type: 'text', text: body }],
    }, exec?.signal ?? new AbortController().signal)
  } catch (error) {
    throw fail(
      `向会话 ${target} 发送失败：${error instanceof Error ? error.message : String(error)}`,
      'SESSION_SEND_FAILED',
    )
  }

  const delivery = mode === 'steer'
    ? '已插入对方的下一个步骤边界（对方空闲或未加载时会直接唤醒新一轮）。'
    : '已排入对方的下一轮队列。'
  return {
    accepted: true,
    target_session_id: target,
    mode,
    message: `已向会话 ${target} 发送消息。${delivery}对方会用同一工具把回信发回会话 ${callerId}。`,
  }
}

// 描述只留 schema 表达不了的东西（规范见 docs/session-tools.md「工具定义描述规范」）：
// mode 语义归 mode 参数；自发与限流被拒时调用会报错，回信方式回执 message 里已写明。
const SESSION_SEND_DESCRIPTION = [
  '向另一个已存在的主会话发一条消息，用于会话之间的直接协同。',
  '这不是委派通道，委派仍走 subagent 或 send_message。',
  '目标可以是运行中、空闲或已结束的会话，发给已结束的会话会恢复并唤醒它。',
  '消息在对方显示为用户消息，首行带 [来自会话 <id>]，对方回信时发回这个 id。',
  '协作完成或对方已明确结束就停止互发，不要为礼貌来回回复。',
].join('')

/**
 * 构造 `session_send` 工具定义。
 * @param host - 宿主面；执行期才取服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionSendTool(host: SessionSendHost): ToolDefinition<SessionSendResult> {
  return {
    name: 'session_send',
    description: SESSION_SEND_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session_id: {
          type: 'string',
          description: '目标会话 id；先用 session_list 查。',
        },
        text: {
          type: 'string',
          description: '要发送的正文；不要包含自己的来源头，工具会自动加。',
        },
        mode: {
          type: 'string',
          enum: ['steer', 'queue'],
          description: 'steer（默认）插到对方下一个步骤边界（不打断正在执行的工具），对方空闲时直接唤醒；queue 排到对方下一轮。',
        },
      },
      required: ['session_id', 'text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          accepted: { type: 'boolean' },
          target_session_id: { type: 'string' },
          mode: { type: 'string', enum: ['queue', 'steer'] },
          message: { type: 'string' },
        },
        required: ['accepted', 'target_session_id', 'mode', 'message'],
      },
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    // 发送会写对方 inbox，不能与其他调用并行。
    isConcurrencySafe: () => false,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSessionSend(host, args, exec)
    },
  }
}
