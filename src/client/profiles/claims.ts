/**
 * 工作组归属的本机认领（模块级共享）。
 *
 * Host 绑定是一次 HTTP 往返，会话行却要在下一帧就画到正确的工作组下面；往返期间由本机
 * 认领兜住行位置，绑定一落进快照就退休（快照是唯一真源）。写入方有两个：从工作组新建
 * 会话（浏览区）与分叉继承（`fork-inherit`）——读取方只有浏览区一个，所以状态放在模块
 * 上，不能让浏览区独占。
 * @module client/profiles/claims
 */
import { useSyncExternalStore } from 'react'

/** 会话 id → 工作组 id；对象身份只在变更时更换（`useSyncExternalStore` 的稳定快照）。 */
let claims: ReadonlyMap<string, string> = new Map()
const listeners = new Set<() => void>()

/**
 * 换一份认领表并通知订阅者。
 * @param next - 新表（调用方负责新建，不就地改旧表）。
 */
function setClaims(next: ReadonlyMap<string, string>): void {
  claims = next
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* 单个订阅者出错不影响其它人 */
    }
  }
}

/**
 * 认领一个会话。
 * @param sessionId - 会话 id。
 * @param profileId - 它该落在哪个工作组下面。
 */
export function claimProfileSession(sessionId: string, profileId: string): void {
  if (claims.get(sessionId) === profileId) return
  const next = new Map(claims)
  next.set(sessionId, profileId)
  setClaims(next)
}

/** 订阅认领表；模块级函数，避免每次渲染重订。 */
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 撤回一条认领（没认领过时什么都不做）。
 * @param sessionId - 会话 id。
 */
export function releaseProfileSession(sessionId: string): void {
  if (!claims.has(sessionId)) return
  const next = new Map(claims)
  next.delete(sessionId)
  setClaims(next)
}

/**
 * 绑定落进快照后退休认领：快照是唯一真源，认领只在写入往返期间兜住行位置。
 *
 * 放在这里而不是浏览区的 effect 里，是因为它是认领表自身的生命周期规则，而且这样能被
 * 单元测试直读（组件里的 effect 测不到）。
 * @param bindings - 宿主快照里的「会话 → 工作组」表。
 */
export function retireSettledProfileClaims(bindings: Readonly<Record<string, string>>): void {
  for (const sessionId of claims.keys()) {
    if (bindings[sessionId] === undefined) continue
    releaseProfileSession(sessionId)
  }
}

/** 当前认领表（非 React 调用方用）。 */
export function currentProfileClaims(): ReadonlyMap<string, string> {
  return claims
}

/**
 * 订阅认领表：绑定未到之前，浏览区按它把会话画进工作组。
 * @returns 当前认领表（顺序无关）。
 */
export function useProfileClaims(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, currentProfileClaims, currentProfileClaims)
}
