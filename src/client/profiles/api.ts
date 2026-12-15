/**
 * 工作组配置的浏览器端数据面。
 *
 * 配置的真源在 Host（`$DSH_HOME/workspace-sidebar.json`），这里只做 HTTP 调用的封装：
 * GET 读快照、POST 写一次变更并拿回最新快照。错误统一抛 `Error(message)`，由对话框
 * 显示原文——Host 的校验信息是用户唯一能看到的解释。
 * @module client/profiles/api
 */

import { normalizeDisplay, type DisplayConfig } from '../../display.ts'
import { normalizeMessaging, type MessagingConfig } from '../../messaging.ts'
import { normalizeWorktree, type WorktreeConfig } from '../../worktree-config.ts'

/** 一个附加目录（与 Host 侧同形）。 */
export interface WorkspaceExtraView {
  readonly alias: string
  readonly path: string
}

/** 一份配置的展示形态。 */
export interface WorkspaceProfileView {
  readonly id: string
  readonly name: string
  /** 默认主目录：从组行或面板新建会话的落地目录。 */
  readonly root: string
  /** 默认主目录的别名。 */
  readonly rootAlias: string
  readonly extras: readonly WorkspaceExtraView[]
}

/** 存活会话当前的解析结果。 */
export interface ResolvedSessionView {
  readonly sessionId: string
  readonly profileId?: string
  readonly name?: string
}

/** 一条检出（主检出或附加检出，与 Host 同形）。 */
export interface WorktreeCheckoutView {
  readonly path: string
  readonly branch: string
  readonly source: string
}

/**
 * 一条 worktree 记录（与 Host 同形）：主检出可空——只登记了附加检出时，会话工作目录
 * 并没有被切走。
 */
export interface WorktreeRecordView {
  readonly primary: WorktreeCheckoutView | null
  readonly createdAt: string
  readonly extras: readonly WorktreeCheckoutView[]
}

/** 对话框里一条源目录的状态。 */
export interface WorktreeDirView {
  /** 这条目录在工作组里的别名；未绑定工作组时为 null。 */
  readonly alias: string | null
  readonly path: string
  /** 该目录在 Git 仓库里（子目录里有独立仓库不算）。 */
  readonly repo: boolean
  /** 实际仓库根（子目录时是祖先目录）；不是仓库为 null。 */
  readonly repositoryRoot: string | null
  /** 当前分支（游离 HEAD 时是短提交）；不是仓库为 null。 */
  readonly branch: string | null
  /** 会话当前的工作面：记录里有它的检出，或会话当前工作目录就在这条目录下。 */
  readonly current: boolean
  /** `group` = 工作组/工作区里登记的目录；`child` = 工作组的目录下发现的独立仓库。 */
  readonly kind: 'group' | 'child'
  /** 子仓库所属的上级目录（工作组的目录之一）；`group` 行为 null。 */
  readonly parent: string | null
}

/** 对话框的数据面（由 `worktree-info` 动作返回）。 */
export interface WorktreeInfoView {
  readonly sessionId: string
  readonly profileName: string | null
  /** 插件配置的检出池目录（相对源仓库根）。 */
  readonly directory: string
  /** 插件配置的子仓库递归层数。 */
  readonly depth: number
  readonly worktree: WorktreeRecordView | null
  readonly dirs: readonly WorktreeDirView[]
}

/** GET/POST 共用的快照。 */
export interface ProfilesSnapshot {
  readonly profiles: readonly WorkspaceProfileView[]
  /** 会话 id → 有效绑定的配置 id；与 mainDirs 同一批会话。 */
  readonly sessions: Readonly<Record<string, string>>
  /**
   * 会话 id → 有效主目录（Host 已按配置目录集合校验过；缺失或失效回落工作组默认主目录）。
   * 顶部主目录 chip、新会话落点与分叉复制都读这一份，不自己再推一遍。
   */
  readonly mainDirs: Readonly<Record<string, string>>
  /** 会话 id → worktree 记录：会话行/hero/顶部标记靠它显示状态。 */
  readonly worktrees: Readonly<Record<string, WorktreeRecordView>>
  readonly resolved: readonly ResolvedSessionView[]
  /** 侧栏显示配置（默认条数 / 自动折叠小时）。 */
  readonly display: DisplayConfig
  /** 会话间消息的限流配置（窗口秒数 / 窗口内条数）。 */
  readonly messaging: MessagingConfig
  /** Git 工作树配置（池目录 / 子仓库递归深度）。 */
  readonly worktree: WorktreeConfig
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

/** 只保留字段完整的检出（Host 已归一化，这里防旧响应/手改快照）。 */
function normalizeCheckoutView(raw: unknown): WorktreeCheckoutView | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const item = raw as Record<string, unknown>
  const path = typeof item['path'] === 'string' ? item['path'] : ''
  const branch = typeof item['branch'] === 'string' ? item['branch'] : ''
  const source = typeof item['source'] === 'string' ? item['source'] : ''
  if (path === '' || branch === '' || source === '') return undefined
  return { path, branch, source }
}

/** 归一化单条 worktree 记录；旧响应把主检出写在顶层字段，一并读入并升级。 */
export function normalizeWorktreeRecord(raw: unknown): WorktreeRecordView | null {
  if (typeof raw !== 'object' || raw === null) return null
  const item = raw as Record<string, unknown>
  const primary = 'primary' in item
    ? normalizeCheckoutView(item['primary']) ?? null
    : normalizeCheckoutView(item) ?? null
  const extras: WorktreeCheckoutView[] = []
  for (const rawExtra of Array.isArray(item['extras']) ? item['extras'] : []) {
    const extra = normalizeCheckoutView(rawExtra)
    if (extra !== undefined) extras.push(extra)
  }
  if (primary === null && extras.length === 0) return null
  return {
    primary,
    createdAt: typeof item['createdAt'] === 'string' ? item['createdAt'] : '',
    extras,
  }
}

/** 只保留字段完整的 worktree 记录；旧响应把主检出写在顶层字段，一并读入。 */
function normalizeWorktrees(raw: unknown): Record<string, WorktreeRecordView> {
  const source = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const worktrees: Record<string, WorktreeRecordView> = {}
  for (const [sessionId, value] of Object.entries(source)) {
    const normalized = normalizeWorktreeRecord(value)
    if (normalized !== null) worktrees[sessionId] = normalized
  }
  return worktrees
}

/** 把 Host 回包归一化成快照；`ok` 不为 true 或缺 `profiles` 视为失败。 */
function toSnapshot(record: Record<string, unknown> | null, status: number): ProfilesSnapshot {
  if (record?.ok !== true || !Array.isArray(record.profiles)) {
    const conflicts = Array.isArray(record?.conflicts)
      ? record.conflicts.filter((item): item is string => typeof item === 'string')
      : []
    throw new ProfilesRequestError(
      typeof record?.error === 'string' && record.error !== '' ? record.error : `请求失败（HTTP ${status}）`,
      conflicts,
    )
  }
  return {
    profiles: record.profiles as WorkspaceProfileView[],
    sessions: (record.sessions ?? {}) as Readonly<Record<string, string>>,
    mainDirs: Object.fromEntries(
      Object.entries((record.mainDirs ?? {}) as Record<string, unknown>)
        .filter(([, dir]) => typeof dir === 'string' && dir !== ''),
    ) as Readonly<Record<string, string>>,
    worktrees: normalizeWorktrees(record.worktrees),
    resolved: (record.resolved ?? []) as ResolvedSessionView[],
    display: normalizeDisplay(record.display),
    messaging: normalizeMessaging(record.messaging),
    worktree: normalizeWorktree(record.worktree),
  }
}

/** 发一次请求并解析 JSON；非 JSON 直接报错。 */
async function requestJson(init: RequestInit): Promise<{ record: Record<string, unknown> | null; status: number }> {
  const response = await fetch(ROUTE, { cache: 'no-store', ...init })
  const text = await response.text()
  try {
    return { record: (text === '' ? null : JSON.parse(text)) as Record<string, unknown> | null, status: response.status }
  } catch {
    throw new Error(`接口返回的不是 JSON（HTTP ${response.status}）`)
  }
}

/** 读当前配置快照。 */
export async function fetchProfiles(): Promise<ProfilesSnapshot> {
  const { record, status } = await requestJson({})
  return toSnapshot(record, status)
}

/**
 * 提交一次写操作并拿回最新快照。
 * @param body - `{ action, ... }`；action 见 Host `host/routes.ts`。
 * @returns 最新快照。
 */
export async function mutateProfiles(body: Record<string, unknown>): Promise<ProfilesSnapshot> {
  const { record, status } = await requestJson({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return toSnapshot(record, status)
}

/**
 * 读一个会话的 worktree 对话框数据（工作组的目录可建性、当前记录、实际池目录）。
 * @param sessionId - 目标会话。
 * @returns 对话框数据。
 */
export async function fetchWorktreeInfo(sessionId: string): Promise<WorktreeInfoView> {
  const { record, status } = await requestJson({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'worktree-info', sessionId }),
  })
  const info = (record as { info?: WorktreeInfoView } | null)?.info
  if (record?.ok !== true || info === undefined) {
    throw new Error(typeof record?.error === 'string' ? record.error : `请求失败（HTTP ${status}）`)
  }
  return {
    sessionId: info.sessionId,
    profileName: info.profileName ?? null,
    // 目录与深度走同一份归一化：Host 已归一过，这里只防旧响应/手改数据，不另抄默认值。
    ...normalizeWorktree({ directory: info.directory, depth: info.depth }),
    worktree: normalizeWorktreeRecord(info.worktree),
    dirs: Array.isArray(info.dirs) ? info.dirs : [],
  }
}

/**
 * 跑一次 worktree 写操作（create / restore），返回最新快照与部分失败明细。
 *
 * 多选建检出时可能一部分仓库成功、一部分失败：Host 仍 200，失败明细在回包顶层，
 * 对话框据此提示「N 个仓库没建成」，不把整个操作当失败。
 * @param body - `{ action: 'worktree', op, sessionId, ... }`。
 * @returns 快照与失败明细。
 */
export async function runWorktreeAction(body: Record<string, unknown>): Promise<{
  readonly snapshot: ProfilesSnapshot
  readonly failures: readonly { readonly source: string; readonly message: string }[]
}> {
  const { record, status } = await requestJson({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const snapshot = toSnapshot(record, status)
  const rawFailures = (record?.['worktreeResult'] as { failures?: unknown } | undefined)?.failures
  const failures = Array.isArray(rawFailures)
    ? rawFailures.filter((item): item is { source: string; message: string } =>
      typeof item === 'object' && item !== null
      && typeof (item as { source?: unknown }).source === 'string'
      && typeof (item as { message?: unknown }).message === 'string')
    : []
  return { snapshot, failures }
}
