/**
 * 「正在移出工作组」的本机意图标记（模块级）。
 *
 * 解绑是一次 HTTP 往返：在它落定之前，宿主那枚工作区选择器如果被用，换工作区的包装会
 * 按「当前会话仍归属工作组」把新会话绑回组里。写入方在解绑开始时标记、settle 时清除，
 * 包装据此把该会话当未归属处理。同一会话可由面板和 hero 发起解绑，前一次结算不能
 * 提前清掉后一次的意图。
 * @module client/profiles/unbinding
 */

import { useSyncExternalStore } from 'react'

const unbinding = new Map<string, symbol>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* 单个订阅者出错不影响其它人 */
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** 入队立即生效，返回只结束本次意图的清理函数。 */
export function markUnbinding(sessionId: string): () => void {
  const token = Symbol()
  const first = !unbinding.has(sessionId)
  unbinding.set(sessionId, token)
  if (first) notify()
  return () => {
    if (unbinding.get(sessionId) !== token) return
    unbinding.delete(sessionId)
    notify()
  }
}

/** 该会话是否正在解绑。 */
export function isUnbinding(sessionId: string): boolean {
  return unbinding.has(sessionId)
}

/** 组件重挂或同一会话出现多次时也共用队列的忙态。 */
export function useUnbinding(sessionId: string | null | undefined): boolean {
  const read = () => typeof sessionId === 'string' && isUnbinding(sessionId)
  return useSyncExternalStore(subscribe, read, read)
}
