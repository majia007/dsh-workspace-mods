/**
 * 「工作台配置」独立配置页（`sidebar.panellist` 入口 + `main` keyed 页面）。
 *
 * 页面骨架按 `_docs/dsh-web-ui.md` §8：页头（图标/标题/说明/关闭钮）→ 固定页签行 →
 * 可滚动卡片流 → 固定页脚操作行。带草稿的页签各自持有草稿、脏判定、
 * 保存/还原按钮与状态行（工作组页签无草稿、只放打开工作组管理对话框的入口）；
 * 面板常挂载（`hidden` 隐藏），切页签不丢草稿；保存只提交当前页签的动作。
 *
 * 数据面复用 `profiles/ui.ts` 的模块级 store：挂载时按需读一次快照，保存经
 * `runProfileMutation` 写回并拿最新快照，「重新读取」经 `reloadProfiles` 重拉并丢弃
 * 全部未保存草稿（失败保留草稿）。纯逻辑（草稿模型/校验/动作体/状态机）在
 * `page-model.ts`，本文件只负责渲染与交互。
 * @module client/config/ConfigPage
 */
import { useEffect, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactElement } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DISPLAY_HOURS_MAX, DISPLAY_LIMIT_MAX, DISPLAY_LIMIT_MIN } from '../../display.ts'
import {
  MESSAGING_MAX_MAX, MESSAGING_MAX_MIN, MESSAGING_WINDOW_MAX, MESSAGING_WINDOW_MIN,
  SESSION_READ_LIMIT_MAX, SESSION_READ_LIMIT_MIN,
} from '../../messaging.ts'
import {
  DEFAULT_WORKTREE, WORKTREE_DEPTH_MAX, WORKTREE_DEPTH_MIN,
} from '../../worktree-config.ts'
import {
  REFERENCE_DIRECTORIES_MAX, REFERENCE_MAX_ENTRIES_DEFAULT, REFERENCE_MAX_ENTRIES_MAX, REFERENCE_MAX_ENTRIES_MIN,
} from '../../reference-config.ts'
import {
  ensureProfilesLoaded, openProfiles, reloadProfiles, runProfileMutation, useProfilesUi,
} from '../profiles/ui.ts'
import {
  buildSaveAction, CONFIG_TABS, configDraftsReducer, HOST_OUTDATED_HINT, INITIAL_CONFIG_DRAFT_STATE,
  isHostSnapshotCompatible, isTabDirty,
  type ConfigTab, type DisplayDraft, type MessagingDraft, type ReferenceDraft, type SelectOption,
  type SubagentsDraft, type TabMessage, type WorktreeDraft,
} from './page-model.ts'
import { Card, PanelActions, SelectControl, type PanelProps } from './ConfigControls.tsx'
import { SubagentsPanel } from './SubagentPanel.tsx'
import css from './ConfigPage.module.css'

/** 全局面板 id：侧栏入口（`sidebar.panellist`）与主面板页（`main`）的配对键。 */
export const CONFIG_PAGE_ID = 'workspace-mods'
/** 页面标题与侧栏条目名（两处必须同字）。 */
export const CONFIG_PAGE_LABEL = '工作台配置'

/** 空消息表（每次重读成功后用来清空所有页签的状态行）。 */
const EMPTY_MESSAGES: Record<ConfigTab, TabMessage | null> = {
  display: null,
  messaging: null,
  reference: null,
  worktree: null,
  subagents: null,
  workgroups: null,
}

/** 空在途表：页签之间互不阻塞，保存中只禁用该页签的按钮。 */
const EMPTY_SAVING: Record<ConfigTab, boolean> = {
  display: false,
  messaging: false,
  reference: false,
  worktree: false,
  subagents: false,
  workgroups: false,
}

/** 页脚的常驻全局提示（说明草稿与「重新读取」的口径）。 */
const GLOBAL_HINT = '各页签的草稿互相独立；保存只提交当前页签，「重新读取」会丢弃全部未保存草稿。'

/** 页脚全局提示的形态。 */
type GlobalNoteKind = 'info' | 'ok' | 'error'

/** 页脚全局提示。 */
interface GlobalNote {
  readonly kind: GlobalNoteKind
  readonly text: string
}

/**
 * 侧栏「全局面板」入口与页头共用的图标。
 *
 * `sidebar.panellist` 的 owner props 带 `{ size, active }`（宿主 `PanelIcon` 传入），
 * 这里两处都吃：`active` 时右上角协作节点填实，未选中只描边。
 * @param props - 图标尺寸与选中态。
 * @returns 侧栏/协作主题的 SVG。
 */
export function ConfigSidebarGlyph({ size = 16, active = false }: {
  readonly size?: number
  readonly active?: boolean
}): ReactElement {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} fill="none" aria-hidden="true" data-active={active ? '1' : undefined}>
      <rect x="3" y="5" width="26" height="22" rx="5" stroke="currentColor" strokeWidth="2.2" />
      <path d="M12 5v22" stroke="currentColor" strokeWidth="2.2" />
      <circle cx="7.5" cy="11" r="1.6" fill="currentColor" />
      <circle cx="7.5" cy="17" r="1.6" fill="currentColor" />
      <path d="M17 12h7M17 17h7M17 22h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="24" cy="8" r="2.4" fill={active ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.6" />
    </svg>
  )
}

/* ---------- 侧栏显示 ---------- */

function DisplayPanel({ active, draft, dirty, saving, saveBlocked = false, message, onChange, onSave, onRestore }: PanelProps<DisplayDraft>): ReactElement {
  return (
    <div
      className={css.configPagePanel}
      role="tabpanel"
      id="workspace-mods-panel-display"
      aria-labelledby="workspace-mods-tab-display"
      hidden={!active}
    >
      <Card
        title="侧栏默认显示"
        description="决定每个工作组 / 工作区默认画出多少会话行，以及多旧的行自动折叠。折叠只是默认收起，展开后仍能看到，不会归档。"
      >
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>默认最多显示</span>
          <span className={css.configPageControl}>
            <input
              className={css.configPageInput}
              type="text"
              inputMode="numeric"
              value={draft.visibleLimit}
              aria-label="默认最多显示的项目数"
              data-field="display.visibleLimit"
              onChange={event => { onChange({ ...draft, visibleLimit: event.target.value }) }}
            />
            <span className={css.configPageUnit}>个项目</span>
          </span>
        </label>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>自动折叠早于</span>
          <span className={css.configPageControl}>
            <input
              className={css.configPageInput}
              type="text"
              inputMode="numeric"
              value={draft.collapseHours}
              aria-label="自动折叠的小时数"
              data-field="display.collapseHours"
              onChange={event => { onChange({ ...draft, collapseHours: event.target.value }) }}
            />
            <span className={css.configPageUnit}>小时的项目</span>
          </span>
        </label>
        <p className={css.configPageHint}>
          条数范围 {DISPLAY_LIMIT_MIN}–{DISPLAY_LIMIT_MAX}；小时范围 0–{DISPLAY_HOURS_MAX}，填 0 关闭自动折叠。
          运行中、等用户、异常、草稿、当前会话等需要留意的行不会被时间阈值藏起。
        </p>
      </Card>
      <PanelActions dirty={dirty} saving={saving} saveBlocked={saveBlocked} message={message} onSave={onSave} onRestore={onRestore} />
    </div>
  )
}

/* ---------- 会话与消息 ---------- */

function MessagingPanel({ active, draft, dirty, saving, saveBlocked = false, message, onChange, onSave, onRestore }: PanelProps<MessagingDraft>): ReactElement {
  const readModeOptions: readonly SelectOption[] = [
    { value: 'body', label: '正文（正文与工具调用摘要）' },
    { value: 'full', label: '完整（保留全部内容块）' },
  ]
  return (
    <div
      className={css.configPagePanel}
      role="tabpanel"
      id="workspace-mods-panel-messaging"
      aria-labelledby="workspace-mods-tab-messaging"
      hidden={!active}
    >
      <Card
        title="会话间消息"
        description="控制 session_send 的滑动窗口限流，以及 session_read 未指定参数时的默认读取模式与条数。"
      >
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>限流窗口</span>
          <span className={css.configPageControl}>
            <input
              className={css.configPageInput}
              type="text"
              inputMode="numeric"
              value={draft.windowSeconds}
              aria-label="限流窗口的秒数"
              data-field="messaging.windowSeconds"
              onChange={event => { onChange({ ...draft, windowSeconds: event.target.value }) }}
            />
            <span className={css.configPageUnit}>秒</span>
          </span>
        </label>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>窗口内最多互发</span>
          <span className={css.configPageControl}>
            <input
              className={css.configPageInput}
              type="text"
              inputMode="numeric"
              value={draft.maxMessages}
              aria-label="窗口内允许互发的条数"
              data-field="messaging.maxMessages"
              onChange={event => { onChange({ ...draft, maxMessages: event.target.value }) }}
            />
            <span className={css.configPageUnit}>条</span>
          </span>
        </label>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>session_read 默认模式</span>
          <SelectControl
            field="messaging.readMode"
            label="session_read 默认读取模式"
            value={draft.readMode}
            options={readModeOptions}
            onChange={value => { onChange({ ...draft, readMode: value === 'full' ? 'full' : 'body' }) }}
          />
        </label>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>默认读取条数</span>
          <span className={css.configPageControl}>
            <input
              className={css.configPageInput}
              type="text"
              inputMode="numeric"
              value={draft.readLimit}
              aria-label="session_read 默认读取条数"
              data-field="messaging.readLimit"
              onChange={event => { onChange({ ...draft, readLimit: event.target.value }) }}
            />
            <span className={css.configPageUnit}>条</span>
          </span>
        </label>
        <p className={css.configPageHint}>
          窗口 {MESSAGING_WINDOW_MIN}–{MESSAGING_WINDOW_MAX} 秒，窗口内条数 {MESSAGING_MAX_MIN}–{MESSAGING_MAX_MAX} 条；
          默认条数 {SESSION_READ_LIMIT_MIN}–{SESSION_READ_LIMIT_MAX} 条。限流只防两个会话来回对刷的极端情况，不是配额；
          超过后单次发送被拒绝，等窗口滑过即可恢复。默认模式与条数只在调用 session_read 未显式传参时生效。
        </p>
      </Card>
      <PanelActions dirty={dirty} saving={saving} saveBlocked={saveBlocked} message={message} onSave={onSave} onRestore={onRestore} />
    </div>
  )
}

/* ---------- @ 补全 ---------- */

function ReferencePanel({ active, draft, dirty, saving, saveBlocked = false, message, onChange, onSave, onRestore }: PanelProps<ReferenceDraft>): ReactElement {
  const updateDirectory = (index: number, value: string): void => {
    onChange({ ...draft, directories: draft.directories.map((item, itemIndex) => (itemIndex === index ? value : item)) })
  }
  const removeDirectory = (index: number): void => {
    onChange({ ...draft, directories: draft.directories.filter((_, itemIndex) => itemIndex !== index) })
  }
  const addDirectory = (): void => {
    onChange({ ...draft, directories: [...draft.directories, ''] })
  }
  return (
    <div
      className={css.configPagePanel}
      role="tabpanel"
      id="workspace-mods-panel-reference"
      aria-labelledby="workspace-mods-tab-reference"
      hidden={!active}
    >
      <Card
        title="@ 匹配目录"
        description="在会话工作目录与工作组其余目录之外，再给 @ 补全加入这些相对子目录；目录名以 . 开头也能默认命中（不被隐藏规则过滤）。"
      >
        {draft.directories.length === 0 && (
          <p className={css.configPageEmpty}>还没有配置 @ 匹配目录。点「添加目录」新建一个，例如 .agents。</p>
        )}
        {draft.directories.map((directory, index) => (
          <div key={index} className={css.configPageReferenceRow}>
            <input
              className={`${css.configPageInput} ${css.configPageInputWide}`}
              type="text"
              value={directory}
              aria-label={`第 ${index + 1} 个 @ 匹配目录`}
              data-field={`reference.directory.${index}`}
              placeholder="相对路径，例如 .agents"
              onChange={event => { updateDirectory(index, event.target.value) }}
            />
            <button
              type="button"
              className={css.configPageRemoveItem}
              data-action="remove-reference-directory"
              data-index={index}
              aria-label={`删除第 ${index + 1} 个 @ 匹配目录`}
              onClick={() => { removeDirectory(index) }}
            >
              删除
            </button>
          </div>
        ))}
        <div className={css.configPageListActions}>
          <Button
            variant="outline"
            size="sm"
            disabled={draft.directories.length >= REFERENCE_DIRECTORIES_MAX}
            onClick={addDirectory}
          >
            添加目录
          </Button>
        </div>
        <p className={css.configPageHint}>
          每条填相对路径（不能是绝对路径或包含 ..），会在每个搜索根——会话当前工作目录与工作组的各条目录——下查找同名子目录并并进 @ 补全；
          例如填 .agents 时，敲 @ 或裸片段默认就能匹配各根下 .agents 里的文件，不再因为目录用 . 开头而被隐藏。目录内部的隐藏文件仍按原规则（片段以 . 开头才显示）。
          最多 {REFERENCE_DIRECTORIES_MAX} 个；不配置时行为与之前一致。
        </p>
      </Card>
      <Card
        title="补全索引"
        description="限制 @ 补全索引在每个搜索根里最多收录多少条文件与目录；上限越大能覆盖的目录越多，重建索引的耗时与内存也越高。"
      >
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>每个目录最多收录</span>
          <span className={css.configPageControl}>
            <input
              className={css.configPageInput}
              type="text"
              inputMode="numeric"
              value={draft.maxEntries}
              aria-label="每个目录最多收录的索引条目数"
              data-field="reference.maxEntries"
              onChange={event => { onChange({ ...draft, maxEntries: event.target.value }) }}
            />
            <span className={css.configPageUnit}>条</span>
          </span>
        </label>
        <p className={css.configPageHint}>
          范围 {REFERENCE_MAX_ENTRIES_MIN}–{REFERENCE_MAX_ENTRIES_MAX}，默认 {REFERENCE_MAX_ENTRIES_DEFAULT}。
          每个搜索根（工作组的各条目录与配置的匹配目录）各自独立计算这个预算，互不挤占；
          合并后的索引总条目可以超过这个值。保存后下一次查询按新预算重建索引。
        </p>
      </Card>
      <Card
        title="搜索行为"
        description="两个开关都按保存后的配置立即作用于下一次 @ 补全查询。"
      >
        <button
          type="button"
          role="switch"
          aria-checked={draft.unlimitedOnEmpty}
          aria-label="空结果时忽略单目录上限继续搜索"
          className={css.configPageSwitchRow}
          data-field="reference.unlimitedOnEmpty"
          onClick={() => { onChange({ ...draft, unlimitedOnEmpty: !draft.unlimitedOnEmpty }) }}
        >
          <span className={css.configPageSwitchTrack} data-on={draft.unlimitedOnEmpty ? '1' : '0'} aria-hidden="true">
            <span className={css.configPageSwitchThumb} />
          </span>
          <span className={css.configPageSwitchBody}>
            <span className={css.configPageSwitchLabel}>空结果时忽略单目录上限继续搜索</span>
            <span className={css.configPageHint}>
              按当前索引搜不到结果时，忽略每个搜索根的条目预算继续向下搜索，直到找到匹配或确认没有结果；
              目录很多时不易漏文件，空结果查询可能更慢。
            </span>
          </span>
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={draft.slashAsSeparator}
          aria-label="把 / 当作路径分隔符匹配"
          className={css.configPageSwitchRow}
          data-field="reference.slashAsSeparator"
          onClick={() => { onChange({ ...draft, slashAsSeparator: !draft.slashAsSeparator }) }}
        >
          <span className={css.configPageSwitchTrack} data-on={draft.slashAsSeparator ? '1' : '0'} aria-hidden="true">
            <span className={css.configPageSwitchThumb} />
          </span>
          <span className={css.configPageSwitchBody}>
            <span className={css.configPageSwitchLabel}>把 / 当作路径分隔符匹配</span>
            <span className={css.configPageHint}>
              把 @ 后连续非空白字符里的 / 拆成多段分别做模糊匹配：每段只能命中一个目录或文件名（不能跨目录拼字），
              各段按路径顺序匹配、中间可跳过其它目录。例如 aaa/vvv 可匹配 aaa111/ccc/22vvvv22，
              并在当前工作目录与工作组各目录中搜索。
            </span>
          </span>
        </button>
      </Card>
      <PanelActions dirty={dirty} saving={saving} saveBlocked={saveBlocked} message={message} onSave={onSave} onRestore={onRestore} />
    </div>
  )
}

/* ---------- Git 工作树 ---------- */

function WorktreePanel({ active, draft, dirty, saving, saveBlocked = false, message, onChange, onSave, onRestore }: PanelProps<WorktreeDraft>): ReactElement {
  return (
    <div
      className={css.configPagePanel}
      role="tabpanel"
      id="workspace-mods-panel-worktree"
      aria-labelledby="workspace-mods-tab-worktree"
      hidden={!active}
    >
      <Card
        title="Git 工作树"
        description="session_worktree 的检出池目录与子仓库递归深度。检出一律由本插件直接跑 git；改动在下一次创建或清理检出时生效。"
      >
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>检出池目录</span>
          <input
            className={`${css.configPageInput} ${css.configPageInputWide}`}
            type="text"
            value={draft.directory}
            aria-label="检出池目录（相对源仓库根）"
            data-field="worktree.directory"
            onChange={event => { onChange({ ...draft, directory: event.target.value }) }}
          />
        </label>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>子仓库递归深度</span>
          <span className={css.configPageControl}>
            <input
              className={css.configPageInput}
              type="text"
              inputMode="numeric"
              value={draft.depth}
              aria-label="子仓库递归层数"
              data-field="worktree.depth"
              onChange={event => { onChange({ ...draft, depth: event.target.value }) }}
            />
            <span className={css.configPageUnit}>层</span>
          </span>
        </label>
        <p className={css.configPageHint}>
          目录相对源仓库根（默认 {DEFAULT_WORKTREE.directory}），不能是绝对路径或包含 ..；
          深度 {WORKTREE_DEPTH_MIN}–{WORKTREE_DEPTH_MAX} 层（默认 {DEFAULT_WORKTREE.depth} 层，0 表示不自动检出子仓库）。
          子仓库按源树相对路径跟随父检出建在同一检出目录里。
        </p>
      </Card>
      <PanelActions dirty={dirty} saving={saving} saveBlocked={saveBlocked} message={message} onSave={onSave} onRestore={onRestore} />
    </div>
  )
}

/* ---------- 工作组 ---------- */

/** 工作组页签：无草稿，只放打开工作组管理对话框的入口（对话框自带保存，不走本页草稿状态机）。 */
function WorkgroupsPanel({ active }: { readonly active: boolean }): ReactElement {
  return (
    <div
      className={css.configPagePanel}
      role="tabpanel"
      id="workspace-mods-panel-workgroups"
      aria-labelledby="workspace-mods-tab-workgroups"
      hidden={!active}
    >
      <Card
        title="工作组"
        description="目录、别名与绑定都在独立的工作组管理对话框里维护，本页签不直接编辑。"
      >
        <Button variant="outline" size="sm" onClick={() => { openProfiles() }} title="打开工作组管理对话框">
          工作组管理…
        </Button>
      </Card>
    </div>
  )
}

/* ---------- 页面本体 ---------- */

/**
 * 「工作台配置」配置页。
 * @param props.closePanel - 关闭面板（回到会话）；无 layout 服务时宿主不传，页头不渲染关闭按钮。
 * @returns 页面元素。
 */
export function ConfigPage({ closePanel }: { readonly closePanel?: () => void } = {}): ReactElement {
  const ui = useProfilesUi()
  const snapshot = ui.snapshot
  const [tab, setTab] = useState<ConfigTab>('display')
  const [draftState, dispatch] = useReducer(configDraftsReducer, INITIAL_CONFIG_DRAFT_STATE)
  const [messages, setMessages] = useState<Record<ConfigTab, TabMessage | null>>(EMPTY_MESSAGES)
  const [savingTabs, setSavingTabs] = useState<Record<ConfigTab, boolean>>(EMPTY_SAVING)
  const [reloading, setReloading] = useState(false)
  const [globalNote, setGlobalNote] = useState<GlobalNote>({ kind: 'info', text: GLOBAL_HINT })
  const mountedRef = useRef(true)
  const inFlightRef = useRef<Record<ConfigTab, boolean>>(EMPTY_SAVING)
  const reloadRef = useRef(false)
  const tabRefs = useRef<Partial<Record<ConfigTab, HTMLButtonElement | null>>>({})

  // 挂载时按需读一份快照：store 为空才发请求，已有快照直接复用；刷新由页脚「重新读取」负责。
  useEffect(() => { ensureProfilesLoaded() }, [])
  // 卸载后不再写组件本地状态（在途保存仍会把 Host 返回的快照写回全局 store，侧栏照常更新）。
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  // 全局 store 的快照变化（保存回包、侧栏绑定、重新读取）统一交给状态机合并草稿。
  useEffect(() => {
    if (snapshot !== null) dispatch({ type: 'snapshot', snapshot })
  }, [snapshot])

  const baseline = draftState.baseline
  const drafts = draftState.drafts
  const dirtyByTab: Record<ConfigTab, boolean> = drafts !== null && baseline !== null
    ? {
        display: isTabDirty('display', drafts, baseline),
        messaging: isTabDirty('messaging', drafts, baseline),
        reference: isTabDirty('reference', drafts, baseline),
        worktree: isTabDirty('worktree', drafts, baseline),
        subagents: isTabDirty('subagents', drafts, baseline),
        workgroups: isTabDirty('workgroups', drafts, baseline),
      }
    : { display: false, messaging: false, reference: false, worktree: false, subagents: false, workgroups: false }
  const anySaving = savingTabs.display || savingTabs.messaging || savingTabs.reference || savingTabs.worktree || savingTabs.subagents || savingTabs.workgroups
  // 宿主快照版本必须是当前 v4：旧 Host 缺 version 时保存会把新字段静默归一成默认值。
  const hostOutdated = snapshot !== null && !isHostSnapshotCompatible(snapshot)
  const initialError = snapshot === null && ui.error !== null && !ui.loading ? ui.error : null

  function setMessage(target: ConfigTab, message: TabMessage | null): void {
    setMessages(previous => (previous[target] === message ? previous : { ...previous, [target]: message }))
  }

  function clearMessage(target: ConfigTab): void {
    setMessages(previous => (previous[target] === null ? previous : { ...previous, [target]: null }))
  }

  function setTabSaving(target: ConfigTab, value: boolean): void {
    inFlightRef.current = { ...inFlightRef.current, [target]: value }
    if (!mountedRef.current) return
    setSavingTabs(previous => (previous[target] === value ? previous : { ...previous, [target]: value }))
  }

  function updateDisplay(next: DisplayDraft): void {
    dispatch({ type: 'edit-display', draft: next })
    clearMessage('display')
  }
  function updateMessaging(next: MessagingDraft): void {
    dispatch({ type: 'edit-messaging', draft: next })
    clearMessage('messaging')
  }
  function updateReference(next: ReferenceDraft): void {
    dispatch({ type: 'edit-reference', draft: next })
    clearMessage('reference')
  }
  function updateWorktree(next: WorktreeDraft): void {
    dispatch({ type: 'edit-worktree', draft: next })
    clearMessage('worktree')
  }
  function updateSubagents(next: SubagentsDraft): void {
    dispatch({ type: 'edit-subagents', draft: next })
    clearMessage('subagents')
  }
  function restoreTab(target: ConfigTab): void {
    dispatch({ type: 'restore', tab: target })
    clearMessage(target)
  }

  /**
   * 保存当前页签：只提交该页签的动作；非法输入先在校验阶段拦下、不发请求。
   * 失败保留草稿并把 Host 原文写进该页签状态行；成功用返回快照更新基线（状态机把
   * 已保存页签的草稿重置为宿主值，其余页签按干净/脏各自跟随或保留）。
   */
  async function saveTab(target: ConfigTab): Promise<void> {
    if (baseline === null || drafts === null || inFlightRef.current[target]) return
    if (!isHostSnapshotCompatible(baseline)) {
      setMessage(target, { kind: 'error', text: HOST_OUTDATED_HINT })
      return
    }
    const action = buildSaveAction(target, drafts)
    if (!action.ok) {
      setMessage(target, { kind: 'error', text: action.error })
      return
    }
    const submitted = drafts
    setTabSaving(target, true)
    setMessage(target, null)
    try {
      const result = await runProfileMutation(action.value)
      if (!mountedRef.current) return
      if (result.error !== null) {
        setMessage(target, { kind: 'error', text: result.error })
        return
      }
      if (result.snapshot === null) {
        setMessage(target, { kind: 'error', text: '保存成功但未返回配置快照，请重新读取后再确认' })
        return
      }
      dispatch({ type: 'saved', tab: target, snapshot: result.snapshot, submitted })
      setMessage(target, { kind: 'ok', text: '已保存' })
    } finally {
      setTabSaving(target, false)
    }
  }

  /**
   * 「重新读取」：从 Host 重新拉快照并丢弃全部未保存草稿；失败保留草稿、只在页脚提示。
   */
  async function reload(): Promise<void> {
    if (reloadRef.current) return
    reloadRef.current = true
    setReloading(true)
    setGlobalNote({ kind: 'info', text: '正在重新读取配置…' })
    try {
      const result = await reloadProfiles()
      if (!mountedRef.current) return
      if (result.error !== null) {
        setGlobalNote({ kind: 'error', text: `重新读取失败：${result.error}` })
        return
      }
      if (result.snapshot !== null) dispatch({ type: 'reset', snapshot: result.snapshot })
      setMessages(EMPTY_MESSAGES)
      setGlobalNote({ kind: 'ok', text: '已重新读取配置，全部未保存草稿已丢弃' })
    } catch (error) {
      if (mountedRef.current) {
        setGlobalNote({ kind: 'error', text: `重新读取失败：${error instanceof Error ? error.message : String(error)}` })
      }
    } finally {
      reloadRef.current = false
      if (mountedRef.current) setReloading(false)
    }
  }

  /** 页签键盘导航：←/→ 循环、Home/End 首尾（roving tabindex，焦点跟随选中）。 */
  function moveTabFocus(event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void {
    let nextIndex: number
    switch (event.key) {
      case 'ArrowRight': nextIndex = (index + 1) % CONFIG_TABS.length; break
      case 'ArrowLeft': nextIndex = (index - 1 + CONFIG_TABS.length) % CONFIG_TABS.length; break
      case 'Home': nextIndex = 0; break
      case 'End': nextIndex = CONFIG_TABS.length - 1; break
      default: return
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    const next = CONFIG_TABS[nextIndex]
    setTab(next.id)
    tabRefs.current[next.id]?.focus()
  }

  const shownNote: GlobalNote = hostOutdated
    ? { kind: 'error', text: HOST_OUTDATED_HINT }
    : globalNote

  return (
    <div className={css.configPage} data-config-page={CONFIG_PAGE_ID}>
      <header className={css.configPageHead}>
        <span className={css.configPageHeadIcon} aria-hidden="true"><ConfigSidebarGlyph size={18} active /></span>
        <div className={css.configPageHeadText}>
          <h1 className={css.configPageTitle}>{CONFIG_PAGE_LABEL}</h1>
          <p className={css.configPageSubtitle}>
            配置侧栏默认显示与自动折叠、会话间消息与读取默认值、@ 补全匹配目录、索引预算与搜索行为、Git 工作树检出池，以及具名子代理的描述信息、上下文提示与模型路由。
          </p>
        </div>
        {closePanel !== undefined && (
          <button type="button" className={css.configPageClose} aria-label="关闭" title="关闭" onClick={closePanel}>
            ✕
          </button>
        )}
      </header>
      <div className={css.configPageTabBar}>
        <div className={css.configPageTabs} role="tablist" aria-label={`${CONFIG_PAGE_LABEL}页签`}>
          {CONFIG_TABS.map((item, index) => {
            const active = tab === item.id
            const dirty = dirtyByTab[item.id]
            return (
              <button
                key={item.id}
                ref={node => { tabRefs.current[item.id] = node }}
                type="button"
                role="tab"
                id={`workspace-mods-tab-${item.id}`}
                aria-selected={active}
                aria-controls={`workspace-mods-panel-${item.id}`}
                aria-label={dirty ? `${item.label}（有未保存的改动）` : item.label}
                tabIndex={active ? 0 : -1}
                data-tab={item.id}
                data-dirty={dirty ? '1' : undefined}
                className={active ? css.configPageTabActive : css.configPageTab}
                title={dirty ? `${item.label}（有未保存的改动）` : item.label}
                onClick={() => { setTab(item.id) }}
                onKeyDown={event => { moveTabFocus(event, index) }}
              >
                <span>{item.label}</span>
                {dirty && <span className={css.configPageDirtyDot} aria-hidden="true" />}
              </button>
            )
          })}
        </div>
      </div>
      <div className={css.configPageScroll}>
        {snapshot !== null && drafts !== null ? (
          <>
            <DisplayPanel
              active={tab === 'display'}
              draft={drafts.display}
              dirty={dirtyByTab.display}
              saving={savingTabs.display}
              saveBlocked={hostOutdated}
              message={messages.display}
              onChange={updateDisplay}
              onSave={() => { void saveTab('display') }}
              onRestore={() => { restoreTab('display') }}
            />
            <MessagingPanel
              active={tab === 'messaging'}
              draft={drafts.messaging}
              dirty={dirtyByTab.messaging}
              saving={savingTabs.messaging}
              saveBlocked={hostOutdated}
              message={messages.messaging}
              onChange={updateMessaging}
              onSave={() => { void saveTab('messaging') }}
              onRestore={() => { restoreTab('messaging') }}
            />
            <ReferencePanel
              active={tab === 'reference'}
              draft={drafts.reference}
              dirty={dirtyByTab.reference}
              saving={savingTabs.reference}
              saveBlocked={hostOutdated}
              message={messages.reference}
              onChange={updateReference}
              onSave={() => { void saveTab('reference') }}
              onRestore={() => { restoreTab('reference') }}
            />
            <WorktreePanel
              active={tab === 'worktree'}
              draft={drafts.worktree}
              dirty={dirtyByTab.worktree}
              saving={savingTabs.worktree}
              saveBlocked={hostOutdated}
              message={messages.worktree}
              onChange={updateWorktree}
              onSave={() => { void saveTab('worktree') }}
              onRestore={() => { restoreTab('worktree') }}
            />
            <SubagentsPanel
              active={tab === 'subagents'}
              draft={drafts.subagents}
              options={snapshot.subagentOptions}
              dirty={dirtyByTab.subagents}
              saving={savingTabs.subagents}
              saveBlocked={hostOutdated}
              message={messages.subagents}
              onChange={updateSubagents}
              onSave={() => { void saveTab('subagents') }}
              onRestore={() => { restoreTab('subagents') }}
              savedNames={baseline !== null ? baseline.subagents.items.map(item => item.name) : []}
            />
            <WorkgroupsPanel active={tab === 'workgroups'} />
          </>
        ) : initialError !== null ? (
          <section className={css.configPageCard} data-state="load-error">
            <div className={css.configPageCardHead}>
              <h2 className={css.configPageCardTitle}>读取配置失败</h2>
              <p className={css.configPageCardDesc}>没有拿到配置快照；页头与页签仍可用，可以再试一次。</p>
            </div>
            <div className={css.configPageCardBody}>
              <p className={css.configPageErrorText} role="alert">{initialError}</p>
              <div className={css.configPageActions}>
                <Button variant="outline" size="sm" disabled={reloading} onClick={() => { void reload() }}>
                  {reloading ? '读取中…' : '重试'}
                </Button>
              </div>
            </div>
          </section>
        ) : (
          <div className={css.configPageLoading} role="status" aria-live="polite">
            正在读取配置快照…
          </div>
        )}
      </div>
      <footer className={css.configPageFoot}>
        <Button
          variant="outline"
          size="sm"
          disabled={reloading || anySaving}
          onClick={() => { void reload() }}
          title="重新读取配置：从宿主重新获取快照，并丢弃所有未保存的草稿"
          aria-label="重新读取配置（丢弃所有未保存草稿）"
        >
          {reloading ? '读取中…' : '重新读取'}
        </Button>
        <p
          className={css.configPageFootNote}
          data-kind={shownNote.kind}
          role={shownNote.kind === 'error' ? 'alert' : 'status'}
        >
          {shownNote.text}
        </p>
      </footer>
    </div>
  )
}
