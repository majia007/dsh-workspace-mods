/**
 * 会话工具共用的小型宿主访问助手：可选服务取值、错误文本/错误码提取与 Agent 读取。
 * 各工具按需取用；读取失败按缺省降级，不把可选服务故障变成工具抛错。
 * @module host/session-host
 */
import type { SessionAgentLike, SessionAgentsLike } from './session-info-types.ts'

/** 非数组对象判定。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 错误对象上的 message（保留宿主原文；空消息退回 String）。 */
export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message === '' ? String(error) : error.message
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message !== '') return message
  }
  return String(error)
}

/** 错误对象上的字符串 code（没有则 undefined）。 */
export function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && code !== '' ? code : undefined
}

/** 可选服务取值：get 缺失或抛错一律按 undefined 降级。 */
export function serviceOf<T>(host: { get(service: string): unknown }, name: string): T | undefined {
  try {
    const value = host.get(name)
    return value === null ? undefined : value as T | undefined
  } catch {
    return undefined
  }
}

/** 从 agents 注册表取 live Agent；缺失或抛错返回 undefined。 */
export function liveAgentOf(agents: SessionAgentsLike | undefined, sessionId: string): SessionAgentLike | undefined {
  if (typeof agents?.get !== 'function') return undefined
  try {
    return agents.get(sessionId) ?? undefined
  } catch {
    return undefined
  }
}

/** Agent 排队输入总数（next-turn + next-step）。 */
export function queuedCount(agent: SessionAgentLike): number {
  const inbox = agent.inbox
  if (inbox === null || inbox === undefined || typeof inbox !== 'object') return 0
  const nextTurn = Array.isArray(inbox.nextTurn) ? inbox.nextTurn.length : 0
  const nextStep = Array.isArray(inbox.nextStep) ? inbox.nextStep.length : 0
  return nextTurn + nextStep
}
