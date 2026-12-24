/**
 * Workspace browser tree row components (figma Cell set 14:3080): pure presentational —
 * all data and callbacks arrive via props. Hover swaps (folder->chevron,
 * time->ellipsis, action buttons) are CSS-only, and a session row's clipped
 * title marquees programmatically while the row is hovered. Workspace row
 * menus share captured Workspace actions with right-click. Both row types
 * render the shared `contextMenu.button` factory for their menu trigger.
 * Session hover buttons use the browser's `renderSlot` for the
 * `sidebar.workspaces.session.row.action` list. Session and Workspace
 * hover cards are suppressed while their menu is open.
 */
import { useEffect, useId, useMemo, useRef } from 'react'
import type { PointerEvent, RefObject } from 'react'
import clsx from '../vendor/cx.ts'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import {
  HoverCard, IconArchiveOutlineRegular,
  IconFolderCloseRegular, IconFolderOpenRegular,
  IconNewChatOutlineRegular, IconPinFillRegular,
  IconTriangleRightFillRegular, IconUnarchiveOutlineRegular, relativeTime, StateDot, Tooltip, useRowDragPreview,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives'
import { abbreviateHomePath } from '../vendor/workspace-path.ts'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionDragType, WorkspaceBrowserProps } from '../contract/slots.ts'
import type { ContextMenuTarget } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { projectMenuOpen, sessionMenuOpen } from '../menu-open.ts'
import type { TurnAbort } from '../../activity.ts'
import type { GroupNode, SearchResultNode, SessionNode } from '../tree.ts'
import css from './Rows.module.css'

/** Sidebar-owned layout values needed by row copies mounted outside the sidebar. */
const DRAG_PREVIEW_PROPERTIES = [
  '--dsh-sidebar-row-padding',
  '--dsh-sidebar-label-gap',
  '--dsh-sidebar-paint-inset',
] as const

/** 拖拽会话行时 dataTransfer 携带的会话 id 类型；右侧栏等投放目标按它接收。 */
const SESSION_DRAG_TYPE: SessionDragType = 'application/x-dsh-session'

/** The standard locale seat, prop-passed from the browser root. */
type RowTranslate = WorkspaceBrowserProps['t']

/** 本插件自己的文案座位:上游 workspace 字典没有异常中止这些键。 */
type RowTranslateFilter = NonNullable<WorkspaceBrowserProps['tFilter']>

/**
 * Child-seat renderer threaded from the browser root: the row's action lists,
 * its leading and trailing decorations, and its hover-card section. The leading
 * seat is rendered only while the row's primary state is idle, so a status dot and a
 * leading occupant never share the row; the hover seat only while the row's
 * card is open.
 */
type RowRenderSlots = PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
>['renderSlot']

/** Row display title: a stored title wins; blank rows without one show the localized New Session label. */
function displayTitle(node: SessionNode, t: RowTranslate): string {
  return node.title || (node.blank ? t('session.new') : t('session.untitled'))
}

/* Overflow this small hides no meaningful tail; scrolling for it reads as an
   accidental jitter, so the title stays put. */
const MIN_TITLE_REVEAL_PX = 8

/* Marquee travel speed: slow enough to read the text as it passes. */
const TITLE_MARQUEE_PX_PER_MS = 0.03

/**
 * Place the title's scroll position and publish the stylesheet's fade-mask
 * hooks: `data-scrolled` while the title has left its start (left fade) and
 * `data-clipped` while text remains beyond the right edge (right fade).
 * @param title - the row's clipping title element.
 * @param left - scroll offset in CSS pixels.
 * @param range - the title's maximum scroll offset in CSS pixels.
 */
function placeTitle(title: HTMLSpanElement, left: number, range: number): void {
  // jsdom implements no scrollTo; the lane's direct assignment is instant there
  // anyway, so both paths land on the same position.
  if (typeof title.scrollTo === 'function') title.scrollTo({ left, behavior: 'instant' })
  else title.scrollLeft = left
  if (left > 0) title.dataset.scrolled = ''
  else delete title.dataset.scrolled
  if (left < range) title.dataset.clipped = ''
  else delete title.dataset.clipped
}

/**
 * Return the title to its resting state: scrolled to the start with both fade
 * masks off, so the resting ellipsis renders at full strength.
 * @param title - the row's clipping title element.
 */
function restTitle(title: HTMLSpanElement): void {
  if (typeof title.scrollTo === 'function') title.scrollTo({ left: 0, behavior: 'instant' })
  else title.scrollLeft = 0
  delete title.dataset.scrolled
  delete title.dataset.clipped
}

/**
 * Marquee a title wider than its one-line cell while its row is hovered: the
 * title clips its own text, so entering crawls it at a constant speed until the
 * far edge (a fork's incremented title, for example) is in view, then rests
 * there under the pointer. Overflow of at most {@link MIN_TITLE_REVEAL_PX}
 * stays put — a barely-clipped title moving a few pixels reads as jitter, not a
 * reveal. Leaving returns the title to the start in one step, because the
 * resting ellipsis and the narrowed cell would otherwise meet the text while it
 * travelled back. Reduced motion jumps to the far edge instead of crawling.
 * @param title - ref to the row's clipping title element.
 * @returns stable pointer enter/leave handlers for the row.
 */
function useTitleMarquee(title: RefObject<HTMLSpanElement | null>): {
  enter: (event?: PointerEvent) => void
  leave: () => void
} {
  const frame = useRef(0)
  const revealing = useRef(false)
  useEffect(() => () => { cancelAnimationFrame(frame.current) }, [])
  return useMemo(() => ({
    enter: (event?: PointerEvent): void => {
      if (event?.pointerType === 'touch') return
      /* v8 ignore next -- defensive: the title span renders unconditionally. */
      if (title.current === null) return
      if (revealing.current) return
      revealing.current = true
      const element = title.current
      const range = element.scrollWidth - element.clientWidth
      if (range <= MIN_TITLE_REVEAL_PX) return
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        placeTitle(element, range, range)
        return
      }
      cancelAnimationFrame(frame.current)
      let previous: number | undefined
      let position = 0
      const step = (now: DOMHighResTimeStamp): void => {
        position += previous === undefined ? 0 : (now - previous) * TITLE_MARQUEE_PX_PER_MS
        previous = now
        placeTitle(element, Math.min(position, range), range)
        if (position < range) frame.current = requestAnimationFrame(step)
      }
      frame.current = requestAnimationFrame(step)
    },
    leave: (): void => {
      revealing.current = false
      cancelAnimationFrame(frame.current)
      /* v8 ignore next -- defensive: the title span renders unconditionally. */
      if (title.current === null) return
      restTitle(title.current)
    },
  }), [title])
}

/** Localized compact relative time ("刚刚"/"5分钟" in zh, "now"/"5min" in en). */
function timeLabel(updatedAt: number, now: number, t: RowTranslate): string {
  const { unit, n } = relativeTime(updatedAt, now)
  return unit === 'now' ? t('time.now') : t(`time.${unit}`, { n })
}

/** Hover-card variant: distances wrap in the ago template; the now bucket stays bare (no "now ago"). */
function hoverTimeLabel(updatedAt: number, now: number, t: RowTranslate): string {
  const { unit, n } = relativeTime(updatedAt, now)
  return unit === 'now' ? t('time.now') : t('time.ago', { t: t(`time.${unit}`, { n }) })
}

/**
 * Absolute creation time through the dictionary's date template (the message
 * clock pattern): `toLocaleString` would follow the browser language, not the
 * app locale, and produce mixed-language text after a switch.
 */
function createdLabel(createdAt: number, t: RowTranslate): string {
  const d = new Date(createdAt)
  const pad2 = (v: number): string => String(v).padStart(2, '0')
  const date = t('date.ymd', { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() })
  return t('hover.created', { time: `${date} ${pad2(d.getHours())}:${pad2(d.getMinutes())}` })
}

/** Hover-card body: workspace title, display directory path, absolute creation time. */
function WorkspaceHoverContent({ label, cwd, createdAt, t }: {
  label: string
  cwd: string | undefined
  createdAt: number
  t: RowTranslate
}) {
  return (
    <div className={css.hoverContent}>
      <div className={css.hoverTitle}>{label}</div>
      <div className={css.hoverPath}>{cwd}</div>
      <div className={css.hoverTime}>{createdLabel(createdAt, t)}</div>
    </div>
  )
}

/**
 * Row drag wiring supplied by the tree owner. `drop` reports the half of the
 * row where the pointer released so the owner can resolve an insert anchor.
 */
export interface RowDragProps {
  /** Start dragging this row. */
  start: () => void
  /** A compatible row drag is in flight. */
  active: boolean
  /** Current marker on this row: insert line above, below, or none. */
  marker: 'before' | 'after' | null
  /** Report the hovered half while a compatible drag passes over this row. */
  hover: (half: 'before' | 'after') => void
  drop: (half: 'before' | 'after') => void
  /**
   * End the drag.
   * @param claimed - 另一个投放目标已按副本接收该会话；本表丢弃插入标记。
   */
  end: (claimed: boolean) => void
}

/** Drag lifecycle owned by a workspace row; its enclosing group owns hit testing. */
interface WorkspaceRowDragProps {
  start: () => void
  end: () => void
}

/** Pointer-position half of a row (insert line above or below). */
function rowHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

/** Owner props of one Workspace header row; the access Hooks are the browser root's own standard seats. */
type ProjectRowItemProps = {
  group: GroupNode
  newShortcut?: ShortcutCatalogEntry | undefined
  containsCurrentDescendant?: boolean
  onToggle: () => void
  onCreate: () => void
  /** 组行「已读」按钮回调（无参）；缺省时不渲染按钮（没有已读记录可写的组合）。 */
  onMarkRead?: (() => void) | undefined
  /** Present only for real Workspace rows in the grouped view. */
  drag?: WorkspaceRowDragProps | undefined
  /** 该目录解析到的工作组配置；没有配置的目录为 undefined。 */
  profile?: ProjectRowProfile | undefined
  /** Host account home; POSIX home-rooted hover paths display as `~`. */
  home?: string | undefined
  t: RowTranslate
  /** 本插件自己的文案座位（fork 新增的读屏文案，上游 workspace 字典没有这些键）。 */
  tFilter: NonNullable<WorkspaceBrowserProps['tFilter']>
} & Pick<WorkspaceBrowserProps, 'useRemoteAccess' | 'useWorkspaceAccess' | 'renderFactorySlot' | 'useContextMenuOpener' | 'useContextMenuTarget' | 'useContextMenu'>

/** Which of one header row's actions the caller's access snapshot allows. */
interface ProjectRowAccess {
  readonly create: boolean
  readonly reorder: boolean
}

/**
 * 工作组行在行上的座位：标题用工作组名，首格换成双文件夹图标。行上的操作收进宿主的
 * `...` 菜单（与宿主工作区行同一个触发器与覆盖层）：编辑这份配置、按时间归档。
 */
interface ProjectRowProfile {
  /** 工作组的展示名（与目录名脱钩）。 */
  readonly name: string
}

/**
 * Project (workspace) header row: folder + title;
 * hover reveals the chevron and create button, and dwelling on a real
 * Workspace shows its hover card (the ungrouped bucket has none).
 * `containsCurrent` arrives on the node (derivation fact, no renderer scan).
 * The header also carries the group's member summary: a folded group shows the
 * activity spinner where the folder glyph sits while a member's own loop runs,
 * or the background glyph when only that member's background work (subagents,
 * background tasks) still runs, and badges count the members waiting for the
 * user and the completions it has not shown.
 * Create and drag follow the Workspace access snapshot. Menu providers own
 * their access checks; the ungrouped bucket has no Workspace menu.
 * @param props.group - derived group node.
 * @param props.containsCurrentDescendant - highlight an ancestor even when its subtree is collapsed.
 * @param props.onToggle - expand/collapse the group.
 * @param props.onCreate - start a frontend Session inside this Workspace.
 * @param props.drag - optional workspace-row drag wiring.
 * @param props.home - host account home for POSIX hover-path abbreviation.
 * @param props.t - the browser root's locale seat.
 * @returns the row element.
 */
export function ProjectRowItem(props: ProjectRowItemProps) {
  const workspaceId = props.group.workspaceId
  // 工作组行没有宿主工作区资源：新建会话的权限按全局资源问，也不参与拖拽排序。
  if (props.group.profileId !== undefined) {
    return <ProjectRow {...props} access={{ create: props.useRemoteAccess('session/create'), reorder: false }} />
  }
  return workspaceId === undefined
    ? <UngroupedProjectRow {...props} />
    : <WorkspaceProjectRow {...props} workspaceId={workspaceId} />
}

/** The ungrouped bucket's header: no Workspace resource, so starting a Session there asks the global resource. */
function UngroupedProjectRow(props: ProjectRowItemProps) {
  const create = props.useRemoteAccess('session/create')
  return <ProjectRow {...props} access={{ create, reorder: false }} />
}

/** A real Workspace's header: every action asks that Workspace's resource. */
function WorkspaceProjectRow({ workspaceId, ...props }: ProjectRowItemProps & { workspaceId: WorkspaceId }) {
  const { useWorkspaceAccess } = props
  const access: ProjectRowAccess = {
    create: useWorkspaceAccess(workspaceId, 'session/create'),
    reorder: useWorkspaceAccess(workspaceId, 'workspace/insertBefore'),
  }
  return <ProjectRow {...props} access={access} />
}

function ProjectRow({
  group, containsCurrentDescendant = false, onToggle, onCreate, onMarkRead, drag: offeredDrag, home, newShortcut, t, tFilter, access,
  profile, renderFactorySlot, useContextMenuOpener, useContextMenuTarget, useContextMenu,
}: ProjectRowItemProps & { access: ProjectRowAccess }) {
  const { getTriggerProps } = useContextMenu()
  const drag = access.reorder ? offeredDrag : undefined
  const row = group
  // 工作组行的名字来自配置本身（与目录名脱钩）；未配置的目录仍显示工作区标题。
  const isProfile = row.profileId !== undefined
  const label = isProfile
    ? (profile?.name ?? row.label)
    : row.workspaceId === undefined ? t('group.ungrouped') : row.label
  const active = containsCurrentDescendant || (group.expanded && group.containsCurrent)
  // A folded group renders no Session rows, so this header carries the member
  // state they would have shown: the folder glyph becomes the activity spinner
  // while a member's own loop runs, or the background glyph when only a
  // member's background work still runs; the badges count what needs the user or
  // finished unread. An expanded group leaves the dots to its own rows.
  const summary = row.status
  const live = !row.expanded && summary.running > 0
  const backgroundLive = !row.expanded && summary.running === 0 && summary.backgroundRunning > 0
  // 菜单打开态：宿主只填一个钩子——0.3.0 给触发元素 id（行手势与 `...` 按钮共用这一个
  // id，别处打开同类目标的菜单不点亮本行），0.2.2 给打开的目标对象、按行判等（menu-open）。
  const menuOpener = useId()
  const openerMenuOpen = useContextMenuOpener?.(opener => opener === menuOpener)
  const targetMenuOpen = useContextMenuTarget?.((target: ContextMenuTarget | null) => projectMenuOpen(target, row))
  const menuOpen = openerMenuOpen ?? targetMenuOpen ?? false
  const dragPreview = useRowDragPreview(css.dragPreview as string, DRAG_PREVIEW_PROPERTIES)
  const workspaceMenuTarget = row.workspaceId !== undefined && row.cwd !== undefined
    ? { workspaceId: row.workspaceId, path: row.cwd } : undefined
  /**
   * 行右键菜单的目标：宿主工作区行用宿主自己的目标；工作组行用本插件的目标族。
   * 没有工作区也没有工作组的桶（未分组）没有菜单，右键保持宿主默认行为。
   */
  const rowMenuTarget = workspaceMenuTarget !== undefined
    ? { kind: 'workspace' as const, value: { ...workspaceMenuTarget, displayTitle: label } }
    : profile === undefined || row.profileId === undefined
      ? undefined
      : { kind: 'workgroup' as const, value: { profileId: row.profileId, name: label } }
  const ownRow = (
    <div
      className={clsx(css.projectRow, menuOpen && css.menuOpen)}
      data-row-key={`workspace:${group.key}`}
      role="treeitem"
      aria-expanded={row.expanded}
      onClick={onToggle}
      {...getTriggerProps(rowMenuTarget, undefined, menuOpener)}
      draggable={drag !== undefined}
      onDragStart={drag === undefined
        ? undefined
        : (e) => {
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('text/plain', row.key)
          drag.start()
          dragPreview.start(e)
        }}
      onDragEnd={() => { if (dragPreview.clear()) drag?.end() }}
    >
      <span className={clsx(css.slot, css.folder, active && css.folderActive)}>
        {live
          ? <StateDot state="ongoing" />
          : backgroundLive
            ? <BackgroundTerminalIcon className={css.backgroundGlyph} />
            : isProfile
              ? <StackedFoldersIcon size={16} />
              : row.expanded ? <IconFolderOpenRegular /> : <IconFolderCloseRegular />}
      </span>
      {live && <span className={css.visuallyHidden}>{t('status.running')}</span>}
      {/* fork:上游 workspace 字典没有这个键,也不能向别人的命名空间补键,读屏文案走插件自己的座位。 */}
      {backgroundLive && <span className={css.visuallyHidden}>{tFilter('status.backgroundRunning')}</span>}
      <span className={clsx(css.slot, css.chevron)}>
        <IconTriangleRightFillRegular className={clsx(css.arrow, row.expanded && css.arrowOpen)} />
      </span>
      <span className={css.projectText}>
        <span className={css.title}>{label}</span>
      </span>
      {summary.waiting > 0 && (
        <span className={css.pendingBadge} role="status" title={t('status.waitingAnswer')}>{summary.waiting}</span>
      )}
      {summary.aborted > 0 && (
        <span
          className={css.abortedBadge}
          role="status"
          title={tFilter(
            `status.aborted.count.${summary.aborted === 1 ? 'one' : 'other'}`,
            { n: summary.aborted },
          )}
        >{summary.aborted}</span>
      )}
      {summary.completed > 0 && (
        <span className={css.completedBadge} role="status" title={t('status.completed')}>{summary.completed}</span>
      )}
      <span className={css.rowActions}>
        {/* 组行「已读」文本按钮：与计数徽标同款胶囊但空心（灰边灰字），排在行操作
            最前、随 rowActions 一起悬停显隐（与「...」、新建会话同组同待遇）。 */}
        {(summary.completed > 0 || summary.aborted > 0) && onMarkRead !== undefined && (
          <Tooltip label={tFilter('row.markGroupRead.hint')} side="bottom" align="end" delayMs={500} portal>
            <button
              type="button"
              className={css.markReadButton}
              aria-label={tFilter('row.markGroupRead.aria', { name: label })}
              onClick={(e) => { e.stopPropagation(); onMarkRead() }}
            >
              {tFilter('row.markGroupRead')}
            </button>
          </Tooltip>
        )}
        {workspaceMenuTarget !== undefined && (
          renderFactorySlot('contextMenu.button', {
            target: { kind: 'workspace', value: { ...workspaceMenuTarget, displayTitle: label } },
            label: t('actions.workspace.aria', { name: label }),
            // className 与 size/opener 双传，别按「未使用」删掉任一侧：0.2.2 的
            // ContextMenuButton 只认 className（size 只有 'sm'），0.3.0 只认 size/opener，
            // 未知名由解构丢弃（不会漏进 DOM）。harness 只断言注册面、不钉这组 props，
            // 所以这里只能靠注释守着——删错一侧的表现是某版宿主上按钮几何错位/无样式。
            className: css.iconButton,
            size: 'row',
            opener: menuOpener,
          })
        )}
        {profile !== undefined && row.profileId !== undefined && (
          renderFactorySlot('contextMenu.button', {
            target: { kind: 'workgroup', value: { profileId: row.profileId, name: label } },
            label: tFilter('row.workgroupMenu.aria', { name: label }),
            className: css.iconButton,
            size: 'row',
            opener: menuOpener,
          })
        )}
        {access.create && (
          <Tooltip label={t('actions.newSession')} shortcutKeys={newShortcut?.keys} side="bottom" align="end" delayMs={500} portal>
            <button
              type="button"
              className={css.iconButton}
              aria-keyshortcuts={newShortcut?.aria}
              aria-label={t('actions.newSession.aria', { name: label })}
              onClick={(e) => { e.stopPropagation(); onCreate() }}
            >
              <IconNewChatOutlineRegular size={14} />
            </button>
          </Tooltip>
        )}
      </span>
    </div>
  )
  // The ungrouped bucket has no backing Workspace: no card to show.
  if (row.createdAt === undefined) return ownRow
  return (
    <HoverCard
      anchor={ownRow}
      content={<WorkspaceHoverContent
        label={row.label}
        cwd={row.cwd === undefined ? undefined : abbreviateHomePath(row.cwd, home)}
        createdAt={row.createdAt}
        t={t}
      />}
      openDelayMs={800}
      grouped
      disabled={menuOpen}
      copyText={row.cwd}
      copyLabel={t('copy')}
      copiedLabel={t('hover.copied')}
    />
  )
}

/* v8 ignore next 3 -- closed-union backstop; only reached if the status is forged */
function assertNever(value: never): never {
  throw new Error(`unknown pending interaction: ${String(value)}`)
}

interface SessionStatus {
  state: StateDotState
  label: string
  /** Compact text that replaces the Session row's update time. */
  trailingLabel?: string
  /** Background-activity mark: renders the pulsing square-terminal glyph instead of the state dot. */
  background?: boolean
  /** Unread-completion corner badge on the background glyph (the green done dot). */
  unreadCompletion?: boolean
  /**
   * 异常中止角标:后台图标右上角的红点(与绿点同位)。有值时绿点让位——失败比
   * 「完成未读」更该被看见。
   */
  abortBadge?: string
}

/**
 * Session status presentation; pending interaction is primary, the Session's
 * own running loop outranks its background work, and completion reminders come
 * last. Background work is subagents still running plus background tasks the
 * Host still has registered — both draw the same square-terminal glyph, and
 * that glyph carries `background` exactly while the main loop is not running,
 * so it never competes with the spinner. An abnormal ending the user has not
 * seen (provider error, crash repair, hook or disposal cancel) replaces the
 * finished reminder with an error dot — a failed turn must not read as a green
 * "done" — and takes the red corner badge while a background glyph already owns
 * the cell; the badge rides the leading background entry only, the one whose
 * glyph renders.
 */
function sessionStatuses(
  node: Pick<
    SessionNode,
    'pendingInteraction' | 'running' | 'runningSubagentCount' | 'runningJobCount' | 'completed' | 'abort'
  >,
  t: RowTranslate,
  tFilter: RowTranslateFilter,
): readonly [SessionStatus, ...SessionStatus[]] {
  const abort: SessionStatus | undefined = node.abort === undefined
    ? undefined
    : { state: 'error', label: abortLabel(node.abort, tFilter) }
  /** One background-work entry; `leading` marks the one whose glyph renders (it owns the corner badge). */
  const background = (label: string, leading: boolean): SessionStatus => ({
    state: 'ongoing',
    background: !node.running,
    label,
    // 宿主在会话转跑时清除 completionUnread,completed 只在自身已停时成立,
    // 所以挂在后台条目上不会与主会话的 spinner 并存。
    ...(leading && node.completed && abort === undefined ? { unreadCompletion: true } : {}),
    ...(leading && abort !== undefined ? { abortBadge: abort.label } : {}),
  })
  const statuses: SessionStatus[] = []
  if (node.runningSubagentCount > 0) {
    statuses.push(background(
      t(
        node.runningSubagentCount === 1
          ? 'status.subagentsRunning.one'
          : 'status.subagentsRunning.other',
        { n: node.runningSubagentCount },
      ),
      true,
    ))
  }
  if (node.runningJobCount > 0) {
    // 后台任务的文案走插件自己的命名空间:上游 workspace 字典不认识 job。
    statuses.push(background(
      tFilter(
        node.runningJobCount === 1
          ? 'status.jobsRunning.one'
          : 'status.jobsRunning.other',
        { n: node.runningJobCount },
      ),
      statuses.length === 0,
    ))
  }
  let pending: SessionStatus | undefined
  switch (node.pendingInteraction) {
    case 'approval':
      pending = {
        state: 'warning',
        label: t('status.waitingApproval'),
        trailingLabel: t('status.compact.approval'),
      }
      break
    case 'plan-review':
      pending = {
        state: 'warning',
        label: t('status.planReview'),
        trailingLabel: t('status.compact.planReview'),
      }
      break
    case 'question':
      pending = {
        state: 'warning',
        label: t('status.waitingAnswer'),
        trailingLabel: t('status.compact.answer'),
      }
      break
    case undefined: break
    /* v8 ignore next -- closed PendingInteractionStatus union */
    default: return assertNever(node.pendingInteraction)
  }
  if (pending !== undefined) return withPrimary(pending, statuses)
  if (node.running) {
    const primary: SessionStatus = { state: 'ongoing', label: t('status.running') }
    return withPrimary(primary, statuses)
  }
  const [first, ...rest] = statuses
  if (first !== undefined) return withPrimary(first, abort === undefined ? rest : [...rest, abort])
  if (abort !== undefined) return [abort]
  if (node.completed) return [{ state: 'done', label: t('status.completed') }]
  return [{ state: 'idle', label: t('status.idle') }]
}

/** 状态席位至少有一条:主状态在前,其余后台条目按序跟随。 */
function withPrimary(
  primary: SessionStatus,
  rest: readonly SessionStatus[],
): readonly [SessionStatus, ...SessionStatus[]] {
  return [primary, ...rest]
}

/**
 * 异常中止的文案：进程崩溃中断与普通失败分开说，其余（插件钩子、会话关闭）归为
 * 「异常中止」。
 * @param abort - the row's abnormal ending.
 * @param tFilter - this plugin's translate seat.
 * @returns the localized label shared by the status dot, the corner badge, and the hover card.
 */
function abortLabel(abort: TurnAbort, tFilter: RowTranslateFilter): string {
  return abort.kind === 'interrupted' ? tFilter('status.aborted.interrupted') : tFilter('status.aborted')
}

/**
 * Square-terminal glyph for background activity (lucide square-terminal
 * artwork, ISC license, drawn verbatim). The host sprite carries no terminal
 * glyph, and PluginArtworkTerminal is brand-palette artwork (hard-coded blue
 * on a 36 grid) that would clash with the row's currentColor status language,
 * so the marks draw this outline instead: stroke 2 on the 24 grid renders
 * about 1.2px at 14px, in line with the host's 14px linear icons.
 */
function BackgroundTerminalIcon({ className }: { className?: string | undefined }) {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="m7 11 2-2-2-2" />
      <path d="M11 13h4" />
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
    </svg>
  )
}

/**
 * 双文件夹图标（lucide `folders` 造型，ISC license，原样自绘）：宿主 sprite 只有
 * 单层 folder-close / folder-open，没有「多个目录叠在一起」的 glyph，而配置好的
 * 工作区正是这个含义。24 viewBox + stroke 2 与 {@link BackgroundTerminalIcon} 同
 * 一渲染口径：14px 下约 1.2px 线宽，跟宿主的 14px 线性图标同重。
 * @param props.size - 像素边长（默认 14，行首格用 16 对齐宿主文件夹图标）。
 * @param props.className - 附加类名（颜色继承 currentColor）。
 * @returns 图标元素。
 */
export function StackedFoldersIcon({ size = 14, className }: {
  size?: number | undefined
  className?: string | undefined
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M20 17a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3.9a2 2 0 0 1-1.69-.9l-.81-1.2a2 2 0 0 0-1.67-.9H8a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2Z" />
      <path d="M2 8v11a2 2 0 0 0 2 2h14" />
    </svg>
  )
}

/**
 * Background-activity glyph: the pulsing square-terminal outline that replaces
 * the spinner while a session's own loop is idle but its background work
 * (subagents, background tasks) still runs.
 * `unread` adds the green done-dot badge at its upper-right corner; `abortBadge`
 * replaces it with the red abnormal-ending dot carrying that label, so a failed
 * main turn is never mistaken for a finished one. The badge carries its own
 * screen-reader label and hover title so the meaning is announced, not merely
 * painted.
 */
function BackgroundGlyph({ unread, abortBadge, t }: {
  unread?: boolean | undefined
  /** 异常中止角标文案；有值时画红点（红点优先于绿点）。 */
  abortBadge?: string | undefined
  t: RowTranslate
}) {
  const badge = abortBadge ?? (unread === true ? t('status.completed') : undefined)
  return (
    <span className={css.backgroundGlyphWrap}>
      <BackgroundTerminalIcon className={css.backgroundGlyph} />
      {badge !== undefined && (
        <span
          className={clsx(css.backgroundGlyphBadge, abortBadge !== undefined && css.backgroundGlyphAbortBadge)}
          role="img"
          aria-label={badge}
          title={badge}
        />
      )}
    </span>
  )
}

/** Primary status dot plus every status's screen-reader label, shared by the search and session rows. */
function SessionStatusDots({ statuses, t }: { statuses: readonly [SessionStatus, ...SessionStatus[]]; t: RowTranslate }) {
  const primary = statuses[0]
  return (
    <>
      {/* fork:主会话已停而后台工作(子代理或后台任务)在跑时,首格用后台方框终端图标代替状态点。 */}
      {primary.background === true
        ? <BackgroundGlyph unread={primary.unreadCompletion} abortBadge={primary.abortBadge} t={t} />
        : <StateDot state={primary.state} />}
      {statuses.map(status => (
        <span className={css.visuallyHidden} key={status.label}>{status.label}</span>
      ))}
    </>
  )
}

/** Non-interactive pinned-row marker; the enclosing row remains the only action. */
function PinnedIndicator({ t }: { t: RowTranslate }) {
  const label = t('row.pinned')
  return (
    <span className={css.pinIndicator} role="img" aria-label={label} title={label}>
      <IconPinFillRegular size={14} />
    </span>
  )
}

/**
 * Hover-card body: full title, display working directory, relative time, the Session's own scheduled-task
 * section, and every relevant live status. The task section sits above the
 * status lines so they stay the card's trailing status line.
 */
function SessionHoverContent({ node, cwd, now, renderSlot, t, tFilter }: {
  node: SessionNode
  /** Display working directory; absent omits the line. */
  cwd: string | undefined
  now: number
  renderSlot: RowRenderSlots
  t: RowTranslate
  tFilter: RowTranslateFilter
}) {
  // On archived rows the archived line already says the session is inactive,
  // so resting statuses (idle/completed) drop; live activity still shows.
  const statuses = sessionStatuses(node, t, tFilter)
    .filter(status => !(node.archived && (status.state === 'done' || status.state === 'idle')))
  return (
    <div className={css.hoverContent}>
      <div className={css.hoverTitle}>{displayTitle(node, t)}</div>
      {cwd !== undefined && <div className={css.hoverPath}>{cwd}</div>}
      {/* Same placeholder rule as the row's trailing cell: no timestamp
          before the first prompt. */}
      {!node.blank && <div className={css.hoverTime}>{hoverTimeLabel(node.updatedAt, now, t)}</div>}
      {renderSlot('sidebar.session.row.hover', { sessionId: node.id })}
      {statuses.map(status => (
        <div className={css.hoverStatus} key={status.label}>
          {/* fork:后台条目渲染分支图标(带未读角标),与首格规则一致。 */}
          {status.background === true
            ? <BackgroundGlyph unread={status.unreadCompletion} abortBadge={status.abortBadge} t={t} />
            : <StateDot state={status.state} />}
          <span>{status.label}</span>
        </div>
      ))}
      {node.archived && (
        <div className={clsx(css.hoverStatus, css.hoverArchived)}>
          <IconArchiveOutlineRegular size={14} />
          <span>{t('row.archived')}</span>
        </div>
      )}
    </div>
  )
}

/**
 * One flat search result: title, Workspace context, and optional content
 * excerpt. Search navigation opens the session only; it does not address an
 * event inside the conversation. Archived rows carry a hover unarchive
 * button, because search is where the filter surfaces them for recovery.
 * @param props.result - merged local/content search row.
 * @param props.currentId - selected session id.
 * @param props.onOpen - open the selected session.
 * @param props.onUnarchive - unarchive an archived result row.
 * @param props.useSessionAccess - the browser root's Session access Hook; the restore control
 * appears only while the snapshot allows `workspace/unarchiveSession` for that Session.
 * @param props.t - Workspace-browser translation seat.
 * @param props.tFilter - 本插件的文案座位（异常中止标记的读屏文案）。
 * @returns the result row.
 */
export function SearchResultItem({
  result, currentId, onOpen, onUnarchive, useSessionAccess, t, tFilter,
}: {
  result: SearchResultNode
  currentId: string | undefined
  onOpen: (id: SearchResultNode['id']) => void
  onUnarchive: (id: SearchResultNode['id']) => void
  t: RowTranslate
  tFilter: RowTranslateFilter
} & Pick<WorkspaceBrowserProps, 'useSessionAccess'>) {
  const selected = result.id === currentId
  const canUnarchive = useSessionAccess(result.id, 'workspace/unarchiveSession')
  const statuses = sessionStatuses(result, t, tFilter)
  const primaryStatus = statuses[0]
  return (
    <div
      className={clsx(css.searchResultRow, selected && css.selected, result.archived && css.archived)}
      role="treeitem"
      aria-selected={selected}
      aria-description={result.archived ? t('toast.archivedNotOpenable') : undefined}
      onClick={() => { onOpen(result.id) }}
    >
      <span className={css.searchResultHeading}>
        {/* Like session rows, the leading slot owns every row marker; on
            archived rows it stays blank — the grayed row carries the
            archived look. */}
        <span className={css.slot}>
          {!result.archived && primaryStatus.state !== 'idle' && (
            <SessionStatusDots statuses={statuses} t={t} />
          )}
        </span>
        <span className={css.searchResultTitle}>{result.title || t('session.untitled')}</span>
        {result.archived && canUnarchive && (
          <span className={css.rowActions}>
            <Tooltip label={t('actions.unarchive')} side="bottom" align="end" delayMs={500} portal>
              <button
                type="button"
                className={css.iconButton}
                aria-label={t('menu.unarchiveSession')}
                onClick={(e) => { e.stopPropagation(); onUnarchive(result.id) }}
              >
                <IconUnarchiveOutlineRegular size={14} />
              </button>
            </Tooltip>
          </span>
        )}
      </span>
      <span className={css.searchResultMeta}>
        <span className={css.searchResultWorkspace}>{result.workspace || t('group.ungrouped')}</span>
        {result.snippet !== undefined && (
          <span className={css.searchResultSnippet}>{result.snippet}</span>
        )}
      </span>
    </div>
  )
}

/**
 * One top-level 32px session row: leading 16px cell (status dot, or the
 * leading seat while the row's primary state is idle), title, relative time or
 * compact pending label, and the row actions menu. A row that owns a state dot
 * keeps that cell and renders no seat, so an ambient automation mark never
 * appears beside the row's own state dot. An archived row keeps the cell blank:
 * neither marker renders there, and its live status stays on the hover card.
 * The row accepts Tab focus and opens with unmodified Enter or Space; descendant controls
 * handle their own activation without opening the row.
 * @param props.node - derived session node.
 * @param props.currentId - selected session id (row highlight).
 * @param props.now - epoch ms for relative-time formatting.
 * @param props.onOpen - open a session by id.
 * @param props.onRenameRequest - open the rename dialog from a title double-click (id + current title);
 * called only after a single press on the title since the window last lost focus.
 * @param props.renderSlot - child-seat renderer for the row's action lists
 * (`sidebar.workspaces.session.menu.item` / `sidebar.workspaces.session.row.action`),
 * its leading and trailing decorations, and its hover-card section.
 * @param props.onReveal - scroll this row into view after search navigation, then acknowledge it.
 * @param props.drag - optional row-drag target wiring; blank and archived rows cannot start a drag,
 * and rows whose access excludes `workspace/insertSessionBefore` copy-drag out without reordering.
 * @param props.home - host account home for POSIX hover-path abbreviation.
 * @param props.useSessionAccess - the browser root's Session access Hook; the title double-click
 * renames only while it allows `session/rename`.
 * @param props.t - the browser root's locale seat.
 * @returns the session row.
 */
export function SessionNodeItem({
  node, currentId, now, onOpen, onRenameRequest, renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenuTarget,
  useContextMenu, onReveal, drag, home, useSessionAccess, t, tFilter, draftLabel,
}: {
  useContextMenu: WorkspaceBrowserProps['useContextMenu']
  renderFactorySlot: WorkspaceBrowserProps['renderFactorySlot']
  useContextMenuOpener: WorkspaceBrowserProps['useContextMenuOpener']
  useContextMenuTarget: WorkspaceBrowserProps['useContextMenuTarget']
  node: SessionNode
  /** 该行有未发送草稿时替换行时间的标签；undefined 表示没有草稿。 */
  draftLabel?: string | undefined
  currentId: string | undefined
  now: number
  onOpen: (id: SessionNode['id']) => void
  /** Open the rename dialog from a title double-click (id + current title); see the function JSDoc for the press precondition. */
  onRenameRequest: (id: SessionNode['id'], currentTitle: string) => void
  /** Scroll this row into view after search navigation, then acknowledge it. */
  onReveal?: (() => void) | undefined
  /** Present on reorderable-list rows so every row can remain a drop target. */
  drag?: RowDragProps | undefined
  /** Host account home; POSIX home-rooted hover paths display as `~`. */
  home?: string | undefined
  t: RowTranslate
  tFilter: RowTranslateFilter
} & Pick<WorkspaceBrowserProps, 'useSessionAccess'> & PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
>) {
  const { getTriggerProps } = useContextMenu()
  const row = node
  const title = displayTitle(node, t)
  const selected = node.id === currentId
  const statuses = sessionStatuses(node, t, tFilter)
  const primaryStatus = statuses[0]
  // A visible waiting chip whenever the Session needs the user: the harness's
  // pending interaction (approval / plan review / question). The chip text is
  // hidden from assistive tech only when the status dot already announces it.
  const waitingLabel = primaryStatus.trailingLabel
  const waiting = waitingLabel !== undefined
  // 草稿替换更新时间,但宿主待答仍在等用户:待答更急,优先显示。
  const draft = !waiting && draftLabel !== undefined
  const showStatus = primaryStatus.state !== 'idle'
  // Archived rows hold their in-place grayed slot, so no drag starts there.
  // Pinned rows reorder only within the pinned block: the browser gates their
  // drop targets to fellow pinned rows. Rows whose access excludes reordering
  // still copy-drag out (other surfaces open the dragged Session).
  const renamable = useSessionAccess(node.id, 'session/rename')
  const reorderable = useSessionAccess(node.id, 'workspace/insertSessionBefore')
  const draggable = !row.blank && !row.archived
  const reorderDraggable = draggable && drag !== undefined && reorderable
  // 菜单打开态与组行同口径（见 ProjectRow）。
  const menuOpener = useId()
  const openerMenuOpen = useContextMenuOpener?.(opener => opener === menuOpener)
  const targetMenuOpen = useContextMenuTarget?.((target: ContextMenuTarget | null) => sessionMenuOpen(target, node.id))
  const menuOpen = openerMenuOpen ?? targetMenuOpen ?? false
  const dragPreview = useRowDragPreview(css.dragPreview as string, DRAG_PREVIEW_PROPERTIES)
  const rowRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLSpanElement>(null)
  // On macOS the click that activates the window is not delivered, but the
  // next click arrives with detail 2 and fires dblclick, so rename requires a
  // detail-1 press on this title since the window last lost focus.
  const renameArmed = useRef(false)
  const disarmRename = useRef(() => { renameArmed.current = false }).current
  const marquee = useTitleMarquee(titleRef)
  useEffect(() => {
    if (menuOpen || rowRef.current?.matches(':hover')) marquee.enter()
    else marquee.leave()
  }, [menuOpen, marquee])
  useEffect(() => {
    if (onReveal === undefined) return
    rowRef.current?.scrollIntoView({ block: 'nearest' })
    onReveal()
  }, [onReveal])
  const ownRow = (
    <div
      ref={rowRef}
      data-row-key={`session:${node.id}`}
      className={clsx(
        css.sessionRow, selected && css.selected, menuOpen && css.menuOpen,
        row.archived && css.archived,
        drag?.marker === 'before' && css.dropBefore, drag?.marker === 'after' && css.dropAfter,
      )}
      role="treeitem"
      aria-selected={selected}
      aria-description={row.archived ? t('toast.archivedNotOpenable') : undefined}
      tabIndex={0}

      onClick={() => { onOpen(node.id) }}
      {...getTriggerProps(row.blank ? undefined : { kind: 'session', value: { sessionId: node.id, displayTitle: row.title } }, { onKeyDown: (event) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        event.preventDefault()
        onOpen(node.id)
      } }, menuOpener)}
      onPointerEnter={marquee.enter}
      onPointerLeave={() => { if (!menuOpen) marquee.leave() }}
      draggable={draggable}
      onDragStart={!draggable
        ? undefined
        : (e) => {
          e.dataTransfer.effectAllowed = reorderDraggable ? 'copyMove' : 'copy'
          e.dataTransfer.setData(SESSION_DRAG_TYPE, node.id)
          if (reorderDraggable) {
            e.dataTransfer.setData('text/plain', node.id)
            drag?.start()
          }
          dragPreview.start(e)
        }}
      onDragEnd={(e) => { if (dragPreview.clear()) drag?.end(e.dataTransfer.dropEffect === 'copy') }}
      onDragOver={drag === undefined
        ? undefined
        : (e) => {
          if (!drag.active) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          drag.hover(rowHalf(e))
        }}
      onDrop={drag === undefined
        ? undefined
        : (e) => {
          if (!drag.active) return
          e.preventDefault()
          drag.drop(rowHalf(e))
        }}
    >
      {/* Pending interaction and own or descendant activity outrank the
          finished-but-unviewed reminder, which returns after activity stops
          and is cleared by opening the session. Archived rows keep the slot
          blank — the grayed row carries the archived look — and their live
          status stays on the hover card only. */}
      <span className={css.slot}>
        {!row.archived && !row.blank && (showStatus
          ? <SessionStatusDots statuses={statuses} t={t} />
          : renderSlot('sidebar.session.row.leading', { sessionId: node.id }))}
      </span>
      <span
        ref={titleRef}
        className={css.title}
        onMouseDown={(e) => {
          if (e.detail !== 1) return
          renameArmed.current = true
          // One shared function and options: repeated presses add one listener.
          window.addEventListener('blur', disarmRename, { once: true })
        }}
        onDoubleClick={row.blank || !renamable
          ? undefined
          : (e) => {
            e.stopPropagation()
            if (!renameArmed.current) return
            renameArmed.current = false
            onRenameRequest(node.id, row.title)
          }}
      >
        {title}
      </span>
      {/* Blank rows have no first prompt, so neither trailing details nor
          actions for existing content are available. */}
      {!row.blank && (
        <span className={css.rowResting}>
          <span
            className={clsx(css.time, !waiting && !draft && css.timestamp, waiting && css.pendingChip, draft && css.draftChip)}
            aria-hidden={primaryStatus.trailingLabel === undefined ? undefined : true}
          >
            {waiting && <span className={css.pendingPulse} aria-hidden="true" />}
            {waitingLabel ?? draftLabel ?? timeLabel(row.updatedAt, now, t)}
          </span>
          {renderSlot('sidebar.session.row.trailing', { sessionId: node.id })}
          {row.pinned && !row.archived && <PinnedIndicator t={t} />}
        </span>
      )}
      {/* The strip's clicks stay in the strip: the trigger and every
          row.action entry act without also opening the row, so an entry's
          button needs no propagation handling of its own. */}
      {!row.blank && (
        <span className={css.rowActions} onClick={(e) => { e.stopPropagation() }}>
          {renderFactorySlot('contextMenu.button', {
            target: { kind: 'session', value: { sessionId: node.id, displayTitle: row.title } },
            label: t('actions.session.aria', { name: title }),
            // 双传原因同 ProjectRow 的 contextMenu.button（0.2.2 认 className、0.3.0 认 size/opener），勿删任一侧。
            className: css.iconButton,
            size: 'row',
            opener: menuOpener,
          })}
          <span className={css.rowQuickActions}>
            {renderSlot('sidebar.workspaces.session.row.action', { sessionId: node.id, displayTitle: row.title })}
          </span>
        </span>
      )}
    </div>
  )
  return (
    <HoverCard
      anchor={ownRow}
      content={<SessionHoverContent
        node={node}
        cwd={row.cwd === undefined ? undefined : abbreviateHomePath(row.cwd, home)}
        now={now}
        renderSlot={renderSlot}
        t={t}
        tFilter={tFilter}
      />}
      openDelayMs={800}
      grouped
      disabled={menuOpen || drag?.active === true}
      copyText={row.title === '' ? undefined : row.title}
      copyLabel={t('copy')}
      copiedLabel={t('hover.copied')}
    />
  )
}
