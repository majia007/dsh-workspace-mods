/**
 * 会话列表工具（`session_list`）的 Host 半边。
 *
 * 模型要调用 `session_send` / `session_status` / `session_stop` / `session_update` 就得先
 * 知道有哪些会话 id。宿主 `sessionQuery.listSessions` 能列出 live 与持久化的会话头，本工具
 * 在它的基础上补上最近活动时间、四态状态、待处理输入与是否有 live Agent：标题/活动时间
 * 来自会话投影（live 快照、冷缓存零 I/O 读），状态与待处理输入来自 `agents` / `sessions` /
 * `typertGateway`（统一口径在 `session-info.ts`），都不读取会话正文。
 *
 * 取舍：
 * - 默认只列主会话，`include_subagents: true` 才带上子代理会话。
 * - 恒排除已归档会话（没有 `include_archived`；归档会话只能按 id 用 `session_status` 查）。
 * - `live_only` 只保留 `status !== 'cold'`（有 live Agent 或 live Session），与统一状态口径一致。
 * - 冷会话标题、活动时间从投影缓存读：优先宿主 `sessionProjections.getProjectionsFromCache`
 *   （rc.4 的真实 API），仅在它缺失时才回退旧的 `sessionProjectionCache.cachedSnapshot`；
 *   缺值降级 null，不打开冷会话、不激活 Agent。
 * - 排序按 `updated_at`（最近一次人类提示词时间，缺失回退创建时间）降序，再按 id 升序。
 * - 摘要行固定 7 字段；完整字段与操作看 `session_status` / `session_stop` / `session_update`。
 * @module host/session-list
 */
import { fail } from './tool-errors.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import {
  buildSessionSummary,
  createSessionInfoContext,
  type SessionInfoHost,
  type SessionListQueryLike,
  type SessionRecordLike,
  type SessionSummary,
} from './session-info.ts'

/** 每次调用默认返回条数（模型可见 schema 的一部分）。 */
export const SESSION_LIST_DEFAULT_LIMIT = 20
/** 单次最多返回条数。 */
export const SESSION_LIST_MAX_LIMIT = 100

/**
 * 读取并校验一个整数字段。
 * @param value - 模型传入的值。
 * @param field - 字段名（错误信息用）。
 * @param min - 最小合法值。
 * @param max - 最大合法值。
 * @param fallback - 缺省值。
 * @returns 合法整数。
 */
function readInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw fail(`${field} 必须是 ${min} 到 ${max} 的整数`, 'SESSION_LIST_INVALID_ARGS')
  }
  return value
}

/**
 * 执行一次会话列表。
 * @param host - 宿主服务面（sessionQuery / agents / sessions / 投影 / 工作区注册表 / gateway）。
 * @param args - `limit` / `offset` / `live_only` / `include_subagents`。
 * @param exec - 工具执行上下文（取消信号）。
 * @returns 按最近一次人类提示词时间倒序、再按 id 升序的会话摘要行。
 */
export async function executeSessionList(
  host: SessionInfoHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SessionSummary[]> {
  exec?.signal?.throwIfAborted()
  const limit = readInt(args?.['limit'], 'limit', 1, SESSION_LIST_MAX_LIMIT, SESSION_LIST_DEFAULT_LIMIT)
  const offset = readInt(args?.['offset'], 'offset', 0, Number.MAX_SAFE_INTEGER, 0)
  const liveOnly = args?.['live_only'] === true
  const includeSubagents = args?.['include_subagents'] === true

  const query = host.get('sessionQuery') as SessionListQueryLike | undefined
  if (typeof query?.listSessions !== 'function') {
    throw fail('这个 Host 不能列出会话（sessionQuery 缺失）', 'SESSION_LIST_UNAVAILABLE')
  }
  let records: SessionRecordLike[]
  try {
    records = await query.listSessions(exec?.signal)
  } catch (error) {
    exec?.signal?.throwIfAborted()
    throw fail(`列出会话失败：${error instanceof Error ? error.message : String(error)}`, 'SESSION_LIST_FAILED')
  }
  exec?.signal?.throwIfAborted()
  if (!Array.isArray(records)) records = []

  const context = createSessionInfoContext(host, records)
  const items: Array<{ summary: SessionSummary; updatedAt: number }> = []
  for (const record of records) {
    const header = record?.header
    if (header === undefined || header === null || typeof header !== 'object') continue
    const id = header.id
    if (typeof id !== 'string' || id === '') continue
    if (!includeSubagents && header.origin === 'subagent') continue
    if (context.archived.has(id)) continue
    const summary = buildSessionSummary(host, header, context)
    if (liveOnly && summary.status === 'cold') continue
    items.push({ summary, updatedAt: Date.parse(summary.updated_at) })
  }
  items.sort((left, right) => right.updatedAt - left.updatedAt
    || (left.summary.session_id < right.summary.session_id
      ? -1
      : left.summary.session_id > right.summary.session_id ? 1 : 0))
  return items.slice(offset, offset + limit).map(item => item.summary)
}

// 描述只留 schema 表达不了的东西（规范见 docs/session-tools.md「工具定义描述规范」）：
// 条数与翻页归 limit / offset，子代理按开关归 include_subagents，「冷会话可被唤醒」归 session_send，
// 「先过滤后排序」「不打开冷会话」是实现；完整字段与单会话详情路由到 session_status。
const SESSION_LIST_DESCRIPTION = [
  '列出本 profile 中的主会话（默认不含子代理与已归档会话），按最近一次人类提示词时间倒序。',
  '返回摘要：会话 id、标题、更新时间、最近活动时间、状态（waiting/running/idle/cold）、待处理输入与是否有 live Agent；单会话详情用 session_status。',
].join('')

/**
 * 构造 `session_list` 工具定义。
 * @param host - 宿主面；执行期才取服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionListTool(host: SessionInfoHost): ToolDefinition<SessionSummary[]> {
  return {
    name: 'session_list',
    description: SESSION_LIST_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: {
          type: 'integer',
          description: `最多返回条数，1 到 ${String(SESSION_LIST_MAX_LIMIT)}，默认 ${String(SESSION_LIST_DEFAULT_LIMIT)}。`,
        },
        offset: {
          type: 'integer',
          description: '跳过的条数，默认 0；翻页时递增已返回的条数。',
        },
        live_only: {
          type: 'boolean',
          description: '只返回当前已加载（状态非 cold）的会话；默认包含冷会话。',
        },
        include_subagents: {
          type: 'boolean',
          description: '同时列出子代理会话；默认 false，只列出主会话。',
        },
      },
    },
    output: {
      schema: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            session_id: { type: 'string' },
            title: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            updated_at: { type: 'string', description: 'ISO 8601 最近人类提示词时间；缺失时回退创建时间。' },
            last_activity_at: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            status: { type: 'string', enum: ['waiting', 'running', 'idle', 'cold'] },
            pending_input: {
              type: 'array',
              items: { type: 'string', enum: ['approval', 'question', 'other'] },
            },
            agent_available: { type: 'boolean' },
          },
          required: [
            'session_id',
            'title',
            'updated_at',
            'last_activity_at',
            'status',
            'pending_input',
            'agent_available',
          ],
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    isConcurrencySafe: () => true,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSessionList(host, args, exec)
    },
  }
}
