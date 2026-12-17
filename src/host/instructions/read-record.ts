/**
 * 「模型已用 `read` 整份读过同一份内容」的去重判据。
 *
 * 从 `tool/result` 的 `meta` 还原 `read` 的可见窗口，并顺着 `sourceEventSeqs` 回查
 * `tool/call` 确认调用是 `read` 与是否带显式 `limit`。行内截断与上限截断都按磁盘正文
 * 重渲染比对；与 `@jia-tools/dsh-session-context-config` 的 `dedupeReadInstructions`
 * 同口径（独立仓库各自保有实现，改一侧同步另一侧）。
 * @module host/instructions/read-record
 */
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { InstructionSessionLike } from './types.ts'

/** 一次「整份读取」的可见窗口：指纹、覆盖行数与单行截断上限。 */
export interface ReadRecord {
  /** read 让模型看到的正文指纹（逐行剥离尾部 \r 后整体 trim；长行保留 read 截断后的形态）。 */
  readonly digest: string
  /** read 覆盖到的行数（从第 1 行起）；被字节/行数上限截断时小于 totalLines。 */
  readonly coveredLines: number
  /** 读取时文件的总行数（read 结构化输出的 totalLines）。 */
  readonly totalLines: number
  /** 是否读到了最后一行；行内截断不影响完整性，字节/行数截断才算不完整。 */
  readonly complete: boolean
  /** read 的单行截断上限；这次读取没有长行被截断时缺省。 */
  readonly lineCap?: number
}

/** `read` 的结构化窗口还原出的路径与可见窗口。 */
export interface CompleteRead {
  readonly path: string
  readonly record: ReadRecord
}

/**
 * read 的单行截断标记（`tool-fs` 的 `read-render.ts` 同形）：正文超上限时输出前 N 字符
 * 加这个后缀。标记前的正文长度必须恰好等于 N，才认作 read 自己截出来的行。
 */
const TRUNCATED_LINE = /^([\s\S]*)\.\.\. \(line truncated to (\d+) chars\)$/

/** read 逐行剥离行尾 `\r`（与 `read-render.ts` 的 `stripCarriageReturn` 同形）。 */
function stripTrailingCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

/** 按 read 的单行上限折叠一行（与 `read-render.ts` 的 `truncateLine` 同形）。 */
function truncateReadLine(line: string, cap: number): string {
  return line.length > cap ? `${line.substring(0, cap)}... (line truncated to ${cap} chars)` : line
}

/** 解析行尾的 read 截断标记并返回单行上限；不是 read 自己截出来的行返回 undefined。 */
function truncatedLineCap(text: string): number | undefined {
  const match = TRUNCATED_LINE.exec(text)
  if (!match) return undefined
  const cap = Number(match[2])
  if (!Number.isSafeInteger(cap) || cap < 0) return undefined
  return match[1].length === cap ? cap : undefined
}

/** read 可见行列表的指纹：去掉整体首尾空白后取 sha1。 */
function digestReadLines(lines: readonly string[]): string {
  return createHash('sha1').update(lines.join('\n').trim()).digest('hex')
}

/** 把正文按 read 的可见口径重渲染成行列表：逐行剥尾部 \r、去末尾换行空元素、按上限截断长行。 */
function readVisibleLines(text: string, lineCap: number | undefined): string[] {
  const lines = text.split('\n').map(stripTrailingCr)
  // read 的 totalLines 不把文件末尾的换行当成额外一行：末尾换行产生的空元素去掉一个。
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lineCap === undefined ? lines : lines.map((line) => truncateReadLine(line, lineCap))
}

/** read 参数里显式给出的行数上限；缺省/非法都按未限定处理（宿主会先校验参数）。 */
function requestedReadLimit(args: unknown): number | undefined {
  if (typeof args !== 'object' || args === null) return undefined
  const limit = (args as { limit?: unknown }).limit
  return typeof limit === 'number' && Number.isFinite(limit) ? limit : undefined
}

/** `sourceEventSeqs` 回查出的调用信息：是否可作为 `read` 证据、参数是否拿得到。 */
export interface ReadCallInfo {
  /** 确认是 `read`，或没有 `tool/call` 记录可查（旧形状/假会话）时为 true；查到别的工具时为 false。 */
  readonly read: boolean
  /** 是否拿到了 read 的参数对象；上限前段只有拿到参数才能排除显式 `limit`。 */
  readonly argsKnown: boolean
  readonly args: unknown
}

/** 解析 tool/call 的 arguments；不是合法 JSON 时按「参数未知」处理，只能用于完整读取。 */
function parseReadArgs(raw: unknown): ReadCallInfo {
  if (typeof raw === 'string') {
    try {
      return { read: true, argsKnown: true, args: JSON.parse(raw) as unknown }
    } catch {
      return { read: true, argsKnown: false, args: undefined }
    }
  }
  return { read: true, argsKnown: raw !== undefined, args: raw }
}

/**
 * 从 `tool/result` 的 `sourceEventSeqs` 找到对应 `tool/call`：确认调用名是 `read` 并取参数。
 *
 * `tool/call` 不在可见面上，只能按 seq 回查日志；结果裁剪器（compaction 的
 * `tool-result-pruner`）会把过大的 `tool/result` 替换成一条新 `tool/result`，并把
 * `sourceEventSeqs` 指向被替换的原结果——这里顺着链递归追到原调用，最多 4 层。
 * 完全没有 `sourceEventSeqs` 的旧形状/假会话按「参数未知」处理（完整读取仍可去重，
 * 上限前段不剪）；有 `sourceEventSeqs` 但追不到 `tool/call` 时不把这条结果当 read
 * 证据（宁可重发，也不猜显式 limit）。查到 `tool/call` 但不是 `read` 时明确不算证据。
 */
export function readCallInfo(
  session: InstructionSessionLike,
  event: { readonly sourceEventSeqs?: unknown },
): ReadCallInfo {
  const refs = event.sourceEventSeqs
  // 旧形状/假会话没有调用记录：保留完整读取去重，但上限前段因无法排除显式 limit 而不剪。
  if (!Array.isArray(refs)) return { read: true, argsKnown: false, args: undefined }
  const visited = new Set<number>()
  const visit = (seq: number, depth: number): ReadCallInfo | undefined => {
    if (depth > 4 || visited.has(seq)) return undefined
    visited.add(seq)
    let found: { readonly type?: unknown; readonly data?: unknown; readonly sourceEventSeqs?: unknown } | undefined
    try {
      found = session.eventAt?.(seq)
    } catch {
      return undefined
    }
    if (found?.type === 'tool/call') {
      const data = found.data as { readonly name?: unknown; readonly arguments?: unknown } | null | undefined
      if (data?.name !== 'read') return { read: false, argsKnown: false, args: undefined }
      return parseReadArgs(data.arguments)
    }
    // 结果裁剪器的替换结果：继续追它引用的原 tool/result（原结果再指向 tool/call）。
    if (Array.isArray(found?.sourceEventSeqs)) {
      for (const inner of found.sourceEventSeqs) {
        if (typeof inner !== 'number') continue
        const resolved = visit(inner, depth + 1)
        if (resolved !== undefined) return resolved
      }
    }
    return undefined
  }
  for (const ref of refs) {
    if (typeof ref !== 'number') continue
    const resolved = visit(ref, 0)
    if (resolved !== undefined) return resolved
  }
  return { read: false, argsKnown: false, args: undefined }
}

/**
 * 从 `read` 的 `meta` 判断是否「整份读取」并还原可见窗口。
 *
 * 完整 = `offset` 从 1 开始、行号连续、行数等于 totalLines；被字节/行数上限截断时允许只覆盖
 * 前 `coveredLines` 行，但前提是调用参数没显式 `limit` 到部分行（limit 缺省或 >= totalLines）。
 * 行内截断（长行带标记）不视为不完整，记下上限供比对时按同一口径重渲染。字段形状来自
 * `dsh-tool-fs` 的 `presentationMeta`（`{ path, offset, lines, totalLines }`），变了只会退化
 * 成「不抑制」。
 * @param meta - `tool/result` 事件的 `meta`。
 * @param call - `sourceEventSeqs` 回查出的调用信息；拿不到参数时只认完整读取，上限前段不剪。
 * @returns 路径与可见窗口；不是一次整份读取时为 `undefined`。
 */
export function wholeFileRead(meta: unknown, call: ReadCallInfo): CompleteRead | undefined {
  if (typeof meta !== 'object' || meta === null) return undefined
  const record = meta as { path?: unknown; offset?: unknown; lines?: unknown; totalLines?: unknown }
  if (typeof record.path !== 'string' || !isAbsolute(record.path)) return undefined
  if (record.offset !== 1) return undefined
  const totalLines = record.totalLines
  if (typeof totalLines !== 'number' || !Number.isInteger(totalLines) || totalLines < 0) return undefined
  if (!Array.isArray(record.lines) || record.lines.length > totalLines) return undefined
  const lines: string[] = []
  const truncated: boolean[] = []
  let lineCap: number | undefined
  for (const [index, raw] of record.lines.entries()) {
    const line = raw as { number?: unknown; text?: unknown } | null
    if (typeof line?.text !== 'string' || line.number !== index + 1) return undefined
    const cap = truncatedLineCap(line.text)
    truncated.push(cap !== undefined)
    if (cap !== undefined) {
      if (lineCap !== undefined && lineCap !== cap) return undefined
      lineCap = cap
    }
    lines.push(line.text)
  }
  // 同一次 read 的单行上限固定：没带标记却超过上限的行说明输出形状不符，不据此去重。
  if (lineCap !== undefined) {
    const cap = lineCap
    if (lines.some((text, index) => !truncated[index] && text.length > cap)) return undefined
  }
  const complete = lines.length === totalLines
  if (!complete) {
    if (lines.length === 0 || !call.argsKnown) return undefined
    const limit = requestedReadLimit(call.args)
    if (limit !== undefined && limit < totalLines) return undefined
  }
  return {
    path: record.path,
    record: {
      digest: digestReadLines(lines),
      coveredLines: lines.length,
      totalLines,
      complete,
      ...lineCap === undefined ? {} : { lineCap },
    },
  }
}

/** 判断磁盘当前正文是否仍与记录里的整份读取一致（完整读取比整段，上限截断比已读前段 + 总行数）。 */
export function matchesReadRecord(record: ReadRecord, content: string): boolean {
  const lines = readVisibleLines(content, record.lineCap)
  if (record.complete) return digestReadLines(lines) === record.digest
  if (lines.length !== record.totalLines) return false
  return digestReadLines(lines.slice(0, record.coveredLines)) === record.digest
}
