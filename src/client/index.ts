/**
 * Workspace mods — browser half.
 *
 * The shipped `@deepseek-ai/dsh-client-ui-workspace` owns the whole
 * `sidebar.workspaces` region as ONE single-slot component: section header,
 * search, grouped/flat tree, workspace dialogs. It is also the declarer of the
 * region's child slots (the directory-picker hole, the row hover actions, the
 * per-row decoration seats), and the renderer hands an entry its `renderSlot`
 * binding only for children IT declared. A second registration therefore
 * cannot shadow the region without either redeclaring those children (which
 * throws: one declarer per slot) or losing every child seat.
 *
 * This plugin instead swaps the shipped entry's component for a fork of the
 * upstream browser, keeping the same registration: the store, the injected
 * business face (dialogs, toasts, shortcut requests, workspace mutations), the
 * locale namespace and every child-slot binding stay exactly as the shipped
 * browser sees them. The upstream package must stay enabled — its client
 * bundle is a hard client dependency of the rest of the shipped UI
 * (conversation, sidebar, settings, and every plugin that lists it in
 * `dsh.client.inject`), and disabling the row breaks all of them.
 *
 * Behavior changes against upstream, and only these:
 * 1. Grouping "by workspace" with ordering "recently updated" orders the
 *    workspaces by their newest Session instead of the durable registry order;
 *    workspaces without a Session trail the active ones.
 * 2. The section header carries a persistent name filter for workspaces and
 *    Sessions; matching keeps the current tree shape and hides non-matching
 *    workspaces.
 * 3. The Workspace header summarizes the members whose rows it hides: count
 *    badges mark members waiting for the user and members that finished
 *    unopened.
 * 4. Live-activity marks distinguish a Session's own loop from background
 *    work: a folded Workspace shows the activity spinner while a member's own
 *    loop runs, switching to a pulsing square-terminal glyph when that loop
 *    stopped but its subagents still run or background tasks are still
 *    registered (the Host logs one `job/registered` / `job/settled` pair per
 *    owned job, foreground shell calls included, so an idle Session's
 *    unsettled registrations are its background tasks); Session and search rows
 *    render the same glyph as their primary status in that case. The session
 *    spinner keeps priority — the glyph appears only while the main loop is
 *    idle.
 * 5. While the pointer rests on the browser, "recently updated" ordering
 *    freezes at the ranks it had on entry, so background activity cannot glide
 *    a row out from under a click; leaving the region resumes live ordering.
 *    Row times, statuses and badges keep updating — only the ranking is held.
 * 6. A Session holding an unsent draft shows a "draft" mark in place of its
 *    last-update time, in the theme's warning colour. The draft lives in the
 *    host composer's browser storage, which this fork only reads.
 * 7. A Session whose last turn ended abnormally (provider/network error, a
 *    crash repaired as `interrupted`, a hook or disposal cancel) and that the
 *    user has not opened since shows an error dot in place of the finished
 *    reminder — a failed turn must not read as a green "done" — and a folded
 *    Workspace counts those members in a red badge. Opening the Session marks
 *    it seen; a new turn supersedes it.
 * 8. 工作组独立成行，与工作区按实际画出的会话合排。归属只认绑定，不从目录猜组；
 *    同目录可以建多组，复用空白会话时本次认领优先于上一组的快照。
 * 9. Scrolling belongs to the session list, not the sidebar: the browser measures
 *    the room the shell leaves below its navigation and caps itself to it, so the
 *    navigation viewport does not scroll while this region is wide. Upstream hands
 *    the wheel to that viewport first, which flips the list's overflow and resets
 *    its scroll position — scrolling back up then makes the navigation appear at
 *    once and the list jump.
 * 10. The wide section header keeps no resting search control: the session search
 *    mounts only after the collapsed rail's magnifier opens it, while the host's
 *    `session.search` shortcut (Ctrl+K) now focuses the persistent name filter
 *    instead of opening that search. The action buttons sit flush (no cluster
 *    gap) while keeping their own 28px hit boxes.
 * 11. A collapse-all button leads the header action cluster (left of the view
 *    options): one click folds every Workspace, workgroup and the ungrouped
 *    section into its row, resets the per-group session watermarks so each
 *    group expands back to its base row count, and returns the list scroller
 *    to the top (a folded list can still be taller than the viewport, so
 *    staying put would show a middle slice).
 * 12. A blank Session that already carries a pinned title (a command Session
 *    names itself before its first turn) shows that title on its placeholder
 *    row instead of the localized New Session label. The blank bit itself is
 *    still cleared only by the first turn, so this changes presentation only.
 * 13. Workgroups carry the shared ellipsis menu: their row renders the host's
 *    `contextMenu.button` trigger (the same component and popup the Workspace
 *    rows use), and the menu holds "edit workgroup" plus "archive by age". The
 *    Workspace rows gain that same "archive by age" contribution through the
 *    host `contextMenus` registry, right after Rename; on DSH 0.3.0+ it sits
 *    between Rename and the shipped "archive all sessions" entry (order 250),
 *    and the two coexist because they are different capabilities: the shipped
 *    one archives every unarchived Session at once (all-or-nothing when
 *    anything is running), this one filters by age and executes one by one.
 *    Archive by age asks for an age in days and archives
 *    every Session of the target whose last activity (the row's own timestamp)
 *    is older than that; the Host only executes, so the number the dialog shows
 *    is the number on the rows.
 * 14. The header folds "add workspace", "configure workgroups" and the whole
 *    region's archive-by-age entry into one "Manage projects" menu (gear icon,
 *    rightmost in the action cluster; the collapsed rail carries that same
 *    single control). The menu holds add workspace (only while a directory
 *    picker is composed, with its shortcut), configure workgroups, and — after
 *    a separator — archive by age. That entry's target is the entire region:
 *    every Workspace member, workgroup binding and ungrouped Session, judged by
 *    the same row timestamp as the per-row entry (no batch cap: the route
 *    executes every submitted id; membership is not row-visibility filtered).
 * 15. Each group's base row count and an optional age cutoff are configurable on
 *    the standalone "工作台配置" config page (`sidebar.panellist` entry + `main` keyed page):
 *    Sessions older than the configured hours (by the row timestamp) and rows
 *    beyond the count fold into the same "show remaining N" row. Expanding a
 *    group restores them; rows with live work, an owed answer, a draft, the
 *    current/revealed Session, or an unread ending are never hidden by the age
 *    cutoff. Defaults keep upstream behaviour (5 rows, no age cutoff).
 * 16. A group header carrying unread notifications (finished-unopened or
 *    abnormally ended members) leads its row actions with a text button
 *    (badge-shaped, hollow: grey border and text, filling on hover) that
 *    appears with the row's other hover actions: one click clears every such
 *    member of the group at once — abnormal endings join the browser-local
 *    seen record of item 7, completions get a parallel record keyed by the
 *    row timestamp, so the next completion of an acknowledged Session shows
 *    again. Awaiting-user members are not notifications and stay untouched.
 *    The Host reading state is never written; like item 7, this is a
 *    this-browser acknowledgement only. The click reads the group's latest
 *    derived summary, so an entry whose row time advanced between the last
 *    render and the click is acknowledged at its current time.
 * 17. The view options menu gains a checkable "hide empty projects" filter:
 *    while it is on, a Workspace or workgroup that draws no Session row is left
 *    out of the tree (its Sessions are all hidden by the archived filter, are
 *    all claimed by a workgroup, or it has none). The persistent name filter
 *    bypasses it — an empty project still has to be findable by its own name,
 *    otherwise turning the switch on would make it unreachable. The choice is
 *    remembered in this browser (the view store belongs to the host
 *    registration, so the fork cannot add state to it).
 * 18. The directory-picker error dialog's footer buttons drop upstream's
 *    modalAction min-width floor: Modal footer actions use the Button
 *    default size (see docs/build-and-styles.md「样式约定」), width following label+padding.
 *
 * Safety net: the swapped component renders inside an error boundary whose
 * fallback is the original upstream component, so a crash in the fork shows the
 * shipped browser instead of an empty section.
 */
// 共享字号变量块(生成文件,勿手改):各样式表的 --dsws-fs-* 由它提供(注入序见 preset 的 CSS_SHEET_ORDER)。
import './tokens.module.css'
import type { Context } from '@deepseek-ai/cordis'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
import { IconArchiveOutlineRegular, IconEditOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { Component, createElement, type FC } from 'react'
import { WorkspaceBrowser } from './rows/WorkspaceBrowser.tsx'
import { SessionMenuEntry } from './profiles/SessionMenuEntry.tsx'
import { WorktreeMenuEntry } from './profiles/WorktreeMenuEntry.tsx'
import { WorktreeHeaderChip, WorktreeHeroButton } from './profiles/WorktreeChip.tsx'
import { HeroWorkgroupChip } from './profiles/HeroWorkgroupChip.tsx'
import { MainDirChip } from './profiles/MainDirChip.tsx'
import { ConfigPage, ConfigSidebarGlyph, CONFIG_PAGE_ID, CONFIG_PAGE_LABEL } from './config/ConfigPage.tsx'
import { openArchive } from './archive/ui.ts'
import { claimProfileSession, currentProfileClaims, releaseProfileSession } from './profiles/claims.ts'
import { createForkInheritance, installForkInheritance } from './profiles/fork-inherit.ts'
import { guideTextFor, installPendingPromptTrigger } from './profiles/worktree-pending.ts'
import { installStartInheritance, mainViewSessionId, readMainSelectionSessionId } from './profiles/start-inherit.ts'
import { installWorkspaceAdoption, skipNonHeroCaller } from './profiles/workspace-adopt.ts'
import { isUnbinding } from './profiles/unbinding.ts'
import { samePath } from './profiles/paths.ts'
import { preferredSidebarWidth } from './width-preference.ts'
import {
  bindProfileSession,
  ensureProfilesLoaded,
  openProfiles,
  profileById,
  profileRootOf,
  sessionMainDirOf,
  sessionProfileOf,
} from './profiles/ui.ts'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { OpenWorkspace } from './contract/slots.ts'
import { createWorkspaceAcceptingInstallation, InstallationDirectoryDeclinedError } from './installation-directory.ts'

/** The single-slot region this plugin replaces the renderer of. */
const SLOT = 'sidebar.workspaces'
/** This plugin's own copy (the filter controls, the draft mark), kept apart from the upstream namespace. */
const FILTER_NS = 'workspace-sidebar'
/** 本插件在宿主菜单里的图标键：宿主的 `contextMenu.icon` 是按 key 找的具名槽。 */
const ARCHIVE_ICON_KEY = 'workspace-sidebar:archive'
/** 工作组「编辑」菜单项的图标键。 */
const EDIT_WORKGROUP_ICON_KEY = 'workspace-sidebar:edit-workgroup'

/**
 * session 作用域槽位的 inject face 会收到渲染器传入的会话 id（位置参数，
 * `ui-renderer/src/client/scoped-slots.tsx` 的 runInject 传 binding.key）。不要改读
 * `ctx.sessions.current()`：sessions 不在本插件的 inject 名单里，Cordis 注入检查会抛错、
 * 被吞成 null 之后 chip 直接不渲染。
 */
function sessionIdFrom(argument: unknown): string | null {
  return typeof argument === 'string' && argument.length > 0 ? argument : null
}

/**
 * Services `apply` touches. Cordis gates property access on this list, so a
 * missing `inject` export turns every `ctx.slots` / `ctx.locale` read into a
 * failed activation — the shipped browser then never appears.
 * `uiWorkspace` 是工作组新建会话的创建入口：要赶在会话成为主视图之前拿到它的
 * id（见 `contract/slots.ts` 的 `OpenWorkspace`），所以这条依赖是必需的。
 * `contextMenus` 是宿主菜单注册表：工作区行与工作组行的「按时间归档…」都注册在它上面，
 * 工作组行的 `...` 触发器也用它（`contextMenu.button` 工厂按目标族决定是否画按钮）。
 */
export const inject = ['slots', 'uiWorkspace', 'locale', 'contextMenus']

const FILTER_EN = {
  'filter.placeholder': 'Filter workspaces or sessions',
  'filter.clear': 'Clear filter',
  'filter.noMatch': 'No matching workspaces or sessions',
  'header.collapseAll': 'Collapse all workspaces and workgroups',
  'viewOptions.hideEmpty': 'Hide empty projects',
  'row.draft': 'Draft',
  'row.markGroupRead': 'Read',
  'row.markGroupRead.hint': 'Clear notifications',
  'row.markGroupRead.aria': 'Read: clear notifications in {name}',
  'row.workgroupMenu.aria': 'Workgroup actions: {name}',
  'menu.editWorkgroup': 'Edit workgroup…',
  'menu.archive': 'Archive by age…',
  'status.backgroundRunning': 'Background tasks running',
  'status.jobsRunning.one': '{n} background task running',
  'status.jobsRunning.other': '{n} background tasks running',
  'status.aborted': 'Task ended abnormally',
  'status.aborted.interrupted': 'Task interrupted',
  'status.aborted.count.one': '{n} session ended abnormally',
  'status.aborted.count.other': '{n} sessions ended abnormally',
}
const FILTER_ZH = {
  'filter.placeholder': '筛选工作区或会话',
  'filter.clear': '清除筛选',
  'filter.noMatch': '没有匹配的工作区或会话',
  'header.collapseAll': '折叠所有工作区与工作组',
  'viewOptions.hideEmpty': '隐藏空项目',
  'row.draft': '草稿',
  'row.markGroupRead': '已读',
  'row.markGroupRead.hint': '一键清除本组通知',
  'row.markGroupRead.aria': '已读：一键清除本组通知（{name}）',
  'row.workgroupMenu.aria': '工作组操作：{name}',
  'menu.editWorkgroup': '编辑工作组…',
  'menu.archive': '按时间归档…',
  'status.backgroundRunning': '后台任务运行中',
  'status.jobsRunning.one': '{n} 个后台任务运行中',
  'status.jobsRunning.other': '{n} 个后台任务运行中',
  'status.aborted': '任务异常中止',
  'status.aborted.interrupted': '任务被中断',
  'status.aborted.count.one': '{n} 个会话异常中止',
  'status.aborted.count.other': '{n} 个会话异常中止',
}

/** Props every slot component receives; the fork adds its own translate seat. */
type SlotProps = Record<string, unknown> & { tFilter?: (key: string) => string }

/**
 * Wrap the upstream component: render the fork, and fall back to the original
 * component when the fork throws during render.
 * @param Original - the shipped browser component.
 * @param tFilter - this plugin's translate seat.
 * @param openWorkspace - 宿主的创建入口（会话成为主视图前交出 id）。
 * @returns the component to install on the upstream registration.
 */
function createShadow(
  Original: FC<SlotProps>,
  tFilter: (key: string) => string,
  openWorkspace: OpenWorkspace,
): FC<SlotProps> {
  interface BoundaryState { failed: boolean }
  class ShadowBoundary extends Component<{ slotProps: SlotProps }, BoundaryState> {
    state: BoundaryState = { failed: false }
    static getDerivedStateFromError(): BoundaryState { return { failed: true } }
    componentDidCatch(error: unknown): void {
      console.warn('workspace-sidebar: shadow failed, restoring the shipped workspace browser:', error)
    }
    render() {
      if (this.state.failed) return createElement(Original, this.props.slotProps)
      return createElement(WorkspaceBrowser as FC<SlotProps>, { ...this.props.slotProps, tFilter, openWorkspace })
    }
  }
  return (slotProps: SlotProps) => createElement(ShadowBoundary, { slotProps })
}

/**
 * Install the fork on the shipped registration.
 * @param ctx - client root context.
 */
export function apply(ctx: Context): void {
  // 页头关闭按钮：动态捕获可选服务 layout（静态 inject 名单不动），关闭时 selectPanel(null)
  // 回到会话；服务缺失就不给 main 的 inject face 传 closePanel，页头不渲染关闭按钮。
  let layoutService: unknown = null
  try {
    ctx.inject(['layout'], (scoped: Context) => {
      layoutService = (scoped as unknown as { layout?: unknown }).layout
      return () => { layoutService = null }
    })
  } catch {
    /* 无 layout 时页头不渲染关闭按钮，侧栏入口仍可正常切换 */
  }
  const layout = (): { selectPanel?: (id: unknown) => void } | undefined => {
    try {
      return (layoutService ?? ctx.get('layout')) as { selectPanel?: (id: unknown) => void } | undefined
    } catch {
      return undefined
    }
  }
  const closeConfigPanel = (): void => {
    try {
      layout()?.selectPanel?.(null)
    } catch {
      /* 控制器缺失 */
    }
  }
  // 样式不走 apply：factory 求值期按清单注入，已存在的标签只更新变化的正文。
  ctx.effect(() => ctx.locale.register(FILTER_NS, {
    zh: FILTER_ZH, en: FILTER_EN,
    ja: FILTER_EN, es: FILTER_EN, fr: FILTER_EN, de: FILTER_EN, ru: FILTER_EN, pt: FILTER_EN,
  }), 'workspace-sidebar: filter dictionary')
  // Live translate seat: `bind` resolves the active language at call time, so
  // the installed component survives a language switch.
  const tFilter = ctx.locale.bind(FILTER_NS)
  const bindingActions = {
    claim: claimProfileSession,
    release: releaseProfileSession,
    bind: bindProfileSession,
    note: (message: string, error?: unknown) => { console.warn(`[workspace-sidebar] ${message}:`, error) },
  }
  const profileOf = (id: string) => {
    if (isUnbinding(id)) return undefined
    ensureProfilesLoaded()
    return currentProfileClaims().get(id) ?? sessionProfileOf(id)
  }
  // 分叉继承工作组归属：分叉入口不止一个（会话行菜单、聊天里按切点分叉、`session.fork`
  // 快捷键），它们都在客户端 `sessions.fork` 上会合，所以只包这一个方法。归属按会话 id
  // 记，不补这一步，子会话就落在它继承来的工作区行下面（见 docs/workgroups.md）。
  ctx.inject(['sessions'], (sctx: Context) => {
    const service = sctx.get('sessions')
    if (service === undefined) return
    const inherit = createForkInheritance({
      ...bindingActions,
      profileOf,
      mainDirOf: sessionMainDirOf,
    })
    sctx.effect(() => installForkInheritance(service, inherit), 'workspace-sidebar: 分叉继承归属')
    // worktree 意图只记在页面内存里：下一条消息前在该轮追加一行指引，由模型
    // 先建分支再调 session_worktree 进入（三个入口同走引导，不再预建迁移）。
    // 挂在 retain 返回的共享 session face 上（composer 直接调 prompt）。
    sctx.effect(() => installPendingPromptTrigger(service, {
      guideText: guideTextFor,
      note: (message, error) => { console.warn(`[workspace-sidebar] ${message}:`, error) },
    }), 'workspace-sidebar: 待创建 worktree')
  })
  // 两个导航入口必须读同一页的会话列表。工作区行「+」也经 startSession → openWorkspace，
  // 后者按真实调用方排除它和本插件自己的两条新建路径，不用跨调用的全局开关。
  ctx.inject(['uiWorkspace', 'workspaces', 'sessions'], (sctx: Context) => {
    const uiWorkspace = sctx.get('uiWorkspace') as { openWorkspace: OpenWorkspace } | undefined
    const workspaces = sctx.get('workspaces') as IWorkspaces | undefined
    const sessions = sctx.get('sessions') as ISessions | undefined
    if (typeof uiWorkspace?.openWorkspace !== 'function' || !workspaces?.list || !sessions?.list) return
    const currentSessionId = () => mainViewSessionId(sessions.list.getSnapshot())
    sctx.effect(() => installStartInheritance(uiWorkspace, {
      ...bindingActions,
      currentSessionId,
      profileOf,
      mainDirOf: (id) => {
        // 换区后立刻新建时，复用的空白会话可能还带着旧组的主目录。
        const claimed = currentProfileClaims().get(id)
        if (claimed !== undefined && claimed !== sessionProfileOf(id)) {
          return workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(id as SessionId))?.path
        }
        return sessionMainDirOf(id)
      },
      profileRootOf,
      findWorkspaceId: (path) => workspaces.list.getSnapshot().items
        .find(candidate => samePath(candidate.path, path))?.workspaceId,
      createWorkspace: async (path) => {
        const workspace = await createWorkspaceAcceptingInstallation(input => workspaces.create(input), path)
        if (workspace === undefined) throw new InstallationDirectoryDeclinedError()
        return workspace.workspaceId
      },
      beginNavigation: () => (sctx.get('layout') as { beginNavigation?(): AbortSignal } | undefined)?.beginNavigation?.(),
      openWorkspace: (id, beforeOpen, options) => uiWorkspace.openWorkspace(id as WorkspaceId, beforeOpen, options),
    }), 'workspace-sidebar: 新会话继承归属')
    sctx.effect(() => installWorkspaceAdoption(uiWorkspace, {
      ...bindingActions,
      currentSessionId,
      isBlank: id => sessions.list.getSnapshot().byId[id as SessionId]?.blank === true,
      profileIdOf: profileOf,
      profileOf: profileById,
      workspacePathOf: id => workspaces.list.getSnapshot().items.find(item => item.workspaceId === id)?.path,
      isUnbinding,
      shouldSkip: skipNonHeroCaller,
    }), 'workspace-sidebar: 换工作区保留归属')
  })
  /**
   * 宿主的「在工作区里新建会话」入口。
   *
   * 不用 `startSession` 而用 `uiWorkspace.openWorkspace`：两者是同一套创建/复用空白
   * 会话的逻辑，但后者在会话成为主视图**之前**把 id 交给回调——工作组要在这个会话
   * 第一次被画出来之前写归属，晚了行会先出现在原工作区下面。
   */
  const openWorkspace: OpenWorkspace = (workspaceId, beforeOpen, options) => {
    const uiWorkspace = ctx.get('uiWorkspace') as { openWorkspace: OpenWorkspace } | undefined
    if (uiWorkspace === undefined) {
      return Promise.reject(new Error('uiWorkspace 不可用：无法在工作组里新建会话'))
    }
    return uiWorkspace.openWorkspace(workspaceId, beforeOpen, options)
  }
  let restore: (() => void) | undefined

  /** The shipped browser entry: the priority-0 registration of this slot. */
  const upstreamEntry = (): StoredEntry | undefined => ctx.slots
    .entries(SLOT)
    .find(entry => (entry.options.priority ?? 0) === 0 && entry.component !== undefined)

  const install = (): void => {
    if (restore !== undefined) return
    const entry = upstreamEntry()
    if (entry === undefined) return
    const original = entry.component as FC<SlotProps>
    const shadow = createShadow(original, tFilter, openWorkspace)
    entry.component = shadow
    // A swap alone does not notify the slot; a transient higher-priority entry
    // (never the cell's winner, so it never renders) makes the renderer re-read
    // the component it holds for this registration.
    try {
      const nudge = ctx.slots.register({ name: SLOT, priority: 1 }, () => null)
      nudge()
    } catch (error) {
      console.warn('workspace-sidebar: render nudge skipped:', error)
    }
    restore = () => {
      if (entry.component === shadow) entry.component = original
      restore = undefined
    }
  }

  // The shipped registration may land after this apply runs; the slot
  // subscription retries until it exists (a late install still re-renders
  // because the registration change itself is what notifies the slot).
  install()
  const stop = ctx.slots.subscribe(SLOT, install)
  ctx.effect(() => () => {
    stop()
    restore?.()
  }, 'workspace-sidebar: component swap')
  // 会话行菜单入口：与标题栏按钮打开同一个配置对话框，并带上该行会话 id。
  // 槽位由宿主 ui-workspace 声明（本插件只注入条目，不重声明子槽位）。
  ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
    { name: 'sidebar.workspaces.session.menu.item', id: 'workspace-sidebar:multi-root', order: 400 },
    SessionMenuEntry as never,
  ))
  // 会话行菜单的 worktree 入口：与「设置工作组归属…」并列，打开同一个对话框。
  ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
    { name: 'sidebar.workspaces.session.menu.item', id: 'workspace-sidebar:worktree', order: 410 },
    WorktreeMenuEntry as never,
  ))
  // 主目录只认当前槽的会话，不能在嵌入视图里借用主视图或另一标签页的归属。
  // 放标题右侧的动作区、取最左的 order（宿主「模式」静态标签是 -10），不占行尾工具区。
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register(
    {
      name: 'conversation.session.header.actions',
      id: 'workspace-sidebar:main-dir',
      order: -20,
      inject: (sessionId: unknown) => ({ sessionId: sessionIdFrom(sessionId) }),
    },
    MainDirChip as never,
  ))
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register(
    {
      name: 'conversation.session.header.utilities',
      id: 'workspace-sidebar:worktree',
      order: 40,
      inject: (sessionId: unknown) => ({ sessionId: sessionIdFrom(sessionId) ?? readMainSelectionSessionId() ?? null }),
    },
    WorktreeHeaderChip as never,
  ))
  // 新会话 hero 行的 worktree 入口：与工作组 chip 同一槽位，排在它后面。
  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register(
    {
      name: 'conversation.hero.options',
      id: 'workspace-sidebar:worktree',
      order: 12,
      inject: (sessionId: unknown) => ({ sessionId: sessionIdFrom(sessionId) }),
    },
    WorktreeHeroButton as never,
  ))
  // 「工作台配置」独立配置页：侧栏「全局面板」列表的图标入口（点击由布局层 selectPanel 完成），
  // 与 main keyed 页面同 id 配对。
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
    {
      name: 'sidebar.panellist',
      id: CONFIG_PAGE_ID,
      order: 50,
      label: () => CONFIG_PAGE_LABEL,
    },
    ConfigSidebarGlyph as never,
  ))
  ctx.slots.inject('main', () => ctx.slots.register(
    {
      name: 'main',
      key: CONFIG_PAGE_ID,
      // 无 layout 服务时不传 closePanel，页头因此不渲染关闭按钮；有服务时关闭调 selectPanel(null)。
      inject: () => ({
        presentation: 'panel',
        ...(layout() === undefined ? {} : { closePanel: closeConfigPanel }),
      }),
    } as never,
    ConfigPage as never,
  ))
  ctx.effect(() => persistSidebarWidth(ctx), 'workspace-sidebar: sidebar width')
  // 菜单图标：宿主的 contextMenu 覆盖层按 action 的 icon.key 找具名槽（找不到只是没图标），
  // 所以本插件自己的两个动作各自注册一个键，不借宿主的键（键是跨包共享的命名空间）。
  ctx.slots.inject('contextMenu.icon', function* () {
    yield ctx.slots.register({ name: 'contextMenu.icon', key: ARCHIVE_ICON_KEY }, IconArchiveOutlineRegular)
    yield ctx.slots.register({ name: 'contextMenu.icon', key: EDIT_WORKGROUP_ICON_KEY }, IconEditOutlineRegular)
  })
  // hero 工作组 chip 只提供解除归属，不接管宿主工作区选择器。这里的 order 只排同区
  // 先后，跨区排序由条目自己声明，见 docs/workgroups.md 的 hero 行 order 契约。
  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register(
    {
      name: 'conversation.hero.options',
      id: 'workspace-sidebar',
      order: 11,
      inject: (sessionId: unknown) => ({ sessionId: sessionIdFrom(sessionId) }),
    },
    HeroWorkgroupChip as never,
  ))
  /**
   * 工作区行菜单里的「按时间归档…」。
   *
   * 目标族用宿主自己的 `workspace`：重命名（100）、本插件（200）、删除（300）由同一个
   * 覆盖层按 order 排在一列（0.3.0 起中间还有宿主的「归档所有会话」250），焦点、键盘
   * 巡回、关闭与「在文件夹显示」等既有条目都保持宿主行为——不另做一个菜单组件。
   */
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace-sidebar:archive-workspace',
    target: 'workspace',
    order: 200,
    resolve: ({ workspaceId, displayTitle }) => [{
      id: 'archive-stale',
      label: tFilter('menu.archive'),
      icon: { key: ARCHIVE_ICON_KEY },
      run: () => { openArchive({ kind: 'workspace', id: workspaceId, name: displayTitle }) },
    }],
  }), 'workspace-sidebar: 工作区按时间归档菜单')
  /**
   * 工作组行的菜单。
   *
   * 工作组不是宿主的工作区记录，宿主没有它的行菜单，所以这里自注册一个目标族
   * （`workgroup`，见 `contract/slots.ts` 的 declare-merge）。行上仍渲染宿主的
   * `contextMenu.button` 触发器，菜单外观、定位与交互与工作区菜单完全一致；原先行内的
   * 编辑按钮移进这个菜单，行上只留「新建会话」。
   */
  ctx.effect(() => ctx.contextMenus.register({
    id: 'workspace-sidebar:workgroup',
    target: 'workgroup',
    order: 100,
    resolve: ({ profileId, name }) => [
      {
        id: 'edit',
        label: tFilter('menu.editWorkgroup'),
        icon: { key: EDIT_WORKGROUP_ICON_KEY },
        run: () => { openProfiles({ profileId }) },
      },
      {
        id: 'archive-stale',
        label: tFilter('menu.archive'),
        icon: { key: ARCHIVE_ICON_KEY },
        separatorBefore: true,
        run: () => { openArchive({ kind: 'profile', id: profileId, name }) },
      },
    ],
  }), 'workspace-sidebar: 工作组菜单')
}

/** Browser-storage key holding the last expanded sidebar width. */
const SIDEBAR_WIDTH_KEY = 'dsh-workspace-sidebar:sidebar-width'
/** 宿主 0.3.0 的宽度存档键（`ui-layout` 的 `LAYOUT_WIDTHS_STORAGE_KEY`，形状 `{ sidebar, rightbar }`）。 */
const LAYOUT_WIDTHS_KEY = 'dsh.layout.widths'

/** The frame registration's singleton layout store instance, once it exists. */
interface LayoutInstance {
  getSnapshot?: () => { layoutInfo?: { sidebar?: number } }
  subscribe?: (listener: () => void) => () => void
  actions?: { setSidebar?: (px: number) => void }
}

/**
 * Remember the expanded sidebar width across app restarts.
 *
 * The frame's layout store drops the drag width on close and reopens at the
 * contract default (0.3.0 also persists `dsh.layout.widths`, but a collapse
 * writes 0 there, which its restore treats as "default"). This keeps the
 * last expanded width in browser storage and restores it across restarts
 * and collapse/reopen. Width 0 is never stored, and both versions start with
 * the sidebar open, so a restart is exactly when the remembered width is
 * reapplied; a plugin reload while the sidebar is closed only records the
 * width and never reopens it.
 *
 * 收起后再打开是宿主的「忘掉拖拽宽度」路径：它把宽度写回契约默认值。若按普通
 * 变化记下来，一次折叠/展开就把存档覆盖成默认值——之后重载、重启都变窄。所以
 * 收起只记「关着」，重开后的第一个正向宽度视为宿主默认值、换回记住的宽度。
 * @param ctx - client root context.
 * @returns cleanup releasing the store subscription.
 */
function persistSidebarWidth(ctx: Context): () => void {
  let dispose: (() => void) | undefined
  let applied = false
  const attach = (): void => {
    if (dispose !== undefined) return
    const entry = ctx.slots.entries('root').find(candidate => candidate.store !== undefined)
    const store = (entry?.store as { create?: () => LayoutInstance } | undefined)?.create?.()
    if (store === undefined) return
    const read = (): number | undefined => {
      const width = store.getSnapshot?.().layoutInfo?.sidebar
      return typeof width === 'number' ? width : undefined
    }
    let last = read()
    /** 用户拖出来的宽度：收起后重开按它恢复。 */
    let remembered = last !== undefined && last > 0 ? last : 0
    /** 收起态只活在这次会话里，不写存档，也不该把侧栏顶开。 */
    let closed = last === 0
    /** 记下用户宽度并写存档；写失败只损失记忆。 */
    const remember = (width: number): void => {
      remembered = width
      last = width
      try {
        window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width))
      } catch (error) {
        console.warn('workspace-sidebar: sidebar width persist skipped:', error)
      }
    }
    if (!applied) {
      applied = true
      try {
        // 两版宿主并存：0.3.0 自己持久化宽度（store 创建时已恢复），0.2.2 没有这层。
        // 官方键优先——插件被禁用/卸载期间用户拖过宽度时只有官方键是新的，用插件键
        // 会把用户更新的宽度覆盖掉。插件键继续写（0.2.2 的唯一真源）。
        const pluginRaw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY) ?? undefined
        const saved = preferredSidebarWidth({
          officialRaw: window.localStorage.getItem(LAYOUT_WIDTHS_KEY) ?? undefined,
          pluginRaw,
        })
        if (saved !== undefined) {
          remembered = saved
          // 收起时只记宽度：插件重载不该替用户把侧栏展开。
          if (!closed && last !== saved) {
            store.actions?.setSidebar?.(saved)
            const restored = read()
            if (restored !== undefined && restored > 0) {
              remembered = restored
              last = restored
            }
          }
          // 把最终采用的正数宽度同步到插件键：0.3.0 折叠会把官方键写成 0，不趁挂载
          // 对齐时，之后未拖拽就折叠并重启会回落到禁用前的旧插件键或丢失宽度。
          if (pluginRaw !== String(remembered)) {
            window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(remembered))
          }
        } else if (last !== undefined && last > 0) {
          // First run with no stored width: capture the width the shell opened
          // with, so the next start restores it even if the user never drags.
          window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(last))
        }
      } catch (error) {
        console.warn('workspace-sidebar: sidebar width restore skipped:', error)
      }
    }
    const stop = store.subscribe?.(() => {
      const width = read()
      if (width === undefined || width < 0) return
      if (width === 0) {
        closed = true
        last = 0
        return
      }
      if (width === last) return
      // 收起后的第一个正向宽度是宿主的重开默认值，不是拖拽：换回记住的宽度而不是
      // 把它记成新偏好（否则一次折叠/展开就把存档覆盖成默认值）。
      if (closed && remembered > 0 && width !== remembered) {
        closed = false
        last = width
        store.actions?.setSidebar?.(remembered)
        return
      }
      closed = false
      remember(width)
    })
    dispose = () => { stop?.() }
  }
  attach()
  const stopSlots = ctx.slots.subscribe('root', attach)
  return () => {
    stopSlots()
    dispose?.()
  }
}
