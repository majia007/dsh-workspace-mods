/**
 * 会话停止工具（`session_stop`）的 Host 半边。
 *
 * 强制停止目标会话的当前轮次、清空其排队输入并停止其名下所有后台任务，等待至多
 * `timeout_ms`，返回**最新**的完整 `SessionInfo`（不返回 stopped/timed_out 等操作结果字段——
 * 调用方据 `status` 判断是否已停稳）。状态读取与构建复用 `session-info.ts`。
 *
 * 取舍：
 * - 有 live Agent 时调用 `agent.cancel({ kind: 'user' })`（**不传 `keepInbox`**，同步清空
 *   next-step 与 next-turn 排队并中止当前轮）；这是清队列的唯一入口。
 * - 无 live Agent 的冷子代理经 `subagents.interrupt(id, { kind: 'user' })` 兜底（宿主对无
 *   activation 的孩子是 no-op）；冷主会话不动、不恢复，直接返回当前状态。
 * - 无论目标是否 running/有排队，都直接对目标会话名下的后台 job 逐个请求取消（不按 job 状态
 *   判断，已结束 job 由宿主按 already-finished 处理）；`jobs` 服务缺失时静默跳过。
 * - 已停止、空闲且无排队、无后台任务的会话不动作，只返回当前状态；禁止停止调用方自己。
 * - 等待优先用 `agent.whenIdle()` 与超时/取消信号竞争；宿主缺该方法时退化为轮询
 *   `agents.get(id)` 是否已非 running 且无排队（不订阅长生命周期事件）；超时静默返回当前状态，
 *   `exec.signal` 中止则清理定时器并抛出。
 * - 用户主动停止不算 `last_error`（规划投影对 `user` 收尾返回 null）。
 * @module host/session-stop
 */
import { fail } from './tool-errors.ts'
import { errorCodeOf, liveAgentOf, messageOf, queuedCount, serviceOf } from './session-host.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import {
  buildSessionInfo,
  createSessionInfoContext,
  findSessionHeader,
  SESSION_INFO_OUTPUT_SCHEMA,
  type SessionAgentLike,
  type SessionAgentsLike,
  type SessionInfo,
  type SessionInfoHost,
  type SessionListQueryLike,
  type SessionRecordLike,
} from './session-info.ts'
import {
  parseStopArgs,
  SESSION_STOP_TIMEOUT_DEFAULT_MS,
  SESSION_STOP_TIMEOUT_MAX_MS,
  SESSION_STOP_TIMEOUT_MIN_MS,
  type JobsStopLike,
  type SubagentsInterruptLike,
} from './session-stop-args.ts'
import { pollIdle, raceIdle } from './session-stop-wait.ts'

/**
 * 直接请求取消目标会话名下的全部后台任务：不按 job 状态判断，已结束的 job 由宿主按
 * already-finished 处理。`jobs` 服务或方法缺失时静默跳过；有失败时继续处理其余 job，
 * 最后统一报 `SESSION_STOP_FAILED`。
 */
function stopOwnedJobs(host: SessionInfoHost, sessionId: string): void {
  const jobs = serviceOf<JobsStopLike>(host, 'jobs')
  if (typeof jobs?.list !== 'function' || typeof jobs?.kill !== 'function') return
  let raw: unknown
  try {
    raw = jobs.list.call(jobs, sessionId)
  } catch (error) {
    throw fail(`停止会话 ${sessionId} 的后台任务失败：${messageOf(error)}`, 'SESSION_STOP_FAILED')
  }
  if (!Array.isArray(raw)) return
  let firstError: unknown
  for (const job of raw) {
    if (typeof job !== 'object' || job === null) continue
    const record = job as { owner?: unknown; id?: unknown }
    if (record.owner !== sessionId) continue
    if (typeof record.id !== 'string' || record.id === '') continue
    try {
      jobs.kill.call(jobs, record.id, sessionId, 'session stopped')
    } catch (error) {
      if (firstError === undefined) firstError = error
    }
  }
  if (firstError !== undefined) {
    throw fail(
      `停止会话 ${sessionId} 的后台任务失败：${messageOf(firstError)}`,
      'SESSION_STOP_FAILED',
    )
  }
}

/**
 * 执行一次会话停止。
 * @param host - 宿主服务面（sessionQuery / agents / sessions / subagents / 投影 / gateway / jobs / 档位 / 归档）。
 * @param args - `session_id` 与可选 `timeout_ms`。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 停止操作结束（或超时）后重新读取的完整 `SessionInfo`。
 */
export async function executeSessionStop(
  host: SessionInfoHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SessionInfo> {
  const signal = exec?.signal
  signal?.throwIfAborted()
  const parsed = parseStopArgs(args)

  const callerId = exec?.agent?.session?.id
  if (typeof callerId === 'string' && callerId === parsed.targetId) {
    throw fail('不能停止调用方自己的会话（session_stop 拒绝停自己）', 'SESSION_STOP_SELF_TARGET')
  }

  const query = host.get('sessionQuery') as SessionListQueryLike | undefined
  if (typeof query?.listSessions !== 'function') {
    throw fail('这个 Host 不能停止会话（sessionQuery 缺失）', 'SESSION_STOP_UNAVAILABLE')
  }
  let records: SessionRecordLike[]
  try {
    records = await query.listSessions(signal)
  } catch (error) {
    signal?.throwIfAborted()
    throw fail(`停止会话失败：读取会话列表出错：${messageOf(error)}`, 'SESSION_STOP_FAILED')
  }
  signal?.throwIfAborted()
  if (!Array.isArray(records)) records = []

  const header = findSessionHeader(records, parsed.targetId)
  if (header === undefined) {
    throw fail(`会话 ${parsed.targetId} 不存在`, 'SESSION_STOP_SESSION_NOT_FOUND')
  }

  const agents = serviceOf<SessionAgentsLike>(host, 'agents')
  const agent = liveAgentOf(agents, parsed.targetId)
  let waitAgent: SessionAgentLike | undefined
  if (agent !== undefined) {
    const wasRunning = agent.status === 'running'
    const hasQueued = queuedCount(agent) > 0
    if (wasRunning || hasQueued) {
      if (typeof agent.cancel !== 'function') {
        throw fail(
          `会话 ${parsed.targetId} 的 Agent 不支持取消（agent.cancel 缺失）`,
          'SESSION_STOP_FAILED',
        )
      }
      try {
        agent.cancel.call(agent, { kind: 'user' })
      } catch (error) {
        throw fail(`停止会话 ${parsed.targetId} 失败：${messageOf(error)}`, 'SESSION_STOP_FAILED')
      }
      if (wasRunning) waitAgent = agent
    }
  } else if (header.origin === 'subagent') {
    // 冷子代理：本地无 live Agent，交给 subagents 中断入口覆盖外部执行者；无 activation 为 no-op。
    const subagents = serviceOf<SubagentsInterruptLike>(host, 'subagents')
    if (typeof subagents?.interrupt === 'function') {
      try {
        subagents.interrupt.call(subagents, parsed.targetId, { kind: 'user' })
      } catch (error) {
        if (errorCodeOf(error) !== 'UNAUTHORIZED') {
          throw fail(
            `停止子代理会话 ${parsed.targetId} 失败：${messageOf(error)}`,
            'SESSION_STOP_FAILED',
          )
        }
      }
    }
  }

  stopOwnedJobs(host, parsed.targetId)

  if (waitAgent !== undefined) {
    if (typeof waitAgent.whenIdle === 'function') {
      let idle: Promise<void>
      try {
        idle = Promise.resolve(waitAgent.whenIdle.call(waitAgent))
      } catch (error) {
        throw fail(`等待会话 ${parsed.targetId} 停止失败：${messageOf(error)}`, 'SESSION_STOP_FAILED')
      }
      await raceIdle(idle, parsed.targetId, parsed.timeoutMs, signal)
    } else {
      await pollIdle(host, parsed.targetId, parsed.timeoutMs, signal)
    }
  }

  const context = createSessionInfoContext(host, records)
  return buildSessionInfo(host, header, context)
}

const SESSION_STOP_DESCRIPTION = [
  '强制停止指定会话的当前轮次、清空其排队输入并停止它名下的后台任务，返回停止后的会话状态。',
  '空闲或未加载的会话直接返回当前状态。',
].join('')

/**
 * 构造 `session_stop` 工具定义。
 * @param host - 宿主面；执行期才取服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionStopTool(host: SessionInfoHost): ToolDefinition<SessionInfo> {
  return {
    name: 'session_stop',
    description: SESSION_STOP_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session_id: {
          type: 'string',
          description: '目标会话 id（字面 id）；不能是调用方自己。',
        },
        timeout_ms: {
          type: 'integer',
          description: `等待停止完成的等待上限（毫秒），${SESSION_STOP_TIMEOUT_MIN_MS} 到 ${SESSION_STOP_TIMEOUT_MAX_MS}，默认 ${SESSION_STOP_TIMEOUT_DEFAULT_MS}；超时仍返回当前会话状态，可据 status 判断是否停稳。`,
        },
      },
      required: ['session_id'],
    },
    output: {
      schema: SESSION_INFO_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    // 写操作（可能中止目标轮次并清空排队），不能与其他调用并行。
    isConcurrencySafe: () => false,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSessionStop(host, args, exec)
    },
  }
}
