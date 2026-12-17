/**
 * 当前模型可见上下文里的已下发记录与整份 `read` 窗口。
 *
 * 与宿主 `agent-instructions` 同一判据：`seen` 记的是「历史上发过」，压缩（surface replace）
 * 之后那些消息已经不在 `surface.nodes` 里、模型看不到它们，所以必须按可见性重新判定。
 * 读不到 `surface`/`eventAt`（精简组合、单测假会话）时返回 `undefined`，调用方退回纯记账。
 * @module host/instructions/visible-context
 */
import { pathKey } from './files.ts'
import { readCallInfo, wholeFileRead, type ReadRecord } from './read-record.ts'
import { INSTRUCTION_SOURCE_KIND, type InstructionSessionLike, type SeenFile } from './types.ts'

/** 当前上下文里仍可见的已下发状态。 */
export interface VisibleContext {
  /** 路径键 → 已下发文件；`digest` 与比较口径一致。 */
  readonly files: Map<string, SeenFile & { readonly path: string }>
  /** 本插件消息的正文拼接：用于判断预算标记是否还在上下文里（标记不在 `changes` 里）。 */
  readonly text: string
  /** 当前可见的整份 `read`：路径键 → 读到的可见窗口。 */
  readonly reads: Map<string, ReadRecord>
}

/**
 * 读当前上下文里仍可见的已下发文件与正文。
 *
 * @param session - 会话面。
 * @returns 可见的记账；无从判定时为 `undefined`。
 */
export function visibleContext(session: InstructionSessionLike): VisibleContext | undefined {
  const nodes = session.surface?.nodes
  const read = session.eventAt
  if (nodes === undefined || read === undefined) return undefined
  try {
    const files = new Map<string, SeenFile & { readonly path: string }>()
    const reads = new Map<string, ReadRecord>()
    const texts: string[] = []
    for (const seq of nodes) {
      const event = read.call(session, seq)
      // `read` 的结构化窗口落在 `tool/result` 的 `meta`：整份读过同一份内容就不必再注入。
      if (event?.type === 'tool/result') {
        const data = event.data as {
          readonly message?: { readonly isError?: unknown } | null
          readonly meta?: unknown
        } | undefined
        if (data?.message?.isError !== true) {
          const call = readCallInfo(session, event)
          if (call.read) {
            const loaded = wholeFileRead(data?.meta, call)
            if (loaded !== undefined) reads.set(pathKey(loaded.path), loaded.record)
          }
        }
        continue
      }
      if (event?.type !== 'user/message') continue
      const data = event.data as { readonly content?: unknown; readonly source?: unknown } | undefined
      const source = data?.source as { readonly kind?: unknown; readonly changes?: unknown } | undefined
      if (source?.kind !== INSTRUCTION_SOURCE_KIND) continue
      if (Array.isArray(data?.content)) {
        for (const block of data.content) {
          const text = (block as { readonly text?: unknown } | null)?.text
          if (typeof text === 'string') texts.push(text)
        }
      }
      if (!Array.isArray(source.changes)) continue
      for (const raw of source.changes) {
        if (typeof raw !== 'object' || raw === null) continue
        const change = raw as {
          readonly action?: unknown
          readonly scope?: unknown
          readonly path?: unknown
          readonly digest?: unknown
        }
        if (typeof change.scope !== 'string' || typeof change.path !== 'string' || typeof change.digest !== 'string') continue
        const key = pathKey(change.path)
        if (change.action === 'remove') files.delete(key)
        else if (change.action === 'set' || change.action === 'replace') {
          files.set(key, { path: change.path, scope: change.scope, digest: change.digest })
        }
      }
    }
    return { files, text: texts.join('\n'), reads }
  } catch {
    // 会话面形态不符（如窗口外的 seq）按「无从判定」处理：退回记账，不每步重发。
    return undefined
  }
}
