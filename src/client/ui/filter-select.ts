/**
 * 带筛选下拉（`FilterSelect`）的选项模型与纯函数。
 *
 * 筛选、高亮走位与浮层定位都是纯计算：组件只负责渲染与事件，判定放这里便于单测
 * 直接读源码（`tests/filter-select.test.mjs`）。
 *
 * **为什么不直接用宿主组件**：运行基线的 `ui-primitives` 没有 Select / Combobox；
 * `Menu` 的 `search` 筛选从 DSH 0.2.3-alpha.1 才有（本机桌面是 0.2.2-rc.5，`Menu` 没有
 * 这个属性）。所以这里只用基线里有、且形状稳定的零件——`MenuSurface`（菜单材质
 * 卡片）、`useDismissOnOutsidePointer`（外部点击关闭）——自己拼一个「触发器 + 带
 * 筛选的选项列表」。
 * @module client/ui/filter-select
 */

/** 一个可选项。 */
export interface FilterSelectOption {
  /** 写进配置的值（同时是行的标识）。 */
  readonly value: string
  /** 行与触发器上显示的文字。 */
  readonly label: string
  /** 完整值的悬浮提示（长路径被省略号截断时靠它看清）。缺省用 `label`。 */
  readonly title?: string | undefined
  /** 不可选：仍然列出来（例如「当前值已不在候选里」），但不能被选中。 */
  readonly disabled?: boolean
}

/** 卡片与触发器之间的间距（宿主菜单同值）。 */
export const CARD_GAP = 4

/** 卡片离视口边缘的最小距离（宿主菜单同值）。 */
export const CARD_MARGIN = 12

/** 卡片最小宽度：不跟着窄触发器一起塌下去。 */
export const CARD_MIN_WIDTH = 216

/** 卡片最矮可见高度：再挤的窗口也至少留这么多。 */
export const CARD_MIN_HEIGHT = 96

/** 卡片最高高度：超过就内部滚动，不铺满整屏。 */
export const CARD_MAX_HEIGHT = 280

/** 触发器的几何（调用方从 `getBoundingClientRect` 取）。 */
export interface FilterCardAnchor {
  readonly left: number
  readonly top: number
  readonly bottom: number
  readonly width: number
}

/** 视口尺寸。 */
export interface FilterCardViewport {
  readonly width: number
  readonly height: number
}

/** 卡片定位结果：固定定位的坐标 + 宽度上限 + 高度上限。 */
export interface FilterCardPlacement {
  readonly left: number
  /** 向下展开时的顶边。 */
  readonly top: number | null
  /** 向上展开时的底边（距视口底部），卡片从触发器上方往上长。 */
  readonly bottom: number | null
  readonly width: number
  readonly maxHeight: number
}

/** 关键词按空白切词、全部小写；空查询不筛。 */
function queryTokens(query: string): readonly string[] {
  return query.toLowerCase().split(/\s+/).filter(token => token !== '')
}

/** 检索文本：行文字与完整值都参与，用户能按路径里任意一段命中。 */
function haystackOf(option: FilterSelectOption): string {
  return `${option.label}\n${option.title ?? ''}`.toLowerCase()
}

/**
 * 按关键词筛选项。
 * @param options - 全部候选项（顺序即展示顺序）。
 * @param query - 用户输入；空白词被忽略，多个词之间是「都要命中」（AND）。
 * @returns 命中的候选项，保持传入顺序。
 */
export function filterSelectOptions(
  options: readonly FilterSelectOption[],
  query: string,
): readonly FilterSelectOption[] {
  const tokens = queryTokens(query)
  if (tokens.length === 0) return options
  return options.filter(option => {
    const text = haystackOf(option)
    return tokens.every(token => text.includes(token))
  })
}

/**
 * 当前值在选项表里的下标。
 * @param options - 选项表。
 * @param value - 当前值（空串表示未选）。
 * @returns 下标；`value` 为空或不在表里时 -1。
 */
export function filterSelectIndexOf(options: readonly FilterSelectOption[], value: string): number {
  if (value === '') return -1
  return options.findIndex(option => option.value === value)
}

/**
 * 从 `from` 往 `step` 方向走一格，跳过不可选的行并环绕。
 * @param options - 选项表。
 * @param from - 当前高亮下标；-1 表示还没有高亮（按下向下/向上键时从两端进入）。
 * @param step - 1 向下、-1 向上。
 * @returns 新的高亮下标；没有任何可选行时 -1。
 */
export function stepActiveIndex(
  options: readonly FilterSelectOption[],
  from: number,
  step: 1 | -1,
): number {
  if (options.length === 0) return -1
  const start = from < 0 || from >= options.length ? (step > 0 ? -1 : 0) : from
  for (let distance = 1; distance <= options.length; distance += 1) {
    const index = (((start + step * distance) % options.length) + options.length) % options.length
    if (options[index]?.disabled !== true) return index
  }
  return -1
}

/**
 * Home / End 的落点：第一个或最后一个可选行。
 * @param options - 选项表。
 * @param edge - 取首还是取尾。
 * @returns 下标；没有任何可选行时 -1。
 */
export function edgeActiveIndex(options: readonly FilterSelectOption[], edge: 'first' | 'last'): number {
  const order = edge === 'first' ? options : [...options].reverse()
  const offset = order.findIndex(option => option.disabled !== true)
  if (offset < 0) return -1
  return edge === 'first' ? offset : options.length - 1 - offset
}

/**
 * 打开面板时的初始高亮：当前值那一行（可选中时），否则第一行可选行。
 * @param options - 选项表。
 * @param value - 当前值。
 * @returns 下标；没有任何可选行时 -1。
 */
export function initialActiveIndex(options: readonly FilterSelectOption[], value: string): number {
  const index = filterSelectIndexOf(options, value)
  if (index >= 0 && options[index]?.disabled !== true) return index
  return edgeActiveIndex(options, 'first')
}

/**
 * 算卡片的固定定位方块。
 *
 * 只按触发器与视口的几何算，不量卡片自身：卡片高度随筛选结果变化，量一次就会引出
 * 「量 → 提交 → 重渲染 → 再量」的循环。这里取「可用高度上限」，卡片自己在这个上限
 * 内展开，短列表自然就短。
 * @param anchor - 触发器几何。
 * @param viewport - 视口尺寸。
 * @returns 定位结果（`top` 与 `bottom` 二选一）。
 */
export function placeFilterCard(anchor: FilterCardAnchor, viewport: FilterCardViewport): FilterCardPlacement {
  const available = Math.max(viewport.width - CARD_MARGIN * 2, 0)
  const width = Math.min(Math.max(anchor.width, Math.min(CARD_MIN_WIDTH, available)), available)
  const left = Math.min(
    Math.max(anchor.left, CARD_MARGIN),
    Math.max(CARD_MARGIN, viewport.width - CARD_MARGIN - width),
  )
  const below = viewport.height - anchor.bottom - CARD_GAP - CARD_MARGIN
  const above = anchor.top - CARD_GAP - CARD_MARGIN
  // 下方连最矮高度都放不下、且上方更宽裕时才翻上去：两边一样挤就留在下方（顺着阅读方向）。
  const dropUp = below < CARD_MIN_HEIGHT && above > below
  const maxHeight = Math.max(CARD_MIN_HEIGHT, Math.min(CARD_MAX_HEIGHT, dropUp ? above : below))
  if (dropUp) {
    return {
      left,
      top: null,
      bottom: Math.min(
        viewport.height - anchor.top + CARD_GAP,
        Math.max(CARD_MARGIN, viewport.height - CARD_MARGIN - maxHeight),
      ),
      width,
      maxHeight,
    }
  }
  return {
    left,
    top: Math.min(anchor.bottom + CARD_GAP, viewport.height - CARD_MARGIN - maxHeight),
    bottom: null,
    width,
    maxHeight,
  }
}

/**
 * 两套定位是否等价（「先量后放」的同值 bail 判据）。
 * @param left - 上一个定位；null 表示还没有。
 * @param right - 刚算出来的定位。
 * @returns 坐标与尺寸都相同时 true。
 */
export function samePlacement(
  left: FilterCardPlacement | null,
  right: FilterCardPlacement,
): boolean {
  if (left === null) return false
  return left.left === right.left
    && left.top === right.top
    && left.bottom === right.bottom
    && left.width === right.width
    && left.maxHeight === right.maxHeight
}
