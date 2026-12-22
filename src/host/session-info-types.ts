/**
 * 会话工具的统一状态类型与输出 schema。
 *
 * `session_list`、`session_status`、`session_stop`、`session_update` 共用同一份字段定义；
 * 状态口径与数据读取见 `session-info-read.ts`，公开导出统一经 `session-info.ts`。
 * @module host/session-info-types
 */
import type { SessionCatalogGuidance } from './session-catalog.ts'

/** 宿主面最小约定：服务一律 `get`，缺失返回 undefined。 */
export interface SessionInfoHost {
  get(service: string): unknown
  /**
   * 共享目录 guidance（三创建类工具共用一节，装配处统一建一份注入；仅 `session_update`
   * 消费——`session_status` / `session_stop` 不声明 guidance，此字段对它们无影响）。
   * 缺省时 `session_update` 工厂按宿主面自建（单测路径）。
   */
  readonly sessionCatalogGuidance?: SessionCatalogGuidance
}

/** 宿主会话头的只读子集。 */
export interface SessionHeaderLike {
  id?: unknown
  origin?: unknown
  parentSession?: unknown
  cwd?: unknown
  createdAt?: unknown
}

/** `sessionQuery.listSessions` 返回的一条记录（只取 header）。 */
export interface SessionRecordLike {
  header?: SessionHeaderLike | null
}

/** 读取会话列表与列表元数据的 `sessionQuery` 最小面。 */
export interface SessionListQueryLike {
  listSessions?(signal?: AbortSignal): Promise<SessionRecordLike[]>
  getListMetadata?(session: unknown): { lastPromptAt?: unknown } | undefined
}

/** live Agent 的最小面：状态、inbox、模型选择与取消/静默等待。 */
export interface SessionAgentLike {
  status?: unknown
  session?: unknown
  inbox?: { nextTurn?: unknown; nextStep?: unknown } | null
  model?: {
    current?: () => unknown
    select?: (selection: unknown) => unknown
  } | null
  cancel?: (cause: unknown, options?: unknown) => void
  whenIdle?: () => Promise<void>
}

/** `agents` 注册表的最小面。 */
export interface SessionAgentsLike {
  get?(id: string): SessionAgentLike | null | undefined
}

/** `sessions` 注册表的最小面。 */
export interface SessionSessionsLike {
  get?(id: string): unknown
}

/** 会话投影注册表的最小面（live 快照 / 冷缓存零 I/O 读取）。 */
export interface SessionProjectionsLike {
  snapshot?(session: unknown, keys: readonly string[]): unknown
  getProjections?(session: unknown, keys: readonly string[]): unknown
  getProjectionsFromCache?(header: unknown, keys: readonly string[], options?: unknown): unknown
}

/** 旧宿主兼容：投影缓存服务（无 `getProjectionsFromCache` 时才回退到它）。 */
export interface SessionProjectionCacheLike {
  cachedSnapshot?(header: unknown, keys: readonly string[]): unknown
}

/** 会话当前生命周期状态。 */
export type SessionLifecycleStatus = 'waiting' | 'running' | 'idle' | 'cold'

/** 待处理输入的细分（与宿主 StateController.pendingInput 同一映射与去重）。 */
export type PendingInputKind = 'approval' | 'question' | 'other'

/** 最近一次异常中止事实；用户主动停止不算失败。 */
export interface SessionLastError {
  turn: number
  kind: 'error' | 'interrupted' | 'aborted'
  code: string | null
  cause: string | null
}

/** 会话当前模型选择。 */
export interface SessionModelState {
  provider: string
  model: string
  reasoning_effort: string | null
}

/** 当前生效档位摘要。 */
export interface SessionProfileState {
  id: string
  name: string
}

/** 排队输入条数（next-step 与 next-turn）。 */
export interface SessionQueueState {
  next_turn: number
  next_step: number
}

/** `session_status` / `session_stop` / `session_update` 返回的完整单会话状态。 */
export interface SessionInfo {
  session_id: string
  title: string | null
  status: SessionLifecycleStatus
  pending_input: PendingInputKind[]
  agent_available: boolean
  archived: boolean
  origin: 'main' | 'subagent' | 'side' | 'rewind'
  parent_session_id: string | null
  cwd: string | null
  created_at: string | null
  updated_at: string
  last_prompt_at: string | null
  last_activity_at: string | null
  open_turn: number | null
  last_error: SessionLastError | null
  running_jobs: number | null
  running_subagents: number
  queue: SessionQueueState | null
  model: SessionModelState | null
  context_profile: SessionProfileState | null
}

/** `session_list` 每行的瘦身摘要。 */
export interface SessionSummary {
  session_id: string
  title: string | null
  updated_at: string
  last_activity_at: string | null
  status: SessionLifecycleStatus
  pending_input: PendingInputKind[]
  agent_available: boolean
}

/** 一次批量查询共享的上下文（gateway 事件、归档集合、子会话索引）。 */
export interface SessionInfoContext {
  readonly records: readonly SessionRecordLike[]
  readonly archived: ReadonlySet<string>
  readonly pendingEvents: readonly unknown[]
  readonly childrenByParent: ReadonlyMap<string, readonly string[]>
}

/** 三个单会话工具共用的输出 schema（宿主工具注册方言：required 在父对象、null 走 oneOf）。 */
export const SESSION_INFO_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    session_id: { type: 'string' },
    title: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    status: { type: 'string', enum: ['waiting', 'running', 'idle', 'cold'] },
    pending_input: {
      type: 'array',
      items: { type: 'string', enum: ['approval', 'question', 'other'] },
    },
    agent_available: { type: 'boolean' },
    archived: { type: 'boolean' },
    origin: { type: 'string', enum: ['main', 'subagent', 'side', 'rewind'] },
    parent_session_id: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    cwd: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    created_at: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    updated_at: { type: 'string' },
    last_prompt_at: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    last_activity_at: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    open_turn: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
    last_error: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            turn: { type: 'integer' },
            kind: { type: 'string', enum: ['error', 'interrupted', 'aborted'] },
            code: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            cause: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          },
          required: ['turn', 'kind', 'code', 'cause'],
        },
        { type: 'null' },
      ],
    },
    running_jobs: { oneOf: [{ type: 'integer' }, { type: 'null' }] },
    running_subagents: { type: 'integer' },
    queue: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            next_turn: { type: 'integer' },
            next_step: { type: 'integer' },
          },
          required: ['next_turn', 'next_step'],
        },
        { type: 'null' },
      ],
    },
    model: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            provider: { type: 'string' },
            model: { type: 'string' },
            reasoning_effort: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          },
          required: ['provider', 'model', 'reasoning_effort'],
        },
        { type: 'null' },
      ],
    },
    context_profile: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
          },
          required: ['id', 'name'],
        },
        { type: 'null' },
      ],
    },
  },
  required: [
    'session_id',
    'title',
    'status',
    'pending_input',
    'agent_available',
    'archived',
    'origin',
    'parent_session_id',
    'cwd',
    'created_at',
    'updated_at',
    'last_prompt_at',
    'last_activity_at',
    'open_turn',
    'last_error',
    'running_jobs',
    'running_subagents',
    'queue',
    'model',
    'context_profile',
  ],
} as const
