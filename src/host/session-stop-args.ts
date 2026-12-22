/**
 * `session_stop` 的超时常量、宿主最小面与参数校验。
 * @module host/session-stop-args
 */
import { fail } from './tool-errors.ts'

/** 等待停止完成的默认上限（毫秒）。 */
export const SESSION_STOP_TIMEOUT_DEFAULT_MS = 30_000
/** `timeout_ms` 下限（毫秒）。 */
export const SESSION_STOP_TIMEOUT_MIN_MS = 1_000
/** `timeout_ms` 上限（毫秒）。 */
export const SESSION_STOP_TIMEOUT_MAX_MS = 600_000

/** 允许的参数名；其余一律按未知字段拒绝。 */
const ALLOWED_ARGS = new Set(['session_id', 'timeout_ms'])

/** `subagents` 服务里本工具用到的中断入口。 */
export interface SubagentsInterruptLike {
  interrupt?(targetSessionId: string, authority: { kind: 'user' }): unknown
}

/** `jobs` 服务里本工具用到的列出与取消入口。 */
export interface JobsStopLike {
  list?(caller?: string): readonly unknown[] | undefined
  kill?(id: string, caller?: string, reason?: string): unknown
}

/** 解析后的参数。 */
export interface ParsedArgs {
  targetId: string
  timeoutMs: number
}

/** 手写参数校验：拒绝未知字段、非法类型与越界 timeout_ms（目标是否已停也恒校验）。 */
export function parseStopArgs(args: Record<string, unknown> | undefined): ParsedArgs {
  if (args !== undefined && args !== null) {
    if (typeof args !== 'object' || Array.isArray(args)) {
      throw fail('参数必须是一个对象', 'SESSION_STOP_INVALID_ARGS')
    }
    for (const key of Object.keys(args)) {
      if (!ALLOWED_ARGS.has(key)) {
        throw fail(
          `未知参数 ${key}；session_stop 只接受 session_id、timeout_ms`,
          'SESSION_STOP_INVALID_ARGS',
        )
      }
    }
  }
  const rawId = args?.['session_id']
  if (typeof rawId !== 'string' || rawId.trim().length === 0) {
    throw fail('session_id 必须是非空字符串', 'SESSION_STOP_INVALID_ARGS')
  }
  const rawTimeout = args?.['timeout_ms']
  let timeoutMs = SESSION_STOP_TIMEOUT_DEFAULT_MS
  if (rawTimeout !== undefined && rawTimeout !== null) {
    if (typeof rawTimeout !== 'number'
      || !Number.isSafeInteger(rawTimeout)
      || rawTimeout < SESSION_STOP_TIMEOUT_MIN_MS
      || rawTimeout > SESSION_STOP_TIMEOUT_MAX_MS) {
      throw fail(
        `timeout_ms 必须是 ${SESSION_STOP_TIMEOUT_MIN_MS} 到 ${SESSION_STOP_TIMEOUT_MAX_MS} 的整数`,
        'SESSION_STOP_INVALID_ARGS',
      )
    }
    timeoutMs = rawTimeout
  }
  return { targetId: rawId.trim(), timeoutMs }
}
