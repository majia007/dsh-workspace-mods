/**
 * 工作组副目录的工作区指令补充（Host 侧）。
 *
 * 宿主的 `agent-instructions` 把「项目指令链」定义成**从项目根到会话工作目录**的祖先链，
 * 触碰发现也只在工作目录的后代里展开（`descendantDirsBetween` 对 `..` 直接返回空）。
 * 工作组把组里其余目录变成可写根、提示与 `@` 补全的范围，唯独没让它们拥有自己的
 * `AGENTS.md`——于是跨仓库改代码时读不到该仓库的约定。
 *
 * 本模块补这一块，规则按工作组的语义扩展、不碰宿主：
 *
 * - **只在触碰时发现**：不预载。`read`/`write`/`edit` 第一次碰到某个副根下的文件，
 *   才扫「该副根自己的项目根 → 触碰目录」这条链（项目根各自找 `.git`，且不越出该副根）。
 * - **交给宿主的边界不重复**：与工作目录有包含关系的目录（工作目录本身、其祖先、其后代）
 *   一律跳过——宿主的项目链已经覆盖，重复注入会让同一份文件出现两次。
 * - **预算复用宿主配置**：每次注入前从 loader 读 `@deepseek-ai/dsh-agent-instructions`
 *   行的 `maxBytes`/`maxSourceBytes`；读不到就不做任何预算裁剪。预算按**每个副根本次下发的
 *   那一段**计（渲染后的整条消息），所以副根之间不会互相挤占；取舍与宿主同一套——先从最
 *   宽泛的开始整份省略，只剩最具体的一份仍放不下才截断它。
 * - **只下发变化**：已下发过的文件不重发；被预算省略的不进记账，下次触碰放得下时补发；
 *   预算标记只在裁剪结果变化时下发一次。
 * - **完整路径**：副根不在会话工作目录的投影根下，相对路径没有稳定含义，所以显示
 *   与 scope 都用绝对路径（工作组的提示段本来也要求跨目录用绝对路径）。
 *
 * 注入走 `agent/pre-step`（折进本步的批次，下一步立刻可见），消息是普通带来源的
 * user/message，因此可回放、可压缩。
 * @module host/instructions
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { insideDirectory } from './profiles.ts'

/** 会话的最小面（与 `runtime.ts` 同形，只取本模块用到的字段）。 */
export interface InstructionSessionLike {
  readonly id?: unknown
  readonly header?: { readonly cwd?: unknown } | null
}

/** Agent 的最小面。 */
export interface InstructionAgentLike {
  readonly session?: InstructionSessionLike | null
}

/** 触发发现的第一方文件工具。 */
const FILE_TOUCH_TOOLS = new Set(['read', 'write', 'edit'])

/** 每层目录的候选文件名，顺序与宿主默认一致（基础文件在前，本地 overlay 在后）。 */
const INSTRUCTION_CANDIDATES = ['AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md'] as const

/** 注入消息的来源 kind；与宿主的 `agent-instructions` 分开，宿主的对账不会接管它。 */
export const INSTRUCTION_SOURCE_KIND = 'workspace-sidebar-instructions'

/** 一条已注入/待注入的指令变更。 */
export interface SupplementChange {
  readonly action: 'set' | 'replace' | 'remove'
  readonly scope: string
  readonly path: string
  readonly digest: string
}

/** 一条注入消息（结构对齐宿主的 user/message，不引宿主类型）。 */
export interface SupplementMessage {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly source: {
    readonly kind: typeof INSTRUCTION_SOURCE_KIND
    readonly form: 'instructions'
    readonly changes: readonly SupplementChange[]
  }
}

/** 预算来源；字段缺失表示对应项不限制。 */
export interface InstructionBudget {
  readonly maxBytes?: number
  readonly maxSourceBytes?: number
}

/** 组装选项。 */
export interface InstructionSupplementOptions {
  /** 该会话绑定工作组的目录集合（主目录在前）；未绑定时为空。 */
  directoriesFor(session: InstructionSessionLike): readonly string[]
  /** 会话当前工作目录（`workingDirectory` 投影优先、退回会话头）。 */
  cwdOf(session: InstructionSessionLike): string | undefined
  /** 诊断出口。 */
  note(source: string, error: unknown): void
  /** 每次注入前读取预算；缺省或抛错都视为不限制。 */
  budget?(): InstructionBudget
}

/** 一次触碰：副根（用户授权的范围）与被触碰文件所在目录。 */
interface PendingTouch {
  readonly root: string
  readonly dir: string
}

/** 已读数的一个指令文件。 */
interface LoadedFile {
  readonly path: string
  readonly scope: string
  readonly content: string
  readonly digest: string
  readonly trimmed: string
}

/** 已注入文件的记账，用于发现变化与消失。 */
interface SeenFile {
  readonly digest: string
  readonly scope: string
}

/** 一个会话的补充状态。 */
interface SessionState {
  pending: PendingTouch[]
  /** 已发现过的目录，按副根（规范化键）分组。 */
  dirs: Map<string, Set<string>>
  /** 已下发（进过模型上下文）文件的绝对路径 → 内容摘要；被预算省略的不在这里。 */
  seen: Map<string, SeenFile>
  /** 每个副根（规范化键）最近一次下发的预算标记；没有需要告知的裁剪时没有条目。 */
  markers: Map<string, string>
}

/** 一次 compose 的结果：`message` 为空表示扫过但内容没变。 */
export interface ComposedSupplement {
  readonly message?: SupplementMessage
  /** 提交结果（清 pending、记目录、更新记账）；不调用则下一次重扫。 */
  commit(): void
}

/** 对外面。 */
export interface InstructionSupplement {
  /** 记录一次文件触碰；不在任何副根里、或与工作目录有包含关系时忽略。 */
  touch(agent: InstructionAgentLike, rawPath: string): void
  /** 结算该会话的待处理触碰；没有待处理时返回 `undefined`。 */
  compose(agent: InstructionAgentLike, signal?: AbortSignal): Promise<ComposedSupplement | undefined>
}

function pathKey(value: string): string {
  const normalized = resolve(value)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function digestOf(content: string): string {
  return createHash('sha1').update(content, 'utf8').digest('hex')
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function recordedCwd(session: InstructionSessionLike): string | undefined {
  const recorded = session.header?.cwd
  return typeof recorded === 'string' && recorded !== '' ? recorded : undefined
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/**
 * 在副根内找该目录所属的项目根：从触碰目录向上找第一个含 `.git` 的目录。
 *
 * 不越出副根：副根可能是某个仓库的子目录，越过它就会把用户没授权的祖先目录
 * 拉进指令链（`AGENTS.md` 是模型可见输入，范围只由用户显式绑定的目录决定）。
 * @param dir - 触碰文件所在目录（必须位于 `root` 内）。
 * @param root - 用户授权的副根。
 * @returns 该项目根；副根内没有 `.git` 时用副根本身。
 */
async function projectRootWithin(dir: string, root: string): Promise<string> {
  let current = resolve(dir)
  const boundary = resolve(root)
  for (;;) {
    if (await exists(join(current, '.git'))) return current
    if (pathKey(current) === pathKey(boundary)) return boundary
    const parent = dirname(current)
    if (parent === current || !insideDirectory(parent, boundary)) return boundary
    current = parent
  }
}

/**
 * 由项目根到叶子目录的祖先链（含两端，从宽泛到具体）。
 * @param root - 项目根。
 * @param dir - 最具体的目录。
 * @returns 目录链。
 */
function ancestorChain(root: string, dir: string): string[] {
  const chain: string[] = []
  let current = resolve(dir)
  const boundary = resolve(root)
  for (;;) {
    chain.push(current)
    if (pathKey(current) === pathKey(boundary)) break
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return chain.reverse()
}

/** 目录链按层级由浅到深排序（同层按字典序，保证结果稳定）。 */
function sortByDepth(dirs: Iterable<string>): string[] {
  return [...dirs].sort((left, right) => {
    const leftDepth = left.split(/[\\/]+/).filter(part => part !== '').length
    const rightDepth = right.split(/[\\/]+/).filter(part => part !== '').length
    return leftDepth !== rightDepth ? leftDepth - rightDepth : left.localeCompare(right)
  })
}

/**
 * 把一段 UTF-8 文本截到指定字节数以内，且不切断多字节字符。
 *
 * 按字节处理而不是逐字符累加：截断要走二分（见 `applyBudget`），单文件上限又有 1 MiB，
 * 逐字符调用 `Buffer.byteLength` 会把一次结算拖到秒级。
 * @param text - 原文本。
 * @param maxBytes - 允许的字节数。
 * @returns 截断后的文本。
 */
function truncateUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= maxBytes) return text
  let end = Math.max(0, Math.trunc(maxBytes))
  // 截断点落在多字节字符中间时回退到它的首字节之前，不留下半个字符。
  while (end > 0 && (bytes.readUInt8(end) & 0xc0) === 0x80) end -= 1
  return bytes.subarray(0, end).toString('utf8')
}

const FRAME_OPEN = '<system-reminder>'
const FRAME_CLOSE = '</system-reminder>'

/** 指令内容里的闭合标签必须转义，否则仓库文本能提前关掉插件控制的框架。 */
function escapeFrameBody(text: string): string {
  return text.replaceAll(FRAME_CLOSE, '<\\/system-reminder>')
}

/** 一条注入消息的全文：外壳包住正文。预算按它计，与宿主按渲染后的全文计同一口径。 */
function frameText(body: string): string {
  return [FRAME_OPEN, escapeFrameBody(body), FRAME_CLOSE].join('\n')
}

/**
 * 渲染一个文件的正文段（首次发现的完整段）。
 * @param file - 已读文件。
 * @param root - 该文件所属的副根（说明段用）。
 * @returns 段文本。
 */
function sectionText(file: LoadedFile, root: string): string {
  return [
    `Additional instructions from: ${file.path}`,
    '',
    `These instructions apply to work under \`${root}\`. Use them as guidance when relevant; `
      + 'more specific instructions take precedence. They do not override system, developer, or direct user instructions.',
    '',
    file.content,
  ].join('\n')
}

/** 一个副根本次下发的正文：预算标记（若有）与各文件段，段间空一行。 */
function rootBatchText(kept: readonly LoadedFile[], root: string, marker: string): string {
  return [marker, ...kept.map(file => sectionText(file, root))].filter(block => block !== '').join('\n\n')
}

/** 一份文件被截断的记账：路径、原字节数与实际下发字节数。 */
interface TruncatedFile {
  path: string
  originalBytes: number
  includedBytes: number
}

/** 预算裁剪的结果：`kept` 从宽泛到具体，至多最后一份是截断版。 */
interface BudgetResult {
  kept: LoadedFile[]
  omitted: string[]
  truncated: TruncatedFile[]
}

/**
 * 按字节预算裁剪一个副根**本次要下发**的文件，取舍与宿主同一套：
 *
 * 1. 全部放得下就全发；
 * 2. 否则从最宽泛的开始逐份整份省略，直到余下的放得下——宁可不发宽泛的，也不留半份；
 * 3. 只剩最具体的一份仍放不下，才截断它：二分出放得进预算的最大字节数；
 * 4. 连它的标题都放不下时什么都发不出，只留预算标记。
 *
 * 预算按渲染后的整条消息计（外壳、标记、段头都算），所以结果一定不超过 `maxBytes`。
 * 被省略的文件不进记账（见 `compose`），之后的触碰放得下时会补发。
 * @param files - 本次要下发的文件，从宽泛到具体。
 * @param root - 文件所属的副根（段头说明用）。
 * @param maxBytes - 预算；`undefined` 表示不裁剪。
 * @returns 实际保留的文件与预算诊断。
 */
function applyBudget(files: readonly LoadedFile[], root: string, maxBytes: number | undefined): BudgetResult {
  const whole: BudgetResult = { kept: [...files], omitted: [], truncated: [] }
  if (maxBytes === undefined || files.length === 0) return whole
  const fits = (kept: readonly LoadedFile[], omitted: readonly string[], truncated: readonly TruncatedFile[]): boolean =>
    byteLength(frameText(rootBatchText(kept, root, budgetMarker(maxBytes, omitted, truncated)))) <= maxBytes
  if (fits(files, [], [])) return whole
  for (let start = 1; start < files.length; start += 1) {
    const included = files.slice(start)
    const omitted = files.slice(0, start).map(file => file.path)
    if (fits(included, omitted, [])) return { kept: included, omitted, truncated: [] }
  }
  const most = files[files.length - 1]!
  const omitted = files.slice(0, -1).map(file => file.path)
  const originalBytes = byteLength(most.content)
  const withContent = (includedBytes: number): LoadedFile => ({ ...most, content: truncateUtf8(most.content, includedBytes) })
  const truncatedAt = (includedBytes: number): TruncatedFile[] => [
    { path: most.path, originalBytes, includedBytes: byteLength(withContent(includedBytes).content) },
  ]
  if (!fits([withContent(0)], omitted, truncatedAt(0))) return { kept: [], omitted, truncated: truncatedAt(0) }
  let low = 0
  let high = originalBytes
  let best = 0
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    if (fits([withContent(mid)], omitted, truncatedAt(mid))) {
      best = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  const kept = [withContent(best)]
  return { kept, omitted, truncated: originalBytes === best ? [] : truncatedAt(best) }
}

/** 预算诊断文本（与宿主同一句式，便于模型把两者当同一机制）。 */
function budgetMarker(
  maxBytes: number,
  omitted: readonly string[],
  truncated: readonly { path: string; originalBytes: number; includedBytes: number }[],
): string {
  if (omitted.length === 0 && truncated.length === 0) return ''
  const parts: string[] = []
  if (omitted.length > 0) parts.push(`omitted ${omitted.join(', ')}`)
  if (truncated.length > 0) {
    parts.push(`truncated ${truncated.map(item => `${item.path} from ${item.originalBytes} to ${item.includedBytes} bytes`).join(', ')}`)
  }
  return `Workspace instruction budget ${maxBytes} bytes: ${parts.join('; ')}`
}

/**
 * 扫描一条链上所有存在的指令文件。
 * @param chain - 从项目根到叶子目录。
 * @param root - 该链所属的副根。
 * @param maxSourceBytes - 单文件读取上限；`undefined` 表示不限制。
 * @returns 文件，从宽泛到具体。
 */
async function loadChain(chain: readonly string[], root: string, maxSourceBytes: number | undefined): Promise<LoadedFile[]> {
  const loaded: LoadedFile[] = []
  for (const dir of chain) {
    // 同一目录内去首尾空白后完全相同的内容只留最早一个候选（宿主同口径）。
    const keptTrimmed = new Set<string>()
    for (const candidate of INSTRUCTION_CANDIDATES) {
      const path = join(dir, candidate)
      let info
      try {
        info = await stat(path)
      } catch {
        continue
      }
      if (!info.isFile()) continue
      if (maxSourceBytes !== undefined && info.size > maxSourceBytes) continue
      let content: string
      try {
        content = await readFile(path, 'utf8')
      } catch {
        continue
      }
      const trimmed = digestOf(content.trim())
      if (keptTrimmed.has(trimmed)) continue
      keptTrimmed.add(trimmed)
      loaded.push({ path, scope: root, content, digest: digestOf(content), trimmed })
    }
  }
  return loaded
}

/**
 * 创建指令补充器。
 * @param options - 目录解析、工作目录、诊断与预算来源。
 * @returns 触碰记录与结算面。
 */
export function createInstructionSupplement(options: InstructionSupplementOptions): InstructionSupplement {
  const states = new WeakMap<object, SessionState>()

  const stateFor = (session: object): SessionState => {
    let state = states.get(session)
    if (state === undefined) {
      state = { pending: [], dirs: new Map(), seen: new Map(), markers: new Map() }
      states.set(session, state)
    }
    return state
  }

  /**
   * 该会话可补充的副根：目录集合里与工作目录**没有**包含关系的那几条，保持配置顺序。
   * 与工作目录有包含关系的一端由宿主的项目链负责，重复处理会让同一文件出现两次。
   */
  const supplementRoots = (session: InstructionSessionLike, cwd: string): string[] => {
    const roots: string[] = []
    for (const dir of options.directoriesFor(session)) {
      if (dir === '') continue
      if (insideDirectory(dir, cwd) || insideDirectory(cwd, dir)) continue
      roots.push(dir)
    }
    return roots
  }

  const touch = (agent: InstructionAgentLike, rawPath: string): void => {
    try {
      const session = agent.session
      if (session === undefined || session === null) return
      const cwd = options.cwdOf(session) ?? recordedCwd(session)
      if (cwd === undefined) return
      const path = isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath)
      const root = supplementRoots(session, cwd).find(candidate => insideDirectory(path, candidate))
      if (root === undefined) return
      const state = stateFor(session)
      const dir = dirname(path)
      const exists = state.pending.some(item => pathKey(item.dir) === pathKey(dir) && pathKey(item.root) === pathKey(root))
      if (!exists) state.pending.push({ root, dir })
    } catch (error) {
      options.note('instructions touch', error)
    }
  }

  const compose = async (agent: InstructionAgentLike, signal?: AbortSignal): Promise<ComposedSupplement | undefined> => {
    signal?.throwIfAborted()
    const session = agent.session
    if (session === undefined || session === null) return undefined
    const state = stateFor(session)
    if (state.pending.length === 0) return undefined
    const cwd = options.cwdOf(session) ?? recordedCwd(session)
    // 工作目录不可用时不结算：pending 留着，等下一次能判定范围时再处理。
    if (cwd === undefined) return undefined

    let budget: InstructionBudget = {}
    try {
      budget = options.budget?.() ?? {}
    } catch (error) {
      options.note('instructions budget', error)
    }
    const maxBytes = typeof budget.maxBytes === 'number' && Number.isFinite(budget.maxBytes) ? budget.maxBytes : undefined
    const maxSourceBytes = typeof budget.maxSourceBytes === 'number' && Number.isFinite(budget.maxSourceBytes) && budget.maxSourceBytes > 0
      ? budget.maxSourceBytes
      : undefined
    // 宿主用非正数表示「不加载指令」：尊重它，并清掉待处理项，避免每步重扫。
    if (maxBytes !== undefined && maxBytes <= 0) {
      return { commit: () => { state.pending = [] } }
    }

    const rootsInOrder = supplementRoots(session, cwd)
    const knownRoots = new Set(rootsInOrder.map(pathKey))
    const nextDirs = new Map<string, Set<string>>()
    for (const [key, dirs] of state.dirs) {
      // 配置里已经不含的根（解绑、删目录）连同其记账一起丢掉，不发移除通知。
      if (knownRoots.has(key)) nextDirs.set(key, new Set(dirs))
    }
    const touchedByRoot = new Map<string, { root: string; dirs: Set<string> }>()
    for (const pending of state.pending) {
      const key = pathKey(pending.root)
      if (!knownRoots.has(key)) continue
      const entry = touchedByRoot.get(key) ?? { root: pending.root, dirs: new Set<string>() }
      entry.dirs.add(pending.dir)
      touchedByRoot.set(key, entry)
    }
    for (const [key, { root, dirs }] of touchedByRoot) {
      const known = nextDirs.get(key) ?? new Set<string>()
      for (const dir of dirs) {
        // 首次触碰该根：从它自己的项目根找到触碰目录；之后每次触碰只追加新链上的目录。
        const projectRoot = await projectRootWithin(dir, root)
        for (const entry of ancestorChain(projectRoot, dir)) known.add(entry)
      }
      known.add(resolve(root))
      nextDirs.set(key, known)
    }

    const changes: SupplementChange[] = []
    const sections: string[] = []
    const markers: string[] = []
    const nextSeen = new Map<string, SeenFile>()
    const nextMarkers = new Map(state.markers)
    for (const key of [...nextMarkers.keys()]) {
      // 配置里已经不含的副根，它的标记记账一并丢掉。
      if (!knownRoots.has(key)) nextMarkers.delete(key)
    }

    for (const root of rootsInOrder) {
      const key = pathKey(root)
      const known = nextDirs.get(key)
      if (known === undefined || known.size === 0) continue
      const chain = sortByDepth(known)
      const files = await loadChain(chain, root, maxSourceBytes)
      signal?.throwIfAborted()
      const previous = new Map<string, SeenFile>()
      for (const [path, seen] of state.seen) {
        if (pathKey(seen.scope) === key) previous.set(path, seen)
      }
      // 预算只约束本次要下发的文件（新出现的、内容变了的）：已下发的不重发，也不会因为
      // 预算被「撤回」；被省略的保持未下发，下次触碰放得下时再补。
      const deliver = files.filter(file => previous.get(file.path)?.digest !== file.digest)
      const { kept, omitted, truncated } = applyBudget(deliver, root, maxBytes)
      const delivered = new Set(kept.map(file => file.path))
      for (const file of kept) {
        const action = previous.has(file.path) ? 'replace' : 'set'
        changes.push({ action, scope: root, path: file.path, digest: file.digest })
        sections.push(action === 'set' ? sectionText(file, root) : `Updated instructions from: ${file.path}\n\n${file.content}`)
        nextSeen.set(file.path, { digest: file.digest, scope: root })
      }
      // 文件还在、只是这次被预算省略：沿用旧记账——不算「已移除」，补发时仍按「已更新」下发。
      for (const file of files) {
        if (delivered.has(file.path)) continue
        const prior = previous.get(file.path)
        if (prior !== undefined) nextSeen.set(file.path, prior)
      }
      for (const [path, prior] of previous) {
        if (files.some(file => file.path === path)) continue
        changes.push({ action: 'remove', scope: prior.scope, path, digest: prior.digest })
        sections.push(
          `Workspace instructions removed: ${path}\n\nThe previously loaded instructions from this file no longer apply.`,
        )
      }
      if (maxBytes !== undefined) {
        let marker = budgetMarker(maxBytes, omitted, truncated)
        // 连标题都放不下、只剩标记时也守预算：标记本身截到放得下。
        if (kept.length === 0 && marker !== '') marker = truncateUtf8(marker, Math.max(0, maxBytes - byteLength(frameText(''))))
        // 标记只随裁剪结果变化下发一次：内容未变的后续触碰不再重复，否则每步多一条空消息。
        if (marker !== '' && state.markers.get(key) !== marker) markers.push(marker)
        if (marker === '') nextMarkers.delete(key)
        else nextMarkers.set(key, marker)
      }
    }

    const commit = (): void => {
      state.pending = []
      state.dirs = nextDirs
      state.seen = nextSeen
      state.markers = nextMarkers
    }

    if (sections.length === 0 && markers.length === 0) return { commit }

    return {
      message: {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: frameText([...markers, ...sections].join('\n\n')) }],
        source: { kind: INSTRUCTION_SOURCE_KIND, form: 'instructions', changes },
      },
      commit,
    }
  }

  return { touch, compose }
}

/** 只认字符串 `file_path` 参数。 */
export function filePathOf(exec: { readonly arguments?: unknown }): string | undefined {
  const args = exec.arguments
  if (typeof args !== 'object' || args === null) return undefined
  const value = (args as Record<string, unknown>)['file_path']
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/** 工具名是否属于触碰类。 */
export function isFileTouchTool(name: unknown): boolean {
  return typeof name === 'string' && FILE_TOUCH_TOOLS.has(name)
}

/**
 * 从 loader 读宿主 `agent-instructions` 行的预算配置。
 *
 * 预算属于部署配置（宿主行的 `maxBytes`/`maxSourceBytes`），本插件不复制一份常量：
 * 读得到就复用，读不到（没有 loader、该行被禁用、宿主未挂载）就返回空对象，
 * 调用方据此完全不裁剪。
 * @param ctx - Host 上下文（这里只取 `loader`）。
 * @returns 预算；字段缺失表示对应项不限制。
 */
export function readHostInstructionBudget(ctx: { get(name: string): unknown }): InstructionBudget {
  try {
    const loader = ctx.get('loader') as
      | { entries?(): Iterable<{ options?: { name?: unknown }; fiber?: { effectiveConfig?: unknown } }> }
      | undefined
    if (loader?.entries === undefined) return {}
    for (const entry of loader.entries()) {
      if (entry.options?.name !== '@deepseek-ai/dsh-agent-instructions') continue
      const config = entry.fiber?.effectiveConfig
      if (typeof config !== 'object' || config === null) continue
      const record = config as Record<string, unknown>
      const maxBytes = typeof record['maxBytes'] === 'number' ? record['maxBytes'] : undefined
      const maxSourceBytes = typeof record['maxSourceBytes'] === 'number' ? record['maxSourceBytes'] : undefined
      return {
        ...maxBytes === undefined ? {} : { maxBytes },
        ...maxSourceBytes === undefined ? {} : { maxSourceBytes },
      }
    }
  } catch {
    // loader 缺失或结构不符都按「读不到」处理：不裁剪，而不是把补充功能整个关掉。
  }
  return {}
}
