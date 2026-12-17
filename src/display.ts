/**
 * 侧栏「默认最多显示」与「自动折叠早于 N 小时」的纯逻辑（Host 校验与 Client 渲染共用）。
 *
 * 两个值都挂在插件自己的配置文件上，不走 settings/loader 配置：侧栏的显示规则只影响
 * 客户端渲染，Host 只需要在同一份快照里提供原值并做写入校验，没必要为两个数字引入
 * schemastery 与 vendor 别名。
 *
 * 折叠是**默认可见范围**，不是归档：超出条数或早于阈值的行仍留在组里，「展开其余」
 * 会按同一条水位把隐藏行放出来。自动抬水位的那类行（运行中、等用户、异常、草稿、
 * 当前、 reveal）不受时间阈值影响——否则一个运行中的长任务会因为创建时间老而被折叠。
 * @module display
 */
import type { SessionNode } from './client/tree.ts'

/** 一个组的默认显示配置。 */
export interface DisplayConfig {
  /** 每组默认画出的非空白会话行数（不含自动抬水位的行）。 */
  readonly visibleLimit: number
  /** 自动折叠最后活动早于这么多小时的会话；0 表示关闭。 */
  readonly collapseHours: number
}

/** 条数的合法区间；上限给得足够宽，不把用户的重度使用当成异常。 */
export const DISPLAY_LIMIT_MIN = 1
export const DISPLAY_LIMIT_MAX = 999
/** 小时上限：一年。再长就等价于不折叠，但保留一个可表达的边界。 */
export const DISPLAY_HOURS_MAX = 24 * 365

/** 没有配置时的默认值：保持上游的五条可见、不按时间折叠。 */
export const DEFAULT_DISPLAY: DisplayConfig = { visibleLimit: 5, collapseHours: 0 }

/**
 * 把任意输入归一成合法配置：非数字/非有限值回落默认，越界夹到区间内。
 *
 * Host 每次都归一化并夹到区间内；配置页提交前用同一组常量先校验、非法输入直接拒绝
 * 不发送（不夹值），Host 仍不信客户端再夹一次；坏值不会让整份配置写失败，也不会把 0 条当成合法值。
 * @param input - 配置对象、路由 payload 或磁盘上的旧字段。
 * @returns 归一化后的配置。
 */
export function normalizeDisplay(input: unknown): DisplayConfig {
  const record = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
  return {
    visibleLimit: clampInt(record['visibleLimit'], DISPLAY_LIMIT_MIN, DISPLAY_LIMIT_MAX, DEFAULT_DISPLAY.visibleLimit),
    collapseHours: clampInt(record['collapseHours'], 0, DISPLAY_HOURS_MAX, DEFAULT_DISPLAY.collapseHours),
  }
}

/** 配置表单的草稿：两个输入框的原始文本（数字校验在提交时做）。 */
export interface DisplayDraft {
  readonly visibleLimit: string
  readonly collapseHours: string
}

/**
 * 草稿是否与已保存配置不同。
 *
 * 「保存」「还原」两个按钮据此禁用：没有改动时不应能提交或回退。按文本比较，
 * 但两端去空白——输入框前后空格不算改动；`05` 与 `5` 视为改动（提交后 Host
 * 归一成 5，草稿会被 Host 快照的 effect 改回 `5`）。
 * @param draft - 当前输入框文本。
 * @param saved - 已保存的显示配置。
 * @returns 是否有未保存的改动。
 */
export function displayDraftDiffers(draft: DisplayDraft, saved: DisplayConfig): boolean {
  return draft.visibleLimit.trim() !== String(saved.visibleLimit)
    || draft.collapseHours.trim() !== String(saved.collapseHours)
}

/** 取整并按区间夹紧；非有限值用兜底值。 */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  const rounded = Math.trunc(parsed)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

/** 计算可见行需要知道的会话上下文（不参与水位的展示状态）。 */
export interface VisibleRowsContext {
  /** 主视图会话：任何水位下都保留它的行。 */
  readonly current: SessionNode['id'] | undefined
  /** 搜索/跳转要求露出的会话：同样不受时间阈值折叠。 */
  readonly revealSessionId: SessionNode['id'] | undefined
  /** 有未发送草稿的会话：草稿标记不应因为时间阈值消失。 */
  readonly draftIds: ReadonlySet<SessionNode['id']>
  /** 当前时间（epoch ms），由调用方传入以便测试。 */
  readonly now: number
}

/**
 * 计算一个组当前该画哪些会话行。
 *
 * `expanded` 为 true 表示用户已经点过「展开其余」（水位高于默认基线），此时不再按时间
 * 折叠——否则老会话永远只会在数字里出现、点了展开也看不到，与「折叠可展开」的语义
 * 相反。超出水位、以及未展开时早于阈值的非豁免行计入 `hiddenCount`。
 * @param sessions - 组的会话行（显示顺序，空白行不计入水位）。
 * @param watermark - 当前水位（可见的非空白行数，`Infinity` 表示全部）。
 * @param config - 显示配置。
 * @param context - 当前/露出/草稿集合与当前时间。
 * @param expanded - 该组是否已由用户展开。
 * @returns 可见行与隐藏数。
 */
export function visibleSessionRows(
  sessions: readonly SessionNode[],
  watermark: number,
  config: DisplayConfig,
  context: VisibleRowsContext,
  expanded: boolean,
): { rows: readonly SessionNode[]; hiddenCount: number } {
  const cutoff = !expanded && config.collapseHours > 0
    ? context.now - config.collapseHours * 60 * 60 * 1000
    : undefined
  let count = 0
  const rows = sessions.filter((session) => {
    if (session.blank) return true
    count += 1
    if (count > watermark) return false
    if (cutoff === undefined) return true
    if (session.updatedAt >= cutoff) return true
    return requiresAttention(session, context)
  })
  return { rows, hiddenCount: sessions.length - rows.length }
}

/**
 * 与侧栏自动抬水位同一批「注意力」判据；时间折叠必须放行它们。
 * @param session - 会话行。
 * @param context - 当前/露出/草稿集合。
 * @returns 是否应绕过时间阈值。
 */
function requiresAttention(session: SessionNode, context: VisibleRowsContext): boolean {
  return session.running
    || session.runningSubagentCount > 0
    || session.runningJobCount > 0
    || session.pendingInteraction !== undefined
    || session.completed
    || session.abort !== undefined
    || session.id === context.current
    || session.id === context.revealSessionId
    || context.draftIds.has(session.id)
}
