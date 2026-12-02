/**
 * 异常中止红点的「已读」记录。
 *
 * 宿主投影（`workspaceSidebarActivity`）只说「这个会话最近一轮异常中止了」，
 * 它是纯折叠、不知道用户看没看过；而红点必须在 DSH 重启后仍然有意义（崩溃恰恰
 * 发生在重启之前），所以已读状态只能留在浏览器本地：会话 id → 已读回合号。
 *
 * 两条规则：
 * - 首次运行（本键不存在或坏值）把当前所有异常标为已读——历史遗留的失败不是这次
 *   启动发生的，一装上就满屏红点等于没有标记。
 * - 之后打开某个会话即把它的异常标为已读；该会话重跑一轮时投影自己会清掉失败。
 * @module aborts
 */

/** 浏览器存储键；值是 `{ v: 1, seen: { [sessionId]: turn } }`。 */
export const SEEN_ABORTS_KEY = 'dsh-workspace-sidebar:seen-aborts'

/** 记录格式版本；结构变化时升版，旧值按「首次运行」重新基线。 */
const STORE_VERSION = 1

/** 会话 id → 已读的回合号。 */
export type SeenAborts = ReadonlyMap<string, number>

/** 读出来的已读状态，外加「这次是不是首次运行」。 */
export interface SeenAbortsRecord {
  readonly seen: SeenAborts
  /** 存储里没有可用记录：调用方应把当前所有异常标为已读。 */
  readonly fresh: boolean
}

/**
 * 取浏览器存储；离线测试或隐私模式下可能不存在或抛错。
 * @returns the storage, or null when unavailable.
 */
function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/**
 * 读已读记录。
 * @param store - storage to read; defaults to the browser's localStorage.
 * @returns the acknowledged turns plus whether this is the first run.
 */
export function readSeenAborts(store: Storage | null = browserStorage()): SeenAbortsRecord {
  if (store === null) return { seen: new Map(), fresh: false }
  let raw: string | null
  try {
    raw = store.getItem(SEEN_ABORTS_KEY)
  } catch {
    return { seen: new Map(), fresh: false }
  }
  if (raw === null) return { seen: new Map(), fresh: true }
  const seen = parseSeenAborts(raw)
  return seen === undefined ? { seen: new Map(), fresh: true } : { seen, fresh: false }
}

/**
 * 写已读记录。写失败（配额、隐私模式）只损失红点的记忆，不能影响侧栏渲染。
 * @param seen - the acknowledged turns.
 * @param store - storage to write; defaults to the browser's localStorage.
 */
export function writeSeenAborts(seen: SeenAborts, store: Storage | null = browserStorage()): void {
  if (store === null) return
  try {
    store.setItem(SEEN_ABORTS_KEY, JSON.stringify({ v: STORE_VERSION, seen: Object.fromEntries(seen) }))
  } catch (error) {
    console.warn('workspace-sidebar: abort acknowledgements not persisted:', error)
  }
}

/**
 * 记下一个会话的已读回合。回合号单调递增，所以「已读回合号不小于本次」即无需变更，
 * 此时返回原引用（调用方据此跳过写盘与重渲染）。
 * @param seen - current acknowledgements.
 * @param sessionId - the Session that was opened.
 * @param turn - its abnormal turn number.
 * @returns the same map when already acknowledged, else a new one.
 */
export function ackAbort(seen: SeenAborts, sessionId: string, turn: number): SeenAborts {
  const acknowledged = seen.get(sessionId)
  if (acknowledged !== undefined && acknowledged >= turn) return seen
  const next = new Map(seen)
  next.set(sessionId, turn)
  return next
}

/**
 * 批量记已读（首次运行把现有异常全部标为已读）。
 * @param seen - current acknowledgements.
 * @param entries - session id and turn pairs.
 * @returns the same map when every entry is already acknowledged, else a new one.
 */
export function ackAborts(seen: SeenAborts, entries: Iterable<readonly [string, number]>): SeenAborts {
  let next = seen
  for (const [sessionId, turn] of entries) next = ackAbort(next, sessionId, turn)
  return next
}

/**
 * 解析存储值；坏 JSON、版本不符、非正整数的回合号一律视为不可用。
 * @param raw - stored JSON text.
 * @returns the map, or undefined when the record is unusable.
 */
function parseSeenAborts(raw: string): SeenAborts | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const record = parsed as { readonly v?: unknown; readonly seen?: unknown }
  if (record.v !== STORE_VERSION || typeof record.seen !== 'object' || record.seen === null) return undefined
  const seen = new Map<string, number>()
  for (const [sessionId, turn] of Object.entries(record.seen as Record<string, unknown>)) {
    if (typeof turn === 'number' && Number.isSafeInteger(turn) && turn > 0) seen.set(sessionId, turn)
  }
  return seen
}
