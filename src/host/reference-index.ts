/**
 * 工作组里各条目录与配置的 `@` 匹配目录的补全索引（Host 侧，纯文件系统逻辑）。
 *
 * 宿主的 `@` 补全只认会话的工作目录（`fileReferences.list` 用 `workingDirectory.ensure`
 * 拿 cwd、按它建一棵索引），所以工作组里其余目录既进不了候选、也钻不进去；配置的
 * `@` 匹配目录（如 `.agents`）在本插件配置页里声明，解析到 cwd 与每条工作组目录下。
 * 这里补上同一口径的目录遍历、目录列举与排序，让 `reference-completion.ts` 把候选并成一份。
 *
 * 三条与宿主对齐的口径：
 * - 候选路径一律**绝对路径**（提及语法里相对路径按工作目录解析，跨目录只能用绝对路径），
 *   分隔符统一成 `/`，Windows 与 POSIX 生成同一份提及文本；落在 cwd 下的匹配目录候选例外
 *   ——显示成相对 cwd 的路径，与宿主自己的 cwd 候选同形；
 * - 遍历与列举跳过同名目录（`.git`、`node_modules` 等）、跳过符号链接、不读文件内容；
 * - 排序语言与宿主一致（精确名 > 前缀 > 包含 > 路径包含 > 子序列，目录略优先），
 *   好让并进同一份菜单的两批候选读起来像同一个来源。
 *
 * 隐藏规则只看**搜索根之内**的相对段：搜索根自身路径里的 `.` 段（如工作树 `.worktrees`
 * 或匹配目录 `.agents`）不算隐藏，否则整棵子树都会被默认过滤掉；根内以 `.` 开头的条目
 * 仍只在查询以 `.` 开头或包含 `/.` 时出现（与宿主 `visibleForGlobalQuery` 一致）。
 *
 * 不 import 宿主的 `file-reference-local/search`：该子路径导出在 rc.2 的
 * package-export-cleanup 里已移除，插件也拿不到那份包（checkout
 * `docs/upgrade-guide/v0.2.2-rc.2/package-export-cleanup/`）。规则按它抄齐，成本远低于
 * 让两组候选各说一套排序。
 * @module host/reference-index
 */
import { lstat, readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { insideDirectory } from './profiles.ts'
import { REFERENCE_MAX_ENTRIES_DEFAULT } from '../reference-config.ts'

/** 一条补全候选；形状与宿主 `@deepseek-ai/dsh-file-reference` 的 `FileReferenceCandidate` 相同。 */
export interface ReferenceCandidate {
  /** 展示并插入草稿的路径：绝对路径、`/` 分隔（cwd 下的匹配目录候选为相对 cwd 的路径）。 */
  readonly path: string
  /** 目录保持补全打开，文件结束提及。 */
  readonly kind: 'file' | 'directory'
}

/** 索引/列举中间候选：除展示路径外还带默认是否隐藏（相对所属搜索根）。 */
export interface ScannedCandidate extends ReferenceCandidate {
  /** 相对所属搜索根是否含 `.` 开头的段；为 true 时默认片段不显示，查询以 `.` 开头才显示。 */
  readonly hidden: boolean
}

/**
 * 一个额外搜索根：
 * - `relativeTo`：候选展示基准；根目录落在它下面时候选显示成相对路径（与宿主 cwd 候选同形），
 *   否则显示绝对路径；
 * - `skipInsideCwd`：扫描/列举时跳过落在会话工作目录里的条目（工作组目录；配置的匹配目录
 *   不跳——它本来就在 cwd 下或 cwd 外，宿主默认不覆盖 cwd 里的隐藏目录）。
 */
export interface ScanRoot {
  /** 搜索根目录（绝对路径）。 */
  readonly path: string
  /** 展示基准（通常是 cwd）；落在其下时候选显示相对路径。 */
  readonly relativeTo?: string
  /** 是否跳过落在 cwd 里的子树。 */
  readonly skipInsideCwd?: boolean
}

/** 一次查询最多返回的候选数（与宿主默认值同量级，避免菜单被工作组的目录灌满）。 */
export const REFERENCE_MAX_RESULTS = 20

/** 每个搜索根默认最多收录的条目数（配置项 `reference.maxEntries` 的默认值）。 */
export const REFERENCE_MAX_ENTRIES = REFERENCE_MAX_ENTRIES_DEFAULT

/**
 * 不遍历、不列举的目录名（与宿主 `DEFAULT_FILE_SEARCH_EXCLUDED_DIRECTORIES` 同值）。
 * `lib` 故意不在其中：Ruby gem 与不少 npm 包把源码放在 `lib`，排除会让 `@` 悄悄漏掉它们。
 */
export const REFERENCE_EXCLUDED_DIRECTORIES = [
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  '.next',
  '.nuxt',
  '.turbo',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.gradle',
] as const

const EXCLUDED = new Set<string>(REFERENCE_EXCLUDED_DIRECTORIES)

/**
 * 补全查询是不是一条绝对路径（钻取与手输都用这种形态）。
 * @param query - `@` 之后、光标之前的文本（分隔符已归一为 `/`）。
 * @returns 是否为绝对路径查询。
 */
export function isAbsoluteQuery(query: string): boolean {
  return query.startsWith('/') || /^[A-Za-z]:\//.test(query)
}

/** 盘符大小写与分隔符都归一后的比较键（候选去重用）。 */
function pathKey(path: string): string {
  const normalized = path.replaceAll('\\', '/')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** 一份准备好的搜索根：解析后的绝对目录与展示前缀。 */
interface PreparedRoot {
  readonly absolute: string
  readonly displayRoot: string
  readonly skipInsideCwd: boolean
}

/** 解析搜索根：绝对路径 + 展示前缀（落在 `relativeTo` 下用相对路径，否则绝对路径）。 */
function prepareRoot(root: ScanRoot): PreparedRoot {
  const absolute = resolve(root.path)
  let displayRoot: string
  if (root.relativeTo !== undefined && insideDirectory(absolute, root.relativeTo)) {
    const rel = displayPath(relative(resolve(root.relativeTo), absolute))
    displayRoot = rel === '' || rel === '.' ? '' : rel
  } else {
    displayRoot = displayPath(absolute)
  }
  return { absolute, displayRoot, skipInsideCwd: root.skipInsideCwd === true }
}

/** 把条目名拼到展示前缀之后（分隔符统一 `/`，空前缀不带前导 `/`）。 */
function joinDisplay(prefix: string, name: string): string {
  return prefix === '' ? name : `${prefix}/${name}`
}

/**
 * 递归收录一组搜索根下的文件与目录。
 *
 * `maxEntries` 是**每个搜索根各自**的收录预算：每个根从根目录重新计数，互不挤占；
 * 合并进同一张 map 后总条目可以超过这个值。不同根的候选按路径去重，同一路径既隐藏
 * 又可见时保留可见标记。遍历是广度优先（队列 + 游标），同一层级的路径先于深层出现。
 * @param roots - 搜索根（普通根与配置的匹配目录）。
 * @param options - `cwd` 用来跳过普通根里与宿主索引重叠的子树，`signal` 取消本次遍历，`maxEntries` 为每个根的条目预算；
 *   `stopWhen` 返回 true 时立即停止全部根的搜索（空结果兜底搜索收够匹配时用）；`onLimit` 在某个根
 *   触及条目预算时回调（调用方据此判断索引是否被截断、空结果时是否需要兜底）。
 * @returns 候选（带默认隐藏标记）；遍历期间目录被删或不可读只丢那一支。
 */
export async function scanRoots(
  roots: readonly ScanRoot[],
  options: {
    readonly cwd?: string
    readonly signal: AbortSignal
    readonly maxEntries?: number
    readonly stopWhen?: (candidate: ScannedCandidate) => boolean
    readonly onLimit?: (root: string) => void
  },
): Promise<ScannedCandidate[]> {
  const maxEntries = options.maxEntries ?? REFERENCE_MAX_ENTRIES
  const scanned = new Map<string, ScannedCandidate>()
  let stopped = false
  for (const root of roots) {
    if (stopped) break
    const prepared = prepareRoot(root)
    const queue: Array<{ readonly absolute: string; readonly display: string; readonly hidden: boolean }> = [
      { absolute: prepared.absolute, display: prepared.displayRoot, hidden: false },
    ]
    let counted = 0
    for (let cursor = 0; cursor < queue.length && counted < maxEntries && !stopped; cursor += 1) {
      options.signal.throwIfAborted()
      const directory = queue[cursor]
      if (directory === undefined) break
      if (prepared.skipInsideCwd && options.cwd !== undefined && insideDirectory(directory.absolute, options.cwd)) continue
      let entries
      try {
        entries = await readdir(directory.absolute, { withFileTypes: true })
      } catch (_error: unknown) {
        // 单个不可读/已删的分支只损失它自己的候选；补全是提示性的，不该让整次查询失败。
        continue
      }
      options.signal.throwIfAborted()
      entries.sort((left, right) => compareText(left.name, right.name))
      for (const entry of entries) {
        if (counted >= maxEntries || stopped) break
        const absolute = join(directory.absolute, entry.name)
        // 落在会话工作目录里的整棵子树由宿主自己的索引负责：同一文件出现两次只会让菜单变长
        // （匹配目录不在此列——配置过的隐藏目录本来就要由这里补进来）。
        if (prepared.skipInsideCwd && options.cwd !== undefined && insideDirectory(absolute, options.cwd)) continue
        const isDirectory = entry.isDirectory()
        if (isDirectory && EXCLUDED.has(entry.name)) continue
        if (!isDirectory && !entry.isFile()) continue
        const hidden = directory.hidden || entry.name.startsWith('.')
        const display = joinDisplay(directory.display, entry.name)
        const key = pathKey(absolute)
        const existing = scanned.get(key)
        let current: ScannedCandidate
        let isNewOrPromoted = false
        if (existing === undefined) {
          current = { path: display, kind: isDirectory ? 'directory' : 'file', hidden }
          scanned.set(key, current)
          isNewOrPromoted = true
        } else if (existing.hidden && !hidden) {
          // 同一条路径既在普通根的隐藏子树里、又是配置的匹配目录：按可见的那份算。
          current = { ...existing, hidden: false }
          scanned.set(key, current)
          isNewOrPromoted = true
        } else {
          current = existing
        }
        counted += 1
        if (isDirectory) queue.push({ absolute, display, hidden })
        // 仅在新增或由隐藏提升为可见时计入 stopWhen，避免重叠搜索根重复命中导致早停。
        if (isNewOrPromoted && options.stopWhen?.(current) === true) {
          stopped = true
          break
        }
      }
    }
    if (!stopped && counted >= maxEntries) options.onLimit?.(root.path)
  }
  return [...scanned.values()]
}

/**
 * 列举每个搜索根的第一层（空查询的候选）。
 *
 * 每条实际有内容的目录均分配额，否则第一条足够大的目录会把整份清单吃满，其余目录在 `@`
 * 后第一屏根本看不见。没有内容（不存在/无可见条目）的根不占配额。
 * @param roots - 搜索根。
 * @param signal - 取消本次列举。
 * @param cwd - 会话工作目录；普通根里落在它里面的条目归宿主索引，不再列出。
 * @returns 候选，各根内目录在前、按名字排序。
 */
export async function listRootTopLevel(
  roots: readonly ScanRoot[],
  signal: AbortSignal,
  cwd?: string,
): Promise<ReferenceCandidate[]> {
  const groups: ReferenceCandidate[][] = []
  const seen = new Set<string>()
  for (const root of roots) {
    signal.throwIfAborted()
    const prepared = prepareRoot(root)
    const listed = await listPreparedDirectory(prepared, prepared.absolute, prepared.displayRoot, '', REFERENCE_MAX_RESULTS, signal, cwd)
    const fresh = listed.filter((candidate) => {
      const key = candidateKey(candidate.path)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    if (fresh.length > 0) groups.push(fresh)
  }
  if (groups.length === 0) return []
  const baseQuota = Math.floor(REFERENCE_MAX_RESULTS / groups.length)
  const remainder = REFERENCE_MAX_RESULTS % groups.length
  const candidates: ReferenceCandidate[] = []
  for (let index = 0; index < groups.length; index += 1) {
    const quota = baseQuota + (index < remainder ? 1 : 0)
    candidates.push(...(groups[index] ?? []).slice(0, quota))
  }
  return candidates.slice(0, REFERENCE_MAX_RESULTS)
}

/**
 * 列举一条绝对目录查询（从工作组的目录行或匹配目录钻进去时走这条）。
 *
 * 与宿主的目录查询同一口径：查询按最后一个 `/` 切成「目录 + 片段」，尾 `/` 表示
 * 正在列该目录（片段为空），没有尾 `/` 时最后一段是正在输入的片段、列它的父目录
 * ——钻取结果与手输路径因此是同一套行为。
 * @param query - 绝对路径查询。
 * @param roots - 允许的范围（含配置的匹配目录）；不在其中时返回空数组，越界查询不会被放行。
 * @param signal - 取消本次列举。
 * @param options - `limit` 是返回上限，`cwd` 用来剔除归宿主索引的条目。
 * @returns 绝对路径候选；目录不存在、是符号链接或越界时为空。
 */
export async function listAbsoluteDirectory(
  query: string,
  roots: readonly ScanRoot[],
  signal: AbortSignal,
  options: { readonly limit?: number; readonly cwd?: string } = {},
): Promise<ReferenceCandidate[]> {
  const normalized = query.replaceAll('\\', '/')
  const slash = normalized.lastIndexOf('/')
  const directory = slash < 0 ? '' : normalized.slice(0, slash + 1)
  const fragment = slash < 0 ? '' : normalized.slice(slash + 1)
  const trimmed = directory.replace(/\/+$/, '')
  if (trimmed === '') return []
  // 取包含查询目录的最深搜索根（匹配目录可能嵌在普通根里），之后的排除目录与符号链接
  // 判定都以这个根为界。
  let owner: PreparedRoot | undefined
  for (const root of roots) {
    const prepared = prepareRoot(root)
    if (!insideDirectory(trimmed, prepared.absolute)) continue
    if (owner === undefined || prepared.absolute.length > owner.absolute.length) owner = prepared
  }
  if (owner === undefined) return []
  const target = resolve(trimmed)
  if (!isAbsolute(target)) return []
  // 逐段 lstat：符号链接目录一律不穿越（与宿主的目录列举同一门槛）。
  const trail = relative(resolve(owner.absolute), target)
  if (isAbsolute(trail)) return []
  const segments = trail.split(sep).filter(part => part !== '' && part !== '.')
  // 排除目录整棵不钻：宿主在同一条查询上也先查 `displayDirectory` 的每一段。
  if (segments.some(segment => EXCLUDED.has(segment))) return []
  let current = resolve(owner.absolute)
  for (const segment of segments) {
    signal.throwIfAborted()
    current = join(current, segment)
    try {
      const status = await lstat(current)
      if (status.isSymbolicLink() || !status.isDirectory()) return []
    } catch (_error: unknown) {
      return []
    }
  }
  // 展示沿用查询里的目录写法（与宿主 listDirectory 的输出同形：绝对路径查询不会与
  // 宿主候选差一层前缀，合并去重能对上）。
  return listPreparedDirectory(owner, target, trimmed, fragment, options.limit ?? REFERENCE_MAX_RESULTS, signal, options.cwd)
}

/**
 * 列举一个目录的第一层，按片段排序（目录在前）。
 * @param prepared - 所属搜索根（决定是否跳过 cwd 内的条目）。
 * @param directoryAbsolute - 要列的绝对目录路径。
 * @param displayDirectory - 候选的展示前缀（绝对路径或相对 cwd 的路径）。
 * @param fragment - 目录路径之后正在输入的片段（空串表示没在筛选）。
 * @param limit - 最多返回多少条。
 * @param signal - 取消本次列举。
 * @param cwd - 会话工作目录；普通根里落在它里面的条目归宿主索引，不再列出。
 * @returns 候选。
 */
async function listPreparedDirectory(
  prepared: PreparedRoot,
  directoryAbsolute: string,
  displayDirectory: string,
  fragment: string,
  limit: number,
  signal: AbortSignal,
  cwd?: string,
): Promise<ReferenceCandidate[]> {
  signal.throwIfAborted()
  let entries
  try {
    entries = await readdir(directoryAbsolute, { withFileTypes: true })
  } catch (_error: unknown) {
    return []
  }
  signal.throwIfAborted()
  entries.sort((left, right) => compareText(left.name, right.name))
  const candidates: ScannedCandidate[] = []
  for (const entry of entries) {
    const absolute = join(directoryAbsolute, entry.name)
    if (prepared.skipInsideCwd && cwd !== undefined && insideDirectory(absolute, cwd)) continue
    const isDirectory = entry.isDirectory()
    if (isDirectory && EXCLUDED.has(entry.name)) continue
    if (!isDirectory && !entry.isFile()) continue
    candidates.push({
      path: joinDisplay(displayDirectory, entry.name),
      kind: isDirectory ? 'directory' : 'file',
      hidden: entry.name.startsWith('.')
    })
  }
  return rankReferences(candidates, fragment, limit)
}

/**
 * 按模糊片段排序候选（宿主的排序语言，见模块头注释）。
 *
 * 隐藏候选（`hidden` 为 true：相对搜索根含 `.` 开头的段）只在片段本身以 `.` 开头或
 * 包含 `/.` 时出现，与宿主自己的补全一致：不给裸片段拿点文件刷屏，也不禁止主动去找。
 * @param candidates - 待排序候选（带默认隐藏标记）。
 * @param query - 光标前的片段（分隔符已归一为 `/`）。
 * @param limit - 最多返回多少条。
 * @returns 排序后的候选（去掉内部 hidden 字段）。
 */
export function rankReferences(
  candidates: readonly ScannedCandidate[],
  query: string,
  limit: number,
): ReferenceCandidate[] {
  const showHidden = query.startsWith('.') || query.includes('/.')
  const ranked: Array<{ candidate: ReferenceCandidate; score: number }> = []
  for (const candidate of candidates) {
    if (candidate.hidden && !showHidden) continue
    const score = scoreCandidate(candidate, query)
    if (score !== undefined) {
      ranked.push({ candidate: { path: candidate.path, kind: candidate.kind }, score })
    }
  }
  ranked.sort((left, right) =>
    right.score - left.score
    || kindRank(left.candidate.kind) - kindRank(right.candidate.kind)
    || (query === '' ? 0 : left.candidate.path.length - right.candidate.path.length)
    || compareText(left.candidate.path, right.candidate.path))
  return ranked.slice(0, limit).map(entry => entry.candidate)
}

/** 候选是否满足查询的隐藏规则：点开头或含 `/.` 的查询才显示隐藏候选。 */
function visibleForQuery(candidate: ScannedCandidate, query: string): boolean {
  if (!candidate.hidden) return true
  return query.startsWith('.') || query.includes('/.')
}

/** 单条候选是否命中当前查询（含隐藏规则）；空结果兜底搜索的早停判据。 */
export function matchesReference(candidate: ScannedCandidate, query: string): boolean {
  return visibleForQuery(candidate, query) && scoreCandidate(candidate, query) !== undefined
}

/** 把 `/` 分隔的路径拆成非空段；查询与候选路径共用。 */
function pathComponentsOf(path: string): string[] {
  return path.split('/').filter(segment => segment !== '')
}

/** 单个片段对单个路径段的得分：只在同一段内做精确/前缀/包含/子序列匹配，不跨目录拼字。 */
function scorePathComponent(component: string, fragment: string): number | undefined {
  const name = component.toLowerCase()
  const needle = fragment.toLowerCase()
  if (name === needle) return 1_000
  if (name.startsWith(needle)) return 900
  if (name.includes(needle)) return 700
  const subsequence = subsequenceScore(name, needle)
  return subsequence === undefined ? undefined : 300 + subsequence
}

/**
 * `/` 分隔查询的得分：每个片段只能命中一个路径段（不能跨目录拼字），片段按顺序命中
 * 路径中的若干段（中间允许跳过其它目录），取总分最高的合法命中。
 */
function scoreSegmentQuery(candidate: ReferenceCandidate, query: string): number | undefined {
  const fragments = pathComponentsOf(query)
  const components = pathComponentsOf(candidate.path)
  if (fragments.length === 0 || components.length === 0) return undefined
  let previous: number[] = []
  for (let fragmentIndex = 0; fragmentIndex < fragments.length; fragmentIndex += 1) {
    const next: number[] = new Array<number>(components.length).fill(Number.NEGATIVE_INFINITY)
    let bestBefore = Number.NEGATIVE_INFINITY
    const fragment = fragments[fragmentIndex] ?? ''
    for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
      if (fragmentIndex > 0 && componentIndex > 0) {
        bestBefore = Math.max(bestBefore, previous[componentIndex - 1] ?? Number.NEGATIVE_INFINITY)
      }
      const score = scorePathComponent(components[componentIndex] ?? '', fragment)
      if (score === undefined) continue
      if (fragmentIndex === 0) next[componentIndex] = score
      else if (bestBefore !== Number.NEGATIVE_INFINITY) next[componentIndex] = bestBefore + score
    }
    previous = next
  }
  const best = Math.max(...previous)
  if (!Number.isFinite(best)) return undefined
  return best + (candidate.kind === 'directory' ? 25 : 0)
}

/**
 * 按 `/` 拆段匹配候选并排序：每个片段只在一个路径段内模糊匹配，片段之间按路径顺序
 * 允许跳过中间目录；用于「把 / 当作路径分隔符」开关打开时的相对查询。
 */
export function rankPathSegments(
  candidates: readonly ScannedCandidate[],
  query: string,
  limit: number,
): ReferenceCandidate[] {
  const ranked: Array<{ candidate: ReferenceCandidate; score: number }> = []
  for (const candidate of candidates) {
    if (!visibleForQuery(candidate, query)) continue
    const score = scoreSegmentQuery(candidate, query)
    if (score === undefined) continue
    ranked.push({ candidate: { path: candidate.path, kind: candidate.kind }, score })
  }
  ranked.sort((left, right) =>
    right.score - left.score
    || kindRank(left.candidate.kind) - kindRank(right.candidate.kind)
    || left.candidate.path.length - right.candidate.path.length
    || compareText(left.candidate.path, right.candidate.path))
  return ranked.slice(0, limit).map(entry => entry.candidate)
}

/** 单条候选是否命中 `/` 分段查询（含隐藏规则）；空结果兜底搜索的早停判据。 */
export function matchesPathSegments(candidate: ScannedCandidate, query: string): boolean {
  return visibleForQuery(candidate, query) && scoreSegmentQuery(candidate, query) !== undefined
}

/** 单条候选对一个片段的得分；`undefined` 表示不匹配。 */
function scoreCandidate(candidate: ReferenceCandidate, query: string): number | undefined {
  if (query === '') return 0
  const path = candidate.path.toLowerCase()
  const name = path.slice(path.lastIndexOf('/') + 1)
  const needle = query.toLowerCase()
  const directoryBonus = candidate.kind === 'directory' ? 25 : 0
  if (name === needle) return 1_000 + directoryBonus
  if (name.startsWith(needle)) return 900 + directoryBonus
  if (name.includes(needle)) return 700 + directoryBonus
  if (path.includes(needle)) return 500 + directoryBonus
  const subsequence = subsequenceScore(path, needle)
  return subsequence === undefined ? undefined : 300 + subsequence + directoryBonus
}

/** 子序列匹配，缺口越少分越高。 */
function subsequenceScore(target: string, query: string): number | undefined {
  let targetIndex = 0
  let gap = 0
  for (const character of query) {
    const found = target.indexOf(character, targetIndex)
    if (found < 0) return undefined
    gap += found - targetIndex
    targetIndex = found + 1
  }
  return Math.max(0, 100 - gap)
}

function kindRank(kind: ReferenceCandidate['kind']): number {
  return kind === 'directory' ? 0 : 1
}

/** 路径的比较口径：一律用 `/` 拼进提及文本。 */
export function displayPath(path: string): string {
  return path.replaceAll('\\', '/')
}

/** 候选去重用的键（Windows 下大小写不敏感）。 */
export function candidateKey(path: string): string {
  return pathKey(path)
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
