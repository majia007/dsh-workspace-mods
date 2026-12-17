/**
 * 指令文件的发现、渲染与预算裁剪。
 *
 * 只做纯文件系统与文本处理：候选文件名顺序、项目根、祖先链、UTF-8 截断、注入消息外壳、
 * 按字节预算的整份省略/截断。状态机在 `supplement.ts`。
 * @module host/instructions/files
 */
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { insideDirectory } from '../profiles.ts'
import type { InstructionSessionLike, LoadedFile } from './types.ts'

/** 每层目录的候选文件名，顺序与宿主默认一致（基础文件在前，本地 overlay 在后）。 */
const INSTRUCTION_CANDIDATES = ['AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md'] as const

/** 路径比较键：绝对化后 win32 忽略大小写。 */
export function pathKey(value: string): string {
  const normalized = resolve(value)
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** 比较用的规范化正文：统一换行并去掉首尾空白（`read` 按行给正文，磁盘内容是原样字节）。 */
function normalizeContent(text: string): string {
  return text.replace(/\r\n/g, '\n').trim()
}

function fingerprintOf(content: string): string {
  return createHash('sha1').update(normalizeContent(content), 'utf8').digest('hex')
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

export function recordedCwd(session: InstructionSessionLike): string | undefined {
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
 * 在附加目录内找该目录所属的项目根：从触碰目录向上找第一个含 `.git` 的目录。
 *
 * 不越出附加目录：附加目录可能是某个仓库的子目录，越过它就会把用户没授权的祖先目录
 * 拉进指令链（`AGENTS.md` 是模型可见输入，范围只由用户显式绑定的目录决定）。
 * @param dir - 触碰文件所在目录（必须位于 `root` 内）。
 * @param root - 用户授权的附加目录。
 * @returns 该项目根；附加目录内没有 `.git` 时用附加目录本身。
 */
export async function projectRootWithin(dir: string, root: string): Promise<string> {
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
export function ancestorChain(root: string, dir: string): string[] {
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
export function sortByDepth(dirs: Iterable<string>): string[] {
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
export function truncateUtf8(text: string, maxBytes: number): string {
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
export function frameText(body: string): string {
  return [FRAME_OPEN, escapeFrameBody(body), FRAME_CLOSE].join('\n')
}

/**
 * 渲染一个文件的正文段（首次发现的完整段）。
 * @param file - 已读文件。
 * @param root - 该文件所属的附加目录（说明段用）。
 * @returns 段文本。
 */
export function sectionText(file: LoadedFile, root: string): string {
  return [
    `Additional instructions from: ${file.path}`,
    '',
    `These instructions apply to work under \`${root}\`. Use them as guidance when relevant; `
      + 'more specific instructions take precedence. They do not override system, developer, or direct user instructions.',
    '',
    file.content,
  ].join('\n')
}

/** 一个附加目录本次下发的正文：预算标记（若有）与各文件段，段间空一行。 */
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
 * 按字节预算裁剪一个附加目录**本次要下发**的文件，取舍与宿主同一套：
 *
 * 1. 全部放得下就全发；
 * 2. 否则从最宽泛的开始逐份整份省略，直到余下的放得下——宁可不发宽泛的，也不留半份；
 * 3. 只剩最具体的一份仍放不下，才截断它：二分出放得进预算的最大字节数；
 * 4. 连它的标题都放不下时什么都发不出，只留预算标记。
 *
 * 预算按渲染后的整条消息计（外壳、标记、段头都算），所以结果一定不超过 `maxBytes`。
 * 被省略的文件不进记账（见 `compose`），之后的触碰放得下时会补发。
 * @param files - 本次要下发的文件，从宽泛到具体。
 * @param root - 文件所属的附加目录（段头说明用）。
 * @param maxBytes - 预算；`undefined` 表示不裁剪。
 * @returns 实际保留的文件与预算诊断。
 */
export function applyBudget(files: readonly LoadedFile[], root: string, maxBytes: number | undefined): BudgetResult {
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
export function budgetMarker(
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
 * @param root - 该链所属的附加目录。
 * @param maxSourceBytes - 单文件读取上限；`undefined` 表示不限制。
 * @returns 文件，从宽泛到具体。
 */
export async function loadChain(chain: readonly string[], root: string, maxSourceBytes: number | undefined): Promise<LoadedFile[]> {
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
      const fingerprint = fingerprintOf(content)
      if (keptTrimmed.has(fingerprint)) continue
      keptTrimmed.add(fingerprint)
      loaded.push({ path, scope: root, content, fingerprint })
    }
  }
  return loaded
}
