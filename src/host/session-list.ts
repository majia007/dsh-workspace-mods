/**
 * 会话列表工具（`session_list`）的 Host 半边。
 *
 * 模型要调用 `session_send` 就得先知道有哪些会话 id。宿主的 `sessionQuery.listSessions`
 * 能列出 live 与持久化的会话头，本工具在它的基础上补两样 `session_recall` /
 * `session_create` 给不了的信息：**最近活动时间**与**当前是否在跑**。两者分别来自
 * 会话列表元数据（最近一次人类 prompt）与 Agent 状态，都不需要读取会话正文。
 *
 * 取舍：
 * - 只列主会话，跳过子代理会话（子代理走 `subagent` / `send_message`）。
 * - 默认排除已归档会话；归档判定读工作区注册表的只读集合，不打开会话。
 * - 冷会话的标题与活动时间可能缺失：标题回退 `null`，活动时间回退创建时间，与宿主
 *   自带的 `list_session` 口径一致；不为了补字段去读取日志。
 * - 状态三态：`running`（有 Agent 且在跑）、`idle`（有 Agent 但空闲）、`cold`（未加载）。
 * @module host/session-list
 */
import { fail } from './tool-errors.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'

/** 工具用到的宿主 ctx 最小面：只读 `get`，缺失服务返回 undefined。 */
export interface SessionListHost {
  get(service: string): unknown
}

/** 宿主会话头的只读子集。 */
interface SessionHeaderLike {
  id?: unknown
  origin?: unknown
  createdAt?: unknown
}

/** `sessionQuery.listSessions` 返回的一条记录（只取 header）。 */
interface SessionRecordLike {
  header?: SessionHeaderLike | null
}

/** `sessionQuery` 的最小面。 */
interface SessionQueryLike {
  listSessions?(signal?: AbortSignal): Promise<SessionRecordLike[]>
  getListMetadata?(session: unknown): { lastPromptAt?: unknown } | undefined
}

/** `agents` 注册表的最小面：有 Agent 且能读 status。 */
interface AgentsLike {
  get?(id: string): { status?: unknown } | undefined
}

/** `sessions` 注册表的最小面：拿 live Session 交给投影与元数据服务。 */
interface SessionsLike {
  get?(id: string): unknown
}

/** 会话投影注册表的最小面。 */
interface ProjectionsLike {
  snapshot?(session: unknown, keys: readonly string[]): { values?: Record<string, unknown> } | undefined
}

/** 冷会话投影缓存（可选服务）。 */
interface ProjectionCacheLike {
  cachedSnapshot?(header: unknown, keys: readonly string[]): { values?: Record<string, unknown> } | undefined
}

/** 工作区注册表的最小面：只读归档集合。 */
interface WorkspaceRegistryLike {
  readonly archivedSessionIds?: unknown
}

/** 会话的当前状态：正在跑 / 活着但空闲 / 未加载。 */
export type SessionStatus = 'running' | 'idle' | 'cold'

/** 返回给模型的一行。 */
export interface SessionListItem {
  session_id: string
  title: string | null
  updated_at: string
  status: SessionStatus
}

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
 * 读一条会话的标题与最近活动时间：live 走投影元数据，冷会话走可选的投影缓存。
 * @param host - 宿主服务面。
 * @param header - 会话头。
 * @param liveSession - live Session（冷会话为 undefined）。
 * @returns 标题（可能为 null）与最近活动时间（可能为 undefined）。
 */
function readMetadata(
  host: SessionListHost,
  header: SessionHeaderLike,
  liveSession: unknown,
): { title: string | null; lastPromptAt: number | undefined } {
  const query = host.get('sessionQuery') as SessionQueryLike | undefined
  if (liveSession !== undefined) {
    const projections = host.get('sessionProjections') as ProjectionsLike | undefined
    const title = projections?.snapshot?.(liveSession, ['title'])?.values?.['title']
    const meta = query?.getListMetadata?.(liveSession)
    return {
      title: typeof title === 'string' ? title : null,
      lastPromptAt: typeof meta?.lastPromptAt === 'number' ? meta.lastPromptAt : undefined,
    }
  }
  const cache = host.get('sessionProjectionCache') as ProjectionCacheLike | undefined
  const snapshot = cache?.cachedSnapshot?.(header, ['title', 'sessionListMetadata'])
  const values = snapshot?.values
  const title = values?.['title']
  const metadata = values?.['sessionListMetadata']
  const lastPromptAt = typeof metadata === 'object' && metadata !== null
    ? (metadata as { lastPromptAt?: unknown }).lastPromptAt
    : undefined
  return {
    title: typeof title === 'string' ? title : null,
    lastPromptAt: typeof lastPromptAt === 'number' ? lastPromptAt : undefined,
  }
}

/**
 * 执行一次会话列表。
 * @param host - 宿主服务面（sessionQuery / agents / sessions / 投影 / 工作区注册表）。
 * @param args - `limit` / `offset` / `live_only`。
 * @param exec - 工具执行上下文（取消信号）。
 * @returns 按最近活动倒序、再按 id 升序的会话行。
 */
export async function executeSessionList(
  host: SessionListHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SessionListItem[]> {
  exec?.signal?.throwIfAborted()
  const limit = readInt(args?.['limit'], 'limit', 1, SESSION_LIST_MAX_LIMIT, SESSION_LIST_DEFAULT_LIMIT)
  const offset = readInt(args?.['offset'], 'offset', 0, Number.MAX_SAFE_INTEGER, 0)
  const liveOnly = args?.['live_only'] === true

  const query = host.get('sessionQuery') as SessionQueryLike | undefined
  if (typeof query?.listSessions !== 'function') {
    throw fail('这个 Host 不能列出会话（sessionQuery 缺失）', 'SESSION_LIST_UNAVAILABLE')
  }
  let records: SessionRecordLike[]
  try {
    records = await query.listSessions(exec?.signal)
  } catch (error) {
    throw fail(`列出会话失败：${error instanceof Error ? error.message : String(error)}`, 'SESSION_LIST_FAILED')
  }
  exec?.signal?.throwIfAborted()

  const agents = host.get('agents') as AgentsLike | undefined
  const sessions = host.get('sessions') as SessionsLike | undefined
  const registry = host.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  const archived = new Set(
    Array.isArray(registry?.archivedSessionIds)
      ? registry.archivedSessionIds.filter((id): id is string => typeof id === 'string')
      : [],
  )

  const items: Array<Omit<SessionListItem, 'updated_at'> & { updatedAt: number }> = []
  for (const record of records) {
    const header = record?.header
    if (header === undefined || header === null) continue
    const id = header.id
    if (typeof id !== 'string' || id === '') continue
    if (header.origin === 'subagent') continue
    if (archived.has(id)) continue
    const agent = agents?.get?.(id)
    if (liveOnly && agent === undefined) continue
    const status: SessionStatus = agent === undefined
      ? 'cold'
      : agent.status === 'running' ? 'running' : 'idle'
    const liveSession = sessions?.get?.(id)
    const metadata = readMetadata(host, header, liveSession)
    const createdAt = typeof header.createdAt === 'number' ? header.createdAt : 0
    items.push({
      session_id: id,
      title: metadata.title,
      status,
      updatedAt: Math.max(createdAt, metadata.lastPromptAt ?? 0),
    })
  }
  items.sort((left, right) => right.updatedAt - left.updatedAt
    || (left.session_id < right.session_id ? -1 : 1))
  return items.slice(offset, offset + limit).map(({ updatedAt, ...item }) => ({
    ...item,
    updated_at: new Date(updatedAt).toISOString(),
  }))
}

// 描述只留 schema 表达不了的东西（规范见 docs/session-tools.md「工具定义描述规范」）：
// 条数与翻页归 limit / offset，「冷会话可被唤醒」归 session_send，「先过滤后排序」「不打开冷会话」是实现。
// 排序口径必须写「最近一次人类提示词时间」：本工具的 updatedAt 取 max(createdAt, lastPromptAt)，
// 指的是最后一次人类 prompt 而不是最新 step 活动（宿主同一口径，见根 _docs/host-client-pitfalls.md §3）。
const SESSION_LIST_DESCRIPTION = [
  '列出本 profile 中的主会话（不含子代理会话，默认排除已归档会话），按最近一次人类提示词时间倒序。',
  '每行给会话 id、标题（可能为空）、ISO 时间与状态：running 正在执行、idle 已加载但空闲、cold 未加载。',
].join('')

/**
 * 构造 `session_list` 工具定义。
 * @param host - 宿主面；执行期才取服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionListTool(host: SessionListHost): ToolDefinition<SessionListItem[]> {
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
          description: '只返回当前已加载（running 或 idle）的会话；默认包含冷会话。',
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
            status: { type: 'string', enum: ['running', 'idle', 'cold'] },
          },
          required: ['session_id', 'title', 'updated_at', 'status'],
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
