/**
 * Shared face of the `workspaceSidebarActivity` Session projection: the Host
 * half folds the newest conversation-activity time, how the last turn ended, and
 * which background jobs are still registered; the sidebar reads all three back
 * per row.
 *
 * Why a projection: the Host's list `updatedAt` is the latest *user prompt*
 * (the turn start), so a long multi-step turn keeps showing an old time in the
 * sidebar; and a turn that ended abnormally (provider error, crash repair,
 * plugin-hook cancel) leaves no trace in the list row at all. A registered unit
 * rides the existing list blocks and live control frames instead of adding an
 * RPC: the values reach every row, opened or not, and follow the session while
 * it works.
 * @module activity
 */

/**
 * Projection key. The Host registry carries it verbatim into list summary
 * blocks and control frames; the wired value is {@link ActivityProjection}.
 */
export const ACTIVITY_PROJECTION_KEY = 'workspaceSidebarActivity'

/** 一轮异常中止的类别:服务/网络错误、崩溃中断、被取消(插件钩子/会话关闭)。 */
export type TurnAbortKind = 'error' | 'interrupted' | 'aborted'

/** 一轮「异常中止」的事实,侧栏据此画红点。 */
export interface TurnAbort {
  /** 回合号:同一会话内单调递增,也是「已读」记录的比对键。 */
  readonly turn: number
  /** 中止类别。 */
  readonly kind: TurnAbortKind
  /** `aborted` 的具体取消原因(`hook` 插件钩子 / `disposed` 会话关闭)。 */
  readonly cause?: string
  /** `error` 的宿主错误码(`RATE_LIMIT` / `PI_AI_ERROR` …),供悬浮卡显示。 */
  readonly code?: string
}

/** One Session's activity facts as the Host publishes them. */
export interface ActivityProjection {
  /** Time of the newest conversation-activity event (epoch ms) — a sent user message, a step starting, a tool call, a reply. Null before the first one. */
  readonly lastEventAt: number | null
  /** 最近一轮异常中止的事实;正常结束、仍在进行、从未运行都是 null。 */
  readonly failure: TurnAbort | null
  /**
   * 尚未闭合的回合号(有 `turn/start` 没有 `turn/end`)。会话不在跑时它就是
   * 「进程在回合中途退出」的唯一痕迹——崩溃本身不产生任何事件。
   */
  readonly openTurn: number | null
  /**
   * 该会话名下「登记了 job、还没有结算」的后台任务 id。
   *
   * 宿主给每次 shell 调用都登记一个 job(前台调用的进程同样在册,等待超时后还会
   * 被提升成后台任务),所以这里只回答「还有未结算的登记」;侧栏只在会话自身回合
   * 停着的时候才把它读成后台活动——那时不可能有前台调用在跑。
   */
  readonly runningJobs: readonly string[]
}

/** 空投影值:Host 半边未装载、缓存行失效或值畸形时的回退。 */
export const EMPTY_ACTIVITY: ActivityProjection = {
  lastEventAt: null, failure: null, openTurn: null, runningJobs: [],
}

/**
 * Narrow one wire value back to the projection shape. Every row read goes
 * through this: a Session whose unit is absent (this plugin's Host half did not
 * load, or the row predates it) simply has no value.
 * @param value - projection value read from a list row or the control stream.
 * @returns the normalized facts; a malformed or absent value reads as empty.
 */
export function activityOf(value: unknown): ActivityProjection {
  if (typeof value !== 'object' || value === null) return EMPTY_ACTIVITY
  const record = value as {
    readonly lastEventAt?: unknown
    readonly failure?: unknown
    readonly openTurn?: unknown
    readonly runningJobs?: unknown
  }
  const time = record.lastEventAt
  const open = record.openTurn
  return {
    lastEventAt: typeof time === 'number' && Number.isFinite(time) ? time : null,
    failure: abortRecord(record.failure),
    openTurn: typeof open === 'number' && Number.isSafeInteger(open) && open > 0 ? open : null,
    runningJobs: jobIdsOf(record.runningJobs),
  }
}

/**
 * 一轮异常中止的收窄:最近一次失败的 `turn/end` 优先,其次才是未闭合回合
 * (崩溃痕迹,语义等同宿主事后补写的 `interrupted`)。「未读」由调用方结合运行
 * 状态与已读记录判定——投影本身是纯折叠,不知道用户看没看过。
 * @param value - projection value read from a list row or the control stream.
 * @returns 中止事实,或 null(正常结束/进行中/没有值)。
 */
export function abortOf(value: unknown): TurnAbort | null {
  const activity = activityOf(value)
  if (activity.failure !== null) return activity.failure
  return activity.openTurn === null ? null : { turn: activity.openTurn, kind: 'interrupted' }
}

/**
 * The newest conversation-activity time only; rows that need nothing else use it.
 * @param value - projection value read from a list row or the control stream.
 * @returns the newest conversation-activity event time, or null when the value is absent or malformed.
 */
export function lastEventAt(value: unknown): number | null {
  return activityOf(value).lastEventAt
}

/**
 * 该会话名下仍在运行的后台任务数(登记未结算)。行上只画「有/没有」,悬浮与读屏
 * 要数字,所以按数量读。
 * @param value - projection value read from a list row or the control stream.
 * @returns 未结算的后台任务条数;值缺失或畸形时是 0。
 */
export function runningJobCount(value: unknown): number {
  return activityOf(value).runningJobs.length
}

/** 只认非空字符串 id 并去重;形状不对的条目当作没有,不猜。 */
function jobIdsOf(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return []
  const ids: string[] = []
  for (const entry of value) {
    if (typeof entry === 'string' && entry !== '' && !ids.includes(entry)) ids.push(entry)
  }
  return ids
}

/** 只认三种已知类别;形状不认识的失败事实按「没有」处理,不猜。 */
function abortRecord(value: unknown): TurnAbort | null {
  if (typeof value !== 'object' || value === null) return null
  const { turn, kind, cause, code } = value as {
    readonly turn?: unknown
    readonly kind?: unknown
    readonly cause?: unknown
    readonly code?: unknown
  }
  if (typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn <= 0) return null
  if (kind !== 'error' && kind !== 'interrupted' && kind !== 'aborted') return null
  return {
    turn,
    kind,
    ...(typeof cause === 'string' ? { cause } : {}),
    ...(typeof code === 'string' && code !== '' ? { code } : {}),
  }
}
