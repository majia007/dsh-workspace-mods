/**
 * The workspace/session browsing region filling the sidebar shell's
 * `sidebar.workspaces` hole: section header (title + collapse-all + view
 * options + add workspace), the rail-opened session search, the grouped
 * tree or flat list, and the workspace dialogs. Wide state renders the full
 * browser; rail state renders the two region icons (search / add workspace) as
 * 36px controls on the shell's shared rail entry path, each requesting
 * expansion through the owner share. Adding
 * is the header button's one action, so it raises the directory flow with no
 * menu in between; the flow and its error dialog live in WorkspacePicker
 * (same package — direct composition, no slot between them). A Session row's
 * "..." menu and hover buttons are the `sidebar.workspaces.session.menu.item`
 * and `sidebar.workspaces.session.row.action` lists rendered through this
 * entry's `renderSlot`; the actions in them, this package's own included,
 * are slot entries with their own behavior, so this component threads no
 * action callbacks and hosts no action surface.
 */
import { type CSSProperties, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import clsx from '../vendor/cx.ts'
import { WorkspaceDialogs } from './WorkspaceDialogs.tsx'
import {
  AnimatedRows, HoverCardGroup, IconArchiveCheckOutlineRegular, IconArchiveOffOutlineRegular, IconArchiveOutlineRegular,
  IconChevronsUpDownOutlineRegular, IconClockOutlineRegular, IconCloseFillRegular, IconEyeOffOutlineRegular,
  IconFlatListOutlineRegular, IconFolderCloseRegular, IconProjectAddOutlineRegular,
  IconQueueOutlineRegular, IconSearchOutlineRegular, IconSettingsOutlineRegular, IconSlidersTwoOutlineRegular,
  IconWorkspaceTreeOutlineRegular, Menu, Tooltip, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  SessionListState, SessionSearchResultItem,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '../vendor/default-workspace.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import type { ArchivedFilter, GroupNode, GroupStatusSummary, SessionNode, SessionOrderBy, SessionRowState } from '../tree.ts'
import {
  currentRowSessionId,
  deriveFlat, deriveGroups, deriveSearchResults, dropEmptyProjectGroups, frozenRankLookup, newestGroupRecency, orderByRecency,
  orderGroupsByRecency, owningGroupKeyWithProfiles, owningParentFolder, pinCurrentBlank, profileGroupKey,
  reconcileManualOrder, sessionAbortOf, sessionMemberIds, sessionUpdatedAt, snapshotRecencyRanks,
  UNGROUPED_KEY,
  type ProfileGroupInput,
} from '../tree.ts'
import { ProjectRowItem, SearchResultItem, SessionNodeItem, StackedFoldersIcon } from './Rows.tsx'
import { FLAT_SESSION_ORDER_KEY, type SessionGroupBy } from '../stores.ts'
import { WorkspacePickFlow, type WorkspacePickFlowHandle } from '../WorkspacePicker.tsx'
import { InstallationDirectoryDialog } from '../InstallationDirectoryDialog.tsx'
import {
  answerInstallationDirectoryConfirm, createWorkspaceAcceptingInstallation, pendingInstallationDirectoryConfirm,
  subscribeInstallationDirectoryConfirm,
} from '../installation-directory.ts'
import { ProfilesDialog } from '../profiles/ProfilesDialog.tsx'
import { WorktreeDialog } from '../profiles/WorktreeDialog.tsx'
import { ensureProfilesLoaded, openProfiles, bindProfileSession, refreshProfilesQuietly, useProfilesUi } from '../profiles/ui.ts'
import { ArchiveDialog } from '../archive/ArchiveDialog.tsx'
import { unionSessionIds, type ArchiveCandidate } from '../archive/select.ts'
import { openArchive, type ArchiveTarget } from '../archive/ui.ts'
import { claimProfileSession, releaseProfileSession, useProfileClaims } from '../profiles/claims.ts'
import { BINDING_SETTLE_MS, takeUnsettledSessions } from '../profiles/settle.ts'
import { profileContainsPath, samePath } from '../profiles/paths.ts'
import type { WorkspaceProfileView } from '../profiles/api.ts'
import { collectDraftSessionIds, DRAFT_POLL_MS, sameIdSet } from '../drafts.ts'
import type { SeenAbortsRecord } from '../aborts.ts'
import { ackAbort, ackAborts, readSeenAborts, writeSeenAborts } from '../aborts.ts'
import type { SeenCompletions } from '../completions.ts'
import { ackCompletions, readSeenCompletions, writeSeenCompletions } from '../completions.ts'
import { readHideEmptyProjects, writeHideEmptyProjects } from '../hide-empty.ts'
import css from './WorkspaceBrowser.module.css'
import { DEFAULT_DISPLAY, visibleSessionRows, type DisplayConfig } from '../../display.ts'

/**
 * Column slide length (--ds-transition-duration-slow): rail-search focus waits it out —
 * focus() forces a synchronous layout and would jank the slide.
 */
const EXPAND_SLIDE_MS = 300
/** Pause between the latest keystroke and a Host content-search request. */
const SEARCH_DEBOUNCE_MS = 250
/** `session.search` wire bound, measured in JavaScript UTF-16 code units. */
const SEARCH_QUERY_MAX_CODE_UNITS = 500
/** Highest watermark that attention-bearing Sessions raise automatically; Show more and search reveals may exceed it. */
const SESSION_WATERMARK_AUTO_MAX = 50
/** 配置快照到达前的空工作组表；稳定引用，避免渲染期新建数组把 memo 全部打穿。 */
const EMPTY_PROFILES: readonly WorkspaceProfileView[] = []
/** 工作组新建会话迟迟不回来时，停止按「当前空白会话」推断认领的上限。 */
const PROFILE_START_TIMEOUT_MS = 15_000

/** 正在创建、会话 id 还没回来的那一次工作组新建。 */
interface StartingProfile {
  readonly profileId: string
  readonly root: string
}

/**
 * 「折叠全部」图标：lucide `list-chevrons-down-up` 的路径原样照抄（ISC license），
 * 三行条目 + 右上、右下两枚内收箭头，表示把列表收成行。宿主 sprite 没有这个 glyph，
 * 也不复用其它语义的图标。24 viewBox + 1.5 描边是 lucide 的原始口径：按 16px 渲染
 * 时等效 1px 线宽、内容约占 12×9.3px，与宿主 16px 线性图标（如 `flat-list` 的
 * 10.9×9px、`sliders` 的 11.4px 宽）同一观感，16px 方框内四周留 2px 左右边距。
 */
function CollapseAllIcon({ size = 16 }: { size?: number | undefined }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 5h8" />
      <path d="M3 12h8" />
      <path d="M3 19h8" />
      <path d="m15 5 3 3 3-3" />
      <path d="m15 19 3-3 3 3" />
    </svg>
  )
}

/**
 * 订阅「有草稿的会话」集合。宿主 composer 把每次编辑同步写进每个会话自己的
 * localStorage 键,但没有任何可订阅的跨模块事件,侧栏只能定时对账;集合不变时返回
 * 同一个 Set,不触发重渲染。
 * @param list - 会话列表快照(取当前已知的会话 id 对账)。
 * @returns 草稿文本非空的会话 id。
 */
function useDraftSessionIds(list: SessionListState): ReadonlySet<SessionId> {
  const [ids, setIds] = useState<ReadonlySet<SessionId>>(() => collectDraftSessionIds(list.ids))
  const listRef = useRef(list)
  useEffect(() => { listRef.current = list }, [list])
  useEffect(() => {
    const reconcile = (): void => {
      const next = collectDraftSessionIds(listRef.current.ids)
      setIds(previous => (sameIdSet(previous, next) ? previous : next))
    }
    reconcile()
    const timer = window.setInterval(reconcile, DRAFT_POLL_MS)
    return () => { window.clearInterval(timer) }
  }, [])
  return ids
}

/** 已读记录的判据只要会话 id 与运行状态,这里按消费面收窄宿主状态表。 */
type RunningStates = ReadonlyMap<string, { readonly running: boolean | undefined }>

/**
 * 异常中止红点的已读状态。宿主投影只说「这个会话最近一轮异常中止了」,它是纯折叠、
 * 不知道用户看没看过,而红点必须在 DSH 重启后仍然有效(崩溃恰恰发生在重启前),所以
 * 已读记录留在浏览器本地:
 * - 首次运行(存储里没有记录)把当前所有异常标为已读——历史遗留的失败不是这次启动
 *   发生的,一装上就满屏红点等于没有标记;
 * - 之后打开某个会话(它成为主视图)即把它的异常标为已读;重跑一轮时投影自己会清掉。
 * 读写只在渲染期之外发生,写失败只损失记忆,不影响渲染。
 * @param list - 会话列表快照(异常事实来自每行的投影值)。
 * @param statuses - 每个会话的 UI 状态(运行中的会话没有异常标记)。
 * @param currentId - 主视图会话;它一被打开就算已读。
 * @returns 已读的异常:会话 id → 已读回合号,外加批量记已读的入口(组行一键已读用)。
 */
function useSeenAborts(
  list: SessionListState,
  statuses: RunningStates,
  currentId: SessionId | undefined,
): { readonly seen: ReadonlyMap<string, number>; readonly ackMany: (entries: Iterable<readonly [string, number]>) => void } {
  const initial = useRef<SeenAbortsRecord | null>(null)
  if (initial.current === null) initial.current = readSeenAborts()
  const [seen, setSeen] = useState<ReadonlyMap<string, number>>(initial.current.seen)
  const fresh = useRef(initial.current.fresh)
  /** 最新已读表的即时值:事件回调里读它,不拿渲染闭包里可能过期的快照。 */
  const seenRef = useRef(seen)
  seenRef.current = seen
  const commit = useCallback((next: ReadonlyMap<string, number>): void => {
    writeSeenAborts(next)
    setSeen(next)
  }, [])
  /**
   * 组行一键已读:批量记已读并落盘(在点击事件里调,不是渲染期)。先同步算出下一份表
   * 再写盘与提交——不把写盘放进 setState 的更新器:更新器按纯函数对待,StrictMode 下
   * 会调两次、也可能被延后执行。
   */
  const ackMany = useCallback((entries: Iterable<readonly [string, number]>): void => {
    const next = ackAborts(seenRef.current, entries)
    if (next !== seenRef.current) commit(next)
  }, [commit])
  useEffect(() => {
    if (!fresh.current || list.phase !== 'ready') return
    fresh.current = false
    const entries: (readonly [string, number])[] = []
    for (const id of list.ids) {
      const summary = list.byId[id]
      if (summary === undefined) continue
      const abort = sessionAbortOf(summary, statuses.get(id)?.running ?? summary.running)
      if (abort !== undefined) entries.push([id, abort.turn])
    }
    const next = ackAborts(seen, entries)
    if (next !== seen) {
      commit(next)
      return
    }
    // 一条历史异常都没有也要落一份空记录:否则下次启动还会被当成首次运行,
    // 把这之后发生的崩溃当成历史基线掉,红点永远不出现。
    writeSeenAborts(next)
  }, [commit, list, seen, statuses])
  useEffect(() => {
    if (currentId === undefined) return
    const summary = list.byId[currentId]
    if (summary === undefined) return
    const abort = sessionAbortOf(summary, statuses.get(currentId)?.running ?? summary.running)
    if (abort === undefined) return
    const next = ackAbort(seen, currentId, abort.turn)
    if (next !== seen) commit(next)
  }, [commit, currentId, list, seen, statuses])
  return { seen, ackMany }
}

/**
 * 已完成通知的本机已读状态(见 completions.ts)。没有「打开即已读」的自动规则:
 * 宿主在会话成为主视图时自己清 completionUnread,这里只响应组行的一键已读。
 * @returns 已读行时间表与批量记已读的入口。
 */
function useSeenCompletions(): readonly [SeenCompletions, (entries: Iterable<readonly [string, number]>) => void] {
  const [seen, setSeen] = useState<SeenCompletions>(() => readSeenCompletions())
  const seenRef = useRef(seen)
  seenRef.current = seen
  const ackMany = useCallback((entries: Iterable<readonly [string, number]>): void => {
    // 与 useSeenAborts 的 ackMany 同形:同步算表、写盘、再提交(写盘不进更新器)。
    const next = ackCompletions(seenRef.current, entries)
    if (next === seenRef.current) return
    writeSeenCompletions(next)
    setSeen(next)
  }, [])
  return [seen, ackMany] as const
}

/**
 * Smallest watermark that covers every non-blank row within the automatic maximum that is running, has a running
 * child or registered background task, awaits the user, carries an unread completion, ended abnormally, holds an
 * unsent draft, or is current, and the reveal target at any position.
 */
function requiredWatermark(
  sessions: readonly SessionNode[],
  current: SessionId | undefined,
  revealSessionId: SessionId | undefined,
  draftIds: ReadonlySet<SessionId>,
): number {
  let index = 0
  let required = 0
  for (const session of sessions) {
    if (session.blank) continue
    index += 1
    const attention = index <= SESSION_WATERMARK_AUTO_MAX && (
      session.running || session.runningSubagentCount > 0 || session.runningJobCount > 0
      || session.pendingInteraction !== undefined
      || session.completed || session.abort !== undefined || session.id === current || draftIds.has(session.id)
    )
    if (attention || session.id === revealSessionId) required = index
  }
  return required
}

/** Raise each listed group's watermark to its requirement; returns `marks` itself when nothing rises. */
function raiseWatermarks(
  marks: Readonly<Record<string, number>>,
  required: ReadonlyMap<string, number>,
  base: number,
): Readonly<Record<string, number>> {
  let raised = marks
  for (const [key, watermark] of required) {
    if (watermark > (raised[key] ?? base)) raised = { ...raised, [key]: watermark }
  }
  return raised
}

/** Keep controlled input and RPC payload inside the session.search wire contract. */
function sanitizeSearchQuery(value: string): string {
  const withoutNul = value.replaceAll('\0', '')
  if (withoutNul.length <= SEARCH_QUERY_MAX_CODE_UNITS) return withoutNul
  let end = SEARCH_QUERY_MAX_CODE_UNITS
  const last = withoutNul.charCodeAt(end - 1)
  const next = withoutNul.charCodeAt(end)
  if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end--
  return withoutNul.slice(0, end)
}

/**
 * Accept the native drag at document level while a row drag is active: row
 * hover still owns the insertion marker, and releasing outside the list must
 * not be rendered as a rejected drop before dragend commits that last marker.
 */
function useNativeDragAcceptance(active: boolean): void {
  useEffect(() => {
    if (!active) return
    const acceptDrag = (event: DragEvent): void => {
      event.preventDefault()
      if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'move'
    }
    const acceptDrop = (event: DragEvent): void => { event.preventDefault() }
    document.addEventListener('dragover', acceptDrag)
    document.addEventListener('drop', acceptDrop)
    return () => {
      document.removeEventListener('dragover', acceptDrag)
      document.removeEventListener('drop', acceptDrop)
    }
  }, [active])
}

/** 浏览区至少保留的高度（标题栏加几行会话）；再小的视口就退回导航滚动。 */
const MIN_SECTION_HEIGHT = 160

/**
 * 让浏览区里的会话列表成为唯一的滚动体。
 *
 * 宿主把浏览区放在导航滚区里（`sidebar.workspaces` 是滚区网格的最后一行），只给了
 * 一屏高的尺寸容器；它上面还有面板入口等导航内容，所以照一屏高排版会让整条导航可滚。
 * 宿主原本的交接是「导航先滚、滚到底再让列表滚」（CSS 的 `scroll-state` 加滚动事件的
 * JS 分流），交接期间列表的 `overflow-y` 在 hidden / auto 之间来回翻转——翻转会把列表
 * 的滚动位置重置为 0，于是往回滚时顶部内容突然冒出、行跳动。
 *
 * 这里量出「导航视口底端 − 浏览区顶端」的真实可用高度写成 max-height：内容装得下时
 * 导航根本不滚，装不下时只有列表滚，`overflow-y` 不再翻转。首帧就用布局副作用落地，
 * 否则会先按未限高的高度画一帧再跳。
 * @param root - 浏览区根元素。
 * @param wide - 只有宽态需要（rail 有自己的高度，且不参与导航滚动）。
 */
function useAvailableHeight(root: RefObject<HTMLDivElement | null>, wide: boolean): void {
  useLayoutEffect(() => {
    const element = root.current
    if (element === null) return
    if (!wide) {
      element.style.removeProperty('max-height')
      return
    }
    // 宿主的导航滚区 = 最近一个 overflow-y 为 auto / scroll 的祖先。
    let candidate: HTMLElement | null = element.parentElement
    while (candidate !== null && candidate !== document.body) {
      const overflowY = getComputedStyle(candidate).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') break
      candidate = candidate.parentElement
    }
    if (candidate === null || candidate === document.body) return
    const viewport = candidate
    const apply = (): void => {
      const viewportRect = viewport.getBoundingClientRect()
      // 用「内容坐标」而不是屏幕坐标：导航已经滚过时两者会同时平移，差值保持不变。
      const top = element.getBoundingClientRect().top - viewportRect.top + viewport.scrollTop
      const available = Math.max(MIN_SECTION_HEIGHT, Math.round(viewport.clientHeight - top))
      if (element.style.maxHeight !== `${available}px`) element.style.maxHeight = `${available}px`
    }
    let frame = 0
    const schedule = (): void => {
      if (frame !== 0) return
      frame = requestAnimationFrame(() => {
        frame = 0
        apply()
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(viewport)
    // 排在浏览区前面的导航内容（面板入口）变了高度也会改可用高度。
    for (let node: Element | null = element; node !== null && node !== viewport; node = node.parentElement) {
      for (let sibling = node.previousElementSibling; sibling !== null; sibling = sibling.previousElementSibling) {
        observer.observe(sibling)
      }
    }
    window.addEventListener('resize', schedule)
    apply()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', schedule)
      cancelAnimationFrame(frame)
      element.style.removeProperty('max-height')
    }
  }, [root, wide])
}

/**
 * Grouping, ordering, archived-filter and empty-project menu; own open state so it
 * resets with the wide chrome.
 */
function ViewOptionsMenu({
  groupBy, orderBy, archivedFilter, hideEmptyProjects,
  onGroupPick, onOrderPick, onArchivedFilterPick, onHideEmptyProjectsChange, t, tFilter,
}: {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  archivedFilter: ArchivedFilter
  /** 是否隐藏画不出会话行的项目（工作区/工作组）；名称筛选有词时不生效。 */
  hideEmptyProjects: boolean
  onGroupPick: (mode: SessionGroupBy) => void
  onOrderPick: (mode: SessionOrderBy) => void
  onArchivedFilterPick: (filter: ArchivedFilter) => void
  onHideEmptyProjectsChange: (hide: boolean) => void
  t: WorkspaceBrowserProps['t']
  /** 本插件自己的文案座位（空项目过滤）。 */
  tFilter: NonNullable<WorkspaceBrowserProps['tFilter']>
}) {
  const [open, setOpen] = useState(false)
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      items={[
        { type: 'label' as const, id: 'group-by', text: t('groupBy.label') },
        { id: 'workspace', label: t('groupBy.workspace'), icon: <IconFolderCloseRegular /> },
        { id: 'workspace-tree', label: t('groupBy.workspaceTree'), icon: <IconWorkspaceTreeOutlineRegular /> },
        { id: 'flat', label: t('groupBy.flat'), icon: <IconFlatListOutlineRegular /> },
        { type: 'separator' as const, id: 'order-by-separator' },
        { type: 'label' as const, id: 'order-by', text: t('orderBy.label') },
        { id: 'manual', label: t('orderBy.manual'), icon: <IconChevronsUpDownOutlineRegular /> },
        { id: 'updated', label: t('orderBy.updated'), icon: <IconClockOutlineRegular /> },
        { type: 'separator' as const, id: 'archived-filter-separator' },
        { type: 'label' as const, id: 'filter-by', text: t('filterBy.label') },
        { id: 'hide-archived', label: t('viewOptions.hideArchived'), icon: <IconArchiveOffOutlineRegular /> },
        { id: 'show-archived', label: t('viewOptions.showArchived'), icon: <IconQueueOutlineRegular /> },
        { id: 'only-archived', label: t('viewOptions.onlyArchived'), icon: <IconArchiveCheckOutlineRegular /> },
        // 与归档过滤同在一段：都是「侧栏里画什么」。勾选状态即开关，不是三选一。
        { id: 'hide-empty', label: tFilter('viewOptions.hideEmpty'), icon: <IconEyeOffOutlineRegular /> },
      ]}
      selectedIds={[
        groupBy,
        orderBy,
        { default: 'hide-archived', show: 'show-archived', only: 'only-archived' }[archivedFilter],
        ...(hideEmptyProjects ? ['hide-empty'] : []),
      ]}
      onSelect={(id) => {
        if (id === 'workspace' || id === 'workspace-tree' || id === 'flat') onGroupPick(id)
        else if (id === 'manual' || id === 'updated') onOrderPick(id)
        else if (id === 'hide-archived') onArchivedFilterPick('default')
        else if (id === 'show-archived') onArchivedFilterPick('show')
        else if (id === 'only-archived') onArchivedFilterPick('only')
        else if (id === 'hide-empty') onHideEmptyProjectsChange(!hideEmptyProjects)
        setOpen(false)
      }}
      align="end"
      dense
      listClassName={css.headerMenu}
      // Portal: the section header clips overflow, so an in-place list would
      // be cut off at the header's bounds.
      portal
      anchor={(
        <Tooltip label={t('viewOptions.label')} side="bottom" delayMs={500} portal>
          <button
            type="button"
            className={clsx(css.headerButton, css.wide)}
            aria-label={t('viewOptions.label')}
            onClick={() => { setOpen(v => !v) }}
          >
            <IconSlidersTwoOutlineRegular />
          </button>
        </Tooltip>
      )}
    />
  )
}

/**
 * 标题栏「管理项目」菜单：添加工作区、配置工作组与整栏快速归档共用一个按钮。
 *
 * 三件事都是「对侧栏里这些项目做点什么」，各占一个图标按钮会把标题栏撑满；菜单行
 * 仍用宿主的 `Menu`（键盘巡回、焦点返回、portal 定位与视图选项菜单同一套）。归档
 * 范围是整个侧栏（所有工作区 + 工作组绑定 + 未分组会话），判定口径与行菜单一致
 * （见 `archive/select.ts`）。
 */
function ManageMenu({
  wide, addAvailable, addShortcut, archiveLabel, t, onAdd, onConfigureWorkgroups, onArchive, buttonRef,
}: {
  wide: boolean
  /** 有目录选择流程时才提供「添加工作区」：没有落点就没得选。 */
  addAvailable: boolean
  /** 「添加工作区」的快捷键：有绑定就显示在菜单行尾。 */
  addShortcut: { readonly keys: readonly string[]; readonly aria?: string | undefined } | undefined
  /** 「按时间归档…」的文案（本插件字典）。 */
  archiveLabel: string
  t: WorkspaceBrowserProps['t']
  onAdd: () => void
  onConfigureWorkgroups: () => void
  onArchive: () => void
  buttonRef: RefObject<HTMLButtonElement>
}) {
  const [open, setOpen] = useState(false)
  const items: MenuEntry[] = [
    ...(addAvailable
      ? [{
        id: 'add-workspace',
        label: t('workspace.add'),
        icon: <IconProjectAddOutlineRegular />,
        ...(addShortcut === undefined
          ? {}
          : { shortcut: { keys: addShortcut.keys, aria: addShortcut.aria } }),
      }]
      : []),
    { id: 'configure-workgroups', label: '配置工作组', icon: <StackedFoldersIcon size={16} /> },
    { type: 'separator' as const, id: 'archive-separator' },
    { id: 'archive-stale', label: archiveLabel, icon: <IconArchiveOutlineRegular /> },
  ]
  return (
    <Menu
      open={open}
      onClose={() => { setOpen(false) }}
      items={items}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'add-workspace') onAdd()
        else if (id === 'configure-workgroups') onConfigureWorkgroups()
        else if (id === 'archive-stale') onArchive()
      }}
      align="end"
      dense
      listClassName={css.headerMenu}
      // Portal: the section header clips overflow, so an in-place list would
      // be cut off at the header's bounds (same reason as the view options).
      portal
      anchor={(
        <Tooltip label="管理项目" side="bottom" delayMs={500} portal>
          <button
            ref={buttonRef}
            type="button"
            className={css.headerButton}
            aria-label="管理项目"
            onClick={() => { setOpen(value => !value) }}
          >
            <IconSettingsOutlineRegular size={wide ? 16 : 18} />
          </button>
        </Tooltip>
      )}
    />
  )
}

/** In-flight root-row drag: source identity plus the current insert marker. */
interface DragState {
  /** Workspace id, or {@link UNGROUPED_KEY} for the browser-local loose-session account. */
  accountKey: string
  sessionId: SessionNode['id']
  /** Source row was pinned at drag start; drop targets share the pinned block. */
  pinned: boolean
  /** Row the marker sits on and which half (insert above/below it). */
  over: { id: SessionNode['id']; half: 'before' | 'after' } | null
}

/** Apply a visible drop to the complete account without removing hidden members. */
function sessionDragOrder(
  order: readonly SessionId[],
  rows: readonly SessionNode[],
  drag: DragState,
  over: NonNullable<DragState['over']>,
): SessionId[] | undefined {
  const source = rows.find(row => row.id === drag.sessionId)
  const target = rows.find(row => row.id === over.id)
  if (source === undefined || target === undefined || source.blank
    || source.pinned !== drag.pinned || target.pinned !== drag.pinned
    || source.id === target.id || !order.includes(source.id)) return
  const section = rows.filter(row => row.pinned === drag.pinned)
  const sourceIndex = section.findIndex(row => row.id === source.id)
  const withoutSource = section.filter(row => row.id !== source.id)
  const insertAt = withoutSource.findIndex(row => row.id === target.id) + (over.half === 'after' ? 1 : 0)
  if (insertAt === sourceIndex) return
  const next = order.filter(id => id !== source.id)
  const targetIndex = next.indexOf(target.id)
  if (targetIndex === -1) return
  next.splice(targetIndex + (over.half === 'after' ? 1 : 0), 0, source.id)
  return pinCurrentBlank(next, rows.find(row => row.blank)?.id)
}

/** In-flight Workspace-row drag: source identity plus the current marker. */
interface WorkspaceDragState {
  workspaceId: WorkspaceId
  over: { id: WorkspaceId; half: 'before' | 'after' } | null
}

/** Resolve an insertion side across the Workspace header, descendants, and Sessions. */
function workspaceGroupHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

type SessionTreeProps = Pick<
  WorkspaceBrowserProps,
  'useSessionStatus' | 'startSession' | 'open' | 'renderFactorySlot' | 'useContextMenuOpener' | 'useContextMenuTarget' | 'useContextMenu'
  | 'insertWorkspaceBefore' | 't' | 'usePanelInfo'
  | 'useRemoteAccess' | 'useSessionAccess' | 'useWorkspaceAccess'
> & PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
> & {
  shortcuts: readonly import('@deepseek-ai/dsh-client-shortcuts/client').ShortcutCatalogEntry[]
  /** Always-mounted Session list snapshot. */
  list: SessionListState
  /** Host account home for POSIX hover-path abbreviation. */
  home?: string | undefined
  /** Workspaces in Host group order with browser-projected Session order. */
  workspaces: readonly WorkspaceView[]
  /** Browser-projected order for Sessions outside every Workspace. */
  ungroupedSessionIds: readonly SessionId[]
  /** Whether the current Workspace stream has a complete Host baseline. */
  workspaceReady: boolean
  /** Grouping, ordering, and filter changes replace the view without row motion. */
  animationResetKey: string
  /** 标题栏「折叠全部」的次数：收组之后把各组抬高的会话水位一起清掉（点行折叠同口径）。 */
  watermarkResetRequest: number
  /** Nest Workspaces under their nearest registered ancestors. */
  nestWorkspaces: boolean
  /** Explicit persisted group expansion, including descendants in tree mode. */
  groupExpansion: Readonly<Record<string, boolean>>
  /** Persist one Workspace group's expansion. */
  setGroupExpanded: (key: string, expanded: boolean) => void
  /** Save a drag order and select Manual. */
  setSessionOrder: (accountKey: string, order: readonly string[]) => void
  /** Registry-global pin and archive sets plus the archived-visibility choice. */
  rowState: SessionRowState
  /** Switch the archived filter back to the default hide-archived view. */
  onLeaveArchivedOnly: () => void
  /** Empty-list notice replacing the default copy (the name filter's no-match line). */
  emptyNotice?: string | undefined
  /** Open the rename dialog from a row title double-click. */
  onSessionRenameRequest: (sessionId: SessionNode['id'], currentTitle: string) => void
  /** One Session chosen from search that must be exposed and scrolled into view. */
  revealSessionId?: SessionId | undefined
  /** Acknowledge that the chosen Session row has been revealed. */
  onSessionRevealed: (sessionId: SessionId) => void
  /** 本插件自己的文案座位（草稿标记等）。 */
  tFilter: NonNullable<WorkspaceBrowserProps['tFilter']>
  /** 工作组行（含各自的绑定成员），顺序即工作组之间的先后。 */
  profiles: readonly ProfileGroupInput[]
  /** 侧栏显示配置：默认条数与自动折叠小时（来自配置快照）。 */
  display: DisplayConfig
  /** 「最近更新」下工作组与工作区合排后的组键顺序；缺省时工作组全在工作区之前。 */
  groupOrder?: readonly string[] | undefined
  /** 在工作组的默认主目录里新建会话。 */
  onCreateInProfile: (profileId: string) => void
  /** 组行一键清除通知:把该组全部未读完成与异常中止记为已读(本机记录)。 */
  onMarkGroupRead: (summary: GroupStatusSummary) => void
}

/** The list-empty placeholder — a glyph over the text; the archived-only view names its filter and offers the way back. */
function EmptySessions({ rowState, onLeaveArchivedOnly, t, emptyNotice }: Pick<SessionTreeProps, 'rowState' | 'onLeaveArchivedOnly' | 't' | 'emptyNotice'>) {
  const archivedOnly = rowState.archivedFilter === 'only'
  return (
    <div className={css.emptyState} data-row-key="empty">
      {archivedOnly ? <IconArchiveOutlineRegular size={24} /> : <IconQueueOutlineRegular size={24} />}
      <div>{emptyNotice ?? (archivedOnly ? t('empty.noneArchived') : t('empty.none'))}</div>
      {archivedOnly && (
        <button type="button" className={css.emptyAction} onClick={onLeaveArchivedOnly}>
          {t('empty.viewOthers')}
        </button>
      )}
    </div>
  )
}

/** The scrolling session tree; unmounting drops the sessions subscription and the session watermarks. */
function SessionTree({
  list, useSessionStatus, startSession, open, workspaces, ungroupedSessionIds,
  rowState, onLeaveArchivedOnly, emptyNotice, workspaceReady, animationResetKey, usePanelInfo, useRemoteAccess, useSessionAccess, useWorkspaceAccess,
  watermarkResetRequest,
  onSessionRenameRequest,
  renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenuTarget, useContextMenu,
  insertWorkspaceBefore,
  nestWorkspaces, groupExpansion, setGroupExpanded,
  setSessionOrder, home, t, tFilter, profiles, groupOrder, onCreateInProfile, onMarkGroupRead,
  revealSessionId, onSessionRevealed, shortcuts, display,
}: SessionTreeProps) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const draftIds = useDraftSessionIds(list)
  const draftLabel = tFilter('row.draft')
  const statuses = useSessionStatus(s => s)
  const current = panelActive
    ? undefined
    : currentRowSessionId(list)
  const revealGroup = revealSessionId === undefined || !workspaceReady
    ? undefined
    : owningGroupKeyWithProfiles(workspaces, profiles, revealSessionId)
  // Per-group raised watermarks; an absent key means the base watermark.
  const [storedWatermarks, setStoredWatermarks] = useState<Readonly<Record<string, number>>>({})
  // Advances on user-driven watermark changes so AnimatedRows settles them; automatic raises animate.
  const [watermarkMotionKey, setWatermarkMotionKey] = useState(0)
  // Transient drag marker state; the selected mode owns the resulting order.
  const [drag, setDrag] = useState<DragState | null>(null)
  const sessionDropCommitted = useRef(false)
  const [workspaceDrag, setWorkspaceDrag] = useState<WorkspaceDragState | null>(null)
  const workspaceDropCommitted = useRef(false)
  const nativeDragActive = drag !== null || workspaceDrag !== null
  useNativeDragAcceptance(nativeDragActive)
  const currentGroup = current === undefined || !workspaceReady
    ? undefined
    : owningGroupKeyWithProfiles(workspaces, profiles, current)
  useEffect(() => {
    if (current === undefined || currentGroup === undefined || Object.hasOwn(groupExpansion, currentGroup)) return
    setGroupExpanded(currentGroup, true)
  }, [current, currentGroup, setGroupExpanded, groupExpansion])
  const parents = useMemo(() => {
    if (!nestWorkspaces) return new Map<string, WorkspaceId | undefined>()
    const keysByPath = new Map(workspaces.map(workspace => [workspace.path, workspace.workspaceId]))
    const paths = [...keysByPath.keys()]
    return new Map<string, WorkspaceId | undefined>(workspaces.map((workspace) => {
      const path = owningParentFolder(workspace.path, paths)
      return [workspace.workspaceId, path === undefined ? undefined : keysByPath.get(path)]
    }))
  }, [nestWorkspaces, workspaces])
  const currentAncestors = useMemo(() => {
    const keys = new Set<string>()
    for (let key = currentGroup === undefined ? undefined : parents.get(currentGroup); key !== undefined; key = parents.get(key)) {
      keys.add(key)
    }
    return keys
  }, [currentGroup, parents])
  const expandedGroups = useMemo(() => {
    const ancestorKeys = new Set<string | undefined>(parents.values())
    return [
      ...workspaces.map(workspace => workspace.workspaceId),
      ...profiles.map(profile => profileGroupKey(profile.id)),
      UNGROUPED_KEY,
    ].filter(key => groupExpansion[key] ?? ancestorKeys.has(key))
  }, [groupExpansion, parents, profiles, workspaces])
  const groups = useMemo(
    () => deriveGroups(list, workspaces, rowState, statuses, {
      expandedGroups,
      ungroupedOrder: ungroupedSessionIds,
    }, profiles, groupOrder),
    [groupOrder, list, workspaces, rowState, statuses, expandedGroups, ungroupedSessionIds, profiles],
  )
  /**
   * 各组最新汇总的即时值:一键已读点击时现查,不用渲染闭包里那一刻的条目。
   * 条目带行时间,派生与点击之间若有新事件推进了它,旧条目记下的已读会立刻过期。
   */
  const groupsRef = useRef(groups)
  groupsRef.current = groups
  const markReadOf = useCallback((groupKey: string): void => {
    const latest = groupsRef.current.find(candidate => candidate.key === groupKey)
    if (latest !== undefined) onMarkGroupRead(latest.status)
  }, [onMarkGroupRead])
  useEffect(() => {
    for (let key = revealGroup; key !== undefined; key = parents.get(key)) {
      if (groupExpansion[key] === false || (key === revealGroup && groupExpansion[key] !== true)) {
        setGroupExpanded(key, true)
      }
    }
  }, [groupExpansion, parents, revealGroup, setGroupExpanded])
  const baselines = new Map(groups.map(group => [group.key, Math.max(display.visibleLimit, requiredWatermark(
    group.sessions,
    current,
    group.key === revealGroup ? revealSessionId : undefined,
    draftIds,
  ))]))
  const foldedKeys = new Set(groups.filter(group => !group.expanded).map(group => group.key))
  const underFoldedAncestor = (key: string): boolean => {
    for (let owner = parents.get(key); owner !== undefined; owner = parents.get(owner)) {
      if (foldedKeys.has(owner)) return true
    }
    return false
  }
  // A group hidden by a folded ancestor keeps its own expansion and rows but must not raise its watermark.
  const requiredWatermarks = new Map([...baselines].filter(([key]) => !underFoldedAncestor(key)))
  const sessionWatermarks = raiseWatermarks(storedWatermarks, requiredWatermarks, display.visibleLimit)
  // Raising during render keeps the watermark monotonic without committing a lower frame first.
  if (sessionWatermarks !== storedWatermarks) setStoredWatermarks(marks => raiseWatermarks(marks, requiredWatermarks, display.visibleLimit))
  const dropWatermarks = (drop: (key: string) => boolean): void => {
    if (!Object.keys(storedWatermarks).some(drop)) return
    setStoredWatermarks(marks => Object.fromEntries(Object.entries(marks).filter(([key]) => !drop(key))))
    setWatermarkMotionKey(key => key + 1)
  }
  const withinGroup = (key: string, root: string): boolean => {
    for (let owner: string | undefined = key; owner !== undefined; owner = parents.get(owner)) {
      if (owner === root) return true
    }
    return false
  }
  // 标题栏「折叠全部」由父组件负责收组，这里把各组手动抬高的会话水位一起清掉：点工作区行
  // 折叠时同样会丢水位，下次展开回到基础条数（注意力必显项仍会自己抬高）。
  useEffect(() => {
    if (watermarkResetRequest === 0) return
    dropWatermarks(() => true)
  }, [watermarkResetRequest])
  // 配置改了默认条数或折叠阈值时，已展开的水位属于旧规则：回到新的基线，避免
  // 「配置改成 3 条、界面还停在旧配置展开后的 10 条」。
  useEffect(() => {
    dropWatermarks(() => true)
  }, [display.visibleLimit, display.collapseHours])
  const now = Date.now()
  const commitSessionDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (sessionDropCommitted.current) return
    sessionDropCommitted.current = true
    setDrag(null)
    const group = groups.find(candidate => candidate.key === activeDrag.accountKey)
    if (group === undefined) return
    if (over.id === activeDrag.sessionId) return
    const accountSessionIds = activeDrag.accountKey === UNGROUPED_KEY
      ? ungroupedSessionIds
      : (workspaces.find(workspace => workspace.workspaceId === activeDrag.accountKey)?.sessionIds
        ?? profiles.find(profile => profileGroupKey(profile.id) === activeDrag.accountKey)?.sessionIds)
    if (accountSessionIds === undefined) return
    const watermark = sessionWatermarks[group.key] ?? display.visibleLimit
    const baseline = baselines.get(group.key) ?? display.visibleLimit
    const renderedSessions = visibleSessionRows(group.sessions, watermark, display, {
      current,
      revealSessionId: group.key === revealGroup ? revealSessionId : undefined,
      draftIds,
      now,
    }, watermark > baseline).rows
    const nextOrder = sessionDragOrder(accountSessionIds, renderedSessions, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(activeDrag.accountKey, nextOrder)
  }
  const commitWorkspaceDrag = (
    activeDrag: WorkspaceDragState,
    over: NonNullable<WorkspaceDragState['over']>,
  ): void => {
    if (workspaceDropCommitted.current) return
    workspaceDropCommitted.current = true
    setWorkspaceDrag(null)
    const owner = parents.get(activeDrag.workspaceId)
    const siblings = workspaces.filter(workspace => parents.get(workspace.workspaceId) === owner)
    const rowIndex = siblings.findIndex(workspace => workspace.workspaceId === over.id)
    if (rowIndex === -1) return
    const anchor = over.half === 'before' ? over.id : siblings[rowIndex + 1]?.workspaceId
    if (anchor === activeDrag.workspaceId) return
    const sourceIndex = siblings.findIndex(workspace => workspace.workspaceId === activeDrag.workspaceId)
    const anchorIndex = anchor === undefined
      ? siblings.length
      : siblings.findIndex(workspace => workspace.workspaceId === anchor)
    if (sourceIndex !== -1 && (anchorIndex === sourceIndex || anchorIndex === sourceIndex + 1)) return
    insertWorkspaceBefore(activeDrag.workspaceId, anchor).catch((reason: unknown) => {
      console.warn('workspace reorder rejected:', reason)
    })
  }
  const childrenByParent = useMemo(() => {
    const rendered = new Set(groups.map(group => group.key))
    const children = new Map<string | undefined, GroupNode[]>()
    for (const group of groups) {
      // The archived-only view drops empty groups, so an ancestor may be
      // absent; nest under the nearest rendered one.
      let parent = parents.get(group.key)
      while (parent !== undefined && !rendered.has(parent)) parent = parents.get(parent)
      const siblings = children.get(parent)
      if (siblings === undefined) children.set(parent, [group])
      else siblings.push(group)
    }
    return children
  }, [groups, parents])
  const rootGroups = childrenByParent.get(undefined) ?? []
  // 合排之后工作组行也可能排在最前：「拖到最上面」的落点认第一个工作区行，不是第一行。
  const firstWorkspaceRoot = rootGroups.find(group => group.workspaceId !== undefined)
  const workspaceDropAtListStart = firstWorkspaceRoot?.workspaceId !== undefined
    && workspaceDrag?.over?.id === firstWorkspaceRoot.workspaceId
    && workspaceDrag.over.half === 'before'

  const rowKeys: string[] = groups.length === 0 ? ['empty'] : []
  const renderGroup = (group: GroupNode, depth: number): ReactNode => {
    const workspaceId = group.workspaceId
    // 工作组行：标题用工作组名，行上多一个「编辑这份配置」的入口；它没有宿主工作区资源。
    const profile = group.profileId === undefined
      ? undefined
      : profiles.find(candidate => candidate.id === group.profileId)
    const children = childrenByParent.get(group.key) ?? []
    const compatibleDrag = workspaceDrag !== null && parents.get(workspaceDrag.workspaceId) === parents.get(group.key)
    const watermark = sessionWatermarks[group.key] ?? display.visibleLimit
    const baseline = baselines.get(group.key) ?? display.visibleLimit
    const expanded = watermark > baseline
    const rowsContext = {
      current,
      revealSessionId: group.key === revealGroup ? revealSessionId : undefined,
      draftIds,
      now,
    }
    const collapsed = visibleSessionRows(group.sessions, baseline, display, rowsContext, false)
    const visible = visibleSessionRows(group.sessions, watermark, display, rowsContext, expanded)
    const sessionsExpanded = visible.hiddenCount === 0
    rowKeys.push(`workspace:${group.key}`)
    const childRows = group.expanded ? children.map(child => renderGroup(child, depth + 1)) : []
    const sessions = visible.rows
    for (const node of sessions) rowKeys.push(`session:${node.id}`)
    if (collapsed.hiddenCount > 0) rowKeys.push(`overflow:${group.key}`)
    const workspaceMarker = workspaceId !== undefined && workspaceDrag?.over?.id === workspaceId
      ? workspaceDrag.over.half
      : null
    const workspaceDragProps = workspaceId === undefined ? undefined : {
      start: () => {
        workspaceDropCommitted.current = false
        setWorkspaceDrag({ workspaceId, over: null })
      },
      end: () => {
        if (workspaceDrag?.over !== null && workspaceDrag?.over !== undefined) {
          commitWorkspaceDrag(workspaceDrag, workspaceDrag.over)
        } else {
          setWorkspaceDrag(null)
        }
        workspaceDropCommitted.current = false
      },
    }
    const hoverWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        setWorkspaceDrag(active => active === null
          ? active
          : { ...active, over: { id: workspaceId, half } })
      }
    const dropWorkspace = workspaceId === undefined || !compatibleDrag
      ? undefined
      : (half: 'before' | 'after') => {
        commitWorkspaceDrag(workspaceDrag, { id: workspaceId, half })
      }
    return (
    // Group section: header, descendant Workspaces, and own Session rows. The
    // inter-group breathing room is the section's own margin
    // (WorkspaceBrowser.module.css).
      <div
        key={group.key}
        style={{ '--dsh-workspace-indent': `${depth * 12}px` } as CSSProperties}
        className={clsx(
          css.groupSection,
          workspaceMarker === 'before' && css.workspaceDropBefore,
          workspaceMarker === 'after' && css.workspaceDropAfter,
        )}
        onDragOver={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (hoverWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (hoverWorkspace === undefined) {
              e.dataTransfer.dropEffect = 'none'
              if (workspaceDrag.over !== null) setWorkspaceDrag({ ...workspaceDrag, over: null })
            } else {
              e.dataTransfer.dropEffect = 'move'
              hoverWorkspace(workspaceGroupHalf(e))
            }
          }}
        onDrop={workspaceDrag === null
          ? undefined
          : (e) => {
            e.preventDefault()
            if (dropWorkspace === undefined && parents.get(group.key) !== undefined) return
            e.stopPropagation()
            if (dropWorkspace === undefined) {
              workspaceDropCommitted.current = true
              setWorkspaceDrag(null)
            } else {
              dropWorkspace(workspaceGroupHalf(e))
            }
          }}
      >
        <ProjectRowItem
          newShortcut={shortcuts.find(row => row.id === 'session.new')}
          group={group}
          renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu} useContextMenuOpener={useContextMenuOpener} useContextMenuTarget={useContextMenuTarget}
          useRemoteAccess={useRemoteAccess}
          useWorkspaceAccess={useWorkspaceAccess}
          containsCurrentDescendant={currentAncestors.has(group.key)}
          home={home}
          t={t}
          tFilter={tFilter}
          onToggle={() => {
            if (group.expanded) dropWatermarks(key => withinGroup(key, group.key))
            setGroupExpanded(group.key, !group.expanded)
          }}
          onCreate={() => {
            setGroupExpanded(group.key, true)
            if (group.profileId !== undefined) onCreateInProfile(group.profileId)
            else if (group.workspaceId !== undefined) startSession(group.workspaceId)
          }}
          onMarkRead={() => markReadOf(group.key)}
          drag={workspaceDragProps}
          profile={profile === undefined ? undefined : {
            name: profile.name,
          }}
        />
        {childRows.length > 0 && (
          <div role="group">
            {childRows}
          </div>
        )}
        {sessions.map((node) => {
        // Session drag never leaves its browser-local account, and pinned
        // rows reorder only within their leading pinned block.
          const sameGroupDrag = drag !== null && drag.accountKey === group.key
          const compatibleTarget = sameGroupDrag && drag.pinned === node.pinned
          const normalizeHalf = (half: 'before' | 'after'): 'before' | 'after' =>
            node.blank ? 'after' : half
          const dragProps = {
            start: () => {
              sessionDropCommitted.current = false
              setDrag({ accountKey: group.key, sessionId: node.id, pinned: node.pinned, over: null })
            },
            active: compatibleTarget,
            marker: sameGroupDrag && drag.over?.id === node.id ? drag.over.half : null,
            hover: (half: 'before' | 'after') => {
            /* v8 ignore next -- narrowing guard: Rows gates hover on `active`, which is false while the drag state is null. */
              setDrag(d => (d === null ? d : {
                ...d, over: { id: node.id, half: normalizeHalf(half) },
              }))
            },
            drop: (half: 'before' | 'after') => {
            /* v8 ignore next -- narrowing guard: Rows gates drop on `active`, which is false while the drag state is null. */
              if (drag === null) return
              commitSessionDrag(drag, { id: node.id, half: normalizeHalf(half) })
            },
            end: (claimed: boolean) => {
              if (!claimed && drag?.over !== null && drag?.over !== undefined) commitSessionDrag(drag, drag.over)
              else setDrag(null)
              sessionDropCommitted.current = false
            },
          }
          return (
            <SessionNodeItem
              key={node.id}
              node={node}
              draftLabel={draftIds.has(node.id) ? draftLabel : undefined}
              currentId={current}
              now={now}
              onOpen={open}
              onRenameRequest={onSessionRenameRequest}
              renderSlot={renderSlot}
              renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
              useContextMenuOpener={useContextMenuOpener} useContextMenuTarget={useContextMenuTarget}
              onReveal={node.id === revealSessionId && group.key === revealGroup
                ? () => { onSessionRevealed(node.id) }
                : undefined}
              drag={dragProps}
              home={home}
              useSessionAccess={useSessionAccess}
              t={t}
              tFilter={tFilter}
            />
          )
        })}
        {collapsed.hiddenCount > 0 && (
          <button
            type="button"
            className={css.sessionOverflowButton}
            data-row-key={`overflow:${group.key}`}
            aria-expanded={sessionsExpanded}
            onClick={() => {
              if (sessionsExpanded) {
                dropWatermarks(key => key === group.key)
                return
              }
              setStoredWatermarks(marks => ({
                ...marks,
                [group.key]: visible.hiddenCount <= display.visibleLimit ? Infinity : watermark + display.visibleLimit,
              }))
              setWatermarkMotionKey(key => key + 1)
            }}
          >
            {sessionsExpanded
              ? t('sessions.collapse')
              : t('sessions.expand', { n: visible.hiddenCount })}
          </button>
        )}
      </div>
    )
  }

  const groupRows = rootGroups.map(group => renderGroup(group, 0))
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      {workspaceDropAtListStart && <span className={css.listTopDropIndicator} aria-hidden="true" />}
      <AnimatedRows
        className={clsx(css.list, workspaceDropAtListStart && css.listTopDropActive)}
        role="tree"
        label={t('section.sessions')}
        rowKeys={rowKeys}
        ready={list.phase === 'ready' && workspaceReady && !nativeDragActive}
        resetKey={JSON.stringify([animationResetKey, watermarkMotionKey])}
      >
        {groups.length === 0 && (
          <EmptySessions rowState={rowState} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} emptyNotice={emptyNotice} />
        )}
        {groupRows}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

/** The flat "In one list" body: every session is one draggable top-level row. */
function FlatList({
  list, sessionIds, rowState, onLeaveArchivedOnly, emptyNotice, useSessionStatus, useSessionAccess, open, onSessionRenameRequest,
  usePanelInfo, setSessionOrder, workspaceReady, animationResetKey,
  revealSessionId, onSessionRevealed, renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenuTarget, useContextMenu, home, t, tFilter,
}: Pick<
  SessionTreeProps,
  | 'useSessionStatus'
  | 'useSessionAccess'
  | 'open'
  | 'onSessionRenameRequest'
  | 'renderSlot'
  | 'renderFactorySlot' | 'useContextMenuOpener' | 'useContextMenuTarget' | 'useContextMenu'
  | 'usePanelInfo'
  | 'setSessionOrder'
  | 'workspaceReady'
  | 'animationResetKey'
  | 'revealSessionId'
  | 'onSessionRevealed'
  | 'rowState'
  | 'onLeaveArchivedOnly'
  | 'emptyNotice'
  | 'home'
  | 't'
> & {
  list: SessionListState
  sessionIds: readonly SessionId[]
  /** 本插件自己的文案座位（草稿标记）。 */
  tFilter: NonNullable<WorkspaceBrowserProps['tFilter']>
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const draftIds = useDraftSessionIds(list)
  const draftLabel = tFilter('row.draft')
  const rows = useMemo(
    () => deriveFlat(list, sessionIds, rowState, statuses),
    [list, sessionIds, rowState, statuses],
  )
  const [drag, setDrag] = useState<DragState | null>(null)
  const dropCommitted = useRef(false)
  useNativeDragAcceptance(drag !== null)
  const currentId = panelActive
    ? undefined
    : currentRowSessionId(list)
  const commitDrag = (activeDrag: DragState, over: NonNullable<DragState['over']>): void => {
    if (dropCommitted.current) return
    dropCommitted.current = true
    setDrag(null)
    const nextOrder = sessionDragOrder(sessionIds, rows, activeDrag, over)
    if (nextOrder !== undefined) setSessionOrder(FLAT_SESSION_ORDER_KEY, nextOrder)
  }
  const now = Date.now()
  return (
    <HoverCardGroup className={clsx(css.treeBody, css.wide)}>
      <AnimatedRows
        className={clsx(css.list, css.flatList)}
        role="tree"
        label={t('section.sessions')}
        rowKeys={rows.length === 0 ? ['empty'] : rows.map(row => `session:${row.id}`)}
        ready={list.phase === 'ready' && workspaceReady && drag === null}
        resetKey={animationResetKey}
      >
        {rows.length === 0 && (
          <EmptySessions rowState={rowState} onLeaveArchivedOnly={onLeaveArchivedOnly} t={t} emptyNotice={emptyNotice} />
        )}
        {rows.map((node) => {
          const active = drag !== null && drag.pinned === node.pinned
          const normalizeHalf = (half: 'before' | 'after'): 'before' | 'after' =>
            node.blank ? 'after' : half
          return (
            <SessionNodeItem
              key={node.id}
              node={node}
              draftLabel={draftIds.has(node.id) ? draftLabel : undefined}
              currentId={currentId}
              now={now}
              onOpen={open}
              onRenameRequest={onSessionRenameRequest}
              renderSlot={renderSlot}
              renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
              useContextMenuOpener={useContextMenuOpener} useContextMenuTarget={useContextMenuTarget}
              onReveal={node.id === revealSessionId
                ? () => { onSessionRevealed(node.id) }
                : undefined}
              useSessionAccess={useSessionAccess}
              drag={{
                start: () => {
                  dropCommitted.current = false
                  setDrag({ accountKey: FLAT_SESSION_ORDER_KEY, sessionId: node.id, pinned: node.pinned, over: null })
                },
                active,
                marker: active && drag.over?.id === node.id ? drag.over.half : null,
                hover: (half) => {
                  setDrag(current => current === null ? current : {
                    ...current, over: { id: node.id, half: normalizeHalf(half) },
                  })
                },
                drop: (half) => {
                  if (drag !== null) commitDrag(drag, { id: node.id, half: normalizeHalf(half) })
                },
                end: (claimed) => {
                  if (!claimed && drag?.over !== null && drag?.over !== undefined) commitDrag(drag, drag.over)
                  else setDrag(null)
                  dropCommitted.current = false
                },
              }}
              home={home}
              t={t}
              tFilter={tFilter}
            />
          )
        })}
      </AnimatedRows>
    </HoverCardGroup>
  )
}

interface RemoteSearchState {
  query: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  items: readonly SessionSearchResultItem[]
  hasMore: boolean
}

/** Flat search body: local metadata matches plus the current Host result page. */
function SearchResults({
  useSessions,
  useSessionStatus,
  open,
  onUnarchive,
  workspaces,
  archivedSessionIds,
  archivedFilter,
  query,
  remote,
  resultLimit,
  usePanelInfo,
  useSessionAccess,
  t,
  tFilter,
  seenAborts,
  seenCompletions,
  profileNames,
}: Pick<WorkspaceBrowserProps, 'useSessions' | 'useSessionStatus' | 'open' | 't' | 'usePanelInfo' | 'useSessionAccess'> & {
  workspaces: readonly WorkspaceView[]
  archivedSessionIds: readonly SessionNode['id'][]
  /** Search matches follow the archived filter selected for the list. */
  archivedFilter: ArchivedFilter
  /** Unarchive an archived result row in place. */
  onUnarchive: (id: SessionNode['id']) => void
  query: string
  remote: RemoteSearchState
  resultLimit: number
  /** 本插件自己的文案座位（异常中止标记）。 */
  tFilter: NonNullable<WorkspaceBrowserProps['tFilter']>
  /** 已读的异常中止（浏览器本地记录）。 */
  seenAborts: ReadonlyMap<string, number>
  /** 已读的已完成通知（浏览器本地记录）。 */
  seenCompletions: ReadonlyMap<string, number>
  /** 被工作组绑定的会话 → 工作组名（归属列的显示与查询都认它）。 */
  profileNames: ReadonlyMap<SessionId, string>
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const list = useSessions(s => s)
  const statuses = useSessionStatus(s => s)
  const currentRemote = remote.query === query
    ? remote
    : { query, status: 'loading' as const, items: [], hasMore: false }
  const results = useMemo(
    () => deriveSearchResults(
      list,
      workspaces,
      query,
      archivedSessionIds,
      archivedFilter,
      statuses,
      currentRemote,
      resultLimit,
      seenAborts,
      profileNames,
      seenCompletions,
    ),
    [list, workspaces, query, archivedSessionIds, archivedFilter, statuses, currentRemote, resultLimit, seenAborts, profileNames, seenCompletions],
  )
  const pending = currentRemote.status === 'loading'
  const currentId = panelActive
    ? undefined
    : currentRowSessionId(list)

  return (
    <div className={clsx(css.treeBody, css.wide)}>
      <div className={css.list}>
        <div className={css.searchTree} role="tree" aria-label={t('search.results.aria')}>
          {results.items.map(result => (
            <SearchResultItem
              key={result.id}
              result={result}
              currentId={currentId}
              onOpen={open}
              onUnarchive={onUnarchive}
              useSessionAccess={useSessionAccess}
              t={t}
              tFilter={tFilter}
            />
          ))}
        </div>
        {pending && (
          /* Two skeleton rows on an empty list, one when local matches already
             show and only the content hits are outstanding. */
          <div role="status" aria-label={t('search.pending')}>
            {(results.items.length === 0 ? [0, 1] : [0]).map(i => (
              <div key={i} className={css.skeletonRow} aria-hidden="true">
                <span className={css.skeletonDot} />
                <span className={css.skeletonBars}>
                  <span className={css.skeletonBar} />
                  <span className={clsx(css.skeletonBar, css.skeletonBarWide)} />
                </span>
              </div>
            ))}
          </div>
        )}
        {!pending && results.items.length === 0 && (
          <div className={css.empty}>{t('search.noMatches')}</div>
        )}
        {results.hasMore && (
          <div className={css.searchStatus}>
            {t('search.hasMore', { n: resultLimit })}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Render the browsing region.
 * @param props - composed slot props (shell owner share + store + injected actions).
 * @returns the region element tree.
 */
export function WorkspaceBrowser({
  wide,
  usePanelInfo,
  expandSidebar,
  useSectionScroller,
  useSessions,
  useSessionStatus,
  useRemoteAccess,
  useSessionAccess,
  useWorkspaceAccess,
  useWorkspaces,
  useStore,
  actions,
  startSession,
  openWorkspace,
  open,
  requestSessionRename,
  notifyArchivedNotOpenable,
  renameWorkspace, useWorkspaceActionRequest, settleWorkspaceAction,
  deleteWorkspace,
  insertWorkspaceBefore,
  unarchiveSession,
  createWorkspace,
  searchSessions,
  searchResultLimit,
  useDirectoryFlow,
  useHeaderActionCount,
  useHostInfo,
  useShortcuts,
  useWorkspaceShortcuts,
  requestAddWorkspace,
  closeAddWorkspace,
  setDirectoryBusy,
  renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenuTarget, useContextMenu,
  t,
  tFilter = key => key,
}: WorkspaceBrowserProps) {
  const home = useHostInfo(info => info.home)
  const shortcuts = useShortcuts(rows => rows)
  const searchShortcut = shortcuts.find(row => row.id === 'session.search')
  const addShortcut = shortcuts.find(row => row.id === 'workspace.add')
  const shortcutState = useWorkspaceShortcuts(state => state)
  // Ordering remains live while the rail or search replaces the list body.
  const list = useSessions(state => state)
  // 异常中止标记要看每个会话的运行状态(运行中的会话没有标记),行与工作区共用这份表。
  const statuses = useSessionStatus(state => state)
  const storedWorkspaces = useWorkspaces(state => state.items)
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = t('workspace.defaultName')
  const workspaces = useMemo(
    () => storedWorkspaces.map(workspace => ({
      ...workspace,
      title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
    })),
    [storedWorkspaces, defaultWorkspaceName],
  )
  // 工作组：侧栏行与归属都来自同一份快照，所以不等对话框打开就先读一份；工作区集合或
  // 会话数量变化时重读（绑定由本机写入，别的标签页也可能写）。
  const profilesUi = useProfilesUi()
  const profileSnapshot = profilesUi.snapshot
  const profileViews = profileSnapshot?.profiles ?? EMPTY_PROFILES
  const display = profileSnapshot?.display ?? DEFAULT_DISPLAY
  const workspaceKey = storedWorkspaces.map(workspace => workspace.workspaceId).join('|')
  const sessionCount = list.ids.length
  useEffect(() => { ensureProfilesLoaded(true) }, [workspaceKey, sessionCount])
  /**
   * 主视图会话（`retainedBy.mainView` 的原始 id）：已读确认、空白会话与在途认领推断都按
   * 「真正打开的那个会话」算；行高亮在树/列表内部用 `currentRowSessionId`（子代理/side 落到父行）。
   */
  const mainSessionId = Object.values(list.byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
  /** 在途认领由快照统一回收，浏览区只订阅。 */
  const claimedSessions = useProfileClaims()
  /** 正在创建、还没有会话 id 的那次工作组新建；创建期间只能按当前空白会话推断。 */
  const [startingProfile, setStartingProfile] = useState<StartingProfile | null>(null)
  /** 本机认领的会话 → 工作组（Host 绑定未到）。 */
  const pendingClaims = useMemo(() => {
    const claims = new Map<SessionId, string>()
    for (const [sessionId, profileId] of claimedSessions) claims.set(sessionId as SessionId, profileId)
    if (startingProfile !== null && mainSessionId !== undefined) {
      const current = list.byId[mainSessionId]
      // 会话被复用时它本来就在画：认领让它当场挪进工作组，不必等 beforeOpen 的 id。
      if (current !== undefined && current.blank === true && current.cwd !== undefined
        && samePath(current.cwd, startingProfile.root)) {
        claims.set(current.id, startingProfile.profileId)
      }
    }
    return claims
  }, [claimedSessions, list.byId, mainSessionId, startingProfile])
  // 会话 → 所属工作区目录：绑定校验、对话框锚点与「不把失配会话画进组行」共用。
  const workspacePathBySession = useMemo(() => {
    const paths = new Map<SessionId, string>()
    for (const workspace of workspaces) {
      for (const id of workspace.sessionIds) paths.set(id, workspace.path)
    }
    return paths
  }, [workspaces])
  /**
   * 工作组 id → 绑到它的会话：Host 的绑定表 + 本机先认领的会话。
   *
   * 绑定与工作区不再匹配时（例如组里已移除这条工作区路径）不算成员——Host 侧
   * 也按未绑定处理，这里跟着一致，避免「行在组里、提示没注入」的错位。认领的会话解析
   * 不到工作区时信任它（会话刚建、工作区快照还没跟上）。
   */
  const boundByProfile = useMemo(() => {
    const bound = new Map<string, SessionId[]>()
    const profileById = new Map(profileViews.map(profile => [profile.id, profile]))
    const add = (sessionId: SessionId, profileId: string): void => {
      const profile = profileById.get(profileId)
      if (profile === undefined) return
      const workspace = workspacePathBySession.get(sessionId)
      if (workspace !== undefined && !profileContainsPath(profile, workspace)) return
      const members = bound.get(profileId)
      if (members === undefined) bound.set(profileId, [sessionId])
      else if (!members.includes(sessionId)) members.push(sessionId)
    }
    // 刚复用的空白会话可能还在旧组，认领覆盖旧快照而不是让它同时出现在两组。
    for (const [sessionId, profileId] of Object.entries(profileSnapshot?.sessions ?? {})) {
      const id = sessionId as SessionId
      add(id, pendingClaims.get(id) ?? profileId)
    }
    for (const [sessionId, profileId] of pendingClaims) {
      if (profileSnapshot?.sessions?.[sessionId] !== undefined) continue
      add(sessionId, profileId)
    }
    return bound
  }, [pendingClaims, profileSnapshot, profileViews, workspacePathBySession])
  /**
   * 绑定自愈：别的页面从工作组新建会话时，绑定是那个页面写的。本页因「会话数量变化」
   * 触发的那次重读可能先于绑定 POST 抵达 Host，快照里没有这条绑定，行就被画回工作区行，
   * 之后再没有触发点。对「列表里出现、快照里还没绑定」的会话延迟重读（每个会话最多
   * `BINDING_SETTLE_ATTEMPTS` 次，真的未绑定只多两次 GET）；一次延迟覆盖整份快照，
   * 并发的多个会话共用同一个定时器。重读走后台通道 `refreshProfilesQuietly`（不占配置
   * 面板的 loading/error 席位）。
   */
  const settleAttempts = useRef(new Map<string, number>())
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (settleTimer.current === null) return
    clearTimeout(settleTimer.current)
    settleTimer.current = null
  }, [])
  useEffect(() => {
    if (profileSnapshot === null || settleTimer.current !== null) return
    const pending = takeUnsettledSessions(list.ids, profileSnapshot.sessions ?? {}, settleAttempts.current)
    if (pending.length === 0) return
    settleTimer.current = setTimeout(() => {
      settleTimer.current = null
      void refreshProfilesQuietly()
    }, BINDING_SETTLE_MS)
  }, [list.ids, profileSnapshot])
  /** 被工作组认领的会话:它们已让给工作组那一行,工作区侧不能再把它们算成自己的行。 */
  const claimedByProfile = useMemo(
    () => new Set<SessionId>([...boundByProfile.values()].flat()),
    [boundByProfile],
  )
  /** 从会话行进入对话框时的锚点：该会话所属工作区（未知时 null）。 */
  const dialogSessionWorkspace = useMemo(() => {
    const sessionId = profilesUi.sessionId
    if (sessionId === null) return null
    const workspace = workspaces.find(candidate => candidate.sessionIds.includes(sessionId as SessionId))
    return workspace === undefined ? null : { path: workspace.path, title: workspace.title }
  }, [profilesUi.sessionId, workspaces])
  /** 会话 id → 展示标题：保存冲突的二次确认按它列出会被解绑的会话。 */
  const sessionTitleOf = useCallback((sessionId: string): string => {
    const summary = list.byId[sessionId as SessionId]
    const title = summary === undefined ? '' : (summary.displayTitle || summary.title || '')
    return title.trim() === '' ? sessionId : title
  }, [list.byId])
  // 配置对话框的目录下拉直接用这份列表：目录的来源就是用户在这里看见的那些工作区。
  const workspaceChoices = useMemo(
    () => workspaces.map(workspace => ({ path: workspace.path, title: workspace.title })),
    [workspaces],
  )
  const workspacePhase = useWorkspaces(state => state.phase)
  const workspaceStreamState = useWorkspaces(state => state.state)
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const pinnedSessionIds = useWorkspaces(state => state.pinnedSessionIds)
  // Live occupancy of this surface's directory-flow hole (the same source the
  // flow reads): a composition without a picking affordance can add nothing.
  const directoryFlowAvailable = useDirectoryFlow(occupied => occupied)
  // 标题栏动作列表（0.3.0-rc.3+ 注入面才有这个钩子）：无注册项时不占位，rail 下不渲染。
  const headerActionCount = typeof useHeaderActionCount === 'function' ? useHeaderActionCount(count => count) : 0
  const headerActions = wide ? headerActionCount : 0
  const groupBy = useStore(s => s.groupBy)
  const orderBy = useStore(s => s.orderBy)
  // Persisted view blobs written before the archived filter existed rehydrate
  // without the field; they read as the default hide-archived view.
  const archivedFilter = useStore(s => s.archivedFilter ?? 'default')
  // 「隐藏空项目」开关：不能放进查看 store——那份 store 属于宿主 ui-workspace 的注册项（本 fork
  // 只换组件），它的 spec 与 actions 在实例创建时就烘焙成固定方法表，插件加字段/动作在运行时
  // 没有效果（点下去只会调用不存在的 action）。所以与草稿、已读记录同口径只记本机。
  const [hideEmptyProjects, setHideEmptyProjects] = useState<boolean>(readHideEmptyProjects)
  const changeHideEmptyProjects = useCallback((hide: boolean): void => {
    writeHideEmptyProjects(hide)
    setHideEmptyProjects(hide)
  }, [])
  const groupExpansion = useStore(s => s.groupExpansion)
  const sessionOrderByAccount = useStore(s => s.sessionOrderByAccount)
  // Archived sessions are not openable: the row stays visible under the
  // filter but a click explains instead of navigating.
  const guardedOpen = (sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    open(sessionId)
  }
  const leaveArchivedOnly = (): void => { actions.setArchivedFilter('default') }
  const workspaceReady = workspacePhase === 'ready' && workspaceStreamState !== 'loading'
  // 已读的异常中止:打开(成为主视图)即已读,首次运行则把历史遗留的失败全部基线掉。
  const { seen: seenAborts, ackMany: ackSeenAborts } = useSeenAborts(list, statuses, mainSessionId)
  const [seenCompletions, ackSeenCompletions] = useSeenCompletions()
  // 组行「一键清除通知」:两份本机已读记录一起记;待答不是通知,不在其中。
  const markGroupRead = useCallback((summary: GroupStatusSummary): void => {
    if (summary.completedEntries.length > 0) ackSeenCompletions(summary.completedEntries)
    if (summary.abortedEntries.length > 0) ackSeenAborts(summary.abortedEntries)
  }, [ackSeenAborts, ackSeenCompletions])
  const currentBlank = mainSessionId !== undefined && list.byId[mainSessionId]?.blank === true
    ? mainSessionId
    : undefined
  const ungroupedMemberIds = useMemo(() => {
    const accounted = new Set(workspaces.flatMap(workspace => workspace.sessionIds))
    return list.ids.filter(id => list.byId[id] !== undefined && !accounted.has(id))
  }, [list, workspaces])
  /**
   * 归档弹窗的候选成员：三种目标用同一份成员名单，与单行归档口径一致。
   *
   * 工作区取它自己的 `sessionIds`；工作组取绑定到它的会话（`boundByProfile`，与组行成员
   * 同一份，认领中的也算）；标题栏「管理项目」的整栏归档取三者的并集——工作区成员、
   * 工作组绑定成员与未分组成员（工作组绑定的会话本来就在它所属工作区的名单里，
   * `unionSessionIds` 去重）。名单是**成员**而不是画出来的行：非当前空白与子代理会话
   * 也是成员，不额外过滤（很久没动的空白会话正是要收的东西，见 `docs/quick-archive.md`
   * 的「已知限制」）。归档里的会话先排除——它们已经不在「未归档」视图里，不该被再数
   * 一次。置顶会话带 `pinned` 标记进候选、由筛选层排除：置顶是用户明确要它留在侧栏的
   * 信号，不按时间收走（置顶集与行上置顶标记同一来源 `pinnedSessionIds`）。最后活动时间用 `sessionUpdatedAt`（宿主 `updatedAt` 与本插件活动投影取较新者），
   * 与行上显示的时间同一口径：弹窗里的「x 天以外」才是用户看到的那个时间。
   *
   * 列表快照里还没有摘要的会话不进候选（与 `tree.ts` 的行派生同一判据：名单可能先于
   * 列表到达）。这样的会话在侧栏上还画不出行，也就没有「行上的时间」——拿 0 当时间会
   * 把它当成最旧的一批直接归档掉。
   */
  const archiveSessionsOf = useCallback((target: ArchiveTarget): readonly ArchiveCandidate[] => {
    const ids = target.kind === 'all'
      ? unionSessionIds(
        ...workspaces.map(workspace => workspace.sessionIds),
        ...boundByProfile.values(),
        ungroupedMemberIds,
      )
      : target.kind === 'workspace'
        ? workspaces.find(workspace => workspace.workspaceId === target.id)?.sessionIds ?? []
        : boundByProfile.get(target.id) ?? []
    const archived = new Set<string>(archivedSessionIds)
    const pinned = new Set<string>(pinnedSessionIds)
    const candidates: ArchiveCandidate[] = []
    for (const id of ids) {
      if (archived.has(id)) continue
      const summary = list.byId[id]
      if (summary === undefined) continue
      candidates.push({
        sessionId: id,
        title: summary.displayTitle || summary.title || '',
        lastActivityAt: sessionUpdatedAt(summary),
        pinned: pinned.has(id),
      })
    }
    return candidates
  }, [archivedSessionIds, pinnedSessionIds, boundByProfile, list.byId, ungroupedMemberIds, workspaces])
  const orderState = useMemo(
    () => ({ pinnedSessionIds, archivedSessionIds }),
    [archivedSessionIds, pinnedSessionIds],
  )
  const rowState = useMemo<SessionRowState>(
    () => ({ ...orderState, archivedFilter, seenAborts, seenCompletions }),
    [orderState, archivedFilter, seenAborts, seenCompletions],
  )
  const flatMemberIds = useMemo(() => sessionMemberIds(list), [list])
  // 「最近更新」排序会随每次会话活动推进而重排:后台任务持续提交事件时,正在瞄准的行
  // 会被 200ms 的位移动画滑走。指针停在浏览区上时锁住进入那一刻的名次快照(行时间、
  // 状态、徽标仍实时更新,只有名次冻结),指针离开立即回到实时排序。
  const [frozenRanks, setFrozenRanks] = useState<ReadonlyMap<string, number> | null>(null)
  const rankOf = useMemo(() => frozenRankLookup(frozenRanks), [frozenRanks])
  const holdSortOrder = useCallback((): void => {
    // 手动排序本来就不会自动变,不需要快照。
    if (orderBy !== 'updated') return
    setFrozenRanks(previous => previous ?? snapshotRecencyRanks(list))
  }, [list, orderBy])
  const releaseSortOrder = useCallback((): void => { setFrozenRanks(null) }, [])
  const orderedWorkspaces = useMemo(() => workspaces.map((workspace) => {
    const memberIds = workspace.sessionIds
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(memberIds, list.byId, rankOf)
      : reconcileManualOrder(memberIds, sessionOrderByAccount[workspace.workspaceId], list.byId, orderState)
    return {
      ...workspace,
      sessionIds: pinCurrentBlank(
        baseOrder,
        currentBlank !== undefined && memberIds.includes(currentBlank) ? currentBlank : undefined,
      ),
    }
  }), [currentBlank, list.byId, orderBy, orderState, rankOf, sessionOrderByAccount, workspaces])
  const orderedUngroupedSessionIds = useMemo(() => {
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(ungroupedMemberIds, list.byId, rankOf)
      : reconcileManualOrder(ungroupedMemberIds, sessionOrderByAccount[UNGROUPED_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && ungroupedMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, list.byId, orderBy, orderState, rankOf, sessionOrderByAccount, ungroupedMemberIds])
  const orderedFlatSessionIds = useMemo(() => {
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(flatMemberIds, list.byId, rankOf)
      : reconcileManualOrder(flatMemberIds, sessionOrderByAccount[FLAT_SESSION_ORDER_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && flatMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, flatMemberIds, list.byId, orderBy, orderState, rankOf, sessionOrderByAccount])
  // 「最近更新」排序键是否算数：与工作区组同一口径——被归档过滤隐藏的会话、子代理与 side 会话、
  // 非当前主视图的空白会话都不抬高所在组的名次。工作组组间顺序也用它，否则一个只绑了
  // 归档会话的工作组会凭看不见的时间排到最前。
  const ranksForRecency = useMemo(() => {
    const archived = new Set<SessionId>(archivedSessionIds)
    return (id: SessionId): boolean => {
      const session = list.byId[id]
      if (session === undefined || session.origin === 'subagent' || session.origin === 'side') return false
      if (session.blank && session.id !== mainSessionId) return false
      switch (archivedFilter) {
        case 'only': return archived.has(id)
        case 'show': return true
        default: return !archived.has(id)
      }
    }
  }, [archivedFilter, archivedSessionIds, list.byId, mainSessionId])
  // 工作区组自己的行：可见、且没被工作组认领。组间名次只按这些行算——被认领的会话已经让给
  // 工作组那一行，它不该再用时间抬升原工作区，也不该让原工作区在名称筛选里留下一个空行。
  const countsInWorkspace = useMemo(
    () => (id: SessionId): boolean => ranksForRecency(id) && !claimedByProfile.has(id),
    [claimedByProfile, ranksForRecency],
  )
  // 工作组行：成员的排序口径与其他组一致（最近更新 / 手动），组之间按「最近有活动」排——
  // 空工作组排在最后但照常显示。工作组不参与工作区拖拽排序，所以组间顺序不接受手动指定。
  const orderedProfiles = useMemo<ProfileGroupInput[]>(() => {
    const rows = profileViews.map((profile) => {
      const memberIds = boundByProfile.get(profile.id) ?? []
      const baseOrder = orderBy === 'updated'
        ? orderByRecency(memberIds, list.byId, rankOf)
        : reconcileManualOrder(memberIds, sessionOrderByAccount[profileGroupKey(profile.id)], list.byId, orderState)
      return {
        id: profile.id,
        name: profile.name,
        root: profile.root,
        sessionIds: pinCurrentBlank(
          baseOrder,
          currentBlank !== undefined && memberIds.includes(currentBlank) ? currentBlank : undefined,
        ),
      }
    })
    // 工作组的名次按它自己的绑定成员算（绑定成员本身就是它自己的行），空组垫底。
    return rows
      .map((row, index) => ({ row, index, at: newestGroupRecency(row.sessionIds, list.byId, ranksForRecency, rankOf) }))
      .sort((left, right) => (right.at - left.at) || (left.index - right.index))
      .map(entry => entry.row)
  }, [boundByProfile, currentBlank, list.byId, orderBy, orderState, profileViews, rankOf, ranksForRecency, sessionOrderByAccount])
  // Requirement: grouping "by workspace" with ordering "recently updated" ranks
  // the Workspaces themselves by their newest Session — the durable registry
  // order is the drag/manual order and stays untouched. Only Sessions the tree
  // would actually show count: a Workspace whose Sessions are all hidden by the
  // archived filter reads as empty and trails every Workspace that has a
  // visible one (its hidden timestamps must not lift it), and ties keep the
  // registry order. 被工作组认领的会话同样不算：它们已经画在工作组那一行下面。
  const orderedWorkspaceGroups = useMemo(() => {
    if (groupBy !== 'workspace' || orderBy !== 'updated') return orderedWorkspaces
    const newestOf = (workspace: { readonly sessionIds: readonly SessionId[] }): number =>
      // Same recency the row shows (newest activity event), not the turn start;
      // a frozen snapshot keeps the Workspace order still under the pointer.
      newestGroupRecency(workspace.sessionIds, list.byId, countsInWorkspace, rankOf)
    return [...orderedWorkspaces].sort((a, b) => newestOf(b) - newestOf(a))
  }, [countsInWorkspace, groupBy, list.byId, orderBy, orderedWorkspaces, rankOf])
  /**
   * 工作组与工作区共用的一份组顺序:各按自己画出来的行的最近活动比(工作组算绑定成员,
   * 工作区算排除被认领后的行),没有可算行的组——空工作组、只剩被认领或归档会话的工作区
   * ——一起垫底。工作组行不能拖动排序,只按同类之间排的话它只能整段插在工作区行之前,
   * 一个只绑着旧会话的组就会一直占着列表最上面;合排之后它才落回自己的时间段。
   * 手动排序下工作区先后是用户拖出来的,不参与合排。
   */
  const unifiedGroupOrder = useMemo<readonly string[] | undefined>(() => {
    if (groupBy !== 'workspace' || orderBy !== 'updated') return undefined
    return orderGroupsByRecency([
      ...orderedWorkspaceGroups.map(workspace => ({
        key: workspace.workspaceId,
        memberIds: workspace.sessionIds,
        counts: countsInWorkspace,
      })),
      ...profileViews.map(profile => ({
        key: profileGroupKey(profile.id),
        memberIds: boundByProfile.get(profile.id) ?? [],
        counts: ranksForRecency,
      })),
    ], list.byId, rankOf)
  }, [
    boundByProfile, countsInWorkspace, groupBy, list.byId, orderBy,
    orderedWorkspaceGroups, profileViews, rankOf, ranksForRecency,
  ])
  // The persistent name filter: workspaces and Sessions, tree shape preserved.
  const [filterQuery, setFilterQuery] = useState('')
  // The persistent filter keeps the current tree shape: a Workspace or 工作组 survives
  // when its own name matches (all of its Sessions stay) or when at least one
  // of its Sessions matches (only matching rows stay). The Ungrouped group
  // follows its own label and its matching loose Sessions.
  const filterText = filterQuery.trim().toLowerCase()
  const filterView = useMemo(() => {
    if (filterText === '') return null
    const matches = (text: string | undefined): boolean => (text ?? '').toLowerCase().includes(filterText)
    const keep = new Set<SessionId>()
    for (const id of list.ids) {
      const session = list.byId[id]
      if (session !== undefined && matches(session.title)) keep.add(id)
    }
    const namedWorkspaces = new Set<string>()
    // 工作区行只认工作区名：工作组是独立的一行，名字不再借给目录行。
    for (const workspace of orderedWorkspaceGroups) {
      if (!matches(workspace.title)) continue
      namedWorkspaces.add(workspace.workspaceId)
      for (const id of workspace.sessionIds) {
        if (list.byId[id] !== undefined) keep.add(id)
      }
    }
    const namedProfiles = new Set<string>()
    for (const profile of orderedProfiles) {
      if (!matches(profile.name)) continue
      namedProfiles.add(profile.id)
      for (const id of profile.sessionIds) {
        if (list.byId[id] !== undefined) keep.add(id)
      }
    }
    // 未分组那一段的成员：既不在工作区里、也没被工作组绑定。
    const bound = new Set<SessionId>(orderedProfiles.flatMap(profile => profile.sessionIds))
    const accounted = new Set<SessionId>(orderedWorkspaceGroups.flatMap(workspace => workspace.sessionIds))
    if (matches(t('group.ungrouped'))) {
      for (const id of list.ids) {
        if (!accounted.has(id) && !bound.has(id)) keep.add(id)
      }
    }
    return { keep, namedWorkspaces, namedProfiles }
  }, [filterText, list, orderedProfiles, orderedWorkspaceGroups, t])
  // A filtered Session list: rows outside the match set never reach the tree,
  // so a Workspace's collapsed count and its expanded rows agree.
  const viewList = useMemo(() => {
    if (filterView === null) return list
    const ids = list.ids.filter(id => filterView.keep.has(id))
    return {
      ...list,
      ids,
      byId: Object.fromEntries(ids.map(id => [id, list.byId[id]])),
    }
  }, [filterView, list])
  const visibleWorkspaces = useMemo(() => {
    if (filterView !== null) {
      // 名称筛选期间绕过空项目过滤：没有会话的项目也要能按名字被搜到。
      return orderedWorkspaceGroups.filter(workspace => filterView.namedWorkspaces.has(workspace.workspaceId)
        || workspace.sessionIds.some(id => filterView.keep.has(id) && countsInWorkspace(id)))
    }
    return hideEmptyProjects
      ? dropEmptyProjectGroups(orderedWorkspaceGroups, countsInWorkspace)
      : orderedWorkspaceGroups
  }, [countsInWorkspace, filterView, hideEmptyProjects, orderedWorkspaceGroups])
  const visibleUngroupedSessionIds = useMemo(() => filterView === null
    ? orderedUngroupedSessionIds
    : orderedUngroupedSessionIds.filter(id => filterView.keep.has(id)), [filterView, orderedUngroupedSessionIds])
  const visibleProfiles = useMemo(() => {
    if (filterView !== null) {
      // 与工作区同一口径：名称筛选期间空工作组也照常参与。
      return orderedProfiles.filter(profile => filterView.namedProfiles.has(profile.id)
        || profile.sessionIds.some(id => filterView.keep.has(id)))
    }
    return hideEmptyProjects ? dropEmptyProjectGroups(orderedProfiles, ranksForRecency) : orderedProfiles
  }, [filterView, hideEmptyProjects, orderedProfiles, ranksForRecency])
  const visibleFlatSessionIds = useMemo(() => filterView === null
    ? orderedFlatSessionIds
    : orderedFlatSessionIds.filter(id => filterView.keep.has(id)), [filterView, orderedFlatSessionIds])
  // One no-match line replaces the ordinary empty copy while the filter is on.
  const emptyNotice = filterText === '' ? undefined : tFilter('filter.noMatch')
  // 视图过滤值一变就换 AnimatedRows 的键：整行消失不该播位移动画（与归档过滤切换同口径）。
  const viewResetKey = `${groupBy}/${orderBy}/${archivedFilter}/${hideEmptyProjects ? 'hide-empty' : 'all-projects'}`
  const activeSessionOrders = useMemo<Readonly<Record<string, readonly SessionId[]>>>(() => Object.fromEntries([
    ...orderedWorkspaces.map(workspace => [workspace.workspaceId, workspace.sessionIds] as const),
    ...orderedProfiles.map(profile => [profileGroupKey(profile.id), profile.sessionIds] as const),
    [UNGROUPED_KEY, orderedUngroupedSessionIds] as const,
    [FLAT_SESSION_ORDER_KEY, orderedFlatSessionIds] as const,
  ]), [orderedFlatSessionIds, orderedProfiles, orderedUngroupedSessionIds, orderedWorkspaces])
  useEffect(() => {
    if (workspacePhase !== 'ready') return
    actions.retainAccountKeys([
      UNGROUPED_KEY,
      FLAT_SESSION_ORDER_KEY,
      ...workspaces.map(workspace => workspace.workspaceId),
      ...profileViews.map(profile => profileGroupKey(profile.id)),
    ])
  }, [actions.retainAccountKeys, profileViews, workspacePhase, workspaces])
  useEffect(() => {
    if (list.phase !== 'ready' || workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    // A first prompt can end blank pinning before the Workspace baseline arrives.
    // Preserve saved members until that baseline can establish departures.
    const changed: Record<string, readonly string[]> = {}
    for (const [key, ids] of Object.entries(activeSessionOrders)) {
      if (key !== FLAT_SESSION_ORDER_KEY && workspacePhase !== 'ready') continue
      const saved = sessionOrderByAccount[key] ?? []
      if (ids[0] !== currentBlank || saved[0] === currentBlank) continue
      changed[key] = [currentBlank, ...saved.filter(id => id !== currentBlank)]
    }
    if (Object.keys(changed).length > 0) actions.syncSessionOrders(changed)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspacePhase,
    workspaceReady,
  ])
  useEffect(() => {
    if (list.phase !== 'ready' || !workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    const moved = Object.entries(activeSessionOrders).some(([key, ids]) =>
      ids[0] === currentBlank && sessionOrderByAccount[key]?.[0] !== currentBlank)
    if (moved) actions.syncSessionOrders(activeSessionOrders)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspaceReady,
  ])
  const saveSessionOrder = (accountKey: string, order: readonly string[]): void => {
    actions.setSessionOrder(accountKey, order, activeSessionOrders)
  }
  /** 被绑定会话 → 工作组名：搜索结果行的归属列与查询都按它，跟侧栏看见的一致。 */
  const profileNameBySession = useMemo(() => {
    const names = new Map<SessionId, string>()
    for (const profile of orderedProfiles) {
      for (const id of profile.sessionIds) names.set(id, profile.name)
    }
    return names
  }, [orderedProfiles])
  const [profileError, setProfileError] = useState<string | null>(null)
  // 非目录流路径（工作组主目录 / 新会话继承）的安装目录确认，由本组件挂载的对话框应答。
  const installationConfirmPath = useSyncExternalStore(
    subscribeInstallationDirectoryConfirm,
    pendingInstallationDirectoryConfirm,
    () => null,
  )
  // 创建迟迟不回 id 时别一直按「当前空白会话」推断：超时撤掉，之后只认 beforeOpen 给
  // 出的精确 id（它一到就带 id，正常路径根本走不到这里）。
  useEffect(() => {
    if (startingProfile === null) return
    const timer = window.setTimeout(() => {
      setStartingProfile(current => (current === startingProfile ? null : current))
    }, PROFILE_START_TIMEOUT_MS)
    return () => { window.clearTimeout(timer) }
  }, [startingProfile])
  /**
   * 在工作组的默认主目录里新建会话，并让它第一次画出来就在该工作组下面。
   *
   * 归属只认 Host 绑定，而写绑定要一次 HTTP 往返；所以先在本机认领、同时立刻写绑定。
   * 会话 id 由 `beforeOpen` 在它成为主视图之前给出——此刻空白会话还没画行（空白会话
   * 只有在自己是主视图时才显示），第一帧就是对的，不会先出现在工作区下面再跳过来。
   * 默认主目录没有对应的工作区记录时（工作区被删）先补建一个——会话必须有个宿主目录。
   */
  const startProfileSession = (profile: WorkspaceProfileView): void => {
    const clearStarting = (): void => {
      setStartingProfile(current => (current !== null && current.profileId === profile.id ? null : current))
    }
    const launch = async (): Promise<void> => {
      let workspace = storedWorkspaces.find(candidate => samePath(candidate.path, profile.root))
      if (workspace === undefined) {
        try {
          const adopted = await createWorkspaceAcceptingInstallation(input => createWorkspace(input), profile.root)
          if (adopted === undefined) return
          workspace = adopted
        } catch (error) {
          setProfileError(`默认主目录打不开：${(error as Error).message || String(error)}`)
          return
        }
      }
      setProfileError(null)
      actions.setGroupExpanded(profileGroupKey(profile.id), true)
      setStartingProfile({ profileId: profile.id, root: profile.root })
      try {
        await openWorkspace(workspace.workspaceId, (sessionId) => {
          const owner = claimProfileSession(sessionId, profile.id)
          void bindProfileSession(sessionId, profile.id).then((message) => {
            if (message === null) return
            // 绑定失败：撤回认领（行回到它真正所属的工作区），并报 Host 原文。
            releaseProfileSession(sessionId, owner)
            setProfileError(message)
          })
        })
      } catch (error) {
        setProfileError(`新建会话失败：${(error as Error).message || String(error)}`)
      } finally {
        clearStarting()
      }
    }
    void launch()
  }
  const startProfileById = (profileId: string): void => {
    const profile = profileViews.find(candidate => candidate.id === profileId)
    if (profile !== undefined) startProfileSession(profile)
  }
  // The query outlives the tree and the input (both wide-only) so collapsing
  // does not silently drop an in-progress filter.
  const [query, setQuery] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [searchSpacingMotionEnabled, setSearchSpacingMotionEnabled] = useState(false)
  const [searchOnExpand, setSearchOnExpand] = useState(false)
  // 宿主的 session.search（Ctrl+K）改成聚焦常驻名称筛选框：请求只驱动聚焦，不再展开
  // 全文本会话搜索。rail/收起态下先展开侧栏，聚焦要等 wide 落地，用一次性标志接力。
  const [filterOnExpand, setFilterOnExpand] = useState(false)
  const [filterFocusRequest, setFilterFocusRequest] = useState(0)
  // Search gestures animate spacing; entering wide layout from the rail lands at its final geometry.
  if (!wide && searchSpacingMotionEnabled) setSearchSpacingMotionEnabled(false)
  const changeSearchExpanded = (expanded: boolean): void => {
    setSearchSpacingMotionEnabled(wide)
    setSearchExpanded(expanded)
  }
  const [revealSessionId, setRevealSessionId] = useState<SessionId | undefined>(undefined)
  const normalizedQuery = sanitizeSearchQuery(query).trim()
  const [remoteSearch, setRemoteSearch] = useState<RemoteSearchState>({
    query: '',
    status: 'idle',
    items: [],
    hasMore: false,
  })
  const searchRoot = useRef<HTMLDivElement | null>(null)
  const searchInput = useRef<HTMLInputElement | null>(null)
  const filterInput = useRef<HTMLInputElement | null>(null)
  // The list area is this section's own vertical scroller; the sidebar hands wheel
  // scrolling over its viewport to it once the navigation has moved away.
  // Older shells (this plugin's target build) do not publish the slot-level
  // scroller hook yet; the section then simply keeps its own scrolling.
  const sectionScroller = typeof useSectionScroller === 'function' ? useSectionScroller() : undefined
  const bindScrollerRef = sectionScroller?.bindScrollerRef
  // 浏览区自己量「导航视口剩下的高度」并成为唯一滚动体（见 useAvailableHeight）。
  const rootRef = useRef<HTMLDivElement | null>(null)
  useAvailableHeight(rootRef, wide)
  const focusSearch = useCallback(() => {
    searchInput.current?.focus({ preventScroll: true })
  }, [])
  const focusFilter = useCallback(() => {
    filterInput.current?.focus({ preventScroll: true })
  }, [])
  // The directory-pick popover anchors on the manage-menu button (the add
  // action lives inside that menu now); same popover in wide and rail states.
  const wsPickerOpen = shortcutState.addRequested
  const manageButtonRef = useRef<HTMLButtonElement>(null)
  const pickFlow = useRef<WorkspacePickFlowHandle>(null)
  // 标题栏动作槽位取得目录后走选择流程的同一接纳路径；浏览区已卸载时加不来任何东西。
  const addWorkspace = useCallback(async (path: string): Promise<boolean> => await pickFlow.current?.adopt(path) ?? false, [])
  const workspaceActionRequest = useWorkspaceActionRequest(value => value)

  const openSearchResult = (sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    setRevealSessionId(sessionId)
    setQuery('')
    changeSearchExpanded(false)
    open(sessionId)
  }
  const acknowledgeSessionReveal = (sessionId: SessionId): void => {
    setRevealSessionId(current => current === sessionId ? undefined : current)
  }
  useEffect(() => {
    if (normalizedQuery !== '') setRevealSessionId(undefined)
  }, [normalizedQuery])

  // Rail search = expand + land in the search box: the flag arms before the
  // expand request; once the shell flips wide the input mounts and takes focus.
  useEffect(() => {
    if (wide && searchOnExpand) {
      const timer = window.setTimeout(() => {
        focusSearch()
        setSearchOnExpand(false)
      }, EXPAND_SLIDE_MS)
      return () => { window.clearTimeout(timer) }
    }
  }, [wide, searchOnExpand, focusSearch])
  useEffect(() => {
    if (shortcutState.searchRequest === 0) return
    closeAddWorkspace()
    // 全文本搜索正开着时它占着标题栏：先收起并清掉查询，否则列表还停在搜索结果上。
    changeSearchExpanded(false)
    setQuery('')
    if (!wide) {
      setFilterOnExpand(true)
      expandSidebar()
      return
    }
    setFilterFocusRequest(request => request + 1)
  }, [shortcutState.searchRequest])

  // 收起态按 session.search：展开落地后再聚焦筛选框（先等侧栏滑开，聚焦不打断动画）。
  useEffect(() => {
    if (!wide || !filterOnExpand) return
    const timer = window.setTimeout(() => {
      focusFilter()
      setFilterOnExpand(false)
    }, EXPAND_SLIDE_MS)
    return () => { window.clearTimeout(timer) }
  }, [wide, filterOnExpand, focusFilter])

  // 聚焦请求消费一次即清：筛选框要等全文本搜索收起后才挂回标题栏，所以搜索态变化也触发一次。
  useEffect(() => {
    if (filterFocusRequest === 0) return
    const input = filterInput.current
    if (input === null) return
    setFilterFocusRequest(0)
    focusFilter()
  }, [filterFocusRequest, searchExpanded, focusFilter])

  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    focusSearch()
  }, [wide, searchExpanded, searchOnExpand, focusSearch])

  // Outside-click dismissal stays off while the rail gesture is in flight
  // (searchOnExpand): the rail click flips the shell wide and mounts this
  // listener during its own dispatch, then keeps bubbling to document with
  // the now-unmounted rail button as its target — outside searchRoot, so the
  // listener would dismiss the search that click just opened.
  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    const onClick = (event: MouseEvent): void => {
      if (searchRoot.current?.contains(event.target as Node) === true) return
      searchInput.current?.blur()
      if (normalizedQuery !== '') return
      changeSearchExpanded(false)
    }
    document.addEventListener('click', onClick)
    return () => { document.removeEventListener('click', onClick) }
  }, [normalizedQuery, wide, searchExpanded, searchOnExpand])

  useEffect(() => {
    if (normalizedQuery === '') {
      setRemoteSearch({ query: '', status: 'idle', items: [], hasMore: false })
      return
    }
    const controller = new AbortController()
    setRemoteSearch({
      query: normalizedQuery,
      status: 'loading',
      items: [],
      hasMore: false,
    })
    const timer = window.setTimeout(() => {
      void (async () => {
        const items: SessionSearchResultItem[] = []
        let finished = false
        try {
          // DSH 0.4.0-alpha.2+ streams search hits; `archived: 'include'` preserves the
          // previous unary `session/search` behavior of returning archived matches too.
          for await (const frame of searchSessions({ query: normalizedQuery, archived: 'include' }, controller.signal)) {
            if (controller.signal.aborted) return
            if (frame.type === 'matches') {
              items.push(...frame.items)
              setRemoteSearch({
                query: normalizedQuery,
                status: 'loading',
                items: [...items],
                hasMore: false,
              })
            } else {
              finished = true
              setRemoteSearch({
                query: normalizedQuery,
                status: 'ready',
                items: [...items],
                hasMore: frame.hasMore,
              })
            }
          }
          if (!controller.signal.aborted && !finished) {
            setRemoteSearch({
              query: normalizedQuery,
              status: 'ready',
              items: [...items],
              hasMore: false,
            })
          }
        } catch {
          if (controller.signal.aborted) return
          setRemoteSearch({
            query: normalizedQuery,
            status: 'error',
            items: [],
            hasMore: false,
          })
        }
      })()
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [normalizedQuery, searchSessions])

  // The search results' restore button; the row actions own the rest of the
  // Session verbs as slot entries.
  const onSessionUnarchive = (sessionId: SessionNode['id']) => {
    unarchiveSession(sessionId).catch((reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
    })
  }
  // 标题栏的「折叠全部」：工作区、工作组与未分组组逐键写显式 false。不能删键——组键
  // 缺省时按树结构决定展开（树祖先缺省展开），删键等于回到缺省而不是收起；显式 false
  // 也让折叠意图跨重载保留。会话水位由树自己消费 watermarkResetRequest 清掉。
  const [watermarkResetRequest, setWatermarkResetRequest] = useState(0)
  const collapseAllGroups = (): void => {
    for (const workspace of workspaces) actions.setGroupExpanded(workspace.workspaceId, false)
    for (const profile of profileViews) actions.setGroupExpanded(profileGroupKey(profile.id), false)
    actions.setGroupExpanded(UNGROUPED_KEY, false)
    setWatermarkResetRequest(request => request + 1)
    // 组多时折叠后列表仍可能高于一屏：停在原处会看到收起后的中间一段，而「折叠全部」的
    // 语义是从头看总览，所以把唯一的滚动体（listArea）直接归零。rail 下它不滚，归零无害。
    rootRef.current?.querySelector<HTMLElement>('[data-sidebar-list-area]')?.scrollTo({ top: 0 })
  }
  return (
    <div
      ref={rootRef}
      className={clsx(css.root, !wide && css.rail)}
      data-sort-frozen={frozenRanks === null ? undefined : 'true'}
      onPointerEnter={holdSortOrder}
      onPointerLeave={releaseSortOrder}
    >
      <div className={clsx(css.sectionHeader, wide && searchSpacingMotionEnabled && css.searchSpacingMotion)} data-sidebar-workspace-header="">
        {wide && (
          <span className={clsx(css.sectionLabel, css.wide, searchExpanded && css.sectionLabelHidden)}>
            {groupBy === 'flat' ? t('section.sessions') : t('section.workspaces')}
          </span>
        )}
        {/* Persistent name filter: always mounted beside the search control while
            the header has room, and yielding the row to the search box once that
            one expands (the two inputs never compete for the same header). */}
        {wide && !searchExpanded && (
          <div className={css.filterSlot}>
            <input
              ref={filterInput}
              className={css.filterInput}
              type="text"
              value={filterQuery}
              placeholder={tFilter('filter.placeholder')}
              aria-label={tFilter('filter.placeholder')}
              aria-keyshortcuts={searchShortcut?.aria}
              maxLength={SEARCH_QUERY_MAX_CODE_UNITS}
              onChange={(e) => { setFilterQuery(e.target.value) }}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.stopPropagation()
                setFilterQuery('')
              }}
            />
            {filterQuery !== '' && (
              <button
                type="button"
                className={css.filterClear}
                aria-label={tFilter('filter.clear')}
                onClick={() => { setFilterQuery('') }}
              >
                <IconCloseFillRegular />
              </button>
            )}
          </div>
        )}
        {wide && searchExpanded && (
          <div className={css.searchSlot}>
            <div
              ref={searchRoot}
              className={clsx(css.search, css.searchExpanded)}
              onClick={() => {
                closeAddWorkspace()
                focusSearch()
              }}
            >
              <button
                type="button"
                className={css.searchButton}
                aria-label={t('search.sessions.aria')}
                onClick={() => {
                  focusSearch()
                }}
              >
                <IconSearchOutlineRegular size={11} />
              </button>
              <input
                ref={searchInput}
                className={css.searchInput}
                type="text"
                placeholder={t('search.placeholder')}
                maxLength={SEARCH_QUERY_MAX_CODE_UNITS}
                value={query}
                tabIndex={searchExpanded ? 0 : -1}
                onChange={(e) => { setQuery(sanitizeSearchQuery(e.target.value)) }}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return
                  setQuery('')
                  changeSearchExpanded(false)
                }}
              />
              {searchExpanded && (
                <button
                  type="button"
                  className={css.clearButton}
                  aria-label={t('search.clear')}
                  onClick={(e) => {
                    e.stopPropagation()
                    setQuery('')
                    changeSearchExpanded(false)
                  }}
                >
                  <IconCloseFillRegular />
                </button>
              )}
            </div>
          </div>
        )}
        <div className={clsx(css.headerActions, wide && searchExpanded && css.headerActionsHidden)}>
          {/* 折叠全部排在视图选项左侧：先收成行看总览，再进视图选项调分组/排序。 */}
          {wide && groupBy !== 'flat' && (
            <Tooltip label={tFilter('header.collapseAll')} side="bottom" delayMs={500} portal>
              <button
                type="button"
                className={css.headerButton}
                aria-label={tFilter('header.collapseAll')}
                onClick={collapseAllGroups}
              >
                <CollapseAllIcon size={16} />
              </button>
            </Tooltip>
          )}
          {wide && (
            <ViewOptionsMenu
              groupBy={groupBy}
              orderBy={orderBy}
              archivedFilter={archivedFilter}
              hideEmptyProjects={hideEmptyProjects}
              onGroupPick={actions.setGroupBy}
              onOrderPick={(mode) => { actions.setOrderBy(mode, activeSessionOrders) }}
              onArchivedFilterPick={actions.setArchivedFilter}
              onHideEmptyProjectsChange={changeHideEmptyProjects}
              t={t}
              tFilter={tFilter}
            />
          )}
          {/* 添加工作区、配置工作组与整栏快速归档收进一个「管理项目」菜单：三件事
              都是对侧栏里的项目做点什么，各占一个图标会把标题栏撑满。 */}
          <ManageMenu
            wide={wide}
            addAvailable={directoryFlowAvailable}
            addShortcut={addShortcut}
            archiveLabel={tFilter('menu.archive')}
            t={t}
            onAdd={requestAddWorkspace}
            onConfigureWorkgroups={() => { openProfiles() }}
            onArchive={() => { openArchive({ kind: 'all' }) }}
            buttonRef={manageButtonRef}
          />
        </div>
        {/* 上游 0.3.0+ 的标题栏动作槽位：有注册项才渲染，位于标题栏动作簇之后。 */}
        {headerActions > 0 && (
          <div
            className={clsx(css.headerActionList, searchExpanded && css.headerActionListHidden)}
            style={{ '--workspace-header-action-count': headerActions } as CSSProperties}
          >
            {renderSlot('sidebar.workspaces.header.action', { busy: shortcutState.directoryBusy, addWorkspace })}
          </div>
        )}
        {/* Add flow + its error dialog (same package — direct composition). */}
        <WorkspacePickFlow
          t={t}
          open={wsPickerOpen}
          anchorRef={manageButtonRef}
          useWorkspaces={useWorkspaces}
          createWorkspace={createWorkspace}
          useDirectoryFlow={useDirectoryFlow}
          renderDirectoryFlow={owner => renderSlot('sidebar.workspaces.directoryFlow', owner)}
          addOnly
          ref={pickFlow}
          onBusyChange={setDirectoryBusy}
          side="right"
          onPick={(workspaceId) => {
            closeAddWorkspace()
            startSession(workspaceId, { clearPreviousDraft: false })
          }}
          onClose={() => { closeAddWorkspace() }}
        />
      </div>

      {/* 从工作组新建会话失败时的行内提示：行上的按钮没有对话框可挂错误原文。 */}
      {profileError !== null && (
        <div className={css.profileError} role="alert" onClick={() => { setProfileError(null) }}>
          {profileError}
        </div>
      )}

      {installationConfirmPath !== null && (
        <InstallationDirectoryDialog
          t={t}
          title={t('installationDirectory.title')}
          chooseAgain={false}
          flowAvailable={false}
          onProceed={() => { answerInstallationDirectoryConfirm(true) }}
          onChooseAgain={() => {}}
          onDecline={() => { answerInstallationDirectoryConfirm(false) }}
        />
      )}

      {/* The collapsed rail keeps the full-text search as its own 36px control.
          Its request is local: the host's session.search command now focuses the
          persistent name filter, so the command no longer opens this search. */}
      {!wide && <div className={css.search}>
        <Tooltip label={t('search')} portal>
          <button
            type="button"
            className={css.searchButton}
            aria-label={t('search.sessions.aria')}
            onClick={() => {
              changeSearchExpanded(true)
              setSearchOnExpand(true)
              expandSidebar()
            }}
          >
            <IconSearchOutlineRegular size={18} />
          </button>
        </Tooltip>
      </div>}

      {/* Always-mounted seat keeps the region's flex slot while the list
          itself is wide-only. */}
      <div ref={wide ? bindScrollerRef : undefined} className={css.listArea} data-sidebar-list-area="">
        {wide && (normalizedQuery !== ''
          ? (
            <SearchResults
              usePanelInfo={usePanelInfo}
              useSessionAccess={useSessionAccess}
              useSessions={useSessions}
              useSessionStatus={useSessionStatus}
              open={openSearchResult}
              onUnarchive={onSessionUnarchive}
              workspaces={workspaces}
              archivedSessionIds={archivedSessionIds}
              archivedFilter={archivedFilter}
              query={normalizedQuery}
              remote={remoteSearch}
              resultLimit={searchResultLimit}
              t={t}
              tFilter={tFilter}
              seenAborts={seenAborts}
              seenCompletions={seenCompletions}
              profileNames={profileNameBySession}
            />
          )
          : groupBy === 'flat'
            ? (
              <FlatList
                useSessionAccess={useSessionAccess}
                usePanelInfo={usePanelInfo}
                list={viewList}
                sessionIds={visibleFlatSessionIds}
                rowState={rowState}
                onLeaveArchivedOnly={leaveArchivedOnly}
                emptyNotice={emptyNotice}
                workspaceReady={workspaceReady}
                animationResetKey={viewResetKey}
                useSessionStatus={useSessionStatus}
                open={guardedOpen}
                onSessionRenameRequest={requestSessionRename}
                renderSlot={renderSlot}
                renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                useContextMenuOpener={useContextMenuOpener} useContextMenuTarget={useContextMenuTarget}
                setSessionOrder={saveSessionOrder}
                revealSessionId={revealSessionId}
                onSessionRevealed={acknowledgeSessionReveal}
                home={home}
                t={t}
                tFilter={tFilter}
              />
            )
            : (
              <SessionTree
                useRemoteAccess={useRemoteAccess}
                useSessionAccess={useSessionAccess}
                useWorkspaceAccess={useWorkspaceAccess}
                usePanelInfo={usePanelInfo}
                list={viewList}
                shortcuts={shortcuts}
                useSessionStatus={useSessionStatus}
                onSessionRenameRequest={requestSessionRename}
                renderSlot={renderSlot}
                renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                useContextMenuOpener={useContextMenuOpener} useContextMenuTarget={useContextMenuTarget}
                workspaces={visibleWorkspaces}
                profiles={visibleProfiles}
                display={display}
                groupOrder={unifiedGroupOrder}
                ungroupedSessionIds={visibleUngroupedSessionIds}
                emptyNotice={emptyNotice}
                workspaceReady={workspaceReady}
                nestWorkspaces={groupBy === 'workspace-tree'}
                animationResetKey={viewResetKey}
                watermarkResetRequest={watermarkResetRequest}
                groupExpansion={groupExpansion}
                setGroupExpanded={actions.setGroupExpanded}
                setSessionOrder={saveSessionOrder}
                rowState={rowState}
                onLeaveArchivedOnly={leaveArchivedOnly}
                startSession={startSession}
                open={guardedOpen}
                insertWorkspaceBefore={insertWorkspaceBefore}
                revealSessionId={revealSessionId}
                onSessionRevealed={acknowledgeSessionReveal}
                home={home}
                t={t}
                tFilter={tFilter}
                onCreateInProfile={startProfileById}
                onMarkGroupRead={markGroupRead}
              />
            ))}
      </div>

      {workspaceActionRequest !== null && <WorkspaceDialogs key={`${workspaceActionRequest.action}/${workspaceActionRequest.workspaceId}`}
        request={workspaceActionRequest} workspaces={workspaces} renameWorkspace={renameWorkspace} deleteWorkspace={deleteWorkspace}
        settleWorkspaceAction={settleWorkspaceAction} t={t} />}
      {/* 工作组：常驻挂载，可见性由模块状态控制（标题栏、工作组行与会话行菜单共用）。 */}
      <ProfilesDialog
        workspaces={workspaceChoices}
        onStartSession={startProfileSession}
        sessionWorkspace={dialogSessionWorkspace}
        sessionTitleOf={sessionTitleOf}
      />
      {/* 快速归档：同样常驻挂载；候选会话由浏览区的快照现算，与行上显示的时间同一口径。 */}
      <ArchiveDialog sessionsOf={archiveSessionsOf} />
      {/* Git 工作树：入口在会话行菜单、新会话 hero 与会话顶部；对话框同样常驻挂载。 */}
      <WorktreeDialog />
    </div>
  )
}
