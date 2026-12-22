/**
 * 会话状态的宿主读取与构建：批量上下文、live/冷投影读取、完整 `SessionInfo` 与摘要行。
 *
 * 状态四态按优先级派生：
 * 1. waiting：存在未结算的远端请求（审批/提问/其它，来自 `typertGateway.getPendingRemoteEvents()`）；
 * 2. running：有 live Agent 且 Agent 处于 running（且上一条不成立）；
 * 3. idle：有 live Agent 或本进程有 live Session；
 * 4. cold：本进程既无 live Agent 也无 live Session（不声称跨进程存活/占用）。
 * @module host/session-info-read
 */
import { activityOf } from '../activity.ts'
import { isRecord, serviceOf } from './session-host.ts'
import {
  deriveSessionStatus,
  normalizeLastError,
  normalizePendingInput,
  toIsoOrNull,
} from './session-info-normalize.ts'
import type {
  PendingInputKind,
  SessionAgentLike,
  SessionAgentsLike,
  SessionHeaderLike,
  SessionInfo,
  SessionInfoContext,
  SessionInfoHost,
  SessionLifecycleStatus,
  SessionListQueryLike,
  SessionModelState,
  SessionProfileState,
  SessionProjectionCacheLike,
  SessionProjectionsLike,
  SessionQueueState,
  SessionRecordLike,
  SessionSessionsLike,
  SessionSummary,
} from './session-info-types.ts'

/** 工作区注册表的最小面：只读归档集合。 */
interface WorkspaceRegistryLike {
  readonly archivedSessionIds?: unknown
}

/** 远端网关的最小面：未结算转发事件元数据。 */
interface TypertGatewayLike {
  getPendingRemoteEvents?(): readonly unknown[] | undefined
}

/** jobs 注册表的最小面。 */
interface JobsLike {
  list?(caller?: string): readonly unknown[] | undefined
}

/** 档位服务的最小只读面。 */
interface ContextProfilesLookupLike {
  currentProfileOf?(sessionId: string): unknown
}

/** 投影读取的键集合；缺失的键只表现为对应字段为 null。 */
const PROJECTION_KEYS = ['title', 'workspaceSidebarActivity', 'modelSelection', 'sessionListMetadata'] as const

function snapshotValues(snapshot: unknown): Record<string, unknown> {
  if (!isRecord(snapshot)) return {}
  const values = snapshot['values']
  return isRecord(values) ? values : {}
}

/**
 * 为一次批量查询准备共享上下文：归档集合、未结算事件样本（只读一次 gateway）、
 * 按 `parentSession` 归组的直接子代理会话 id。
 */
export function createSessionInfoContext(
  host: SessionInfoHost,
  records: readonly SessionRecordLike[],
): SessionInfoContext {
  const archived = new Set<string>()
  const registry = serviceOf<WorkspaceRegistryLike>(host, 'workspaceRegistry')
  try {
    const ids = registry?.archivedSessionIds
    if (Array.isArray(ids)) {
      for (const id of ids) {
        if (typeof id === 'string' && id !== '') archived.add(id)
      }
    }
  } catch {
    // 归档注册表读取失败按无归档集合处理。
  }

  const gateway = serviceOf<TypertGatewayLike>(host, 'typertGateway')
  let pendingEvents: readonly unknown[] = []
  if (typeof gateway?.getPendingRemoteEvents === 'function') {
    try {
      const raw = gateway.getPendingRemoteEvents()
      if (Array.isArray(raw)) pendingEvents = raw
    } catch {
      pendingEvents = []
    }
  }

  const childrenByParent = new Map<string, string[]>()
  for (const record of records) {
    const header = record?.header
    if (!isRecord(header)) continue
    if (header['origin'] !== 'subagent') continue
    const id = header['id']
    const parent = header['parentSession']
    if (typeof id !== 'string' || id === '' || typeof parent !== 'string' || parent === '') continue
    const list = childrenByParent.get(parent)
    if (list === undefined) childrenByParent.set(parent, [id])
    else list.push(id)
  }

  return { records, archived, pendingEvents, childrenByParent }
}

/** 从会话记录列表里按字面 id 找到 header；不存在返回 undefined。 */
export function findSessionHeader(
  records: readonly SessionRecordLike[],
  sessionId: string,
): SessionHeaderLike | undefined {
  for (const record of records) {
    const header = record?.header
    if (isRecord(header) && header['id'] === sessionId) return header as SessionHeaderLike
  }
  return undefined
}

function readLiveProjectionValues(host: SessionInfoHost, liveSession: unknown): Record<string, unknown> {
  const projections = serviceOf<SessionProjectionsLike>(host, 'sessionProjections')
  try {
    if (typeof projections?.getProjections === 'function') {
      return snapshotValues(projections.getProjections.call(projections, liveSession, PROJECTION_KEYS))
    }
    if (typeof projections?.snapshot === 'function') {
      return snapshotValues(projections.snapshot.call(projections, liveSession, PROJECTION_KEYS))
    }
  } catch {
    // 投影读取失败按缺值降级；不因为标题/活动读不到而让整次查询失败。
  }
  return {}
}

/**
 * 冷会话投影读取：优先宿主真实 API `sessionProjections.getProjectionsFromCache(header, keys)`，
 * 仅当宿主没有该方法时才回退到旧的 `sessionProjectionCache.cachedSnapshot` 兼容路径。
 */
function readColdProjectionValues(host: SessionInfoHost, header: SessionHeaderLike): Record<string, unknown> {
  const projections = serviceOf<SessionProjectionsLike>(host, 'sessionProjections')
  if (projections !== undefined && typeof projections.getProjectionsFromCache === 'function') {
    try {
      return snapshotValues(projections.getProjectionsFromCache.call(projections, header, PROJECTION_KEYS))
    } catch {
      return {}
    }
  }
  const cache = serviceOf<SessionProjectionCacheLike>(host, 'sessionProjectionCache')
  if (typeof cache?.cachedSnapshot === 'function') {
    try {
      return snapshotValues(cache.cachedSnapshot.call(cache, header, PROJECTION_KEYS))
    } catch {
      return {}
    }
  }
  return {}
}

function numericOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function readLastPromptAt(
  host: SessionInfoHost,
  liveSession: unknown,
  values: Record<string, unknown>,
  isLive: boolean,
): number | null {
  if (isLive) {
    const query = serviceOf<SessionListQueryLike>(host, 'sessionQuery')
    if (typeof query?.getListMetadata === 'function') {
      try {
        const metadata = query.getListMetadata.call(query, liveSession)
        if (isRecord(metadata)) {
          const value = numericOrNull(metadata['lastPromptAt'])
          if (value !== null || metadata['lastPromptAt'] === null) return value
        }
      } catch {
        // 读取失败时退回投影缓存值（若快照里带 sessionListMetadata）。
      }
    }
  }
  const metadata = values['sessionListMetadata']
  return isRecord(metadata) ? numericOrNull(metadata['lastPromptAt']) : null
}

function modelOf(raw: unknown): SessionModelState | null {
  if (!isRecord(raw)) return null
  const provider = raw['provider']
  const model = raw['model']
  if (typeof provider !== 'string' || provider.trim() === '' || typeof model !== 'string' || model.trim() === '') {
    return null
  }
  const effort = raw['reasoningEffort'] ?? raw['reasoning_effort']
  return {
    provider,
    model,
    reasoning_effort: typeof effort === 'string' && effort.trim() !== '' ? effort : null,
  }
}

function readModel(agent: SessionAgentLike | undefined, values: Record<string, unknown>): SessionModelState | null {
  if (agent !== undefined && typeof agent.model?.current === 'function') {
    try {
      const current = modelOf(agent.model.current.call(agent.model))
      if (current !== null) return current
    } catch {
      // Agent 的模型读取失败时退回投影值。
    }
  }
  const projection = values['modelSelection']
  if (!isRecord(projection)) return null
  return modelOf(projection['next'])
}

function readQueue(agent: SessionAgentLike | undefined): SessionQueueState | null {
  if (agent === undefined) return null
  const inbox = agent.inbox
  if (!isRecord(inbox)) return null
  const nextTurn = inbox['nextTurn']
  const nextStep = inbox['nextStep']
  return {
    next_turn: Array.isArray(nextTurn) ? nextTurn.length : 0,
    next_step: Array.isArray(nextStep) ? nextStep.length : 0,
  }
}

function readRunningJobs(host: SessionInfoHost, sessionId: string): number | null {
  const jobs = serviceOf<JobsLike>(host, 'jobs')
  if (typeof jobs?.list !== 'function') return null
  let list: unknown
  try {
    list = jobs.list.call(jobs, sessionId)
  } catch {
    return null
  }
  if (!Array.isArray(list)) return null
  let count = 0
  for (const job of list) {
    if (!isRecord(job)) continue
    const owner = job['owner']
    if (typeof owner !== 'string' || owner !== sessionId) continue
    const status = job['status']
    if (status === 'running' || status === 'stopping') count += 1
  }
  return count
}

function readRunningSubagents(
  context: SessionInfoContext,
  sessionId: string,
  agents: SessionAgentsLike | undefined,
): number {
  const children = context.childrenByParent.get(sessionId)
  if (children === undefined || children.length === 0) return 0
  if (typeof agents?.get !== 'function') return 0
  let count = 0
  for (const childId of children) {
    try {
      if (agents.get(childId)?.status === 'running') count += 1
    } catch {
      // 单个子会话查询失败按非运行处理。
    }
  }
  return count
}

function readContextProfile(host: SessionInfoHost, sessionId: string): SessionProfileState | null {
  const service = serviceOf<ContextProfilesLookupLike>(host, 'sessionContextProfiles')
  if (typeof service?.currentProfileOf !== 'function') return null
  let raw: unknown
  try {
    raw = service.currentProfileOf.call(service, sessionId)
  } catch {
    return null
  }
  if (!isRecord(raw)) return null
  const id = raw['id']
  if (typeof id !== 'string' || id.trim() === '') return null
  const trimmedId = id.trim()
  const name = raw['name']
  return {
    id: trimmedId,
    name: typeof name === 'string' && name.trim() !== '' ? name.trim() : trimmedId,
  }
}

function originOf(header: SessionHeaderLike): SessionInfo['origin'] {
  const origin = header.origin
  return origin === 'subagent' || origin === 'side' || origin === 'rewind' ? origin : 'main'
}

interface BaseRead {
  sessionId: string
  agent: SessionAgentLike | undefined
  agents: SessionAgentsLike | undefined
  values: Record<string, unknown>
  pendingInput: PendingInputKind[]
  status: SessionLifecycleStatus
  agentAvailable: boolean
  title: string | null
  lastPromptAt: number | null
  createdAtMs: number
  activity: ReturnType<typeof activityOf>
}

function readBase(host: SessionInfoHost, header: SessionHeaderLike, context: SessionInfoContext): BaseRead {
  const sessionId = typeof header.id === 'string' ? header.id : ''
  const agents = serviceOf<SessionAgentsLike>(host, 'agents')
  let agent: SessionAgentLike | undefined
  if (typeof agents?.get === 'function') {
    try {
      agent = agents.get(sessionId) ?? undefined
    } catch {
      agent = undefined
    }
  }
  const sessions = serviceOf<SessionSessionsLike>(host, 'sessions')
  let registrySession: unknown
  if (typeof sessions?.get === 'function') {
    try {
      registrySession = sessions.get(sessionId) ?? undefined
    } catch {
      registrySession = undefined
    }
  }
  const agentSession = agent?.session
  const liveSession = registrySession !== undefined && registrySession !== null
    ? registrySession
    : agentSession !== undefined && agentSession !== null ? agentSession : undefined
  const sessionAvailable = liveSession !== undefined
  const agentAvailable = agent !== undefined
  const values = sessionAvailable
    ? readLiveProjectionValues(host, liveSession)
    : readColdProjectionValues(host, header)
  const pendingInput = normalizePendingInput(context.pendingEvents, sessionId)
  const status = deriveSessionStatus(pendingInput, agent?.status, agentAvailable, sessionAvailable)
  const titleRaw = values['title']
  const lastPromptAt = readLastPromptAt(host, liveSession, values, sessionAvailable)
  const activity = activityOf(values['workspaceSidebarActivity'])
  const createdAtMs = typeof header.createdAt === 'number' && Number.isFinite(header.createdAt)
    ? header.createdAt
    : 0
  return {
    sessionId,
    agent,
    agents,
    values,
    pendingInput,
    status,
    agentAvailable,
    title: typeof titleRaw === 'string' ? titleRaw : null,
    lastPromptAt,
    createdAtMs,
    activity,
  }
}

/**
 * 构建 `session_list` 的瘦身摘要行。
 */
export function buildSessionSummary(
  host: SessionInfoHost,
  header: SessionHeaderLike,
  context: SessionInfoContext,
): SessionSummary {
  const base = readBase(host, header, context)
  return {
    session_id: base.sessionId,
    title: base.title,
    updated_at: new Date(Math.max(base.createdAtMs, base.lastPromptAt ?? 0)).toISOString(),
    last_activity_at: toIsoOrNull(base.activity.lastEventAt),
    status: base.status,
    pending_input: base.pendingInput,
    agent_available: base.agentAvailable,
  }
}

/**
 * 构建完整的单会话状态对象（`session_status` / `session_stop` / `session_update` 共用的唯一构建器）。
 */
export function buildSessionInfo(
  host: SessionInfoHost,
  header: SessionHeaderLike,
  context: SessionInfoContext,
): SessionInfo {
  const base = readBase(host, header, context)
  const updatedAtMs = Math.max(base.createdAtMs, base.lastPromptAt ?? 0)
  const parentSession = header.parentSession
  return {
    session_id: base.sessionId,
    title: base.title,
    status: base.status,
    pending_input: base.pendingInput,
    agent_available: base.agentAvailable,
    archived: context.archived.has(base.sessionId),
    origin: originOf(header),
    parent_session_id: typeof parentSession === 'string' && parentSession !== '' ? parentSession : null,
    cwd: typeof header.cwd === 'string' ? header.cwd : null,
    created_at: toIsoOrNull(header.createdAt),
    updated_at: new Date(updatedAtMs).toISOString(),
    last_prompt_at: toIsoOrNull(base.lastPromptAt),
    last_activity_at: toIsoOrNull(base.activity.lastEventAt),
    open_turn: base.activity.openTurn,
    last_error: normalizeLastError(base.activity.failure),
    running_jobs: readRunningJobs(host, base.sessionId),
    running_subagents: readRunningSubagents(context, base.sessionId, base.agents),
    queue: readQueue(base.agent),
    model: readModel(base.agent, base.values),
    context_profile: readContextProfile(host, base.sessionId),
  }
}
