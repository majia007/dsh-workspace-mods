import { fail } from '../tool-errors.ts'
import { callerOf, assertObservedSession, authorizeTarget } from './session-scope.ts'
import type { TargetScope } from './session-scope.ts'
import {
  DEFAULT_RECALL_TOKENS,
  HANDOFF_MESSAGE_LIMIT,
  MAX_RECALL_TOKENS,
  RECALL_BANNER,
  RELEVANT_PAGE_LIMIT,
  STRATEGIES,
  TRUNCATED_MARKER,
} from './constants.ts'
import type {
  FilterDoc,
  RecallHost,
  RecallItem,
  RecallResult,
  SearchPage,
  SessionQueryService,
  SurfacePage,
  ToolExecution,
} from './types.ts'

function readRequiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw fail(`${field} 必须是非空字符串`, 'SESSION_TOOL_INVALID_ARGS')
  }
  return value.trim()
}

function readMaxTokens(value: unknown, fallback: number, maximum: number, field: string): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
    throw fail(`${field} 必须是 1..${maximum} 的整数，收到 ${String(value)}`, 'SESSION_TOOL_INVALID_ARGS')
  }
  return value
}

function readStrategy(value: unknown): string {
  if (value === undefined || value === null) return 'relevant'
  if (!STRATEGIES.includes(value as string)) {
    throw fail(`strategy 只能是 ${STRATEGIES.join(' / ')}，收到 ${String(value)}`, 'SESSION_TOOL_INVALID_ARGS')
  }
  return value as string
}

function readCursor(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length === 0) {
    throw fail('cursor 必须是非空字符串；省略表示从第一页开始', 'SESSION_TOOL_INVALID_ARGS')
  }
  return value
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is Record<string, unknown> => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
}

function eventText(event: Record<string, unknown> | undefined): string {
  if (event?.type === 'user/message') return contentToText((event.data as Record<string, unknown> | undefined)?.content)
  if (event?.type === 'assistant/message') return contentToText(((event.data as Record<string, unknown> | undefined)?.message as Record<string, unknown> | undefined)?.content)
  return ''
}

function eventLine(event: RecallItem, sessionId: string): string {
  return `[seq ${event.seq}] ${event.type} · session ${sessionId}`
}

/**
 * 预算裁剪只切尾部:首行声明必须完整保住,session/strategy 头部尽量保留。
 * 极端情况下(max_tokens 小到装不下声明)宁可超出一点预算,也不破坏声明。
 */
export function applyRecallBudget(header: string, body: string, maxTokens: number): { text: string; truncated: boolean } {
  const limit = Math.max(1, maxTokens) * 4
  const full = body.length > 0 ? `${header}\n\n${body}` : header
  if (full.length <= limit) return { text: full, truncated: false }
  // 首行声明是这层的安全契约:预算再小也不能把它切掉,宁可超出一点预算。
  const firstLineEnd = header.indexOf('\n')
  const banner = firstLineEnd === -1 ? header : header.slice(0, firstLineEnd)
  const floor = Math.max(banner.length, Math.min(header.length, limit))
  const cut = Math.max(floor, limit - TRUNCATED_MARKER.length)
  return { text: full.slice(0, cut) + TRUNCATED_MARKER, truncated: true }
}

/**
 * 头部是逐行文本:session/query 来自调用方,内嵌换行会伪造出额外字段,
 * 插值前统一压成单行。送给宿主的 query 保持原样,这里只影响展示。
 */
function headerLine(value: string): string {
  return value.replace(/\s+/gu, ' ').trim()
}

function recallHeader(strategy: string, sessionId: string, query: string, scope: TargetScope, extraLines: string[] = []): string {
  return [
    RECALL_BANNER,
    `strategy: ${strategy}`,
    `session: ${headerLine(sessionId)}`,
    `query: ${headerLine(query)}`,
    `source: ${scope.source}`,
    `workspace: ${headerLine(scope.cwd ?? '(unknown)')}`,
    ...extraLines,
  ].join('\n')
}

function searchExec(signal: AbortSignal | undefined): { signal: AbortSignal } | undefined {
  return signal === undefined ? undefined : { signal }
}

/** 宿主的 cursor 错误:换页失败必须原样交给调用方,退回字面扫描也续不了页。 */
function isCursorError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return code === 'SESSION_QUERY_INVALID_CURSOR' || code === 'SESSION_QUERY_STALE_CURSOR'
}

/** filter 回退的公共映射:命中 doc 转成与 searchEvents 同形的片段。 */
function filterToItems(docs: FilterDoc[]): RecallItem[] {
  return docs.slice(-RELEVANT_PAGE_LIMIT).map((doc) => ({
    seq: doc.seq,
    type: doc.type,
    time: doc.time,
    snippet: String(doc.text ?? '').slice(0, 240),
  }))
}

async function recallRelevant(ctx: RecallHost, targetId: string, query: string, maxTokens: number, cursor: string | undefined, signal: AbortSignal | undefined, scope: TargetScope): Promise<RecallResult> {
  const sessionQuery = ctx.get('sessionQuery') as SessionQueryService | undefined
  if (typeof sessionQuery?.searchEvents !== 'function' && typeof sessionQuery?.filterEvents !== 'function') {
    throw fail('sessionQuery 检索接口不可用，无法做跨会话检索', 'SESSION_TOOL_SESSION_QUERY_UNAVAILABLE')
  }
  let items: RecallItem[] = []
  let nextCursor: string | undefined
  let mode = 'search'
  if (typeof sessionQuery?.searchEvents === 'function') {
    let page: SearchPage | undefined
    try {
      page = await sessionQuery.searchEvents({
        sessionId: targetId,
        query,
        limit: RELEVANT_PAGE_LIMIT,
        ...(cursor === undefined ? {} : { cursor }),
      }, searchExec(signal))
    } catch (error) {
      // 部署可能把检索索引配成 openAt "never"(本机就是):search 直接报错。
      // 这时退回不依赖索引的字面扫描,宁可慢,也别让工具整个不可用;但取消
      // 与 cursor 失效不能吞——前者调用方已放弃,后者换一条路径也续不了页。
      if (signal?.aborted || isCursorError(error)) throw error
      if (typeof sessionQuery.filterEvents !== 'function') throw error
      if (cursor !== undefined) {
        throw fail('检索索引不可用，已退回 filter 字面扫描；该路径不支持 cursor 翻页，请去掉 cursor 重试', 'SESSION_TOOL_CURSOR_UNSUPPORTED')
      }
      const docs = await sessionQuery.filterEvents(targetId, [{ kind: 'text', text: query }])
      items = filterToItems(Array.isArray(docs) ? docs : [])
      mode = 'filter'
    }
    if (page !== undefined) {
      // 主授权已经由 sessions 完成;服务带回 header 时再复核一次,防止后端串会话。
      // 复核放在回退分支之外:授权失败不能被 filter 回退吞掉。
      if (page.session !== undefined) assertObservedSession(page.session, targetId)
      items = Array.isArray(page.items) ? page.items : []
      nextCursor = page.nextCursor === undefined ? undefined : String(page.nextCursor)
    }
  } else if (typeof sessionQuery?.filterEvents === 'function') {
    if (cursor !== undefined) {
      throw fail('没有 searchEvents 检索接口，只能走 filter 字面扫描；该路径不支持 cursor 翻页，请去掉 cursor 重试', 'SESSION_TOOL_CURSOR_UNSUPPORTED')
    }
    const docs = await sessionQuery.filterEvents(targetId, [{ kind: 'text', text: query }])
    items = filterToItems(Array.isArray(docs) ? docs : [])
    mode = 'filter'
  }
  const body = items.length === 0
    ? '(no matching events)'
    : items.map((item) => {
      const snippet = typeof item?.snippet === 'string' ? item.snippet.trim() : ''
      return `${eventLine(item, targetId)}\n${snippet || '(no text)'}`
    }).join('\n\n')
  const header = recallHeader('relevant', targetId, query, scope, [
    `matches: ${items.length}`,
    `mode: ${mode}`,
    ...(nextCursor === undefined ? [] : [`next_cursor: ${nextCursor}`]),
  ])
  const fitted = applyRecallBudget(header, body, maxTokens)
  return {
    text: fitted.text,
    session_id: targetId,
    strategy: 'relevant',
    truncated: fitted.truncated,
    ...(nextCursor === undefined ? {} : { next_cursor: nextCursor }),
  }
}

async function recallHandoff(ctx: RecallHost, targetId: string, query: string, maxTokens: number, scope: TargetScope): Promise<RecallResult> {
  const sessionQuery = ctx.get('sessionQuery') as SessionQueryService | undefined
  if (typeof sessionQuery?.readSurface !== 'function') {
    throw fail('sessionQuery.readSurface 不可用，无法生成交接摘要', 'SESSION_TOOL_SESSION_QUERY_UNAVAILABLE')
  }
  const surface: SurfacePage = await sessionQuery.readSurface(targetId)
  if (surface?.session !== undefined) assertObservedSession(surface.session, targetId)
  const all = Array.isArray(surface?.events) ? surface.events : []
  const messages = all.filter((event) => event?.type === 'user/message' || event?.type === 'assistant/message')
  const tail = messages.slice(-HANDOFF_MESSAGE_LIMIT)
  const body = tail.length === 0
    ? '(no user/assistant messages in this session)'
    : tail.map((event) => {
      const text = eventText(event).trim()
      return `${eventLine(event, targetId)}\n${text || '(no text)'}`
    }).join('\n\n')
  const header = recallHeader('handoff', targetId, query, scope, [
    `messages: ${tail.length} of ${messages.length}`,
    `captured_through_seq: ${surface?.capturedThroughSeq ?? 'unknown'}`,
    'note: handoff returns the recent tail; query is not used as a filter',
  ])
  const fitted = applyRecallBudget(header, body, maxTokens)
  return {
    text: fitted.text,
    session_id: targetId,
    strategy: 'handoff',
    truncated: fitted.truncated,
  }
}

export async function executeRecall(ctx: RecallHost, args: Record<string, unknown> | undefined, exec: ToolExecution | undefined): Promise<RecallResult> {
  const caller = callerOf(exec)
  const requested = readRequiredString(args?.session_id, 'session_id')
  const targetId = requested === 'current' ? caller.id : requested
  const query = readRequiredString(args?.query, 'query')
  const strategy = readStrategy(args?.strategy)
  const maxTokens = readMaxTokens(args?.max_tokens, DEFAULT_RECALL_TOKENS, MAX_RECALL_TOKENS, 'max_tokens')
  const cursor = readCursor(args?.cursor)
  if (strategy === 'handoff' && cursor !== undefined) {
    throw fail('cursor 只用于 relevant 策略；handoff 没有分页', 'SESSION_TOOL_INVALID_ARGS')
  }

  const scope = await authorizeTarget(ctx, caller, targetId, exec?.signal)

  if (strategy === 'relevant') {
    return recallRelevant(ctx, targetId, query, maxTokens, cursor, exec?.signal, scope)
  }
  return recallHandoff(ctx, targetId, query, maxTokens, scope)
}
