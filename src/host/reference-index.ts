/**
 * 工作组里各条目录的 `@` 补全索引（Host 侧，纯文件系统逻辑）。
 *
 * 宿主的 `@` 补全只认会话的工作目录（`fileReferences.list` 用 `workingDirectory.ensure`
 * 拿 cwd、按它建一棵索引），所以工作组里其余目录既进不了候选、也钻不进去。这里补上
 * 同一口径的目录遍历、目录列举与排序，让 `reference-completion.ts` 把两批候选并成一份。
 *
 * 三条与宿主对齐的口径：
 * - 候选路径一律**绝对路径**（提及语法里相对路径按工作目录解析，跨目录只能用绝对路径），
 *   分隔符统一成 `/`，Windows 与 POSIX 生成同一份提及文本；
 * - 遍历与列举跳过同名目录（`.git`、`node_modules` 等）、跳过符号链接、不读文件内容；
 * - 排序语言与宿主一致（精确名 > 前缀 > 包含 > 路径包含 > 子序列，目录略优先），
 *   好让并进同一份菜单的两批候选读起来像同一个来源。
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

/** 一条补全候选；形状与宿主 `@deepseek-ai/dsh-file-reference` 的 `FileReferenceCandidate` 相同。 */
export interface ReferenceCandidate {
  /** 展示并插入草稿的路径：绝对路径、`/` 分隔。 */
  readonly path: string
  /** 目录保持补全打开，文件结束提及。 */
  readonly kind: 'file' | 'directory'
}

/** 一次查询最多返回的候选数（与宿主默认值同量级，避免菜单被工作组的目录灌满）。 */
export const REFERENCE_MAX_RESULTS = 20

/** 一棵索引最多收录的条目数；超出后不再往下走，只保留已收录的部分。 */
export const REFERENCE_MAX_ENTRIES = 20_000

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

/**
 * 递归收录一组目录下的文件与目录。
 * @param roots - 目录绝对路径（通常已排除会话工作目录）。
 * @param options - `cwd` 用来跳过与宿主索引重叠的子树，`signal` 取消本次遍历。
 * @returns 绝对路径候选；遍历期间目录被删或不可读只丢那一支。
 */
export async function scanRoots(
  roots: readonly string[],
  options: { readonly cwd?: string; readonly signal: AbortSignal; readonly maxEntries?: number },
): Promise<ReferenceCandidate[]> {
  const maxEntries = options.maxEntries ?? REFERENCE_MAX_ENTRIES
  const candidates: ReferenceCandidate[] = []
  const queue: string[] = roots.map(root => resolve(root))
  for (let cursor = 0; cursor < queue.length && candidates.length < maxEntries; cursor += 1) {
    options.signal.throwIfAborted()
    const directory = queue[cursor]
    if (directory === undefined) break
    // 落在会话工作目录里的整棵子树由宿主自己的索引负责：同一文件出现两次只会让菜单
    // 变长。按目录判断而不是按条目，20k 条目的场景少掉两万次路径归一。
    if (options.cwd !== undefined && insideDirectory(directory, options.cwd)) continue
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (_error: unknown) {
      // 单个不可读/已删的分支只损失它自己的候选；补全是提示性的，不该让整次查询失败。
      continue
    }
    options.signal.throwIfAborted()
    entries.sort((left, right) => compareText(left.name, right.name))
    for (const entry of entries) {
      if (candidates.length >= maxEntries) break
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (EXCLUDED.has(entry.name)) continue
        candidates.push({ path: displayPath(absolute), kind: 'directory' })
        queue.push(absolute)
      } else if (entry.isFile()) {
        candidates.push({ path: displayPath(absolute), kind: 'file' })
      }
    }
  }
  return candidates
}

/**
 * 列举每条目录的第一层（空查询的候选）。
 *
 * 每条目录各取一份配额，否则第一条足够大的目录会把整份清单吃满，其余目录在 `@`
 * 后第一屏根本看不见。
 * @param roots - 目录绝对路径。
 * @param signal - 取消本次列举。
 * @param cwd - 会话工作目录；它里面的条目归宿主索引，不再列出。
 * @returns 绝对路径候选，目录在前、各自按名字排序。
 */
export async function listRootTopLevel(
  roots: readonly string[],
  signal: AbortSignal,
  cwd?: string,
): Promise<ReferenceCandidate[]> {
  const perRoot = Math.max(1, Math.ceil(REFERENCE_MAX_RESULTS / Math.max(1, roots.length)))
  const candidates: ReferenceCandidate[] = []
  for (const root of roots) {
    signal.throwIfAborted()
    candidates.push(...await listDirectory(resolve(root), '', perRoot, signal, cwd))
  }
  return candidates.slice(0, REFERENCE_MAX_RESULTS)
}

/**
 * 列举一条绝对目录查询（从工作组的目录行里钻进去时走这条）。
 *
 * 与宿主的目录查询同一口径：查询按最后一个 `/` 切成「目录 + 片段」，尾 `/` 表示
 * 正在列该目录（片段为空），没有尾 `/` 时最后一段是正在输入的片段、列它的父目录
 * ——钻取结果与手输路径因此是同一套行为。
 * @param query - 绝对路径查询。
 * @param roots - 允许的范围；不在其中时返回空数组，越界查询不会被放行。
 * @param signal - 取消本次列举。
 * @param options - `limit` 是返回上限，`cwd` 用来剔除归宿主索引的条目。
 * @returns 绝对路径候选；目录不存在、是符号链接或越界时为空。
 */
export async function listAbsoluteDirectory(
  query: string,
  roots: readonly string[],
  signal: AbortSignal,
  options: { readonly limit?: number; readonly cwd?: string } = {},
): Promise<ReferenceCandidate[]> {
  const normalized = query.replaceAll('\\', '/')
  const slash = normalized.lastIndexOf('/')
  const directory = slash < 0 ? '' : normalized.slice(0, slash + 1)
  const fragment = slash < 0 ? '' : normalized.slice(slash + 1)
  const trimmed = directory.replace(/\/+$/, '')
  if (trimmed === '') return []
  const root = roots.find(candidate => insideDirectory(trimmed, candidate))
  if (root === undefined) return []
  const target = resolve(trimmed)
  if (!isAbsolute(target)) return []
  // 逐段 lstat：符号链接目录一律不穿越（与宿主的目录列举同一门槛）。
  const trail = relative(resolve(root), target)
  if (isAbsolute(trail)) return []
  const segments = trail.split(sep).filter(part => part !== '' && part !== '.')
  // 排除目录整棵不钻：宿主在同一条查询上也先查 `displayDirectory` 的每一段。
  if (segments.some(segment => EXCLUDED.has(segment))) return []
  let current = resolve(root)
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
  return listDirectory(target, fragment, options.limit ?? REFERENCE_MAX_RESULTS, signal, options.cwd)
}

/**
 * 列举一个目录的第一层，按片段排序（目录在前）。
 * @param directory - 绝对目录路径。
 * @param fragment - 目录路径之后正在输入的片段（空串表示没在筛选）。
 * @param limit - 最多返回多少条。
 * @param signal - 取消本次列举。
 * @param cwd - 会话工作目录；它里面的条目归宿主索引，不再列出。
 * @returns 绝对路径候选。
 */
async function listDirectory(
  directory: string,
  fragment: string,
  limit: number,
  signal: AbortSignal,
  cwd?: string,
): Promise<ReferenceCandidate[]> {
  signal.throwIfAborted()
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (_error: unknown) {
    return []
  }
  signal.throwIfAborted()
  entries.sort((left, right) => compareText(left.name, right.name))
  const candidates: ReferenceCandidate[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') && !fragment.startsWith('.')) continue
    const absolute = join(directory, entry.name)
    if (cwd !== undefined && insideDirectory(absolute, cwd)) continue
    if (entry.isDirectory()) {
      if (EXCLUDED.has(entry.name)) continue
      candidates.push({ path: displayPath(absolute), kind: 'directory' })
    } else if (entry.isFile()) {
      candidates.push({ path: displayPath(absolute), kind: 'file' })
    }
  }
  return rankReferences(candidates, fragment, limit)
}

/**
 * 按模糊片段排序候选（宿主的排序语言，见模块头注释）。
 *
 * 隐藏路径（任何一段以 `.` 开头）只在片段本身以 `.` 开头或包含 `/.` 时出现，与宿主
 * 自己的补全一致：不给裸片段拿点文件刷屏，也不禁止主动去找。
 * @param candidates - 待排序候选。
 * @param query - 光标前的片段（分隔符已归一为 `/`）。
 * @param limit - 最多返回多少条。
 * @returns 排序后的候选。
 */
export function rankReferences(
  candidates: readonly ReferenceCandidate[],
  query: string,
  limit: number,
): ReferenceCandidate[] {
  const visible = query.startsWith('.') || query.includes('/.')
    ? candidates
    : candidates.filter(candidate => !candidate.path.split('/').some(segment => segment.startsWith('.')))
  const ranked: Array<{ candidate: ReferenceCandidate; score: number }> = []
  for (const candidate of visible) {
    const score = scoreCandidate(candidate, query)
    if (score !== undefined) ranked.push({ candidate, score })
  }
  ranked.sort((left, right) =>
    right.score - left.score
    || kindRank(left.candidate.kind) - kindRank(right.candidate.kind)
    || (query === '' ? 0 : left.candidate.path.length - right.candidate.path.length)
    || compareText(left.candidate.path, right.candidate.path))
  return ranked.slice(0, limit).map(entry => entry.candidate)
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
