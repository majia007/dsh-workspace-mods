/**
 * `@` 补全的匹配位置与索引预算配置：在会话工作目录与工作组各条目录之外，额外把若干
 * 相对子目录并进 `@` 补全，并限制每个搜索根收录多少条目。
 *
 * 与 `worktree-config.ts` 同一套做法：Host 侧校验后写进 `$DSH_HOME/workspace-mods.json`
 * 的 `reference` 段，配置页客户端先校验并拒绝非法值、Host 再校验兜底。每条目录必须是
 * 相对路径、不能是绝对路径或含 `..`：它会被解析到每个搜索根（会话当前工作目录与工作组
 * 其余目录）下，例如 `.agents` 表示各根下的 `.agents` 目录。目录名以 `.` 开头是合法的
 * ——它就是用来把隐藏目录并进补全的。`maxEntries` 是**每个搜索根各自**的条目预算：
 * 各根独立计数、互不挤占，合并后的索引总条目可以超过这个值。
 * @module reference-config
 */

/** `@` 补全匹配位置与索引预算配置。 */
export interface ReferenceConfig {
  /** 额外的匹配目录（相对搜索根，`/` 分隔、按配置顺序）。 */
  readonly directories: readonly string[]
  /** 每个搜索根最多收录的条目数（各根独立应用，合并后总数可超过此值）。 */
  readonly maxEntries: number
  /** 按当前索引搜不到结果时，忽略每目录预算继续搜索直到找到匹配或穷尽。 */
  readonly unlimitedOnEmpty: boolean
  /** 把相对查询里的 `/` 当作路径分隔符：各片段只在单个路径段内模糊匹配。 */
  readonly slashAsSeparator: boolean
}

/** 每个搜索根条目预算的默认值（与宿主单工作区索引默认 5 万条同量级）。 */
export const REFERENCE_MAX_ENTRIES_DEFAULT = 50_000

/** 每个搜索根条目预算的下限。 */
export const REFERENCE_MAX_ENTRIES_MIN = 100

/** 每个搜索根条目预算的上限：防止误填极大值把扫描与缓存撑爆。 */
export const REFERENCE_MAX_ENTRIES_MAX = 1_000_000

/** 默认配置：不额外匹配任何目录；每个搜索根默认收录 5 万条，两个搜索行为开关默认开启。 */
export const DEFAULT_REFERENCE: ReferenceConfig = {
  directories: [],
  maxEntries: REFERENCE_MAX_ENTRIES_DEFAULT,
  unlimitedOnEmpty: true,
  slashAsSeparator: true,
}

/** 最多配置多少条匹配目录。 */
export const REFERENCE_DIRECTORIES_MAX = 20

/** 单条目录的最大字符数。 */
export const REFERENCE_DIRECTORY_MAX_LENGTH = 200

/**
 * 归一化一条相对目录：去首尾空白、反斜杠转 `/`、去尾 `/` 与开头 `./`。
 * @param raw - 原始输入。
 * @returns 归一化后的相对路径；空串、绝对路径、含空段/`.`/`..` 或超长时为 undefined。
 */
export function normalizeReferenceDirectory(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  let value = raw.trim().replace(/\\/g, '/')
  if (value === '') return undefined
  while (value.startsWith('./')) value = value.slice(2)
  value = value.replace(/\/+$/, '')
  if (value === '' || value.length > REFERENCE_DIRECTORY_MAX_LENGTH) return undefined
  if (value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return undefined
  if (/[\u0000-\u001f]/.test(value)) return undefined
  if (value.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) return undefined
  return value
}

/**
 * 宽松归一化（读盘 / 旧快照）：逐条合法化、去重、限制条数，坏项丢弃而不报错。
 * @param raw - 状态文件 / 快照里的原始值。
 * @returns 合法配置。
 */
export function normalizeReference(raw: unknown): ReferenceConfig {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const list = Array.isArray(record['directories']) ? record['directories'] : []
  const directories: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    const normalized = normalizeReferenceDirectory(item)
    if (normalized === undefined || seen.has(normalized)) continue
    seen.add(normalized)
    directories.push(normalized)
    if (directories.length >= REFERENCE_DIRECTORIES_MAX) break
  }
  const rawMaxEntries = record['maxEntries']
  const maxEntries = typeof rawMaxEntries === 'number' && Number.isInteger(rawMaxEntries)
    ? Math.min(REFERENCE_MAX_ENTRIES_MAX, Math.max(REFERENCE_MAX_ENTRIES_MIN, rawMaxEntries))
    : REFERENCE_MAX_ENTRIES_DEFAULT
  const unlimitedOnEmpty = typeof record['unlimitedOnEmpty'] === 'boolean'
    ? record['unlimitedOnEmpty']
    : DEFAULT_REFERENCE.unlimitedOnEmpty
  const slashAsSeparator = typeof record['slashAsSeparator'] === 'boolean'
    ? record['slashAsSeparator']
    : DEFAULT_REFERENCE.slashAsSeparator
  return { directories, maxEntries, unlimitedOnEmpty, slashAsSeparator }
}

/** 校验结果（与配置页 `ValidationResult` 同形，共享模块不依赖客户端）。 */
export type ReferenceValidation =
  | { readonly ok: true; readonly value: ReferenceConfig }
  | { readonly ok: false; readonly error: string }

/**
 * 严格校验（保存时客户端与 Host 各调一次）：非法条目报中文原因，不静默丢弃。
 * @param input - `{ directories: string[] }` 原始对象。
 * @returns 归一化后的配置或失败原因。
 */
export function validateReferenceInput(input: unknown): ReferenceValidation {
  if (typeof input !== 'object' || input === null) return { ok: false, error: '配置必须是对象' }
  const record = input as Record<string, unknown>
  const list = record['directories']
  if (!Array.isArray(list)) return { ok: false, error: 'directories 必须是数组' }
  if (list.length > REFERENCE_DIRECTORIES_MAX) {
    return { ok: false, error: `最多配置 ${REFERENCE_DIRECTORIES_MAX} 个 @ 匹配目录` }
  }
  const directories: string[] = []
  const seen = new Set<string>()
  for (let index = 0; index < list.length; index += 1) {
    const raw: unknown = list[index]
    if (typeof raw !== 'string') return { ok: false, error: `第 ${index + 1} 个匹配目录必须是字符串` }
    const trimmed = raw.trim()
    if (trimmed === '') return { ok: false, error: `第 ${index + 1} 个匹配目录不能为空` }
    const normalized = normalizeReferenceDirectory(raw)
    if (normalized === undefined) {
      return {
        ok: false,
        error: `第 ${index + 1} 个匹配目录「${trimmed}」必须是相对路径，不能是绝对路径或包含 ..（最长 ${REFERENCE_DIRECTORY_MAX_LENGTH} 字符）`,
      }
    }
    if (seen.has(normalized)) return { ok: false, error: `匹配目录重复：${normalized}` }
    seen.add(normalized)
    directories.push(normalized)
  }
  const rawMaxEntries = record['maxEntries']
  if (
    typeof rawMaxEntries !== 'number' || !Number.isInteger(rawMaxEntries)
    || rawMaxEntries < REFERENCE_MAX_ENTRIES_MIN || rawMaxEntries > REFERENCE_MAX_ENTRIES_MAX
  ) {
    return {
      ok: false,
      error: `每个目录最多收录必须是 ${REFERENCE_MAX_ENTRIES_MIN}–${REFERENCE_MAX_ENTRIES_MAX} 的整数`,
    }
  }
  const unlimitedOnEmpty = record['unlimitedOnEmpty']
  if (typeof unlimitedOnEmpty !== 'boolean') {
    return { ok: false, error: '空结果时忽略单目录上限继续搜索必须是布尔值' }
  }
  const slashAsSeparator = record['slashAsSeparator']
  if (typeof slashAsSeparator !== 'boolean') {
    return { ok: false, error: '把 / 当作路径分隔符匹配必须是布尔值' }
  }
  return {
    ok: true,
    value: { directories, maxEntries: rawMaxEntries, unlimitedOnEmpty, slashAsSeparator },
  }
}

/**
 * 表单草稿与当前配置是否有差异（客户端按钮启用判据）：按项比较去空白后的文本。
 * @param draft - 草稿里的目录文本列表。
 * @param current - 当前配置。
 * @returns 是否不同。
 */
export function referenceDraftDiffers(
  draft: {
    readonly directories: readonly string[]
    readonly maxEntries: string
    readonly unlimitedOnEmpty: boolean
    readonly slashAsSeparator: boolean
  },
  current: ReferenceConfig,
): boolean {
  if (draft.unlimitedOnEmpty !== current.unlimitedOnEmpty) return true
  if (draft.slashAsSeparator !== current.slashAsSeparator) return true
  if (draft.maxEntries.trim() !== String(current.maxEntries)) return true
  if (draft.directories.length !== current.directories.length) return true
  return draft.directories.some((item, index) => item.trim() !== current.directories[index])
}
