/**
 * 会话草稿标记：宿主 composer 把每个会话未发送的输入持久化在
 * `dsh.conversation.<sessionId>`（`{ draft, view, viewRequest }`），Host 不知道草稿，
 * 侧栏只能从浏览器存储里读出来，给有草稿的会话行换掉「上次更新时间」。
 * 本模块只读这一个键，不写、不清理。
 * @module drafts
 */
// 与 ui-conversation 的 CONVERSATION_STORE_KEY 同值；宿主改前缀时侧栏静默失去标记(不报错)。
const DRAFT_STORAGE_PREFIX = 'dsh.conversation.'

/** 轮询间隔：草稿写入只落 localStorage，没有跨模块事件可订阅。 */
export const DRAFT_POLL_MS = 500

/**
 * 从持久化的 conversation store 里取草稿文本。
 * 旧版本存纯字符串，当前存 `{ text, references, ... }`；两种形态都认。
 * @param stored - JSON.parse 后的 store 值（未知形状）。
 * @returns 草稿文本；形状不认识时 undefined。
 */
export function storedDraftText(stored: unknown): string | undefined {
  if (typeof stored !== 'object' || stored === null || !('draft' in stored)) return undefined
  const draft: unknown = (stored as { draft: unknown }).draft
  if (typeof draft === 'string') return draft
  if (typeof draft !== 'object' || draft === null || !('text' in draft)) return undefined
  const text: unknown = (draft as { text: unknown }).text
  return typeof text === 'string' ? text : undefined
}

/**
 * 是否算「有草稿」：只看文本（引用 chip 的剪贴板投影已在 text 内）。
 * 附件是 runtime-only、不持久化，纯附件草稿重载后本来就不存在，无从标记。
 * @param text - {@link storedDraftText} 的结果。
 * @returns 文本去掉首尾空白后非空。
 */
export function hasDraftContent(text: string | undefined): boolean {
  return text !== undefined && text.trim() !== ''
}

/**
 * 读一个会话持久化的草稿文本。
 * @param sessionId - 会话 id（持久化键的后缀）。
 * @returns 草稿文本；没有存储、键缺失、JSON 畸形都返回 undefined。
 */
export function readDraftText(sessionId: string): string | undefined {
  try {
    const raw = localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${sessionId}`)
    if (raw === null) return undefined
    return storedDraftText(JSON.parse(raw) as unknown)
  } catch {
    // 无浏览器存储（离线测试）或坏 JSON：标记是增值信息，不能因此让侧栏报错。
    return undefined
  }
}

/**
 * 收集当前带草稿的会话 id。
 * @param sessionIds - 要检查的会话 id。
 * @returns 草稿文本非空的会话 id 集合（保留调用方的 id 类型）。
 */
export function collectDraftSessionIds<Id extends string>(sessionIds: readonly Id[]): ReadonlySet<Id> {
  const ids = new Set<Id>()
  for (const sessionId of sessionIds) {
    if (hasDraftContent(readDraftText(sessionId))) ids.add(sessionId)
  }
  return ids
}

/**
 * 两个 id 集合是否同成员（轮询对账不成立时保持原引用，避免无谓重渲染）。
 * @param left - 上一轮集合。
 * @param right - 本轮集合。
 * @returns 成员完全相同。
 */
export function sameIdSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false
  for (const id of right) if (!left.has(id)) return false
  return true
}
