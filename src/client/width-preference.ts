/**
 * 侧栏宽度偏好的取值顺序（纯函数，无宿主依赖，测试直读）。
 *
 * 两版宿主并存时宽度存档有两个来源：
 * - 宿主 0.3.0 自己持久化侧栏与右栏宽度（`localStorage['dsh.layout.widths']`，形状
 *   `{ sidebar, rightbar }`，store 创建时就恢复）；
 * - 0.2.2 没有这层，本插件的 `dsh-workspace-sidebar:sidebar-width` 是唯一真源。
 *
 * 顺序必须官方优先：插件被禁用/卸载期间用户拖过宽度时，只有官方键在前进、插件键停在
 * 旧值；此时若用插件键写回 store，会把用户更新的宽度覆盖掉。反向不写——插件只写自己的
 * 键（0.2.2 需要），不碰官方存档。
 * @module width-preference
 */

/** 两个存档的原文；缺失或坏值都按「没有」处理。 */
export interface SidebarWidthSources {
  /** `localStorage['dsh.layout.widths']` 的原文。 */
  readonly officialRaw?: string | undefined
  /** `localStorage['dsh-workspace-sidebar:sidebar-width']` 的原文。 */
  readonly pluginRaw?: string | undefined
}

/**
 * 选出一个可用的正数宽度。
 * @param sources - 两个存档原文。
 * @returns 官方键优先、插件键兜底；两处都没有合法正值时为 undefined。
 */
export function preferredSidebarWidth(sources: SidebarWidthSources): number | undefined {
  return officialWidth(sources.officialRaw) ?? pluginWidth(sources.pluginRaw)
}

/** 官方键是 JSON 对象里的 `sidebar`；解析失败、非对象、非正数都算没有。 */
function officialWidth(raw: string | undefined): number | undefined {
  const parsed = parseJson(raw)
  if (typeof parsed !== 'object' || parsed === null) return undefined
  return positiveWidth((parsed as Record<string, unknown>)['sidebar'])
}

/** 插件键是十进制字符串（历史格式），同样只认正数。 */
function pluginWidth(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined
  return positiveWidth(Number(raw))
}

/** 有限正数才可用：0 表示「收起」，负数与 NaN 是坏值。 */
function positiveWidth(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

/** `JSON.parse` 对坏值不抛给调用方。 */
function parseJson(raw: string | undefined): unknown {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}
