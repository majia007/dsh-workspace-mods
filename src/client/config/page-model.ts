/**
 * 「工作台配置」独立配置页的纯逻辑：草稿模型、与宿主快照的差异判定、客户端校验、
 * 提交载荷与草稿状态机。
 *
 * 带草稿的页签互相独立（工作组页签无草稿，只放打开工作组管理对话框的入口）：
 * 每个页签只比较自己那一段；保存只提交当前页签的动作；保存成功
 * 用 Host 返回的快照更新基线（已保存页签回到宿主值，干净页签跟随新基线，脏页签保留
 * 草稿）。与快照比较前先把草稿归一化成与 Host 同形的字段——子代理尤其需要：下拉选回
 * 原值、文本首尾空白都不能造成「改过又还原仍判脏」。
 * @module client/config/page-model
 */
import {
  DISPLAY_HOURS_MAX, DISPLAY_LIMIT_MAX, DISPLAY_LIMIT_MIN, displayDraftDiffers, type DisplayConfig,
} from '../../display.ts'
import {
  MESSAGING_MAX_MAX, MESSAGING_MAX_MIN, MESSAGING_WINDOW_MAX, MESSAGING_WINDOW_MIN,
  SESSION_READ_LIMIT_MAX, SESSION_READ_LIMIT_MIN, messagingDraftDiffers,
  type MessagingConfig, type SessionReadMode,
} from '../../messaging.ts'
import {
  WORKTREE_DEPTH_MAX, WORKTREE_DEPTH_MIN, isValidWorktreeDirectory, normalizeWorktreeDirectory,
  worktreeDraftDiffers, type WorktreeConfig,
} from '../../worktree-config.ts'
import {
  DEFAULT_REFERENCE, REFERENCE_MAX_ENTRIES_DEFAULT, REFERENCE_MAX_ENTRIES_MAX, REFERENCE_MAX_ENTRIES_MIN,
  referenceDraftDiffers, validateReferenceInput, type ReferenceConfig,
} from '../../reference-config.ts'
import {
  validateSubagentsForSave,
  type NamedSubagent,
  type SubagentModelEntry,
  type SubagentOptionSet,
  type SubagentOptions,
  type SubagentPresetOption,
  type SubagentProviderModels,
  type SubagentsConfig,
} from '../../subagent-config.ts'
import type { ProfilesSnapshot } from '../profiles/api.ts'

/** 配置页认识的宿主快照版本（与 Host 状态 `version` 同步；旧 Host 缺字段/低版本不得保存）。 */
export const SUPPORTED_SNAPSHOT_VERSION = 4
/** 宿主快照版本不匹配时的保存拦截说明。 */
export const HOST_OUTDATED_HINT = '宿主版本与页面不匹配（需要快照版本 4）；请重新加载插件或重启桌面后再保存。'

/**
 * 快照是否可安全提交带草稿页签的动作：版本严格等于当前 v4。
 * 旧 Host 缺 `version` 或版本不符时，保存可能把新字段静默归一成默认值，页面必须先拦下。
 * @param snapshot - 当前基线快照。
 * @returns 版本匹配可保存为 true。
 */
export function isHostSnapshotCompatible(snapshot: ProfilesSnapshot): boolean {
  return snapshot.version === SUPPORTED_SNAPSHOT_VERSION
}

/** 各页签的 id（页签按钮的 `data-tab` 与面板锚点共用）。 */
export type ConfigTab = 'display' | 'messaging' | 'reference' | 'worktree' | 'subagents' | 'workgroups'

/** 页签顺序与显示名（工作组页签无草稿，其余页签有草稿）。 */
export const CONFIG_TABS: readonly { readonly id: ConfigTab; readonly label: string }[] = [
  { id: 'display', label: '侧栏显示' },
  { id: 'messaging', label: '会话与消息' },
  { id: 'reference', label: '@ 补全' },
  { id: 'worktree', label: 'Git 工作树' },
  { id: 'subagents', label: '子代理' },
  { id: 'workgroups', label: '工作组' },
]

/** 工作组页签的草稿：恒为空对象——工作组在管理对话框里自带保存，本页签没有可提交的草稿。 */
export type WorkgroupsDraft = Record<string, never>

/** 页签状态行的一条消息（成功 / 失败都显示在对应页签下，不串页签）。 */
export interface TabMessage {
  readonly kind: 'ok' | 'error'
  readonly text: string
}

/** 侧栏显示页签的草稿（数字保持输入框文本，提交时才校验）。 */
export interface DisplayDraft {
  readonly visibleLimit: string
  readonly collapseHours: string
}

/** 会话与消息页签的草稿。 */
export interface MessagingDraft {
  readonly windowSeconds: string
  readonly maxMessages: string
  readonly readMode: SessionReadMode
  readonly readLimit: string
}

/** Git 工作树页签的草稿。 */
export interface WorktreeDraft {
  readonly directory: string
  readonly depth: string
}

/** `@ 补全` 页签的草稿：目录与条目预算保持输入框原始文本，搜索行为开关保持布尔值。 */
export interface ReferenceDraft {
  readonly directories: readonly string[]
  readonly maxEntries: string
  readonly unlimitedOnEmpty: boolean
  readonly slashAsSeparator: boolean
}

/** 注入 AGENTS.md 的选择：空串 = 未配置（默认注入）。 */
export type InjectAgentsMdDraft = '' | 'true' | 'false'

/** 单项描述信息的选择：空串 = 跟随 `identityFallback`。 */
export type DescriptionModeDraft = '' | 'custom' | 'auto' | 'none'

/** 单项上下文提示的选择：空串 = 未配置（使用描述信息）。 */
export type ContextPromptDraft = '' | 'none' | 'description' | 'custom'

/**
 * 一条具名子代理的草稿。
 *
 * 字段全是字符串（select 的原始值），保存前由 {@link buildSubagentsSaveInput} 转成
 * Host 接受的对象：空串表示「未配置」，`injectAgentsMd`、`description` 与
 * `contextPrompt` 在这里还原成 boolean / 对象。
 */
export interface SubagentItemDraft {
  readonly name: string
  readonly preset: string
  readonly provider: string
  readonly model: string
  readonly reasoningEffort: string
  readonly injectAgentsMd: InjectAgentsMdDraft
  readonly contextProfile: string
  readonly descriptionMode: DescriptionModeDraft
  readonly descriptionText: string
  readonly contextPromptMode: ContextPromptDraft
  readonly contextPromptText: string
}

/** 子代理页签的草稿。 */
export interface SubagentsDraft {
  readonly identityFallback: 'auto' | 'none'
  readonly items: readonly SubagentItemDraft[]
}

/** 所有页签的草稿集合（工作组页签恒为空草稿，见 {@link WorkgroupsDraft}）。 */
export interface ConfigDrafts {
  readonly display: DisplayDraft
  readonly messaging: MessagingDraft
  readonly reference: ReferenceDraft
  readonly worktree: WorktreeDraft
  readonly subagents: SubagentsDraft
  readonly workgroups: WorkgroupsDraft
}

/** 草稿状态：基线快照 + 所有页签的草稿（快照未到时为 null）。 */
export interface ConfigDraftState {
  readonly baseline: ProfilesSnapshot | null
  readonly drafts: ConfigDrafts | null
}

/** 初始草稿状态：等第一份宿主快照进来后派生。 */
export const INITIAL_CONFIG_DRAFT_STATE: ConfigDraftState = { baseline: null, drafts: null }

/** 草稿状态机的动作。 */
export type ConfigDraftAction =
  | { readonly type: 'snapshot'; readonly snapshot: ProfilesSnapshot }
  | { readonly type: 'reset'; readonly snapshot: ProfilesSnapshot }
  | { readonly type: 'saved'; readonly tab: ConfigTab; readonly snapshot: ProfilesSnapshot; readonly submitted: ConfigDrafts }
  | { readonly type: 'restore'; readonly tab: ConfigTab }
  | { readonly type: 'edit-display'; readonly draft: DisplayDraft }
  | { readonly type: 'edit-messaging'; readonly draft: MessagingDraft }
  | { readonly type: 'edit-reference'; readonly draft: ReferenceDraft }
  | { readonly type: 'edit-worktree'; readonly draft: WorktreeDraft }
  | { readonly type: 'edit-subagents'; readonly draft: SubagentsDraft }

/** 取一个页签对应的基线快照片段。 */
function baselineSliceOf(snapshot: ProfilesSnapshot, tab: ConfigTab): ConfigDrafts[ConfigTab] {
  switch (tab) {
    case 'display': return displayDraftFrom(snapshot.display)
    case 'messaging': return messagingDraftFrom(snapshot.messaging)
    case 'reference': return referenceDraftFrom(snapshot.reference)
    case 'worktree': return worktreeDraftFrom(snapshot.worktree)
    case 'subagents': return subagentsDraftFrom(snapshot.subagents)
    case 'workgroups': return {}
  }
}

/** 把一个页签的草稿写回草稿集合（保持其余页签引用不变）。 */
function replaceTabDraft(drafts: ConfigDrafts, tab: ConfigTab, value: ConfigDrafts[ConfigTab]): ConfigDrafts {
  switch (tab) {
    case 'display': return { ...drafts, display: value as DisplayDraft }
    case 'messaging': return { ...drafts, messaging: value as MessagingDraft }
    case 'reference': return { ...drafts, reference: value as ReferenceDraft }
    case 'worktree': return { ...drafts, worktree: value as WorktreeDraft }
    case 'subagents': return { ...drafts, subagents: value as SubagentsDraft }
    case 'workgroups': return { ...drafts, workgroups: value as WorkgroupsDraft }
  }
}

/** 从一份宿主快照派生所有页签的初始草稿（工作组页签恒为空草稿）。 */
export function draftsFromSnapshot(snapshot: ProfilesSnapshot): ConfigDrafts {
  return {
    display: displayDraftFrom(snapshot.display),
    messaging: messagingDraftFrom(snapshot.messaging),
    reference: referenceDraftFrom(snapshot.reference),
    worktree: worktreeDraftFrom(snapshot.worktree),
    subagents: subagentsDraftFrom(snapshot.subagents),
    workgroups: {},
  }
}

/**
 * 快照更新（非保存、非重新读取）时，每个页签各自决定跟随新基线还是保留草稿：
 * 脏页签保留用户输入，干净页签跟随新基线。
 */
export function followBaseline(
  drafts: ConfigDrafts,
  baseline: ProfilesSnapshot,
  next: ProfilesSnapshot,
): ConfigDrafts {
  return {
    display: isDisplayDirty(drafts.display, baseline.display) ? drafts.display : displayDraftFrom(next.display),
    messaging: isMessagingDirty(drafts.messaging, baseline.messaging) ? drafts.messaging : messagingDraftFrom(next.messaging),
    reference: isReferenceDirty(drafts.reference, baseline.reference) ? drafts.reference : referenceDraftFrom(next.reference),
    worktree: isWorktreeDirty(drafts.worktree, baseline.worktree) ? drafts.worktree : worktreeDraftFrom(next.worktree),
    subagents: isSubagentsDirty(drafts.subagents, baseline.subagents) ? drafts.subagents : subagentsDraftFrom(next.subagents),
    workgroups: {},
  }
}

/** 还原单个页签到基线值，其余页签不动。 */
export function restoreTabDraft(drafts: ConfigDrafts, baseline: ProfilesSnapshot, tab: ConfigTab): ConfigDrafts {
  return replaceTabDraft(drafts, tab, baselineSliceOf(baseline, tab))
}

/**
 * 草稿状态机。
 *
 * - `snapshot`：store 快照更新（外部写入、侧栏绑定变化等）。干净页签跟随，脏页签保留。
 * - `reset`：「重新读取」成功——明确丢弃全部草稿，所有页签都回到新快照（工作组恒为空草稿）。
 * - `saved`：本页签保存成功——已保存页签回到宿主值；保存期间该页签又被改过时保留
 *   更新的草稿（不吞掉在途编辑）；其它页签按干净/脏各自跟随或保留。
 * - `restore`：单页签还原。
 */
export function configDraftsReducer(state: ConfigDraftState, action: ConfigDraftAction): ConfigDraftState {
  switch (action.type) {
    case 'snapshot': {
      if (state.baseline === action.snapshot) return state
      if (state.baseline === null || state.drafts === null) {
        return { baseline: action.snapshot, drafts: draftsFromSnapshot(action.snapshot) }
      }
      return { baseline: action.snapshot, drafts: followBaseline(state.drafts, state.baseline, action.snapshot) }
    }
    case 'reset':
      return { baseline: action.snapshot, drafts: draftsFromSnapshot(action.snapshot) }
    case 'saved': {
      const base = state.baseline ?? action.snapshot
      const current = state.drafts ?? draftsFromSnapshot(base)
      const followed = followBaseline(current, base, action.snapshot)
      const editedDuringSave = current[action.tab] !== action.submitted[action.tab]
      const next = editedDuringSave ? current[action.tab] : baselineSliceOf(action.snapshot, action.tab)
      return { baseline: action.snapshot, drafts: replaceTabDraft(followed, action.tab, next) }
    }
    case 'restore':
      if (state.baseline === null || state.drafts === null) return state
      return { ...state, drafts: restoreTabDraft(state.drafts, state.baseline, action.tab) }
    case 'edit-display':
      return state.drafts === null ? state : { ...state, drafts: { ...state.drafts, display: action.draft } }
    case 'edit-messaging':
      return state.drafts === null ? state : { ...state, drafts: { ...state.drafts, messaging: action.draft } }
    case 'edit-reference':
      return state.drafts === null ? state : { ...state, drafts: { ...state.drafts, reference: action.draft } }
    case 'edit-worktree':
      return state.drafts === null ? state : { ...state, drafts: { ...state.drafts, worktree: action.draft } }
    case 'edit-subagents':
      return state.drafts === null ? state : { ...state, drafts: { ...state.drafts, subagents: action.draft } }
  }
}

/* ---------- 快照 → 草稿 ---------- */

/** 侧栏显示配置 → 草稿。 */
export function displayDraftFrom(config: DisplayConfig): DisplayDraft {
  return { visibleLimit: String(config.visibleLimit), collapseHours: String(config.collapseHours) }
}

/** 会话与消息配置 → 草稿。 */
export function messagingDraftFrom(config: MessagingConfig): MessagingDraft {
  return {
    windowSeconds: String(config.windowSeconds),
    maxMessages: String(config.maxMessages),
    readMode: config.readMode,
    readLimit: String(config.readLimit),
  }
}

/** `@ 补全`配置 → 草稿（旧快照缺字段时按空目录列表、默认预算与默认开关兜底）。 */
export function referenceDraftFrom(config: ReferenceConfig | undefined): ReferenceDraft {
  return {
    directories: config === undefined ? [] : [...config.directories],
    maxEntries: String(config?.maxEntries ?? REFERENCE_MAX_ENTRIES_DEFAULT),
    unlimitedOnEmpty: config?.unlimitedOnEmpty ?? DEFAULT_REFERENCE.unlimitedOnEmpty,
    slashAsSeparator: config?.slashAsSeparator ?? DEFAULT_REFERENCE.slashAsSeparator,
  }
}

/** Git 工作树配置 → 草稿。 */
export function worktreeDraftFrom(config: WorktreeConfig): WorktreeDraft {
  return { directory: config.directory, depth: String(config.depth) }
}

/** 一条保存的具名子代理 → 草稿。 */
export function subagentItemDraftFrom(item: NamedSubagent): SubagentItemDraft {
  return {
    name: item.name,
    preset: item.preset ?? '',
    provider: item.route?.provider ?? '',
    model: item.route?.model ?? '',
    reasoningEffort: item.route?.reasoningEffort ?? '',
    injectAgentsMd: item.injectAgentsMd === undefined ? '' : item.injectAgentsMd ? 'true' : 'false',
    contextProfile: item.contextProfile ?? '',
    descriptionMode: item.description?.mode ?? '',
    descriptionText: item.description?.mode === 'custom' ? item.description.text : '',
    contextPromptMode: item.contextPrompt?.mode === 'custom' || item.contextPrompt?.mode === 'none' ? item.contextPrompt.mode : '',
    contextPromptText: item.contextPrompt?.mode === 'custom' ? item.contextPrompt.text : '',
  }
}

/** 子代理配置 → 草稿。 */
export function subagentsDraftFrom(config: SubagentsConfig): SubagentsDraft {
  return { identityFallback: config.identityFallback, items: config.items.map(subagentItemDraftFrom) }
}

/** 新添加的空条目（名称留空，保存时由校验拦下）。 */
export function emptySubagentDraftItem(): SubagentItemDraft {
  return {
    name: '',
    preset: '',
    provider: '',
    model: '',
    reasoningEffort: '',
    injectAgentsMd: '',
    contextProfile: '',
    descriptionMode: '',
    descriptionText: '',
    contextPromptMode: '',
    contextPromptText: '',
  }
}

/* ---------- 脏判定 ---------- */

/** 侧栏显示草稿与已保存配置是否不同。 */
export function isDisplayDirty(draft: DisplayDraft, saved: DisplayConfig): boolean {
  return displayDraftDiffers(draft, saved)
}

/** 会话与消息草稿与已保存配置是否不同（含 readMode / readLimit）。 */
export function isMessagingDirty(draft: MessagingDraft, saved: MessagingConfig): boolean {
  return messagingDraftDiffers(draft, saved)
}

/** `@ 补全`草稿与已保存配置是否不同（按项比较去空白后的文本）。 */
export function isReferenceDirty(draft: ReferenceDraft, saved: ReferenceConfig): boolean {
  return referenceDraftDiffers(draft, saved)
}

/** Git 工作树草稿与已保存配置是否不同。 */
export function isWorktreeDirty(draft: WorktreeDraft, saved: WorktreeConfig): boolean {
  return worktreeDraftDiffers(draft, saved)
}

/** 稳定序列化（键排序）：不受对象构造顺序影响，保证「改过又还原」能判回干净。 */
function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(',')}}`
}

/** 草稿条目归一化成与保存配置同形的比较对象（忽略文本首尾空白与未生效字段）。 */
function comparableDraftItem(item: SubagentItemDraft): Record<string, unknown> {
  return {
    name: item.name.trim(),
    preset: item.preset.trim(),
    provider: item.provider.trim(),
    model: item.model.trim(),
    reasoningEffort: item.reasoningEffort.trim(),
    injectAgentsMd: item.injectAgentsMd,
    contextProfile: item.contextProfile.trim(),
    descriptionMode: item.descriptionMode,
    descriptionText: item.descriptionMode === 'custom' ? item.descriptionText.trim() : '',
    contextPromptMode: item.contextPromptMode === 'custom' ? 'custom' : item.contextPromptMode === 'none' ? 'none' : '',
    contextPromptText: item.contextPromptMode === 'custom' ? item.contextPromptText.trim() : '',
  }
}

/** 保存配置条目归一化成与草稿同形的比较对象。 */
function comparableConfigItem(item: NamedSubagent): Record<string, unknown> {
  return {
    name: item.name,
    preset: item.preset ?? '',
    provider: item.route?.provider ?? '',
    model: item.route?.model ?? '',
    reasoningEffort: item.route?.reasoningEffort ?? '',
    injectAgentsMd: item.injectAgentsMd === undefined ? '' : item.injectAgentsMd ? 'true' : 'false',
    contextProfile: item.contextProfile ?? '',
    descriptionMode: item.description?.mode ?? '',
    descriptionText: item.description?.mode === 'custom' ? item.description.text : '',
    contextPromptMode: item.contextPrompt?.mode === 'custom' ? 'custom' : item.contextPrompt?.mode === 'none' ? 'none' : '',
    contextPromptText: item.contextPrompt?.mode === 'custom' ? item.contextPrompt.text : '',
  }
}

/** 子代理草稿的稳定比较串。 */
export function comparableSubagentsDraft(draft: SubagentsDraft): string {
  return stableSerialize({
    identityFallback: draft.identityFallback,
    items: draft.items.map(comparableDraftItem),
  })
}

/** 已保存子代理配置的稳定比较串。 */
export function comparableSubagentsConfig(config: SubagentsConfig): string {
  return stableSerialize({
    identityFallback: config.identityFallback,
    items: config.items.map(comparableConfigItem),
  })
}

/** 子代理草稿与已保存配置是否不同。 */
export function isSubagentsDirty(draft: SubagentsDraft, saved: SubagentsConfig): boolean {
  return comparableSubagentsDraft(draft) !== comparableSubagentsConfig(saved)
}

/** 任一页签的脏判定（页签圆点、保存/还原按钮共用）。 */
export function isTabDirty(tab: ConfigTab, drafts: ConfigDrafts, baseline: ProfilesSnapshot): boolean {
  switch (tab) {
    case 'display': return isDisplayDirty(drafts.display, baseline.display)
    case 'messaging': return isMessagingDirty(drafts.messaging, baseline.messaging)
    case 'reference': return isReferenceDirty(drafts.reference, baseline.reference)
    case 'worktree': return isWorktreeDirty(drafts.worktree, baseline.worktree)
    case 'subagents': return isSubagentsDirty(drafts.subagents, baseline.subagents)
    case 'workgroups': return false
  }
}

/* ---------- 校验与提交载荷 ---------- */

/** 校验结果：成功带可直接提交的值，失败带中文错误。 */
export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string }

/** 解析整数输入：空串、负号、小数、越界都返回 undefined。 */
export function parseIntegerField(value: string, min: number, max: number): number | undefined {
  const text = value.trim()
  if (!/^\d+$/.test(text)) return undefined
  const parsed = Number(text)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return undefined
  return parsed
}

/** 侧栏显示页签的提交值。 */
export interface DisplaySaveValue {
  readonly visibleLimit: number
  readonly collapseHours: number
}

/** 校验侧栏显示页签。 */
export function validateDisplayDraft(draft: DisplayDraft): ValidationResult<DisplaySaveValue> {
  const visibleLimit = parseIntegerField(draft.visibleLimit, DISPLAY_LIMIT_MIN, DISPLAY_LIMIT_MAX)
  if (visibleLimit === undefined) {
    return { ok: false, error: `默认最多显示请输入 ${DISPLAY_LIMIT_MIN}–${DISPLAY_LIMIT_MAX} 的整数` }
  }
  const collapseHours = parseIntegerField(draft.collapseHours, 0, DISPLAY_HOURS_MAX)
  if (collapseHours === undefined) {
    return { ok: false, error: `自动折叠早于请输入 0–${DISPLAY_HOURS_MAX} 的整数（0 表示关闭自动折叠）` }
  }
  return { ok: true, value: { visibleLimit, collapseHours } }
}

/** 会话与消息页签的提交值。 */
export interface MessagingSaveValue {
  readonly windowSeconds: number
  readonly maxMessages: number
  readonly readMode: SessionReadMode
  readonly readLimit: number
}

/** 校验会话与消息页签。 */
export function validateMessagingDraft(draft: MessagingDraft): ValidationResult<MessagingSaveValue> {
  const windowSeconds = parseIntegerField(draft.windowSeconds, MESSAGING_WINDOW_MIN, MESSAGING_WINDOW_MAX)
  if (windowSeconds === undefined) {
    return { ok: false, error: `限流窗口请输入 ${MESSAGING_WINDOW_MIN}–${MESSAGING_WINDOW_MAX} 的整数（秒）` }
  }
  const maxMessages = parseIntegerField(draft.maxMessages, MESSAGING_MAX_MIN, MESSAGING_MAX_MAX)
  if (maxMessages === undefined) {
    return { ok: false, error: `窗口内最多互发请输入 ${MESSAGING_MAX_MIN}–${MESSAGING_MAX_MAX} 的整数（条）` }
  }
  const readLimit = parseIntegerField(draft.readLimit, SESSION_READ_LIMIT_MIN, SESSION_READ_LIMIT_MAX)
  if (readLimit === undefined) {
    return { ok: false, error: `默认读取条数请输入 ${SESSION_READ_LIMIT_MIN}–${SESSION_READ_LIMIT_MAX} 的整数` }
  }
  return { ok: true, value: { windowSeconds, maxMessages, readMode: draft.readMode, readLimit } }
}

/** Git 工作树页签的提交值。 */
export interface WorktreeSaveValue {
  readonly directory: string
  readonly depth: number
}

/** 校验 Git 工作树页签。 */
export function validateWorktreeDraft(draft: WorktreeDraft): ValidationResult<WorktreeSaveValue> {
  if (!isValidWorktreeDirectory(draft.directory)) {
    return { ok: false, error: '检出池目录必须是相对源仓库根的路径，不能是绝对路径或包含 ..' }
  }
  const depth = parseIntegerField(draft.depth, WORKTREE_DEPTH_MIN, WORKTREE_DEPTH_MAX)
  if (depth === undefined) {
    return { ok: false, error: `子仓库递归深度请输入 ${WORKTREE_DEPTH_MIN}–${WORKTREE_DEPTH_MAX} 的整数` }
  }
  return { ok: true, value: { directory: normalizeWorktreeDirectory(draft.directory), depth } }
}

/**
 * 把子代理草稿转成 Host 严格校验接受的原始对象。
 *
 * 未配置的 select（空串）要省略对应键，而不是传空串——否则 Host 的严格校验会把
 * 「继承父会话」判成「空白 preset / 空白档位」；路由只要两端任一填了或填了思考等级
 * 就整段交给校验，由它报「提供方与模型必须同时给出」。
 */
export function buildSubagentsSaveInput(draft: SubagentsDraft): Record<string, unknown> {
  const items: Array<Record<string, unknown>> = []
  for (const item of draft.items) {
    const raw: Record<string, unknown> = { name: item.name }
    const preset = item.preset.trim()
    if (preset !== '') raw['preset'] = preset
    const provider = item.provider.trim()
    const model = item.model.trim()
    const reasoningEffort = item.reasoningEffort.trim()
    if (provider !== '' || model !== '' || reasoningEffort !== '') {
      raw['route'] = {
        provider,
        model,
        ...(reasoningEffort === '' ? {} : { reasoningEffort }),
      }
    }
    if (item.injectAgentsMd === 'true') raw['injectAgentsMd'] = true
    else if (item.injectAgentsMd === 'false') raw['injectAgentsMd'] = false
    const contextProfile = item.contextProfile.trim()
    if (contextProfile !== '') raw['contextProfile'] = contextProfile
    if (item.descriptionMode === 'custom') raw['description'] = { mode: 'custom', text: item.descriptionText }
    else if (item.descriptionMode === 'auto' || item.descriptionMode === 'none') raw['description'] = { mode: item.descriptionMode }
    if (item.contextPromptMode === 'custom') raw['contextPrompt'] = { mode: 'custom', text: item.contextPromptText }
    else if (item.contextPromptMode === 'none') raw['contextPrompt'] = { mode: 'none' }
    items.push(raw)
  }
  return { identityFallback: draft.identityFallback, items }
}

/** 校验子代理页签：客户端与 Host 共用 `validateSubagentsForSave` 的同一套规则。 */
export function validateSubagentsDraft(draft: SubagentsDraft): ValidationResult<SubagentsConfig> {
  const result = validateSubagentsForSave(buildSubagentsSaveInput(draft))
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, value: result.value }
}

/** 校验 `@ 补全`页签：先解析预算数字文本，再交给客户端与 Host 共用的 `validateReferenceInput` 规则。 */
export function validateReferenceDraft(draft: ReferenceDraft): ValidationResult<ReferenceConfig> {
  const maxEntries = parseIntegerField(draft.maxEntries, REFERENCE_MAX_ENTRIES_MIN, REFERENCE_MAX_ENTRIES_MAX)
  if (maxEntries === undefined) {
    return { ok: false, error: `每个目录最多收录请输入 ${REFERENCE_MAX_ENTRIES_MIN}–${REFERENCE_MAX_ENTRIES_MAX} 的整数` }
  }
  const result = validateReferenceInput({
    directories: draft.directories,
    maxEntries,
    unlimitedOnEmpty: draft.unlimitedOnEmpty,
    slashAsSeparator: draft.slashAsSeparator,
  })
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, value: result.value }
}

/**
 * 当前页签要提交的 HTTP 动作体；非法输入返回错误、不产生动作体。
 *
 * 每个页签只产出自己的动作：`display` / `messaging` / `reference` / `worktree-config` / `subagents`。
 */
export function buildSaveAction(tab: ConfigTab, drafts: ConfigDrafts): ValidationResult<Record<string, unknown>> {
  switch (tab) {
    case 'display': {
      const result = validateDisplayDraft(drafts.display)
      if (!result.ok) return result
      return {
        ok: true,
        value: { action: 'display', visibleLimit: result.value.visibleLimit, collapseHours: result.value.collapseHours },
      }
    }
    case 'messaging': {
      const result = validateMessagingDraft(drafts.messaging)
      if (!result.ok) return result
      return {
        ok: true,
        value: {
          action: 'messaging',
          windowSeconds: result.value.windowSeconds,
          maxMessages: result.value.maxMessages,
          readMode: result.value.readMode,
          readLimit: result.value.readLimit,
        },
      }
    }
    case 'reference': {
      const result = validateReferenceDraft(drafts.reference)
      if (!result.ok) return result
      return {
        ok: true,
        value: {
          action: 'reference',
          directories: result.value.directories,
          maxEntries: result.value.maxEntries,
          unlimitedOnEmpty: result.value.unlimitedOnEmpty,
          slashAsSeparator: result.value.slashAsSeparator,
        },
      }
    }
    case 'worktree': {
      const result = validateWorktreeDraft(drafts.worktree)
      if (!result.ok) return result
      return {
        ok: true,
        value: { action: 'worktree-config', directory: result.value.directory, depth: result.value.depth },
      }
    }
    case 'subagents': {
      const result = validateSubagentsDraft(drafts.subagents)
      if (!result.ok) return result
      return { ok: true, value: { action: 'subagents', subagents: result.value } }
    }
    case 'workgroups':
      return { ok: false, error: '工作组页签没有可保存的草稿，请在工作组管理对话框里保存' }
  }
}

/* ---------- 下拉选项与联动 ---------- */

/** 一个原生 select 的选项（`value` 是提交值，`label` 展示，`title` 悬停说明）。 */
export interface SelectOption {
  readonly value: string
  readonly label: string
  readonly title?: string
}

function namedOptionLabel(id: string, name: string | undefined): string {
  return name !== undefined && name !== '' && name !== id ? `${name}（${id}）` : id
}

/**
 * 当前值不在选项表里时补一枚「（当前值）」选项：宿主目录变化、选项不可用或旧配置里
 * 有目录已删的值时，下拉不得静默丢值。
 */
export function withCurrentOption(
  options: readonly SelectOption[],
  current: string,
  suffix = '（当前值）',
): SelectOption[] {
  if (current === '' || options.some(option => option.value === current)) return [...options]
  return [...options, { value: current, label: `${current}${suffix}` }]
}

/** agent 预设下拉选项：空值 = 继承父会话。 */
export function presetSelectOptions(presets: SubagentOptionSet<SubagentPresetOption>, current: string): SelectOption[] {
  const options: SelectOption[] = [{ value: '', label: '继承父会话' }]
  for (const item of presets.items) {
    options.push({
      value: item.id,
      label: namedOptionLabel(item.id, item.name),
      ...(item.description === undefined ? {} : { title: item.description }),
    })
  }
  return withCurrentOption(options, current)
}

/** 提供方下拉选项：空值 = 未配置（继承父会话）。 */
export function providerSelectOptions(
  models: SubagentOptionSet<SubagentProviderModels>,
  current: string,
): SelectOption[] {
  const options: SelectOption[] = [{ value: '', label: '未配置（继承父会话）' }]
  for (const item of models.items) {
    options.push({ value: item.provider, label: namedOptionLabel(item.provider, item.providerName) })
  }
  return withCurrentOption(options, current)
}

/** 取某提供方下的模型定义（提供方为空或不在目录里返回空数组）。 */
export function modelsOfProvider(options: SubagentOptions, provider: string): readonly SubagentModelEntry[] {
  if (provider === '') return []
  return options.models.items.find(item => item.provider === provider)?.models ?? []
}

/** 取一条模型定义；提供方或模型为空、不在目录里时返回 undefined。 */
export function modelEntryOf(
  options: SubagentOptions,
  provider: string,
  model: string,
): SubagentModelEntry | undefined {
  if (provider === '' || model === '') return undefined
  return modelsOfProvider(options, provider).find(item => item.id === model)
}

/** 模型下拉选项：空值 = 未选择（提供方与模型必须成对）。 */
export function modelSelectOptions(
  options: SubagentOptions,
  provider: string,
  current: string,
): SelectOption[] {
  const list: SelectOption[] = [{ value: '', label: '未选择模型' }]
  for (const item of modelsOfProvider(options, provider)) {
    list.push({
      value: item.id,
      label: namedOptionLabel(item.id, item.name),
      ...(item.description === undefined ? {} : { title: item.description }),
    })
  }
  return withCurrentOption(list, current)
}

/** 思考等级下拉选项：空值 = 模型默认（不指定）。 */
export function effortSelectOptions(
  options: SubagentOptions,
  provider: string,
  model: string,
  current: string,
): SelectOption[] {
  const list: SelectOption[] = [{ value: '', label: '模型默认（不指定）' }]
  for (const effort of modelEntryOf(options, provider, model)?.efforts ?? []) {
    list.push({
      value: effort.id,
      label: `${namedOptionLabel(effort.id, effort.name)}${effort.default === true ? '（默认）' : ''}`,
      ...(effort.description === undefined ? {} : { title: effort.description }),
    })
  }
  return withCurrentOption(list, current)
}

/** 档位下拉选项：空值 = 未配置（不指派档位）。 */
export function profileSelectOptions(
  profiles: SubagentOptions['profiles'],
  current: string,
): SelectOption[] {
  const options: SelectOption[] = [{ value: '', label: '未配置（不指派档位）' }]
  for (const item of profiles.items) {
    options.push({
      value: item.id,
      label: namedOptionLabel(item.id, item.name),
      ...(item.description === undefined ? {} : { title: item.description }),
    })
  }
  return withCurrentOption(options, current)
}

/** 是否注入 AGENTS.md 的选项。 */
export const INJECT_AGENTS_MD_OPTIONS: readonly SelectOption[] = [
  { value: '', label: '未配置（默认注入）' },
  { value: 'true', label: '注入' },
  { value: 'false', label: '不注入' },
]

/** 子代理描述信息的选项（title 供下拉右侧的选中项说明与 option 悬停共用同一份文案）。 */
export const DESCRIPTION_MODE_OPTIONS: readonly SelectOption[] = [
  { value: '', label: '跟随默认', title: '「跟随默认」按上方的默认描述信息决定是否生成描述' },
  { value: 'custom', label: '自定义', title: '「自定义」写一段给调用方看的描述信息，保存时去掉首尾空白后校验' },
  { value: 'auto', label: '默认生成', title: '「默认生成」由已设置字段自动拼一行描述，不调用模型' },
  { value: 'none', label: '不携带', title: '「不携带」不向调用方提供描述信息' },
]

/** 子代理上下文提示的选项（注入给子代理；title 与下拉右侧说明共用）。 */
export const CONTEXT_PROMPT_OPTIONS: readonly SelectOption[] = [
  { value: '', label: '使用描述信息（默认）', title: '「使用描述信息」按描述信息渲染注入：自定义注原文，默认生成注已设置字段拼成的摘要，不携带只注子代理名' },
  { value: 'none', label: '不注入', title: '「不注入」不向子代理注入上下文提示（描述信息只给调用方看）' },
  { value: 'custom', label: '自定义', title: '「自定义」写一段只注入给子代理的提示文本，保存时去掉首尾空白后校验' },
]

/** 描述信息跟随默认时的回退（未配置描述信息时的默认行为）。 */
export const IDENTITY_FALLBACK_OPTIONS: readonly SelectOption[] = [
  { value: 'auto', label: '默认生成描述' },
  { value: 'none', label: '不生成描述' },
]

/** 切换提供方后模型 / 思考等级的联动：新提供方下有同名模型与等级才保留，否则清空待选。 */
export function routeAfterProviderChange(
  options: SubagentOptions,
  current: { readonly model: string; readonly reasoningEffort: string },
  provider: string,
): { readonly provider: string; readonly model: string; readonly reasoningEffort: string } {
  const models = modelsOfProvider(options, provider)
  const model = models.some(item => item.id === current.model) ? current.model : ''
  const entry = model === '' ? undefined : models.find(item => item.id === model)
  const reasoningEffort = entry !== undefined && entry.efforts.some(item => item.id === current.reasoningEffort)
    ? current.reasoningEffort
    : ''
  return { provider, model, reasoningEffort }
}

/** 切换模型后思考等级的联动：当前等级不在该模型的档次里就回到模型默认（空值）。 */
export function routeAfterModelChange(
  options: SubagentOptions,
  provider: string,
  currentEffort: string,
  model: string,
): { readonly model: string; readonly reasoningEffort: string } {
  if (model === '') return { model: '', reasoningEffort: '' }
  const entry = modelEntryOf(options, provider, model)
  const reasoningEffort = entry !== undefined && entry.efforts.some(item => item.id === currentEffort)
    ? currentEffort
    : ''
  return { model, reasoningEffort }
}

/* ---------- 选项不可用原因 ---------- */

/** agent 预设目录不可用的原因（可用时 null）。 */
export function presetsUnavailableReason(presets: SubagentOptions['presets']): string | null {
  if (presets.available) return null
  return presets.reason ?? '当前宿主未提供 agent 预设目录'
}

/** 模型目录不可用的原因（可用时 null）。 */
export function modelsUnavailableReason(models: SubagentOptions['models']): string | null {
  if (models.available) return null
  return models.reason ?? '当前宿主未提供模型目录'
}

/**
 * 档位目录不可用的原因（可用时 null）。
 *
 * Host 在协议版本不匹配时已把版本写进 `reason`；这里再兜底一次：只要 `protocolVersion`
 * 明确不是 1，且原因里没提协议/版本，就把「协议版本不匹配」补上，避免页面只剩一句含糊的不可用。
 */
export function profilesUnavailableReason(profiles: SubagentOptions['profiles']): string | null {
  if (profiles.available) return null
  const version = profiles.protocolVersion
  const mismatch = version !== undefined && version !== 1
  const versionNote = mismatch ? `协议版本不匹配（需要 1，实际 ${String(version)}）` : ''
  if (profiles.reason !== undefined && profiles.reason !== '') {
    if (versionNote === '' || profiles.reason.includes('协议') || profiles.reason.includes('版本')) return profiles.reason
    return `${profiles.reason}；${versionNote}`
  }
  if (versionNote !== '') return `档位服务不可用：${versionNote}`
  return '档位服务不可用（未安装「上下文档位」插件或尚未启动）'
}
