/**
 * Derives the workspace browser tree from caller-projected Workspace and
 * Session order. Unassigned Sessions trail under Ungrouped; only the selected
 * blank Session remains visible.
 */
// import type(而非内联 type 绑定):rolldown 对 `import { type X }` 保留语句本身,
// 产物会残留模块表外的裸 require(运行时抛 missed the module table)。
import type {
  SessionListState, SessionSearchResultItem, SessionSummary,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  SessionStatusSnapshot,
} from '@deepseek-ai/dsh-client-ui-session/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TurnAbort } from '../activity.ts'
import { ACTIVITY_PROJECTION_KEY, abortOf, lastEventAt, runningJobCount } from '../activity.ts'
import { assertNever } from './vendor/values.ts'
import { listedWorkingDirectory, workspaceTitleOf } from './vendor/workspace-path.ts'

/** Group key for Sessions outside every Workspace. */
export const UNGROUPED_KEY = ''

/**
 * Resolve the Workspace browser group that owns one Session.
 * @param workspaces - authoritative Workspace membership.
 * @param sessionId - Session whose browser group is required.
 * @returns owning Workspace id, or {@link UNGROUPED_KEY} when no Workspace accounts for it.
 */
export function owningGroupKey(
  workspaces: readonly WorkspaceView[],
  sessionId: SessionId,
): string {
  return (workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
    ?.workspaceId as string | undefined) ?? UNGROUPED_KEY
}

/**
 * 工作组在侧栏里的组键前缀。宿主的 Workspace id 不带这个前缀，两者不可能撞键；
 * 组键同时是展开状态与手动排序的账目键（见 `stores.ts` 的 `groupExpansion`）。
 */
const PROFILE_KEY_PREFIX = 'profile:'

/**
 * 工作组在树里的输入：客户端从配置快照与绑定表拼出来。
 * 会话成员只来自显式绑定——目录相同不算成员（同一主目录可以有多份工作组）。
 */
export interface ProfileGroupInput {
  /** 配置 id。 */
  readonly id: string
  /** 展示名（与目录名脱钩）。 */
  readonly name: string
  /** 主目录：新会话的落地目录，也是行的悬浮信息。 */
  readonly root: string
  /** 绑到这份配置的会话 id，已按当前排序投影。 */
  readonly sessionIds: readonly SessionId[]
}

/**
 * 工作组的组键。
 * @param profileId - 配置 id。
 * @returns 侧栏组键。
 */
export function profileGroupKey(profileId: string): string {
  return `${PROFILE_KEY_PREFIX}${profileId}`
}

/**
 * 会话所属的组键：先看有没有工作组绑定它，没有才按工作区成员关系归组。
 * 绑定的会话会从它工作区那一组里让出来（两处都显示等于一行变两行）。
 * @param workspaces - 宿主工作区。
 * @param profiles - 工作组输入（含各自的绑定成员）。
 * @param sessionId - 要归组的会话。
 * @returns 工作组键、工作区 id 或 {@link UNGROUPED_KEY}。
 */
export function owningGroupKeyWithProfiles(
  workspaces: readonly WorkspaceView[],
  profiles: readonly ProfileGroupInput[],
  sessionId: SessionId,
): string {
  for (const profile of profiles) {
    if (profile.sessionIds.includes(sessionId)) return profileGroupKey(profile.id)
  }
  return owningGroupKey(workspaces, sessionId)
}

/** Pending interaction kinds with dedicated Workspace-row presentation. */
export type SessionPendingInteractionStatus = 'approval' | 'plan-review' | 'question'
type SessionStatuses = SessionStatusSnapshot

/**
 * 主视图对应的浏览器行会话。主视图是子代理或 side 会话时，沿 parentId 取第一个
 * 既非子代理也非 side 的祖先；缺父或成环时停在最后一个仍满足条件的会话。
 * @param list - 会话列表快照；`mainView` 保留计数标出正在查看的会话。
 * @returns 行代表的会话 id，没有主视图保留时 undefined。
 */
export function currentRowSessionId(list: SessionListState): SessionId | undefined {
  let session = Object.values(list.byId).find(row => (row.retainedBy.mainView ?? 0) > 0)
  const seen = new Set<SessionId>()
  while ((session?.origin === 'subagent' || session?.origin === 'side') && session.parentId !== undefined && !seen.has(session.id)) {
    seen.add(session.id)
    const parent: SessionSummary | undefined = list.byId[session.parentId]
    if (parent === undefined) break
    session = parent
  }
  return session?.id
}

/** One top-level session row in a group or the flat list. */
export interface SessionNode {
  id: SessionId
  /** Stored title (a blank Session may carry a pinned one), or empty; the renderer localizes the rest. */
  title: string
  /** The provisional blank session (renderer localizes it while it has no title). */
  blank: boolean
  /** A Session-scoped UI consumer is awaiting this user. */
  pendingInteraction?: SessionPendingInteractionStatus
  running: boolean
  /** Running direct children in the loaded subagent catalog. */
  runningSubagentCount: number
  /**
   * 该会话名下登记未结算的后台任务数(Host 投影折叠 `job/registered` /
   * `job/settled`)。宿主给每次 shell 调用都登记 job、前台调用也在册,所以它只在
   * 会话自身回合停着的时候才被当成后台活动画(那时不会有前台调用在跑)。
   */
  runningJobCount: number
  /** Finished running while not selected and not yet opened (the green "done" reminder dot). */
  completed: boolean
  /**
   * 最近一轮异常中止、且用户还没看过:行首红点、工作区红色计数都读它。打开该会话
   * 即记为已读(见 aborts.ts),重跑一轮时投影自己会清掉失败。
   */
  abort?: TurnAbort
  /** In the registry-global pin set: leads its section, reorderable only among pinned rows. */
  pinned: boolean
  /** In the registry-global archive set: shown grayed in place and not openable. */
  archived: boolean
  updatedAt: number
  /** Session working directory; absent when the Host reports none or an empty path. */
  cwd?: string
}

/** Session order selected by the Workspace browser. */
export type SessionOrderBy = 'manual' | 'updated'

/**
 * Member state a folded group would otherwise hide. The Workspace header is the
 * only surface left once a group folds (it renders no Session rows), so it
 * carries these counts instead of the rows' own dots.
 */
export interface GroupStatusSummary {
  /** Members whose own turn loop is running (their rows show the spinner). */
  running: number
  /** Members whose own loop stopped while their subagents or background jobs still run (their rows show the background glyph). */
  backgroundRunning: number
  /** Members awaiting the user: a harness pending interaction. */
  waiting: number
  /** Members that stopped outside the main view and were never opened. */
  completed: number
  /** Members whose last turn ended abnormally and that the user has not opened since. */
  aborted: number
  /**
   * 未读完成的成员条目：[会话 id, 行时间]，组行一键已读照它记已读。
   * 含同时异常中止的成员（计数上它只进 aborted，一键已读要把两边一起清）。
   */
  completedEntries: readonly (readonly [SessionId, number])[]
  /** 异常中止的成员条目：[会话 id, 回合号]，组行一键已读照它记已读。 */
  abortedEntries: readonly (readonly [SessionId, number])[]
}

/** One workspace group section: header row facts + visible top-level session rows. */
export interface GroupNode {
  /** Group key: the workspace id, a profile group key, or {@link UNGROUPED_KEY}. */
  key: string
  /** Backing Workspace id; absent for the ungrouped bucket and for profile groups. */
  workspaceId: WorkspaceId | undefined
  /** 工作组配置 id；只有工作组行有。 */
  profileId?: string
  cwd: string | undefined
  /** Workspace creation time (epoch ms); absent for the ungrouped bucket and profile groups. */
  createdAt: number | undefined
  label: string
  /** Total visible sessions in the group. */
  sessionCount: number
  expanded: boolean
  /** The group contains the selected session (active folder tint; supplied here so the renderer never scans). */
  containsCurrent: boolean
  /** Visible session rows (empty while the group is folded). */
  sessions: readonly SessionNode[]
  /** Every member's state, computed even while folded (where `sessions` is empty). */
  status: GroupStatusSummary
}

/** One flat search row combining list metadata with an optional content match. */
export interface SearchResultNode {
  id: SessionId
  title: string
  workspace: string
  /** A Session-scoped UI consumer is awaiting this user. */
  pendingInteraction?: SessionPendingInteractionStatus
  running: boolean
  /** Running direct children in the loaded subagent catalog. */
  runningSubagentCount: number
  /** 登记未结算的后台任务数;搜索行与树行同一口径。 */
  runningJobCount: number
  /** Finished running while not selected and not yet opened (the green "done" reminder dot). */
  completed: boolean
  /** 最近一轮异常中止且未读;搜索行与树行同一口径。 */
  abort?: TurnAbort
  /** In the registry-global archive set: shown grayed and not openable. */
  archived: boolean
  snippet?: string
}

/** Bounded merged search projection plus the refine-query hint bit. */
export interface SearchResultSet {
  items: readonly SearchResultNode[]
  hasMore: boolean
}

/** Viewing state consumed by the derivation. */
export interface TreeView {
  expandedGroups: readonly string[]
  /** Browser-local order for Sessions without a backing Workspace account. */
  ungroupedOrder?: readonly string[]
}

interface Group {
  key: string
  workspaceId: WorkspaceId | undefined
  cwd: string | undefined
  createdAt: number | undefined
  label: string
  sessions: SessionSummary[]
}

/**
 * Directory display label: basename of the path (both separators accepted).
 * Ungrouped-bucket fallback for surfaces without a workspace title.
 * @param cwd - directory path, or undefined for the ungrouped bucket.
 * @returns basename, the raw cwd when it has no basename, or an empty ungrouped marker.
 */
export function workspaceLabel(cwd: string | undefined): string {
  if (cwd === undefined || cwd === '') return ''
  const base = workspaceTitleOf(cwd)
  return base !== '' ? base : cwd
}

/**
 * Recency the sidebar shows and sorts by. The Host `updatedAt` is the latest
 * user prompt — the turn start — so a long multi-step turn would read stale;
 * the `workspaceSidebarActivity` projection carries the newest conversation-activity
 * event time instead, and wins whenever it is newer. Rows without the projection
 * value (Host half not loaded, cold Session without a cached checkpoint) keep
 * the Host time.
 * @param summary - one list row.
 * @returns the row's display time in epoch ms.
 */
export function sessionUpdatedAt(
  summary: Pick<SessionSummary, 'updatedAt' | 'projectionValues'>,
): number {
  const lastEvent = lastEventAt(summary.projectionValues?.[ACTIVITY_PROJECTION_KEY])
  return lastEvent !== null && lastEvent > summary.updatedAt ? lastEvent : summary.updatedAt
}

/**
 * 一个会话最近一轮的异常中止事实（未做「已读」过滤）：宿主投影记下的失败
 * `turn/end`，或者一个没有闭合的回合（进程在回合中途退出，崩溃不产生任何事件）。
 * 会话正在跑时一律没有——新回合开始即取代上一轮的结果。
 * @param summary - one list row.
 * @param running - the row's resolved running state.
 * @returns the abnormal ending, or undefined when the last turn ended normally.
 */
export function sessionAbortOf(
  summary: Pick<SessionSummary, 'running' | 'projectionValues'>,
  running: boolean = summary.running,
): TurnAbort | undefined {
  if (running) return undefined
  return abortOf(summary.projectionValues?.[ACTIVITY_PROJECTION_KEY]) ?? undefined
}

/**
 * 只留下用户还没确认的异常：已读回合号不小于本次回合号即算看过（回合号单调递增）。
 * @param abort - the row's abnormal ending.
 * @param seen - acknowledged turns by Session id.
 * @param sessionId - the row's Session id.
 * @returns the unread ending, or undefined when it is absent or acknowledged.
 */
function unreadAbort(
  abort: TurnAbort | undefined,
  seen: ReadonlyMap<string, number> | undefined,
  sessionId: SessionId,
): TurnAbort | undefined {
  if (abort === undefined) return undefined
  const acknowledged = seen?.get(sessionId)
  return acknowledged !== undefined && acknowledged >= abort.turn ? undefined : abort
}

/**
 * 只留下用户还没确认的完成通知：已读行时间不小于本次行时间即算看过。
 * 行时间随新活动推进，所以同一会话下次跑完时通知会重新亮起。
 * @param unread - 宿主口径的未读完成（status.completionUnread）。
 * @param seen - acknowledged row timestamps by Session id.
 * @param sessionId - the row's Session id.
 * @param updatedAt - 本次行时间（sessionUpdatedAt）。
 * @returns 是否仍算未读完成。
 */
function unreadCompleted(
  unread: boolean,
  seen: ReadonlyMap<string, number> | undefined,
  sessionId: SessionId,
  updatedAt: number,
): boolean {
  if (!unread) return false
  const acknowledged = seen?.get(sessionId)
  return acknowledged === undefined || acknowledged < updatedAt
}

/**
 * Project known account members by current Session recency.
 * @param sessionIds - authoritative account membership.
 * @param summaries - current Session summaries; members without a summary are omitted until it arrives.
 * @param rankOf - recency lookup; a frozen snapshot pins row order while the pointer rests on the browser.
 * @returns known members newest first, with Session identity as the deterministic tie-break.
 */
export function orderByRecency(
  sessionIds: readonly SessionId[],
  summaries: SessionListState['byId'],
  rankOf: (summary: SessionSummary) => number = sessionUpdatedAt,
): SessionId[] {
  return sessionIds.flatMap((id) => {
    const summary = summaries[id]
    if (summary === undefined) return []
    return [{ id, rank: rankOf(summary) }]
  })
    .sort((a, b) => {
      if (a.rank !== b.rank) return b.rank - a.rank
      return a.id < b.id ? -1 : 1
    })
    .map(member => member.id)
}

/**
 * 「最近更新」里组与组之间比较用的名次:组内**它自己的行**里最近的活动时间。
 *
 * 组的成员表是宿主/配置给出的完整清单,不等于侧栏画出来的行:被工作组认领的会话让给了
 * 工作组那一行,被归档过滤隐藏的会话根本不成行。它们的活动不能算这个组的名次——否则会话
 * 挪进工作组(或藏进归档)之后,原工作区仍会按它的时间抢到前面。
 * @param memberIds - 组的完整成员(可含不算本组行的成员)。
 * @param summaries - current Session summaries; members without a summary are omitted.
 * @param counts - 成员是否算这个组自己的行;口径由调用方按组类型给。
 * @param rankOf - recency lookup; a frozen snapshot pins row order while the pointer rests on the browser.
 * @returns counted members' newest recency; 一个都没有时是 `-Infinity`(该组垫底)。
 */
export function newestGroupRecency(
  memberIds: readonly SessionId[],
  summaries: SessionListState['byId'],
  counts: (id: SessionId) => boolean,
  rankOf: (summary: SessionSummary) => number = sessionUpdatedAt,
): number {
  let newest = Number.NEGATIVE_INFINITY
  for (const id of memberIds) {
    if (!counts(id)) continue
    const summary = summaries[id]
    if (summary === undefined) continue
    const at = rankOf(summary)
    if (at > newest) newest = at
  }
  return newest
}

/** 参与组间名次比较的一组行:一个工作组,或宿主的一个工作区。 */
export interface GroupRankInput {
  /** 组的渲染键:宿主工作区 id 或 {@link profileGroupKey} 给出的工作组键。 */
  readonly key: string
  /** 组的完整成员表;不等于侧栏画出来的行。 */
  readonly memberIds: readonly SessionId[]
  /** 成员是否算这个组自己的行;口径由调用方按组的类型给。 */
  readonly counts: (id: SessionId) => boolean
}

/**
 * 「最近更新」下工作组与工作区共用的那一份顺序。
 *
 * 工作组行不参与拖拽排序,只按同类之间排的话它只能整段插在工作区行之前——一个只绑着
 * 旧会话的组就一直占着列表最上面,和下面刚刚有活动的工作区对不上。这里让两类组进同一
 * 份名次:各按自己画出来的行的最新活动比,没有可算行的组(空组、只剩被归档会话的工作区)
 * 一起垫底。
 * @param groups - 参与合排的组;顺序即名次相同时的先后。
 * @param summaries - current Session summaries; members without a summary are omitted.
 * @param rankOf - recency lookup; a frozen snapshot pins the order while the pointer rests.
 * @returns 组的渲染键,最近活动降序;名次相同(含都垫底)时保持传入顺序。
 */
export function orderGroupsByRecency(
  groups: readonly GroupRankInput[],
  summaries: SessionListState['byId'],
  rankOf: (summary: SessionSummary) => number = sessionUpdatedAt,
): string[] {
  return groups
    .map((group, index) => ({
      key: group.key,
      index,
      at: newestGroupRecency(group.memberIds, summaries, group.counts, rankOf),
    }))
    .sort((left, right) => (right.at - left.at) || (left.index - right.index))
    .map(entry => entry.key)
}

/**
 * Snapshot every known Session's current recency rank. The browser freezes the
 * snapshot while the pointer rests on it: live activity keeps updating row
 * times and statuses, but cannot glide a row out from under a click.
 * @param list - sessions list snapshot.
 * @returns Session id → recency at snapshot time.
 */
export function snapshotRecencyRanks(list: SessionListState): ReadonlyMap<string, number> {
  const ranks = new Map<string, number>()
  for (const id of list.ids) {
    const summary = list.byId[id]
    if (summary !== undefined) ranks.set(id, sessionUpdatedAt(summary))
  }
  return ranks
}

/**
 * Resolve a recency lookup over a frozen snapshot. Snapshot members keep their
 * snapshot rank; a Session created after the snapshot (absent from the map)
 * falls back to its live recency, so it still lands where the live view would
 * place it.
 * @param frozen - snapshot from {@link snapshotRecencyRanks}, or null for live recency.
 * @returns the rank lookup `orderByRecency` and Workspace ranking accept.
 */
export function frozenRankLookup(
  frozen: ReadonlyMap<string, number> | null,
): (summary: SessionSummary) => number {
  if (frozen === null) return sessionUpdatedAt
  return summary => frozen.get(summary.id) ?? sessionUpdatedAt(summary)
}

/**
 * Reconcile a browser-local manual order with current account membership.
 * Saved entries retain their relative order; new ordinary members follow them by recency.
 * @param memberIds - authoritative account membership.
 * @param savedOrder - previously saved browser-local order.
 * @param summaries - current Session metadata; unknown new members wait for their summaries.
 * @param rowState - global pin and archive membership; only account members can supplement the order.
 * @returns saved relative positions plus missing members ordered by pin, recency, and archive status.
 */
export function reconcileManualOrder(
  memberIds: readonly SessionId[],
  savedOrder: readonly string[] | undefined,
  summaries: SessionListState['byId'],
  rowState?: Pick<SessionRowState, 'pinnedSessionIds' | 'archivedSessionIds'>,
): SessionId[] {
  const members = new Map(memberIds.map(id => [id as string, id]))
  const included = new Set<string>()
  const ordered: SessionId[] = []
  for (const key of savedOrder ?? []) {
    const id = members.get(key)
    if (id === undefined || included.has(key)) continue
    ordered.push(id)
    included.add(key)
  }
  const archived = new Set(rowState?.archivedSessionIds)
  const pins: SessionId[] = []
  for (const sessionId of rowState?.pinnedSessionIds ?? []) {
    const id = members.get(sessionId)
    if (id === undefined || included.has(id) || archived.has(id) || summaries[id] === undefined) continue
    pins.push(id)
    included.add(id)
  }
  const ordinary: SessionId[] = []
  const archives: SessionId[] = []
  for (const id of orderByRecency([...members.values()].filter(id => !included.has(id)), summaries)) {
    if (archived.has(id)) archives.push(id)
    else ordinary.push(id)
  }
  return [...pins, ...ordered, ...ordinary, ...archives]
}

/**
 * Keep the selected provisional New Session ahead of either base order.
 * @param order - recency or reconciled manual order.
 * @param currentBlank - selected blank Session in this account, when present.
 * @returns a copy with the selected blank first and no duplicate slot.
 */
export function pinCurrentBlank(
  order: readonly SessionId[],
  currentBlank: SessionId | undefined,
): SessionId[] {
  if (currentBlank === undefined) return [...order]
  return [currentBlank, ...order.filter(id => id !== currentBlank)]
}

/**
 * Archived-row visibility choice: the default hides archived rows, `show`
 * mixes them into their kept slots, and `only` restricts the view (and
 * search) to archived rows.
 */
export type ArchivedFilter = 'default' | 'show' | 'only'

/**
 * Ordinary sessions are visible; among blank sessions, only the current one
 * is visible. Subagent children use their parent header catalog; archived
 * sessions follow the archived filter, while their accounting slots remain
 * either way so unarchiving restores position.
 */
function sessionVisible(
  session: SessionSummary,
  current: SessionId | undefined,
  archived: ReadonlySet<SessionId>,
  archivedFilter: ArchivedFilter,
): boolean {
  if (session.origin === 'subagent' || session.origin === 'side') return false
  if (session.blank && session.id !== current) return false
  switch (archivedFilter) {
    case 'default':
      return !archived.has(session.id)
    case 'show':
      return true
    case 'only':
      return archived.has(session.id)
    /* v8 ignore next 2 -- closed-union backstop; only reached if the filter is forged */
    default:
      return assertNever(archivedFilter)
  }
}

/** Registry-global row state consumed by every tree derivation. */
export interface SessionRowState {
  /** Registry-global pin ids; pinned rows lead their section in the local order. */
  pinnedSessionIds: readonly SessionId[]
  /** Archive set; members keep their slots and show grayed while visible. */
  archivedSessionIds: readonly SessionId[]
  /** Archived-row visibility choice applied to lists and search alike. */
  archivedFilter: ArchivedFilter
  /**
   * 已读的异常中止：会话 id → 已读回合号（浏览器本地记录，见 aborts.ts）。
   * 缺省视为没有任何已读记录，所有异常都算未读。
   */
  seenAborts?: ReadonlyMap<string, number>
  /**
   * 已读的已完成通知：会话 id → 已读时的行时间（浏览器本地记录，见 completions.ts）。
   * 已读行时间不小于本次行时间即算看过；缺省视为没有任何已读记录，全部未读。
   */
  seenCompletions?: ReadonlyMap<string, number>
}

/**
 * Keep the visible New Session placeholder first, then partition pinned and
 * ordinary rows without changing either partition's caller order.
 */
function sectionMembers(
  members: readonly SessionSummary[],
  pinned: ReadonlySet<SessionId>,
  archived: ReadonlySet<SessionId>,
): SessionSummary[] {
  const placeholders: SessionSummary[] = []
  const leading: SessionSummary[] = []
  const rest: SessionSummary[] = []
  for (const member of members) {
    if (member.blank) placeholders.push(member)
    else if (!archived.has(member.id) && pinned.has(member.id)) leading.push(member)
    else rest.push(member)
  }
  return [...placeholders, ...leading, ...rest]
}

/**
 * Row title: the stored title, trimmed, or empty for the renderer to localize.
 * A blank Session may already carry a pinned title (a command Session names
 * itself before its first turn), so blankness does not hide it; blank rows
 * still stay out of search (see {@link deriveSearchResults}).
 */
function sessionTitle(session: SessionSummary): string {
  return session.title?.trim() ?? ''
}

/** Build one group without projecting session lineage into presentation. */
function buildGroup(
  key: string,
  workspaceId: WorkspaceId | undefined,
  cwd: string | undefined,
  createdAt: number | undefined,
  label: string,
  members: readonly SessionSummary[],
): Group {
  return { key, workspaceId, cwd, createdAt, label, sessions: [...members] }
}

/** Apply a stored Ungrouped order and append newly loose Sessions by recency. */
function orderedUngrouped(
  members: readonly SessionSummary[],
  stored: readonly string[] | undefined,
  summaries: SessionListState['byId'],
): SessionSummary[] {
  const byId = new Map(members.map(session => [session.id as string, session]))
  const ids = stored === undefined
    ? orderByRecency(members.map(session => session.id), summaries)
    : reconcileManualOrder(members.map(session => session.id), stored, summaries)
  return ids.flatMap((id) => {
    const session = byId.get(id)
    /* v8 ignore next -- ids are projected exclusively from the members used to build byId. */
    return session === undefined ? [] : [session]
  })
}

/**
 * Group Sessions by Workspace: one group per caller-ordered entity, with
 * members resolved from caller-ordered sessionIds. Sessions outside every
 * Workspace trail in the browser-local Ungrouped order, which falls back to
 * recency before that order is initialized.
 * `claimed` 是被工作组绑定的会话：它们让给工作组那一行，但仍算「已归属」，
 * 不然会同时掉进未分组。未分组也要直接排除它们：`accounted` 只收「这次真的交给
 * 本函数的那些工作区」的成员，名称筛选会把归属工作区整行收掉，只认 `accounted`
 * 的话被认领的会话就会在工作组行之外再冒出一行。
 */
function groupByWorkspace(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  archived: ReadonlySet<SessionId>,
  archivedFilter: ArchivedFilter,
  ungroupedOrder: readonly string[] | undefined,
  claimed: ReadonlyMap<SessionId, string>,
): Group[] {
  const current = currentRowSessionId(list)
  const groups: Group[] = []
  const accounted = new Set<SessionId>()
  for (const workspace of workspaces) {
    const members: SessionSummary[] = []
    for (const id of workspace.sessionIds) {
      const summary = list.byId[id]
      if (summary === undefined) continue // account may lead the list pull; the row appears when the summary lands
      accounted.add(id)
      if (claimed.has(id)) continue
      if (!sessionVisible(summary, current, archived, archivedFilter)) continue
      members.push(summary)
    }
    // The archived-only view lists archives, not the Workspace inventory, so
    // a Workspace without archived Sessions contributes no group.
    if (archivedFilter === 'only' && members.length === 0) continue
    groups.push(buildGroup(
      workspace.workspaceId, workspace.workspaceId, workspace.path,
      Date.parse(workspace.createdAt), workspace.title, members,
    ))
  }
  const stray = list.ids
    .map(id => list.byId[id])
    .filter((s): s is SessionSummary =>
      s !== undefined && !accounted.has(s.id) && !claimed.has(s.id)
      && sessionVisible(s, current, archived, archivedFilter))
  if (stray.length > 0) {
    groups.push(buildGroup(
      UNGROUPED_KEY,
      undefined,
      undefined,
      undefined,
      '',
      orderedUngrouped(stray, ungroupedOrder, list.byId),
    ))
  }
  return groups
}

/** Keep navigation presentation independent from domain-owned interaction objects. */
function visiblePendingKind(kind: string | undefined): SessionPendingInteractionStatus | undefined {
  switch (kind) {
    case 'approval':
    case 'plan-review':
    case 'question':
      return kind
    default:
      return undefined
  }
}

function runningChildCount(list: SessionListState, parentId: SessionId, statuses: SessionStatuses): number {
  return list.projectionsBySession[parentId]?.values.subagentCatalog?.reduce(
    (count, child) => count + ((statuses.get(child.id)?.running ?? list.byId[child.id]?.running) === true ? 1 : 0),
    0,
  ) ?? 0
}

function sessionNode(
  s: SessionSummary,
  list: SessionListState,
  statuses: SessionStatuses,
  pinned: ReadonlySet<SessionId>,
  archived: ReadonlySet<SessionId>,
  seenAborts: ReadonlyMap<string, number> | undefined,
  seenCompletions: ReadonlyMap<string, number> | undefined,
): SessionNode {
  const status = statuses.get(s.id)
  const pendingInteraction = visiblePendingKind(status?.pendingInteraction?.kind)
  const running = status?.running ?? s.running
  const abort = unreadAbort(sessionAbortOf(s, running), seenAborts, s.id)
  const updatedAt = sessionUpdatedAt(s)
  const completed = unreadCompleted(status?.completionUnread === true, seenCompletions, s.id, updatedAt)
  const runningJobs = runningJobCount(s.projectionValues?.[ACTIVITY_PROJECTION_KEY])
  // 行上显示会话实际工作的目录（进入工作树后跟着变）；分组仍按工作区归属。
  const root = listedWorkingDirectory(list, s.id)
  return {
    id: s.id,
    title: sessionTitle(s),
    blank: s.blank,
    running,
    runningSubagentCount: runningChildCount(list, s.id, statuses),
    runningJobCount: runningJobs,
    completed,
    pinned: !archived.has(s.id) && pinned.has(s.id),
    archived: archived.has(s.id),
    updatedAt,
    ...(root === undefined || root === '' ? {} : { cwd: root }),
    ...(pendingInteraction === undefined ? {} : { pendingInteraction }),
    ...(abort === undefined ? {} : { abort }),
  }
}

/**
 * Summarize member state for the Workspace header. Archived members stay out:
 * they cannot be opened, so a badge on them would be a dead end.
 * @param members - every Session of the group, whether or not its row is rendered.
 * @returns live-work, awaiting-user, unread-completion, and abnormal-ending member counts.
 */
export function groupStatusSummary(
  members: readonly SessionNode[],
): GroupStatusSummary {
  const summary = { running: 0, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 0 }
  const completedEntries: (readonly [SessionId, number])[] = []
  const abortedEntries: (readonly [SessionId, number])[] = []
  for (const member of members) {
    if (member.archived) continue
    // 主会话状态优先:自身回合在跑计入 running;自身已停时,子代理或后台任务
    // 还有未结算的登记,都计入后台(同一枚方框终端图标)。
    if (member.running) summary.running += 1
    else if (member.runningSubagentCount > 0 || member.runningJobCount > 0) summary.backgroundRunning += 1
    if (member.pendingInteraction !== undefined) summary.waiting += 1
    // 异常中止在行上顶替「完成未读」,汇总同口径:同一成员不会同时进两个计数。
    // 条目是给组行一键已读的:两类各记各的,同一成员两边都进、两个计数只进一边,
    // 否则同时有失败与未读完成的成员只清掉红边、绿边还亮着。
    if (member.abort !== undefined) {
      summary.aborted += 1
      abortedEntries.push([member.id, member.abort.turn])
    } else if (member.completed) summary.completed += 1
    if (member.completed) completedEntries.push([member.id, member.updatedAt])
  }
  return { ...summary, completedEntries, abortedEntries }
}

/**
 * Derive the workspace browser groups with every session as a top-level row.
 *
 * 工作组行与工作区行的先后由 `groupOrder` 给（调用方按两类组各自的最近活动合排）；
 * 不给时沿用「工作组全在前、工作区按传入顺序、未分组垫底」。工作组不依赖目录匹配，
 * 所以同一个主目录下的多份工作组各自一行、空着也照常显示。被绑定的会话从它
 * 工作区那一组里让出来，同一行不会出现两次。
 *
 * Every group shows, except that the archived-only filter drops groups
 * without visible members; sessions populate under expanded groups with
 * pinned rows leading in the selected local order. Blank sessions are
 * excluded except for the selected provisional New Session row; archived
 * sessions keep their slots and appear per the archived filter. Content
 * search lives outside this derivation (see {@link deriveSearchResults}).
 * @param list - sessions list snapshot (`mainView` retention feeds containsCurrent).
 * @param workspaces - real Workspaces in Host group order with caller-projected Session order.
 * @param rowState - registry-global pin and archive sets plus the archived filter.
 * @param statuses - unified UI status by Session.
 * @param view - local expansion arrays.
 * @param profiles - 工作组行（含各自的绑定成员），工作组之间的先后。
 * @param groupOrder - 合排后的组键顺序（见 {@link orderGroupsByRecency}）；缺省时工作组在前。
 * @returns group sections in render order.
 */
export function deriveGroups(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  rowState: SessionRowState,
  statuses: SessionStatuses,
  view: TreeView,
  profiles: readonly ProfileGroupInput[] = [],
  groupOrder?: readonly string[],
): GroupNode[] {
  const archived = new Set(rowState.archivedSessionIds)
  const pinned = new Set(rowState.pinnedSessionIds)
  const expandedGroups = new Set(view.expandedGroups)
  const current = currentRowSessionId(list)
  // 会话 → 工作组（第一份声明胜出：同一会话不该被两份配置同时认领）。
  const claimed = new Map<SessionId, string>()
  for (const profile of profiles) {
    for (const id of profile.sessionIds) {
      if (!claimed.has(id)) claimed.set(id, profile.id)
    }
  }
  const currentGroup = current === undefined
    ? undefined
    : (claimed.has(current) ? profileGroupKey(claimed.get(current) as string) : owningGroupKey(workspaces, current))
  const groups: GroupNode[] = []
  for (const profile of profiles) {
    const members: SessionSummary[] = []
    for (const id of profile.sessionIds) {
      const summary = list.byId[id]
      if (summary === undefined) continue
      if (!sessionVisible(summary, current, archived, rowState.archivedFilter)) continue
      members.push(summary)
    }
    // 与工作区行同一口径：只看归档时，没有归档成员的工作组不占位。
    if (rowState.archivedFilter === 'only' && members.length === 0) continue
    const key = profileGroupKey(profile.id)
    const expanded = expandedGroups.has(key)
    const nodes = sectionMembers(members, pinned, archived)
      .map(session => sessionNode(session, list, statuses, pinned, archived, rowState.seenAborts, rowState.seenCompletions))
    groups.push({
      key,
      workspaceId: undefined,
      profileId: profile.id,
      cwd: profile.root,
      createdAt: undefined,
      label: profile.name,
      sessionCount: members.length,
      expanded,
      containsCurrent: key === currentGroup,
      sessions: expanded ? nodes : [],
      status: groupStatusSummary(nodes),
    })
  }
  for (const g of groupByWorkspace(list, workspaces, archived, rowState.archivedFilter, view.ungroupedOrder, claimed)) {
    const expanded = expandedGroups.has(g.key)
    // Every member is projected, not only the rendered rows: a folded group
    // still has to report what its rows would show.
    const members = sectionMembers(g.sessions, pinned, archived)
      .map(session => sessionNode(session, list, statuses, pinned, archived, rowState.seenAborts, rowState.seenCompletions))
    groups.push({
      key: g.key,
      workspaceId: g.workspaceId,
      cwd: g.cwd,
      createdAt: g.createdAt,
      label: g.label,
      sessionCount: g.sessions.length,
      expanded,
      containsCurrent: g.key === currentGroup,
      sessions: expanded ? members : [],
      status: groupStatusSummary(members),
    })
  }
  if (groupOrder === undefined) return groups
  // 合排只决定组的先后：组内成员与折叠状态上面已按组算好；没列进 order 的组（未分组）
  // 保持相对顺序垫在最后。
  const rank = new Map(groupOrder.map((key, index) => [key, index]))
  return groups.sort((left, right) =>
    (rank.get(left.key) ?? groupOrder.length) - (rank.get(right.key) ?? groupOrder.length))
}

/**
 * 空项目过滤：只留下画得出至少一行会话的项目组（工作区或工作组）。
 *
 * 「没任务」按调用方的行可见性判据算——归档过滤藏起来的会话、子代理会话、非当前空白
 * 会话，以及被工作组认领的会话（行已经画在工作组那一行下面）都算这个项目里画不出行。
 * 所以装上过滤后整个项目消失，与它本来就只是个空标题是同一件事，不必再区分「真的没有
 * 会话」与「有会话但一行都画不出」。
 *
 * 名称筛选期间不要调用它：筛选是即时查询，空项目仍要按自己的名字被搜到（调用方只在
 * 筛选框为空时应用）。
 * @param groups - 已按当前顺序排好的项目组，只读 `sessionIds`，其余字段原样保留。
 * @param draws - 该会话在这个项目里是否画得出行。
 * @returns 有可见行的项目组，保持调用方给的先后；全部为空时是空数组（调用方落到空态）。
 */
export function dropEmptyProjectGroups<G extends { readonly sessionIds: readonly SessionId[] }>(
  groups: readonly G[],
  draws: (id: SessionId) => boolean,
): readonly G[] {
  return groups.filter(group => group.sessionIds.some(id => draws(id)))
}

/**
 * Select complete flat-list membership, independently of archive visibility.
 * @param list - sessions list snapshot.
 * @returns known ordinary Session ids, including archives and only the current blank.
 */
export function sessionMemberIds(list: SessionListState): SessionId[] {
  return visibleSessionIds(list, [], 'show')
}

/**
 * Select visible flat-list members without deriving row presentation or ordering.
 * @param list - sessions list snapshot.
 * @param archivedSessionIds - registry-global archive set.
 * @param archivedFilter - archived-row visibility choice.
 * @returns known visible Session ids in list order, including ordinary forks and only the current blank.
 */
export function visibleSessionIds(
  list: SessionListState,
  archivedSessionIds: readonly SessionId[],
  archivedFilter: ArchivedFilter,
): SessionId[] {
  const archived = new Set(archivedSessionIds)
  const current = currentRowSessionId(list)
  return list.ids.filter((id) => {
    const s = list.byId[id]
    return s !== undefined && sessionVisible(s, current, archived, archivedFilter)
  })
}

/**
 * Derive flat rows from the browser's complete ordered Session ids, with
 * pinned rows fronted ahead of the supplied order.
 * @param list - sessions list snapshot used to select the ids.
 * @param sessionIds - complete account members in the selected order, including hidden archives.
 * @param rowState - registry-global pin and archive sets plus the archived filter.
 * @param statuses - unified UI status by Session.
 * @returns flat rows in sectioned order with current status indicators.
 */
export function deriveFlat(
  list: SessionListState,
  sessionIds: readonly SessionId[],
  rowState: SessionRowState,
  statuses: SessionStatuses,
): SessionNode[] {
  const archived = new Set(rowState.archivedSessionIds)
  const pinned = new Set(rowState.pinnedSessionIds)
  const current = currentRowSessionId(list)
  const members = sessionIds.flatMap((id) => {
    const session = list.byId[id]
    return session !== undefined && sessionVisible(session, current, archived, rowState.archivedFilter)
      ? [session]
      : []
  })
  return sectionMembers(members, pinned, archived)
    .map(session => sessionNode(session, list, statuses, pinned, archived, rowState.seenAborts, rowState.seenCompletions))
}

/**
 * Merge immediate title/Workspace/Session id substring matches with ranked Host content
 * matches. Local rows lead newest-first, content-only rows retain backend
 * order, and duplicate sessions receive the backend snippet in place.
 * @param list - session metadata authority.
 * @param workspaces - Workspace membership and display labels.
 * @param query - caller text; surrounding whitespace is ignored.
 * @param archivedSessionIds - registry-global archive set (members match per the archived filter).
 * @param archivedFilter - archived-row visibility choice; search follows it.
 * @param statuses - unified UI status by Session.
 * @param content - ranked Host content-search page.
 * @param limit - protocol-owned maximum merged row count.
 * @param seenAborts - 已读的异常中止（浏览器本地记录）；缺省视为全部未读。
 * @param seenCompletions - 已读的已完成通知（浏览器本地记录）；缺省视为全部未读。
 * @param profileNames - 被工作组绑定的会话 → 工作组名：行上显示的归属就是它，搜索也认它。
 * @returns bounded deduplicated flat rows and a refine-query hint bit.
 */
export function deriveSearchResults(
  list: SessionListState,
  workspaces: readonly WorkspaceView[],
  query: string,
  archivedSessionIds: readonly SessionId[],
  archivedFilter: ArchivedFilter,
  statuses: SessionStatuses,
  content: { items: readonly SessionSearchResultItem[]; hasMore: boolean },
  limit: number,
  seenAborts?: ReadonlyMap<string, number>,
  profileNames?: ReadonlyMap<SessionId, string>,
  seenCompletions?: ReadonlyMap<string, number>,
): SearchResultSet {
  const q = query.trim().toLowerCase()
  if (q === '') return { items: [], hasMore: false }
  const archived = new Set(archivedSessionIds)
  const current = currentRowSessionId(list)

  const workspaceBySession = new Map<SessionId, string>()
  for (const workspace of workspaces) {
    for (const sessionId of workspace.sessionIds) {
      if (!workspaceBySession.has(sessionId)) workspaceBySession.set(sessionId, workspace.title)
    }
  }
  const labelOf = (summary: SessionSummary): string =>
    profileNames?.get(summary.id) ?? workspaceBySession.get(summary.id) ?? workspaceLabel(summary.cwd)
  const contentBySession = new Map<SessionId, SessionSearchResultItem>()
  for (const item of content.items) {
    if (!contentBySession.has(item.sessionId)) contentBySession.set(item.sessionId, item)
  }

  const local: SessionSummary[] = []
  for (const id of list.ids) {
    const summary = list.byId[id]
    // Blank placeholders stay out of search: they are the selected provisional
    // session, not history.
    if (summary === undefined || summary.blank || !sessionVisible(summary, current, archived, archivedFilter)) continue
    if (
      sessionTitle(summary).toLowerCase().includes(q)
      || labelOf(summary).toLowerCase().includes(q)
      || summary.id.toLowerCase().includes(q)
    ) {
      local.push(summary)
    }
  }
  const localById = new Map(local.map(summary => [summary.id, summary]))
  const orderedLocal = orderByRecency(local.map(summary => summary.id), list.byId)
    .map(id => localById.get(id) as SessionSummary)

  const ordered: SessionSummary[] = []
  const included = new Set<SessionId>()
  const include = (summary: SessionSummary): void => {
    if (included.has(summary.id)) return
    included.add(summary.id)
    ordered.push(summary)
  }
  for (const summary of orderedLocal) include(summary)
  for (const item of content.items) {
    const summary = list.byId[item.sessionId]
    if (summary !== undefined && !summary.blank && sessionVisible(summary, current, archived, archivedFilter)) include(summary)
  }

  return {
    items: ordered.slice(0, limit).map((summary) => {
      const match = contentBySession.get(summary.id)
      const status = statuses.get(summary.id)
      const pendingInteraction = visiblePendingKind(status?.pendingInteraction?.kind)
      const running = status?.running ?? summary.running
      const abort = unreadAbort(sessionAbortOf(summary, running), seenAborts, summary.id)
      return {
        id: summary.id,
        title: sessionTitle(summary),
        workspace: labelOf(summary),
        running,
        runningSubagentCount: runningChildCount(list, summary.id, statuses),
        runningJobCount: runningJobCount(summary.projectionValues?.[ACTIVITY_PROJECTION_KEY]),
        ...(pendingInteraction === undefined
          ? {}
          : { pendingInteraction }),
        completed: unreadCompleted(status?.completionUnread === true, seenCompletions, summary.id, sessionUpdatedAt(summary)),
        ...(abort === undefined ? {} : { abort }),
        archived: archived.has(summary.id),
        ...match === undefined ? {} : { snippet: match.snippet },
      }
    }),
    hasMore: content.hasMore || ordered.length > limit,
  }
}

/** Normalize separators for comparison without interpreting POSIX backslashes as separators. */
function folderPath(path: string): string {
  const windows = /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\')
  return (windows ? path.replaceAll('\\', '/') : path).replace(/\/+$/, '')
}

/**
 * Find the nearest registered ancestor, excluding the Workspace directory itself.
 * Paths use Host spelling; matching is case-sensitive, like Workspace identity.
 * @param path - Workspace directory.
 * @param parents - registered Workspace directory paths.
 * @returns the owning parent path, or undefined when no parent contains the Workspace.
 */
export function owningParentFolder(path: string, parents: readonly string[]): string | undefined {
  const child = folderPath(path)
  let owner: string | undefined
  let length = -1
  for (const parent of parents) {
    const root = folderPath(parent)
    if (root.length > length && child !== root && child.startsWith(`${root}/`)) {
      owner = parent
      length = root.length
    }
  }
  return owner
}
