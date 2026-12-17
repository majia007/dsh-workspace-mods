/**
 * 会话间消息（`session_send`）的限流配置：Host 校验与 Client 表单共用。
 *
 * 限流不是协议的一部分，只是一道防死循环的兜底：两个会话互相回信时，消息会持续唤醒
 * 对方，极端情况下能无限对刷。这里按「发送方 → 目标」方向做滑动窗口——同一对会话在
 * 窗口内互发超过上限就拒绝一次，提示协作已经该结束了。
 *
 * 配置与侧栏显示规则一样挂在插件状态文件里，不走 settings/loader 配置：它只影响
 * 本插件工具的行为，Host 读写同一份快照即可。
 * @module messaging
 */

/** 会话间消息的限流配置。 */
export interface MessagingConfig {
  /** 滑动窗口长度（秒）。 */
  readonly windowSeconds: number
  /** 窗口内同一对会话允许的最大发送条数。 */
  readonly maxMessages: number
  /** `session_read` 的默认读取模式：`body` 只给正文与工具调用摘要，`full` 给完整内容块。 */
  readonly readMode: SessionReadMode
  /** `session_read` 未传条数时的默认条数。 */
  readonly readLimit: number
}

/** `session_read` 的两种读取模式。 */
export type SessionReadMode = 'body' | 'full'

/** 窗口下限：1 秒。 */
export const MESSAGING_WINDOW_MIN = 1
/** 窗口上限：一小时；再长就等价于「几乎不限」，但保留一个可表达的边界。 */
export const MESSAGING_WINDOW_MAX = 3600
/** 条数下限：1 条。 */
export const MESSAGING_MAX_MIN = 1
/** 条数上限：窗口内一千条，足够宽松，只挡明显的死循环。 */
export const MESSAGING_MAX_MAX = 1000
/** `session_read` 默认条数的下限。 */
export const SESSION_READ_LIMIT_MIN = 1
/** 配置页里 `session_read` 默认条数的上限。 */
export const SESSION_READ_LIMIT_MAX = 100
/** `session_read` 单次调用允许请求的最大条数（工具参数上限，比配置上限更宽）。 */
export const SESSION_READ_TOOL_LIMIT_MAX = 200
/** `session_read` 等待的默认超时（毫秒）。 */
export const SESSION_READ_TIMEOUT_DEFAULT_MS = 30_000
/** `session_read` 等待的最小超时（毫秒）。 */
export const SESSION_READ_TIMEOUT_MIN_MS = 1_000
/** `session_read` 等待的最大超时（毫秒）。 */
export const SESSION_READ_TIMEOUT_MAX_MS = 600_000
/** `session_read` 默认读取模式。 */
export const SESSION_READ_DEFAULT_MODE: SessionReadMode = 'body'
/** `session_read` 默认条数。 */
export const SESSION_READ_DEFAULT_LIMIT = 20

/** 默认值：60 秒内同一对会话最多互发 30 条——正常协作远达不到。 */
export const DEFAULT_MESSAGING: MessagingConfig = {
  windowSeconds: 60,
  maxMessages: 30,
  readMode: SESSION_READ_DEFAULT_MODE,
  readLimit: SESSION_READ_DEFAULT_LIMIT,
}

/**
 * 把任意输入归一成合法配置：非数字/非有限值回落默认，越界夹到区间内。
 *
 * Host 与客户端各调一次（同规则双份）：客户端提交前先夹一次，Host 不信客户端再夹一次。
 * @param input - 配置对象、路由 payload 或磁盘上的旧字段。
 * @returns 归一化后的配置。
 */
export function normalizeMessaging(input: unknown): MessagingConfig {
  const record = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
  return {
    windowSeconds: clampInt(
      record['windowSeconds'],
      MESSAGING_WINDOW_MIN,
      MESSAGING_WINDOW_MAX,
      DEFAULT_MESSAGING.windowSeconds,
    ),
    maxMessages: clampInt(
      record['maxMessages'],
      MESSAGING_MAX_MIN,
      MESSAGING_MAX_MAX,
      DEFAULT_MESSAGING.maxMessages,
    ),
    readMode: record['readMode'] === 'full' ? 'full' : 'body',
    readLimit: clampInt(
      record['readLimit'],
      SESSION_READ_LIMIT_MIN,
      SESSION_READ_LIMIT_MAX,
      DEFAULT_MESSAGING.readLimit,
    ),
  }
}

/** 配置表单的草稿：输入框的原始文本（数字校验在提交时做）。 */
export interface MessagingDraft {
  readonly windowSeconds: string
  readonly maxMessages: string
  readonly readMode?: SessionReadMode
  readonly readLimit?: string
}

/**
 * 草稿是否与已保存配置不同（「保存」「还原」两个按钮据此禁用）。
 * @param draft - 当前输入框文本。
 * @param saved - 已保存的限流配置。
 * @returns 是否有未保存的改动。
 */
export function messagingDraftDiffers(draft: MessagingDraft, saved: MessagingConfig): boolean {
  return draft.windowSeconds.trim() !== String(saved.windowSeconds)
    || draft.maxMessages.trim() !== String(saved.maxMessages)
    || (draft.readMode !== undefined && draft.readMode !== saved.readMode)
    || (draft.readLimit !== undefined && draft.readLimit.trim() !== String(saved.readLimit))
}

/** 取整并按区间夹紧；非有限值用兜底值。 */
function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  const rounded = Math.trunc(parsed)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}
