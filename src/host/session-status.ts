/**
 * 单会话状态查询工具（`session_status`）的 Host 半边。
 *
 * 只读：按字面 id 从 `sessionQuery.listSessions` 的会话头里定位目标，再用统一构建器
 * `session-info.ts` 组装完整 `SessionInfo`。不打开冷会话、不读日志、不激活 Agent；
 * `session_list` 的瘦身摘要之外的字段（模型、档位、队列、错误、任务与子代理计数等）
 * 都从这里查。
 * @module host/session-status
 */
import { fail } from './tool-errors.ts'
import { messageOf } from './session-host.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import {
  buildSessionInfo,
  createSessionInfoContext,
  findSessionHeader,
  SESSION_INFO_OUTPUT_SCHEMA,
  type SessionInfo,
  type SessionInfoHost,
  type SessionListQueryLike,
  type SessionRecordLike,
} from './session-info.ts'

/** 允许的参数名；其余一律按未知字段拒绝。 */
const ALLOWED_ARGS = new Set(['session_id'])

/** 手写参数校验：拒绝未知字段、非对象与空白/非字符串 session_id。 */
function parseArgs(args: Record<string, unknown> | undefined): string {
  if (args !== undefined && args !== null) {
    if (typeof args !== 'object' || Array.isArray(args)) {
      throw fail('参数必须是一个对象', 'SESSION_STATUS_INVALID_ARGS')
    }
    for (const key of Object.keys(args)) {
      if (!ALLOWED_ARGS.has(key)) {
        throw fail(`未知参数 ${key}；session_status 只接受 session_id`, 'SESSION_STATUS_INVALID_ARGS')
      }
    }
  }
  const rawId = args?.['session_id']
  if (typeof rawId !== 'string' || rawId.trim().length === 0) {
    throw fail('session_id 必须是非空字符串', 'SESSION_STATUS_INVALID_ARGS')
  }
  return rawId.trim()
}

/**
 * 执行一次单会话状态查询。
 * @param host - 宿主服务面（sessionQuery / agents / sessions / 投影 / 工作区注册表 / gateway / jobs / 档位）。
 * @param args - `{ session_id }`。
 * @param exec - 工具执行上下文（取消信号）。
 * @returns 完整 `SessionInfo`。
 */
export async function executeSessionStatus(
  host: SessionInfoHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SessionInfo> {
  const signal = exec?.signal
  signal?.throwIfAborted()
  const targetId = parseArgs(args)

  const query = host.get('sessionQuery') as SessionListQueryLike | undefined
  if (typeof query?.listSessions !== 'function') {
    throw fail('这个 Host 不能查询会话状态（sessionQuery 缺失）', 'SESSION_STATUS_UNAVAILABLE')
  }
  let records: SessionRecordLike[]
  try {
    records = await query.listSessions(signal)
  } catch (error) {
    signal?.throwIfAborted()
    throw fail(`查询会话状态失败：${messageOf(error)}`, 'SESSION_STATUS_FAILED')
  }
  signal?.throwIfAborted()
  if (!Array.isArray(records)) records = []

  const header = findSessionHeader(records, targetId)
  if (header === undefined) {
    throw fail(`会话 ${targetId} 不存在`, 'SESSION_STATUS_SESSION_NOT_FOUND')
  }
  const context = createSessionInfoContext(host, records)
  return buildSessionInfo(host, header, context)
}

const SESSION_STATUS_DESCRIPTION = [
  '查询单个会话的完整状态。',
  '只读，不加载或唤醒冷会话；列出会话用 session_list。',
].join('')

/**
 * 构造 `session_status` 工具定义。
 * @param host - 宿主面；执行期才取服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionStatusTool(host: SessionInfoHost): ToolDefinition<SessionInfo> {
  return {
    name: 'session_status',
    description: SESSION_STATUS_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session_id: {
          type: 'string',
          description: '目标会话 id（字面 id；主会话、子代理会话与已归档会话都可查）。',
        },
      },
      required: ['session_id'],
    },
    output: {
      schema: SESSION_INFO_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSessionStatus(host, args, exec)
    },
  }
}
