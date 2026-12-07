/**
 * 会话间消息的滑动窗口限流（Host 侧纯逻辑）。
 *
 * 只防极端情况：两个会话互相回信时，每条消息都会唤醒对方，形成「拜拜」循环时能无限
 * 对刷。这里按「发送方 → 目标」方向记时间戳，窗口内条数超限就拒绝这一次；不持久化、
 * 不进正文协议，插件重载即清零——它是一道兜底，不是配额系统。
 * @module host/send-limiter
 */

import type { MessagingConfig } from '../messaging.ts'

/** 限流判定结果：拒绝时带上当前配置，便于工具写出可执行的提示。 */
export type SendLimitDecision =
  | { readonly ok: true }
  | { readonly ok: false; readonly windowSeconds: number; readonly maxMessages: number }

/** 限流器面；配置每次判定时现取，表单改完立即生效。 */
export interface SendLimiter {
  /**
   * 为一次发送记账。
   * @param from - 发送方会话 id。
   * @param to - 目标会话 id。
   * @returns 放行，或超限。
   */
  check(from: string, to: string): SendLimitDecision
}

/**
 * 创建限流器。
 * @param config - 读取当前限流配置（每次调用现取，支持运行期修改）。
 * @param now - 时钟，测试可注入。
 * @returns 限流器。
 */
export function createSendLimiter(config: () => MessagingConfig, now: () => number = Date.now): SendLimiter {
  const hits = new Map<string, number[]>()
  return {
    check(from, to) {
      const limit = config()
      const windowMs = limit.windowSeconds * 1000
      const at = now()
      const key = `${from}\u0000${to}`
      const recent = (hits.get(key) ?? []).filter(time => at - time < windowMs)
      if (recent.length >= limit.maxMessages) {
        // 保留窗口内的记录：等最早的一条滑出窗口，发送自然恢复。
        hits.set(key, recent)
        return { ok: false, windowSeconds: limit.windowSeconds, maxMessages: limit.maxMessages }
      }
      recent.push(at)
      hits.set(key, recent)
      return { ok: true }
    },
  }
}
