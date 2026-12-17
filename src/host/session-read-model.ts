/**
 * `session_read` 的消息派生（纯函数）。
 *
 * 输入是 `sessionQuery.readSurface` 返回的当前 surface 事件（已按模型历史顺序），
 * 输出两种读取模式共用的条目列表、最后一条助手正文与截断标记。这里不碰宿主上下文，
 * 配对、渲染与截断口径都能直接单测；工具层（`session-read.ts`）只负责取数、等待与
 * 状态判定。
 *
 * 为什么两种模式口径分开：
 * - `body` 给模型看的是一份可读的对话正文：用户文本 + 助手正文 + 每个工具调用一行摘要
 *   （含成功/失败/未返回），工具结果并进调用行，不单独成条。
 * - `full` 保留逐块的完整信息（思考、原始工具参数、工具结果正文、附件/未知块），
 *   工具结果单独成条，便于排查细节。
 * @module host/session-read-model
 */
import type { SessionReadMode } from '../messaging.ts'

/** 单条消息文本上限（字符），含截断标记。 */
export const SESSION_READ_MAX_MESSAGE_CHARS = 8000
/** 整次返回所有条目文本的总上限（字符）。 */
export const SESSION_READ_MAX_TOTAL_CHARS = 50000
/** 截断标记：接在被截断的文本末尾。 */
export const SESSION_READ_TRUNCATED_MARKER = '…[truncated]'
/** 未知内容块的安全 JSON 里单个字符串值的长度上限。 */
export const SESSION_READ_SAFE_JSON_STRING_LIMIT = 160
/** 未知内容块的安全 JSON 总长上限。 */
export const SESSION_READ_SAFE_JSON_LIMIT = 600

/** 工具调用在两种模式里共用的三种状态。 */
export type SessionReadToolCallStatus = '成功' | '失败' | '未返回'

/** 返回给模型的一条消息。 */
export interface SessionReadMessage {
  role: 'user' | 'assistant' | 'tool'
  text: string
}

/** `deriveSessionMessages` 的结果。 */
export interface SessionReadDerived {
  messages: SessionReadMessage[]
  last_assistant_text: string | null
  truncated: boolean
}

/** 内部条目：比对外结果多一份助手纯文本，用于 `last_assistant_text`。 */
interface DerivedEntry {
  role: 'user' | 'assistant' | 'tool'
  text: string
  /** 仅 `assistant`：text 块拼接（不含思考、工具调用行与其它块）。 */
  assistantText?: string
}

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 取出事件的 message 对象：`user/message` 的 data 本身就是消息，其余在 data.message。 */
function messageOf(event: UnknownRecord, type: 'user/message' | 'assistant/message' | 'tool/result'): UnknownRecord | undefined {
  const data = event['data']
  if (!isRecord(data)) return undefined
  if (type === 'user/message') return data
  const message = data['message']
  return isRecord(message) ? message : undefined
}

/** 取出消息的内容块数组；坏值按空内容处理，不让一条坏记录拖垮整次读取。 */
function contentOf(message: UnknownRecord): readonly unknown[] {
  const content = message['content']
  return Array.isArray(content) ? content : []
}

/** 拼接消息里的非空 text 块，块之间换行。 */
function textBlocksOf(blocks: readonly unknown[]): string[] {
  const texts: string[] = []
  for (const block of blocks) {
    if (!isRecord(block) || block['type'] !== 'text') continue
    const text = block['text']
    if (typeof text === 'string' && text.length > 0) texts.push(text)
  }
  return texts
}

/** 工具调用块的调用 id：宿主是 `id`，兼容 `toolCallId` 写法。 */
function toolCallIdOf(block: UnknownRecord): string | undefined {
  const raw = block['id'] ?? block['toolCallId']
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined
}

/** 工具结果消息的调用 id：宿主是 `message.toolCallId`，兼容 `source.callId`。 */
function resultCallIdOf(message: UnknownRecord): string | undefined {
  const raw = message['toolCallId']
  if (typeof raw === 'string' && raw.length > 0) return raw
  const source = message['source']
  if (!isRecord(source)) return undefined
  const callId = source['callId']
  return typeof callId === 'string' && callId.length > 0 ? callId : undefined
}

/**
 * 建立 `toolCallId → 是否失败` 的配对表：工具调用块的状态按对应的 `tool/result`
 * 判定；没有结果的调用是「未返回」。每个结果覆盖同 id 的前值（宿主保证幂等）。
 */
function toolResultStatuses(events: readonly unknown[]): Map<string, boolean> {
  const statuses = new Map<string, boolean>()
  for (const event of events) {
    if (!isRecord(event) || event['type'] !== 'tool/result') continue
    const message = messageOf(event, 'tool/result')
    if (message === undefined) continue
    const callId = resultCallIdOf(message)
    if (callId === undefined) continue
    statuses.set(callId, message['isError'] === true)
  }
  return statuses
}

function toolCallStatus(callId: string | undefined, statuses: Map<string, boolean>): SessionReadToolCallStatus {
  if (callId === undefined || !statuses.has(callId)) return '未返回'
  return statuses.get(callId) === true ? '失败' : '成功'
}

/**
 * 解析工具参数里的 `description`：只有 arguments 是合法 JSON 对象且 description 是
 * 非空字符串才作为描述；其它情况返回 undefined（正文模式省略描述部分）。
 * 空白压成单空格，保证「每个工具调用一行」不被换行打断。
 */
function descriptionOf(rawArguments: unknown): string | undefined {
  if (typeof rawArguments !== 'string') return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(rawArguments)
  } catch {
    return undefined
  }
  if (!isRecord(parsed)) return undefined
  const description = parsed['description']
  if (typeof description !== 'string') return undefined
  const normalized = description.replace(/\s+/gu, ' ').trim()
  return normalized.length > 0 ? normalized : undefined
}

function toolNameOf(block: UnknownRecord): string {
  const name = block['name']
  return typeof name === 'string' && name.length > 0 ? name : '(未知工具)'
}

/** 正文模式的工具调用摘要行。 */
function toolCallSummaryLine(block: UnknownRecord, status: SessionReadToolCallStatus): string {
  const name = toolNameOf(block)
  const description = descriptionOf(block['arguments'])
  if (description === undefined) return `[工具调用] ${name} — ${status}`
  return `[工具调用] ${name}（描述：${description}）— ${status}`
}

/** 完整模式的工具调用行：带原始 arguments，状态作为同一行的后缀。 */
function toolCallFullLine(block: UnknownRecord, status: SessionReadToolCallStatus): string {
  const name = toolNameOf(block)
  const rawArguments = typeof block['arguments'] === 'string'
    ? block['arguments']
    : safeJson(block['arguments'])
  const head = rawArguments.length > 0 ? `[工具调用] ${name} ${rawArguments}` : `[工具调用] ${name}`
  return `${head} — ${status}`
}

/**
 * 安全地把任意值序列化成有界的单行 JSON：长字符串先截短、总长再截断，循环引用等
 * 序列化失败退化成固定标记。用于未知块与附件描述，避免把二进制/大字段展开进上下文。
 */
function safeJson(value: unknown): string {
  let text: string
  try {
    const serialized = JSON.stringify(value, (_key, item: unknown) => {
      if (typeof item === 'bigint') return String(item)
      if (typeof item === 'string' && item.length > SESSION_READ_SAFE_JSON_STRING_LIMIT) {
        return `${item.slice(0, SESSION_READ_SAFE_JSON_STRING_LIMIT)}…`
      }
      return item
    })
    text = serialized ?? ''
  } catch {
    text = '[unserializable]'
  }
  return text.length > SESSION_READ_SAFE_JSON_LIMIT
    ? `${text.slice(0, SESSION_READ_SAFE_JSON_LIMIT - 1)}…`
    : text
}

/** 附件块只描述元数据，不碰附件内容（宿主引用里也没有字节）。 */
function attachmentSummary(block: UnknownRecord): string {
  const attachment = block['attachment']
  if (isRecord(attachment)) {
    const picked: UnknownRecord = {}
    for (const key of ['name', 'mediaType', 'width', 'height', 'bytes']) {
      if (attachment[key] !== undefined) picked[key] = attachment[key]
    }
    if (block['offloaded'] === true) picked['offloaded'] = true
    if (Object.keys(picked).length > 0) return safeJson(picked)
  }
  const rest: UnknownRecord = { ...block }
  delete rest['type']
  return Object.keys(rest).length > 0 ? safeJson(rest) : '{}'
}

/** 未知块（含 tool-addition / tool-removal 等）：`[<type>] <安全 JSON>`。 */
function unknownBlockLine(type: string, block: UnknownRecord): string {
  const rest: UnknownRecord = { ...block }
  delete rest['type']
  return Object.keys(rest).length > 0 ? `[${type}] ${safeJson(rest)}` : `[${type}]`
}

/** 完整模式逐块渲染。 */
function renderBlockFull(block: unknown, statuses: Map<string, boolean>): string {
  if (!isRecord(block)) return `[unknown] ${safeJson(block)}`
  const rawType = block['type']
  const type = typeof rawType === 'string' && rawType.length > 0 ? rawType : 'unknown'
  switch (type) {
    case 'text':
      return typeof block['text'] === 'string' ? block['text'] : ''
    case 'reasoning': {
      const text = typeof block['text'] === 'string' ? block['text'] : ''
      return `[思考] ${text}`
    }
    case 'tool-call':
      return toolCallFullLine(block, toolCallStatus(toolCallIdOf(block), statuses))
    case 'image':
    case 'file':
      return `[${type}] ${attachmentSummary(block)}`
    default:
      return unknownBlockLine(type, block)
  }
}

function renderBlocksFull(blocks: readonly unknown[], statuses: Map<string, boolean>): string {
  return blocks.map(block => renderBlockFull(block, statuses)).join('\n')
}

/** 正文模式的助手消息：正文文本 + 每个工具调用一行；思考与工具结果不出现。 */
function renderAssistantBody(blocks: readonly unknown[], statuses: Map<string, boolean>): { text: string; assistantText: string } {
  const assistantText = textBlocksOf(blocks).join('\n')
  const toolLines: string[] = []
  for (const block of blocks) {
    if (!isRecord(block) || block['type'] !== 'tool-call') continue
    toolLines.push(toolCallSummaryLine(block, toolCallStatus(toolCallIdOf(block), statuses)))
  }
  const text = [assistantText, ...toolLines].filter(part => part.length > 0).join('\n')
  return { text, assistantText }
}

/** 按上限截断一条文本；结果总长（含标记）不超过 max。 */
function capText(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  const cut = Math.max(0, max - SESSION_READ_TRUNCATED_MARKER.length)
  return { text: `${text.slice(0, cut)}${SESSION_READ_TRUNCATED_MARKER}`, truncated: true }
}

/**
 * 切出最近 `limit` 条并应用两级截断：
 * 1. 单条超 8000 字符 → 截到 8000（含标记）；
 * 2. 总长超 50000 → 从最旧丢消息直到放得下；只剩一条仍超才对它截断。
 * 任一发生置 `truncated`；按 `limit` 切片本身不算截断。
 */
function finalizeEntries(entries: readonly DerivedEntry[], limit: number): SessionReadDerived {
  const take = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0
  const kept: DerivedEntry[] = entries.slice(Math.max(0, entries.length - take)).map(entry => ({ ...entry }))
  let truncated = false

  for (const entry of kept) {
    const capped = capText(entry.text, SESSION_READ_MAX_MESSAGE_CHARS)
    if (!capped.truncated) continue
    entry.text = capped.text
    truncated = true
    if (entry.assistantText !== undefined) {
      entry.assistantText = capText(entry.assistantText, SESSION_READ_MAX_MESSAGE_CHARS).text
    }
  }

  let total = kept.reduce((sum, entry) => sum + entry.text.length, 0)
  while (total > SESSION_READ_MAX_TOTAL_CHARS && kept.length > 1) {
    const dropped = kept.shift()
    if (dropped === undefined) break
    total -= dropped.text.length
    truncated = true
  }
  if (total > SESSION_READ_MAX_TOTAL_CHARS) {
    const oldest = kept[0]
    if (oldest !== undefined) {
      const capped = capText(oldest.text, SESSION_READ_MAX_TOTAL_CHARS)
      if (capped.truncated) {
        oldest.text = capped.text
        truncated = true
        if (oldest.assistantText !== undefined) {
          oldest.assistantText = capText(oldest.assistantText, SESSION_READ_MAX_TOTAL_CHARS).text
        }
      }
    }
  }

  let lastAssistant: DerivedEntry | undefined
  for (let index = kept.length - 1; index >= 0; index -= 1) {
    const entry = kept[index]
    if (entry !== undefined && entry.role === 'assistant') {
      lastAssistant = entry
      break
    }
  }
  const lastText = lastAssistant?.assistantText
  return {
    messages: kept.map(entry => ({ role: entry.role, text: entry.text })),
    // 「无正文」与「没有助手消息」都回 null：只有工具调用/思考的助手轮不冒充正文。
    last_assistant_text: lastText !== undefined && lastText.length > 0 ? lastText : null,
    truncated,
  }
}

/**
 * 从 surface 事件派生 `session_read` 的消息列表。
 * @param events - `readSurface` 的 events（按模型历史顺序）；只消费 user/message、
 *   assistant/message、tool/result 三类，其余事件跳过。
 * @param mode - `body` 正文模式 / `full` 完整模式。
 * @param limit - 取最近多少条；正文模式的工具结果不计条，完整模式单独计条。
 * @returns 消息列表、最后一条助手正文与截断标记。
 */
export function deriveSessionMessages(
  events: readonly unknown[],
  mode: SessionReadMode,
  limit: number,
): SessionReadDerived {
  const statuses = toolResultStatuses(events)
  const entries: DerivedEntry[] = []
  for (const event of events) {
    if (!isRecord(event)) continue
    const type = event['type']
    if (type === 'user/message') {
      const message = messageOf(event, 'user/message')
      if (message === undefined) continue
      const blocks = contentOf(message)
      if (mode === 'body') {
        // 纯附件/非文本用户消息在正文模式没有可读内容：不产出空白条占 limit。
        const text = textBlocksOf(blocks).join('\n')
        if (text.length > 0) entries.push({ role: 'user', text })
      } else {
        entries.push({ role: 'user', text: renderBlocksFull(blocks, statuses) })
      }
      continue
    }
    if (type === 'assistant/message') {
      const message = messageOf(event, 'assistant/message')
      if (message === undefined) continue
      const blocks = contentOf(message)
      if (mode === 'body') {
        const { text, assistantText } = renderAssistantBody(blocks, statuses)
        // 只有思考块等无正文/无工具调用摘要的助手消息不留空白条。
        if (text.length > 0) entries.push({ role: 'assistant', text, assistantText })
      } else {
        entries.push({
          role: 'assistant',
          text: renderBlocksFull(blocks, statuses),
          assistantText: textBlocksOf(blocks).join('\n'),
        })
      }
      continue
    }
    if (type === 'tool/result' && mode === 'full') {
      const message = messageOf(event, 'tool/result')
      if (message === undefined) continue
      const prefix = message['isError'] === true ? '[工具结果 失败]' : '[工具结果 成功]'
      const body = renderBlocksFull(contentOf(message), statuses)
      entries.push({ role: 'tool', text: body.length > 0 ? `${prefix}\n${body}` : prefix })
    }
  }
  return finalizeEntries(entries, limit)
}
