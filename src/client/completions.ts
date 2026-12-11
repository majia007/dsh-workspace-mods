/**
 * 已完成未读的「已读」记录（组行一键已读）。
 *
 * 宿主的 `completionUnread` 只在会话被打开（成为主视图）或转跑时清掉，
 * 侧栏没有「不打开就标已读」的宿主面；组行的一键已读因此和异常中止的
 * 已读记录（aborts.ts）同一口径：只记本机浏览器，不写宿主阅读状态。
 * 认领键取会话的行时间（`sessionUpdatedAt`）：同一会话再次跑完时行时间
 * 必然推进，已读自动过期、通知重新亮起。行时间只认回合执行面事件（白名单），
 * 回合结束后的后台 job 结算等名单内事件同样推进它——那时已读会提前过期、徽标回来，再点
 * 一次即可；认领键不取更稳的时间源，是为了不把用户没看过的新完成误判成已读。
 *
 * 与 aborts.ts 的差别：没有首次运行基线。已完成徽标在加这个记录之前
 * 就按宿主口径显示，装上新版时把存量未读全部吞掉等于把用户的信息
 * 当作已读——所以缺记录就按全部未读处理，只有用户点过才有记录。
 * @module completions
 */

/** 浏览器存储键；值是 `{ v: 1, seen: { [sessionId]: rowUpdatedAt } }`。 */
export const SEEN_COMPLETIONS_KEY = 'dsh-workspace-sidebar:seen-completions'

/** 记录格式版本；结构变化时升版，旧值按全部未读重新读。 */
const STORE_VERSION = 1

/** 会话 id → 已读时的行时间（epoch ms）。 */
export type SeenCompletions = ReadonlyMap<string, number>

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
 * 读已读记录。没有记录或记录不可用时返回空表（全部未读）。
 * @param store - storage to read; defaults to the browser's localStorage.
 * @returns the acknowledged row timestamps.
 */
export function readSeenCompletions(store: Storage | null = browserStorage()): SeenCompletions {
  if (store === null) return new Map()
  let raw: string | null
  try {
    raw = store.getItem(SEEN_COMPLETIONS_KEY)
  } catch {
    return new Map()
  }
  if (raw === null) return new Map()
  return parseSeenCompletions(raw) ?? new Map()
}

/**
 * 写已读记录。写失败（配额、隐私模式）只损失已读的记忆，不能影响侧栏渲染。
 * @param seen - the acknowledged row timestamps.
 * @param store - storage to write; defaults to the browser's localStorage.
 */
export function writeSeenCompletions(seen: SeenCompletions, store: Storage | null = browserStorage()): void {
  if (store === null) return
  try {
    store.setItem(SEEN_COMPLETIONS_KEY, JSON.stringify({ v: STORE_VERSION, seen: Object.fromEntries(seen) }))
  } catch (error) {
    console.warn('workspace-sidebar: completion acknowledgements not persisted:', error)
  }
}

/**
 * 记下一个会话的已读行时间。行时间只进不退，所以「已读行时间不小于本次」
 * 即无需变更，此时返回原引用（调用方据此跳过写盘与重渲染）。
 * @param seen - current acknowledgements.
 * @param sessionId - the Session that was acknowledged.
 * @param updatedAt - its row timestamp at acknowledgement time.
 * @returns the same map when already acknowledged, else a new one.
 */
export function ackCompletion(seen: SeenCompletions, sessionId: string, updatedAt: number): SeenCompletions {
  const acknowledged = seen.get(sessionId)
  if (acknowledged !== undefined && acknowledged >= updatedAt) return seen
  const next = new Map(seen)
  next.set(sessionId, updatedAt)
  return next
}

/**
 * 批量记已读（组行一键已读把整组未读完成一次记下）。
 * @param seen - current acknowledgements.
 * @param entries - session id and row timestamp pairs.
 * @returns the same map when every entry is already acknowledged, else a new one.
 */
export function ackCompletions(
  seen: SeenCompletions,
  entries: Iterable<readonly [string, number]>,
): SeenCompletions {
  let next = seen
  for (const [sessionId, updatedAt] of entries) next = ackCompletion(next, sessionId, updatedAt)
  return next
}

/**
 * 解析存储值；坏 JSON、版本不符、非正整数的时间戳一律视为不可用。
 * @param raw - stored JSON text.
 * @returns the map, or undefined when the record is unusable.
 */
function parseSeenCompletions(raw: string): SeenCompletions | undefined {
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
  for (const [sessionId, updatedAt] of Object.entries(record.seen as Record<string, unknown>)) {
    if (typeof updatedAt === 'number' && Number.isSafeInteger(updatedAt) && updatedAt > 0) seen.set(sessionId, updatedAt)
  }
  return seen
}
