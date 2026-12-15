/**
 * 工作组归属的本机认领（模块级共享）。
 *
 * Host 绑定是一次 HTTP 往返，会话行却要在下一帧就画到正确的工作组下面；往返期间由本机
 * 认领兜住行位置，绑定一落进快照就退休。从组行创建、分叉、无参新建和换工作区都用
 * 这张表；复用的空白会话可能还带着旧组的快照，不能据此撤销新认领。
 * @module client/profiles/claims
 */
import { useSyncExternalStore } from 'react'

/** 会话 id → 工作组 id；对象身份只在变更时更换（`useSyncExternalStore` 的稳定快照）。 */
let claims: ReadonlyMap<string, string> = new Map()
const owners = new Map<string, symbol>()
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
 * @returns 本次认领的凭据；旧请求失败时不能撤掉后来那一次（即使两次同组）。
 */
export function claimProfileSession(sessionId: string, profileId: string): symbol {
  const owner = Symbol()
  owners.set(sessionId, owner)
  if (claims.get(sessionId) !== profileId) {
    const next = new Map(claims)
    next.set(sessionId, profileId)
    setClaims(next)
  }
  return owner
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
 * @param owner - 失败只撤自己的认领；用户主动解绑则无条件撤回。
 */
export function releaseProfileSession(sessionId: string, owner?: symbol): void {
  if (owner !== undefined && owners.get(sessionId) !== owner) return
  if (!claims.has(sessionId)) return
  owners.delete(sessionId)
  const next = new Map(claims)
  next.delete(sessionId)
  setClaims(next)
}

/**
 * 绑定落进快照后退休认领：快照是唯一真源，认领只在写入往返期间兜住行位置。
 *
 * @param bindings - 宿主快照里的「会话 → 工作组」表。
 */
export function retireSettledProfileClaims(bindings: Readonly<Record<string, string>>): void {
  for (const [sessionId, profileId] of claims) {
    if (bindings[sessionId] === profileId) releaseProfileSession(sessionId)
  }
}

/** 继承和换区都在宿主回调内同步认领，HTTP 异步结算。 */
export interface ProfileBindingActions {
  readonly claim: typeof claimProfileSession
  readonly release: typeof releaseProfileSession
  readonly bind: (sessionId: string, profileId: string, mainDir?: string, signal?: AbortSignal) => Promise<string | null>
  readonly note: (message: string, error?: unknown) => void
}

/** 插件自身失败不能打断宿主导航。返回的撤销动作只用于宿主取消本次准备。 */
export function claimAndBind(
  deps: ProfileBindingActions,
  sessionId: string,
  profileId: string,
  context: string,
  mainDir?: string,
  signal?: AbortSignal,
): () => void {
  let owner: symbol
  try {
    owner = deps.claim(sessionId, profileId)
  } catch (error) {
    deps.note(`${context} ${sessionId}`, error)
    return () => {}
  }
  const release = () => deps.release(sessionId, owner)
  const failed = (error: unknown): void => {
    release()
    deps.note(`${context} ${sessionId}`, error)
  }
  try {
    void deps.bind(sessionId, profileId, mainDir, signal).then(error => {
      if (error !== null) failed(error)
    }, failed)
  } catch (error) {
    failed(error)
  }
  return release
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
