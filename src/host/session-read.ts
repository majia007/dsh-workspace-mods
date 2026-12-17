/**
 * 会话读取工具（`session_read`）的 Host 半边。
 *
 * 模型在协作时能发消息（`session_send`）、列主会话（`session_list`），但要看对方
 * 到底做了什么缺一条入口；`session_recall` 面向较早消息的检索/交接摘要，不提供
 * 「最近几轮正文或完整块」这种读取。本工具补上这一条：
 *
 * - **只读**：统一经 `sessionQuery.readSurface` 读取（live 与冷会话一致，不激活
 *   Agent、不写事件、不唤醒目标）。`sessions.get` / `agents.get` 只用于判定状态与
 *   是否等待；归档会话也能读。
 * - **等待**：`wait: true` 时，目标正在执行（或队列里排着下一轮）就先订阅事件再
 *   复查，等到「这一轮（以及排队的下一轮）结束」再读；超时返回已有消息并置
 *   `timed_out`；`exec.signal` 中止则清理订阅/定时器并抛错。
 * - **消息派生**：交给纯函数 `deriveSessionMessages`（`session-read-model.ts`），
 *   工具层不重复配对/渲染/截断规则。
 *
 * 等待收尾的时机：宿主的 `turn/end` 事件是在 driver 仍处于 `running` 时追加的，
 * 空闲态在随后一个微任务里才写入 `agent.status`；因此收到 `turn/end` 时立即判定
 * 一次（宿主/测试已翻成空闲就直接收尾），未满足再排一个宏任务复查一次。这样既不
 * 会漏掉「最后一轮」，也不会把「还有排队的下一轮」误判成结束。
 * @module host/session-read
 */
import {
  SESSION_READ_DEFAULT_LIMIT,
  SESSION_READ_DEFAULT_MODE,
  SESSION_READ_LIMIT_MAX,
  SESSION_READ_LIMIT_MIN,
  SESSION_READ_TIMEOUT_DEFAULT_MS,
  SESSION_READ_TIMEOUT_MAX_MS,
  SESSION_READ_TIMEOUT_MIN_MS,
  SESSION_READ_TOOL_LIMIT_MAX,
} from '../messaging.ts'
import type { SessionReadMode } from '../messaging.ts'
import { fail } from './tool-errors.ts'
import { deriveSessionMessages } from './session-read-model.ts'
import type { SessionReadDerived, SessionReadMessage } from './session-read-model.ts'
import type { SessionQueryService, SurfacePage, ToolDefinition, ToolExecution } from './recall/types.ts'

export {
  deriveSessionMessages,
  SESSION_READ_MAX_MESSAGE_CHARS,
  SESSION_READ_MAX_TOTAL_CHARS,
  SESSION_READ_TRUNCATED_MARKER,
} from './session-read-model.ts'
export type { SessionReadDerived, SessionReadMessage } from './session-read-model.ts'

/** 会话当前状态：正在执行 / 已加载但空闲（或有 live 会话）/ 未加载。 */
export type SessionReadStatus = 'running' | 'idle' | 'cold'

/** 订阅 `session/event` 的回调形状（装配层负责把宿主事件拆成这两个参数）。 */
export type SessionEventLikeListener = (
  session: { id?: unknown } | null | undefined,
  event: { type?: unknown; data?: unknown } | null | undefined,
) => void

/** 订阅 `agent/disposed` 的回调形状（装配层负责把 payload.agent 解出来传入）。 */
export type AgentDisposedLikeListener = (
  agent: { session?: { id?: unknown } | null } | null | undefined,
) => void

/** 读取配置页当前默认值；字段缺失/非法时模块内回落固定默认（body / 20）。 */
export interface SessionReadDefaults {
  readonly readMode?: SessionReadMode
  readonly readLimit?: number
}

/** 工具用到的宿主面：服务现取、事件订阅、配置默认值。 */
export interface SessionReadHost {
  get(service: string): unknown
  /** 订阅全局 `session/event`；回调参数为 `(session, event)`。返回取消函数。 */
  onSessionEvent(listener: SessionEventLikeListener): () => void
  /** 可选的 `agent/disposed` 订阅（agent 带 `session.id`）；用于等待期间目标被销毁时提前结束等待。 */
  onAgentDisposed?(listener: AgentDisposedLikeListener): () => void
  /** 读取配置页当前默认值；读不到时模块内用固定默认（body / 20）。 */
  defaults(): SessionReadDefaults
}

/** 返回给模型的结果。 */
export interface SessionReadResult {
  session_id: string
  status: SessionReadStatus
  waited: boolean
  timed_out: boolean
  mode: SessionReadMode
  messages: SessionReadMessage[]
  last_assistant_text: string | null
  truncated: boolean
}

/** `agents` 注册表的最小面：判状态与读排队下一轮。 */
interface AgentStateLike {
  status?: unknown
  inbox?: { nextTurn?: unknown } | null
}

interface AgentsLike {
  get?(id: string): AgentStateLike | null | undefined
}

interface SessionsLike {
  get?(id: string): unknown
}

/** 允许的参数名；其余一律按未知字段拒绝。 */
const ALLOWED_ARGS = new Set(['session_id', 'limit', 'mode', 'wait', 'timeout_ms'])

/** 解析并校验后的参数。 */
interface ParsedArgs {
  targetId: string
  limit: number
  mode: SessionReadMode
  wait: boolean
  timeoutMs: number
}

/** 读取默认模式/条数：`host.defaults()` 抛错、返回坏值都回落固定默认。 */
function readDefaults(host: SessionReadHost): { readMode: SessionReadMode; readLimit: number } {
  let raw: { readonly readMode?: unknown; readonly readLimit?: unknown } | undefined
  try {
    raw = host.defaults() as { readonly readMode?: unknown; readonly readLimit?: unknown } | undefined
  } catch {
    raw = undefined
  }
  const readMode: SessionReadMode = raw?.readMode === 'full' || raw?.readMode === 'body'
    ? raw.readMode
    : SESSION_READ_DEFAULT_MODE
  const limitRaw = raw?.readLimit
  const readLimit = typeof limitRaw === 'number'
    && Number.isSafeInteger(limitRaw)
    && limitRaw >= SESSION_READ_LIMIT_MIN
    && limitRaw <= SESSION_READ_LIMIT_MAX
    ? limitRaw
    : SESSION_READ_DEFAULT_LIMIT
  return { readMode, readLimit }
}

function parseLimit(value: unknown, fallback: number): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value)
    || value < SESSION_READ_LIMIT_MIN || value > SESSION_READ_TOOL_LIMIT_MAX) {
    throw fail(`limit 必须是 ${SESSION_READ_LIMIT_MIN} 到 ${SESSION_READ_TOOL_LIMIT_MAX} 的整数`, 'SESSION_READ_INVALID_ARGS')
  }
  return value
}

function parseMode(value: unknown, fallback: SessionReadMode): SessionReadMode {
  if (value === undefined || value === null) return fallback
  if (value === 'body' || value === 'full') return value
  throw fail('mode 只能是 body 或 full', 'SESSION_READ_INVALID_ARGS')
}

function parseWait(value: unknown): boolean {
  if (value === undefined || value === null) return false
  if (typeof value !== 'boolean') throw fail('wait 必须是布尔值', 'SESSION_READ_INVALID_ARGS')
  return value
}

function parseTimeout(value: unknown): number {
  if (value === undefined || value === null) return SESSION_READ_TIMEOUT_DEFAULT_MS
  if (typeof value !== 'number' || !Number.isSafeInteger(value)
    || value < SESSION_READ_TIMEOUT_MIN_MS || value > SESSION_READ_TIMEOUT_MAX_MS) {
    throw fail(
      `timeout_ms 必须是 ${SESSION_READ_TIMEOUT_MIN_MS} 到 ${SESSION_READ_TIMEOUT_MAX_MS} 的整数`,
      'SESSION_READ_INVALID_ARGS',
    )
  }
  return value
}

/** 手写参数校验：拒绝未知字段与非法值；只有缺省 mode/limit 时才读配置默认值。 */
function parseArgs(host: SessionReadHost, args: Record<string, unknown> | undefined): ParsedArgs {
  if (args !== undefined && args !== null) {
    if (typeof args !== 'object' || Array.isArray(args)) {
      throw fail('参数必须是一个对象', 'SESSION_READ_INVALID_ARGS')
    }
    for (const key of Object.keys(args)) {
      if (!ALLOWED_ARGS.has(key)) {
        throw fail(
          `未知参数 ${key}；session_read 只接受 session_id、limit、mode、wait、timeout_ms`,
          'SESSION_READ_INVALID_ARGS',
        )
      }
    }
  }
  const rawId = args?.['session_id']
  if (typeof rawId !== 'string' || rawId.trim().length === 0) {
    throw fail('session_id 必须是非空字符串', 'SESSION_READ_INVALID_ARGS')
  }
  const targetId = rawId.trim()
  const wantsMode = args?.['mode'] === undefined || args?.['mode'] === null
  const wantsLimit = args?.['limit'] === undefined || args?.['limit'] === null
  const defaults = wantsMode || wantsLimit
    ? readDefaults(host)
    : { readMode: SESSION_READ_DEFAULT_MODE, readLimit: SESSION_READ_DEFAULT_LIMIT }
  return {
    targetId,
    limit: parseLimit(args?.['limit'], defaults.readLimit),
    mode: parseMode(args?.['mode'], defaults.readMode),
    wait: parseWait(args?.['wait']),
    timeoutMs: parseTimeout(args?.['timeout_ms']),
  }
}

function agentOf(host: SessionReadHost, targetId: string): AgentStateLike | undefined {
  const agents = host.get('agents') as AgentsLike | undefined
  if (typeof agents?.get !== 'function') return undefined
  return agents.get(targetId) ?? undefined
}

function liveSessionOf(host: SessionReadHost, targetId: string): unknown {
  const sessions = host.get('sessions') as SessionsLike | undefined
  if (typeof sessions?.get !== 'function') return undefined
  return sessions.get(targetId)
}

/** 排队下一轮非空；`nextTurn` 缺失或非数组按空队列处理。 */
function hasQueuedNextTurn(agent: AgentStateLike): boolean {
  const nextTurn = agent.inbox?.nextTurn
  return Array.isArray(nextTurn) && nextTurn.length > 0
}

/** 活动 = 正在跑或队列里排着下一轮；两者都不满足才能立即读。 */
function isAgentActive(agent: AgentStateLike): boolean {
  return agent.status === 'running' || hasQueuedNextTurn(agent)
}

/** 读状态：有 running 的 Agent → running；有 live 会话或 Agent → idle；否则 cold。 */
function sessionStatus(host: SessionReadHost, targetId: string): SessionReadStatus {
  const agent = agentOf(host, targetId)
  if (agent?.status === 'running') return 'running'
  if (agent !== undefined) return 'idle'
  const live = liveSessionOf(host, targetId)
  return live !== undefined && live !== null ? 'idle' : 'cold'
}

/** 只有存在 Agent 且它处于活动（running 或排队下一轮）时才值得等。 */
function needsWait(host: SessionReadHost, targetId: string): boolean {
  const agent = agentOf(host, targetId)
  return agent !== undefined && isAgentActive(agent)
}

function sameSessionId(id: unknown, targetId: string): boolean {
  return id !== undefined && id !== null && String(id) === targetId
}

/** 释放订阅器；释放失败不影响等待结果。 */
function release(off: () => void): void {
  try {
    off()
  } catch {
    // 取消订阅失败不覆盖已确定的等待结果。
  }
}

/**
 * 等待目标进入「无活动轮次且无排队下一轮」。
 *
 * 调用前必须已确认目标处于活动状态；这里**先订阅再复查**，避免目标在判定与订阅
 * 之间结束而错过 `turn/end`。
 *
 * @param host - 宿主面（事件订阅）。
 * @param targetId - 目标会话 id。
 * @param timeoutMs - 等待上限（毫秒）。
 * @param signal - 取消信号；中止时清理订阅/定时器并 reject。
 * @returns 是否因超时结束（true = timed_out）。
 */
function waitForSettled(
  host: SessionReadHost,
  targetId: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    let finished = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    let deferred: ReturnType<typeof setTimeout> | undefined
    let offEvent: (() => void) | undefined
    let offDisposed: (() => void) | undefined
    let onAbort: (() => void) | undefined

    const cleanup = (): void => {
      if (timeout !== undefined) {
        clearTimeout(timeout)
        timeout = undefined
      }
      if (deferred !== undefined) {
        clearTimeout(deferred)
        deferred = undefined
      }
      if (offEvent !== undefined) {
        const off = offEvent
        offEvent = undefined
        release(off)
      }
      if (offDisposed !== undefined) {
        const off = offDisposed
        offDisposed = undefined
        release(off)
      }
      if (signal !== undefined && onAbort !== undefined) {
        signal.removeEventListener('abort', onAbort)
        onAbort = undefined
      }
    }

    const finish = (timedOut: boolean): void => {
      if (finished) return
      finished = true
      cleanup()
      resolve(timedOut)
    }

    const abort = (): void => {
      if (finished) return
      finished = true
      cleanup()
      try {
        signal?.throwIfAborted()
      } catch (error) {
        reject(error)
        return
      }
      reject(fail('等待会话读取被取消', 'SESSION_READ_ABORTED'))
    }

    if (signal?.aborted === true) {
      abort()
      return
    }
    if (signal !== undefined) {
      onAbort = abort
      signal.addEventListener('abort', abort, { once: true })
    }

    /** 结束条件：没有 Agent，或 Agent 既非 running 也没有排队的下一轮。 */
    const settled = (): boolean => {
      const agent = agentOf(host, targetId)
      return agent === undefined || !isAgentActive(agent)
    }

    const onTurnEnd = (): void => {
      if (finished) return
      if (settled()) {
        finish(false)
        return
      }
      // 宿主在 driver 仍 running 时追加 turn/end；空闲态在随后的微任务里才写入。
      // 延到宏任务复查一次：最后一轮能收尾，仍有下一轮时保持等待。
      if (deferred !== undefined) return
      deferred = setTimeout(() => {
        deferred = undefined
        if (!finished && settled()) finish(false)
      }, 0)
    }

    try {
      // 先订阅：目标可能在「活动判定」与「订阅」之间刚好结束，错过事件就会白等到超时。
      const offSession = host.onSessionEvent((session, event) => {
        if (finished) return
        if (!sameSessionId(session?.id, targetId)) return
        if (event?.type === 'turn/end') onTurnEnd()
      })
      if (typeof offSession === 'function') offEvent = offSession
      if (typeof host.onAgentDisposed === 'function') {
        const offAgentDisposed = host.onAgentDisposed((agent) => {
          if (finished) return
          if (!sameSessionId(agent?.session?.id, targetId)) return
          finish(false)
        })
        if (typeof offAgentDisposed === 'function') offDisposed = offAgentDisposed
      }
      if (settled()) {
        finish(false)
        return
      }
      timeout = setTimeout(() => finish(true), timeoutMs)
    } catch (error) {
      // 订阅/复查同步抛错时 Promise 直接 reject，cleanup 不会跑：先释放已建订阅与监听再抛。
      if (!finished) {
        finished = true
        cleanup()
      }
      reject(error)
    }
  })
}

/** `sessionQuery.readSurface` 的最小面；缺失返回 undefined，由调用方报可用性错误。 */
function readSurfaceOf(query: SessionQueryService | undefined): ((sessionId: string) => Promise<SurfacePage>) | undefined {
  if (query === undefined || query === null) return undefined
  const readSurface = query.readSurface
  if (typeof readSurface !== 'function') return undefined
  return (sessionId: string) => readSurface.call(query, sessionId)
}

function errorCode(error: unknown): unknown {
  return (error as { readonly code?: unknown } | null | undefined)?.code
}

/**
 * 读取会话表面并复核 header 归属：未知 id 映射成工具错误码，不返回空结果；
 * 返回的 `session.id` 与目标不一致时拒绝（与 `recall/session-scope` 同一判定）。
 */
async function readSurfaceFor(
  readSurface: (sessionId: string) => Promise<SurfacePage>,
  targetId: string,
): Promise<SurfacePage> {
  let surface: SurfacePage
  try {
    surface = await readSurface(targetId)
  } catch (error) {
    if (errorCode(error) === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw fail(`会话 ${targetId} 不存在`, 'SESSION_READ_SESSION_NOT_FOUND')
    }
    throw error
  }
  const observed = surface?.session
  if (observed === undefined || observed === null || String(observed.id) !== String(targetId)) {
    throw fail(`会话 ${targetId} 的读取结果与目标不一致，已拒绝返回`, 'SESSION_READ_SESSION_MISMATCH')
  }
  return surface
}

/**
 * 执行一次会话读取。
 * @param host - 宿主面（sessionQuery / sessions / agents / 事件订阅 / 配置默认值）。
 * @param args - `session_id`、`limit`、`mode`、`wait`、`timeout_ms`。
 * @param exec - 工具执行上下文（取消信号；本工具不需要调用会话）。
 * @returns 状态、等待标记、消息列表与截断信息。
 */
export async function executeSessionRead(
  host: SessionReadHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SessionReadResult> {
  const signal = exec?.signal
  signal?.throwIfAborted()
  const parsed = parseArgs(host, args)

  const query = host.get('sessionQuery') as SessionQueryService | undefined
  const readSurface = readSurfaceOf(query)
  if (readSurface === undefined) {
    throw fail('这个 Host 不能读取会话消息（sessionQuery.readSurface 缺失）', 'SESSION_READ_UNAVAILABLE')
  }

  let waited = false
  let timedOut = false
  if (parsed.wait && needsWait(host, parsed.targetId)) {
    waited = true
    timedOut = await waitForSettled(host, parsed.targetId, parsed.timeoutMs, signal)
    signal?.throwIfAborted()
  }

  const surface = await readSurfaceFor(readSurface, parsed.targetId)
  signal?.throwIfAborted()
  const events = Array.isArray(surface.events) ? surface.events : []
  const derived: SessionReadDerived = deriveSessionMessages(events, parsed.mode, parsed.limit)
  return {
    session_id: parsed.targetId,
    // 状态在等待结束、读取完成后现取：期间目标可能已经从 running 变为 idle/cold。
    status: sessionStatus(host, parsed.targetId),
    waited,
    timed_out: timedOut,
    mode: parsed.mode,
    messages: derived.messages,
    last_assistant_text: derived.last_assistant_text,
    truncated: derived.truncated,
  }
}

// 描述只留 schema 表达不了的用途边界（规范见 docs/session-tools.md「工具定义描述规范」）：
// 参数规则归参数说明；只读/不唤醒与返回字段是调用方决定要不要用的信息；
// session_list 的范围边界与读取工具互补，单列一句避免拿 session_list 找子代理 id。
const SESSION_READ_DESCRIPTION = [
  '按正文或完整模式读取指定会话的最近消息，可等待目标当前轮次（及排队的下一轮）结束。',
  '用于查看其他会话的进展与输出：只读，不唤醒目标；返回状态、等待与超时标记、消息列表和最后一条助手正文。',
  'session_list 不列子代理与归档会话，它们的 id 需另行取得。',
].join('')

/**
 * 构造 `session_read` 工具定义。
 * @param host - 宿主面；执行期才取服务与配置默认值。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionReadTool(host: SessionReadHost): ToolDefinition<SessionReadResult> {
  return {
    name: 'session_read',
    description: SESSION_READ_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session_id: {
          type: 'string',
          description: '目标会话 id；任意会话（含子代理与已归档，live 或已结束）都可读。',
        },
        limit: {
          type: 'integer',
          description: `最多返回最近多少条消息，${SESSION_READ_LIMIT_MIN} 到 ${SESSION_READ_TOOL_LIMIT_MAX}；省略时取配置页的默认条数（初始 ${SESSION_READ_DEFAULT_LIMIT}）。`,
        },
        mode: {
          type: 'string',
          enum: ['body', 'full'],
          description: 'body：正文与工具调用摘要；full：逐块完整内容。省略时取配置页的默认模式（初始 body）。',
        },
        wait: {
          type: 'boolean',
          description: '目标正在执行时等待其当前轮次与排队的下一轮结束，默认 false。',
        },
        timeout_ms: {
          type: 'integer',
          description: `等待上限（毫秒），${SESSION_READ_TIMEOUT_MIN_MS} 到 ${SESSION_READ_TIMEOUT_MAX_MS}，默认 ${SESSION_READ_TIMEOUT_DEFAULT_MS}；超时返回已有消息并置 timed_out。`,
        },
      },
      required: ['session_id'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          session_id: { type: 'string' },
          status: { type: 'string', enum: ['running', 'idle', 'cold'] },
          waited: { type: 'boolean' },
          timed_out: { type: 'boolean' },
          mode: { type: 'string', enum: ['body', 'full'] },
          messages: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                role: { type: 'string', enum: ['user', 'assistant', 'tool'] },
                text: { type: 'string' },
              },
              required: ['role', 'text'],
            },
          },
          last_assistant_text: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          truncated: { type: 'boolean' },
        },
        required: [
          'session_id',
          'status',
          'waited',
          'timed_out',
          'mode',
          'messages',
          'last_assistant_text',
          'truncated',
        ],
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    // 只读且不改会话状态，可以与其他只读调用并行；等待期间也不写事件。
    isConcurrencySafe: () => true,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSessionRead(host, args, exec)
    },
  }
}
