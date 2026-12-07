/**
 * 多根工作区配置的浏览器端数据面。
 *
 * 配置的真源在 Host（`$DSH_HOME/workspace-sidebar.json`），这里只做两条 HTTP
 * 调用的封装：GET 读快照、POST 写一次变更并拿回最新快照。错误统一抛
 * `Error(message)`，由对话框显示原文——Host 的校验信息是用户唯一能看到的解释。
 * @module client/profiles/api
 */

import { normalizeDisplay, type DisplayConfig } from '../../display.ts'
import { normalizeMessaging, type MessagingConfig } from '../../messaging.ts'

/** 一个附加目录（与 Host 侧同形）。 */
export interface WorkspaceExtraView {
  readonly alias: string
  readonly path: string
}

/** 一份配置的展示形态。 */
export interface WorkspaceProfileView {
  readonly id: string
  readonly name: string
  /** 主目录：新会话的落地目录。 */
  readonly root: string
  /** 主目录的别名。 */
  readonly rootAlias: string
  readonly extras: readonly WorkspaceExtraView[]
}

/** 存活会话当前的解析结果。 */
export interface ResolvedSessionView {
  readonly sessionId: string
  readonly profileId?: string
  readonly name?: string
}

/** GET/POST 共用的快照。 */
export interface ProfilesSnapshot {
  readonly profiles: readonly WorkspaceProfileView[]
  /** 会话 id → 配置 id：侧栏靠它把会话放进对应的工作组行。 */
  readonly sessions: Readonly<Record<string, string>>
  readonly resolved: readonly ResolvedSessionView[]
  /** 侧栏显示配置（默认条数 / 自动折叠小时）。 */
  readonly display: DisplayConfig
  /** 会话间消息的限流配置（窗口秒数 / 窗口内条数）。 */
  readonly messaging: MessagingConfig
}

/** 唯一路由；与 Host `host/routes.ts` 的 `PROFILE_ROUTE` 同步。 */
const ROUTE = '/workspace-sidebar/api/profiles'

/**
 * Host 拒绝一次写入时的错误：`conflicts` 是「保存会解除哪些会话的绑定」的会话 id，
 * 客户端据此弹二次确认（保存成功的前提是用户确认解绑）。
 */
export class ProfilesRequestError extends Error {
  /** 会被解绑的会话 id；不是冲突时为空。 */
  readonly conflicts: readonly string[]

  /**
   * @param message - Host 给的错误原文。
   * @param conflicts - 冲突会话 id 列表。
   */
  constructor(message: string, conflicts: readonly string[] = []) {
    super(message)
    this.name = 'ProfilesRequestError'
    this.conflicts = conflicts
  }
}

/**
 * 解析响应；非 2xx 或 `ok:false` 一律抛出 Host 给的错误原文。
 * @param response - fetch 响应。
 * @returns 快照。
 */
async function readSnapshot(response: Response): Promise<ProfilesSnapshot> {
  const text = await response.text()
  let parsed: unknown = null
  try {
    parsed = text === '' ? null : JSON.parse(text)
  } catch {
    throw new Error(`接口返回的不是 JSON（HTTP ${response.status}）`)
  }
  const record = parsed as {
    ok?: boolean
    error?: string
    profiles?: unknown
    conflicts?: unknown
  } | null
  if (!response.ok || record?.ok !== true || !Array.isArray(record.profiles)) {
    const conflicts = Array.isArray(record?.conflicts)
      ? record.conflicts.filter((item): item is string => typeof item === 'string')
      : []
    throw new ProfilesRequestError(record?.error || `请求失败（HTTP ${response.status}）`, conflicts)
  }
  const snapshot = record as unknown as ProfilesSnapshot & { ok: true }
  return {
    profiles: snapshot.profiles,
    sessions: snapshot.sessions ?? {},
    resolved: snapshot.resolved ?? [],
    display: normalizeDisplay(snapshot.display),
    messaging: normalizeMessaging(snapshot.messaging),
  }
}

/** 读当前配置快照。 */
export async function fetchProfiles(): Promise<ProfilesSnapshot> {
  const response = await fetch(ROUTE, { cache: 'no-store' })
  return readSnapshot(response)
}

/**
 * 提交一次写操作并拿回最新快照。
 * @param body - `{ action, ... }`；action 见 Host `host/routes.ts`。
 * @returns 最新快照。
 */
export async function mutateProfiles(body: Record<string, unknown>): Promise<ProfilesSnapshot> {
  const response = await fetch(ROUTE, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readSnapshot(response)
}
