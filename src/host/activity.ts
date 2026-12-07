/**
 * `workspaceSidebarActivity` projection definition (Host half).
 *
 * The fold is deliberately trivial — newest committed event time, how the last
 * turn ended, and whether a turn is still open — so one state object per
 * Session answers "when did this Session last do anything, and did its last
 * turn finish normally". Recency is folded by `max` rather than last-wins: a
 * forked or replayed tail must never move it backwards.
 *
 * Why the ending belongs here: an aborted turn (provider/network error, crash
 * repair, hook or disposal cancel) is only visible in the event log, and the
 * log is exactly what a sidebar row cannot read. A crash leaves no event at
 * all, so the open-turn flag is the other half of the evidence: the process
 * died between `turn/start` and its closer, and the cached row remembers.
 *
 * The registry only ever calls `parse` on the two schemas (`source:session/session-projection`),
 * so this definition ships the minimal parse implementation it needs instead of
 * pulling a validation library into the Host bundle. Both parsers reject a
 * foreign shape by throwing: the framework then drops the checkpoint row or
 * fails the publication instead of seeding a bad state.
 *
 * Why background jobs belong here too: the jobs registry logs one
 * `job/registered` / `job/settled` pair per owned job into the Session, so the
 * "registered but not settled" id set is the only per-Session background-work
 * evidence a list row can ever read (the roster remote only serves watched
 * Sessions). The set itself is not "a background task is running": the Host
 * registers every shell call, foreground ones included. The sidebar draws it as
 * background work exactly while the Session's own turn loop is idle, where no
 * foreground call can be in flight.
 * @module host/activity
 */
import type { ActivityProjection, TurnAbort, TurnAbortKind } from '../activity.ts'
import { ACTIVITY_PROJECTION_KEY, EMPTY_ACTIVITY } from '../activity.ts'

/** The committed-event face this unit reads (the registry passes the whole event). */
export interface FoldedSessionEvent {
  /** Event type discriminator (for example `user/message`, `turn/end`, `session/end-seed`). */
  readonly type: string
  /** Event commit time, epoch ms. */
  readonly time: number
  /** Event payload; only the turn boundary events are read, and defensively. */
  readonly data?: unknown
}

/**
 * 纯簿记事件:只改日志里的排队状态,不代表会话做了任何事,因此不推进行时间。
 * 黑名单制——未列出的事件(含宿主以后新增的类型)仍按纯活动计。
 */
const NON_ACTIVITY_EVENT_TYPES: ReadonlySet<string> = new Set(['agent/inbox/spliced'])

/** 进程生命周期边界:既不算活动,还要清掉上一进程留下的回合事实与任务登记。 */
const LIFECYCLE_BOUNDARY_EVENT_TYPES: ReadonlySet<string> = new Set(['session/end-seed'])

/**
 * Fold one committed event into the activity state.
 * @param state - activity before the event.
 * @param event - the next committed Session event.
 * @returns the same reference while nothing changed, else an advanced state.
 */
export function foldActivity(state: ActivityProjection, event: FoldedSessionEvent): ActivityProjection {
  // `agent/inbox/spliced` 只是「输入排进了 inbox」:用户排队消息与插件投递的通知都写它,
  // 而会话本身还没做任何事。别的插件重载时会往整组会话注入一条告知(实测:
  // `dsh-skill-mcp-command-manager` 在 `workspaceGroups` 服务重建时注入命令锚定通知),
  // 按事件时间计会让这些行的时间同时刷成「刚刚」。真实活动由 turn/step/tool/user
  // 消息记录;用户发消息那一刻宿主 `updatedAt` 已经更新,不靠这条。
  if (NON_ACTIVITY_EVENT_TYPES.has(event.type)) return state
  const data = recordOf(event.data)
  if (LIFECYCLE_BOUNDARY_EVENT_TYPES.has(event.type)) {
    // 簿记事件不计入活动:`session/end-seed` 是宿主冷恢复存量会话时补写的种子边界
    // 标记,恢复本身不代表会话做了任何事(一次批量冷恢复会把整排行时间推到此刻)。
    // fork 子会话在继承前缀切点上带 `inherited: true`——那一刻之前是父会话的历史,
    // 继承来的中止事实(尤其父会话失败的那一轮)必须清掉,不能算到子会话头上。
    //
    // 它同时是「上一个进程生命周期到此为止」的凭据:名下的后台任务登记不跨进程
    // 存活(冷恢复时 job 注册表已换了一份)。不清掉的话,崩溃前登记、没有结算的事件
    // 会让该行一直画成「还在跑」——直到有人打开这个会话补上这条边界。
    const clearAbort = data?.['inherited'] === true && (state.failure !== null || state.openTurn !== null)
    const clearJobs = state.runningJobs.length > 0
    if (!clearJobs && !clearAbort) return state
    return {
      ...state,
      runningJobs: clearJobs ? [] : state.runningJobs,
      ...(clearAbort ? { failure: null, openTurn: null } : {}),
    }
  }
  const lastEventAt = advancedTime(state.lastEventAt, event.time)
  // 后台任务登记/结算:集合即「登记了、还没结算」。宿主给每次 shell 调用都登记一个
  // job(前台调用的进程同样在册,等待超时后还会被提升成后台任务),所以集合非空
  // 不等于「有后台任务在跑」——那只在会话自身回合停着时成立,判定留给侧栏
  // (`tree.ts` 的 `runningJobCount`)。
  if (event.type === 'job/registered') {
    const id = jobIdOf(data)
    if (id === undefined || state.runningJobs.includes(id)) return settled(state, lastEventAt)
    return { ...state, lastEventAt, runningJobs: [...state.runningJobs, id] }
  }
  if (event.type === 'job/settled') {
    const id = jobIdOf(data)
    const runningJobs = id === undefined ? state.runningJobs : state.runningJobs.filter(job => job !== id)
    if (runningJobs === state.runningJobs) return settled(state, lastEventAt)
    return { ...state, lastEventAt, runningJobs }
  }
  if (event.type === 'turn/start') {
    const turn = turnNumber(data?.['turn'])
    // 新一轮开始即取代上一轮的结果:进行中不画标记,崩溃时也不会报上一轮的错。
    return turn === undefined ? settled(state, lastEventAt) : settled(state, lastEventAt, null, turn)
  }
  if (event.type === 'turn/end') {
    const turn = turnNumber(data?.['turn'])
    return turn === undefined
      ? settled(state, lastEventAt)
      : settled(state, lastEventAt, abortFromTurnEnd(data), null)
  }
  return settled(state, lastEventAt)
}

/**
 * `turn/end` 的 reason → 异常中止事实。用户主动停止(`user`)、父代理取消
 * (`parent`)与旧日志里无原因的取消(`legacy`)都是正常收尾,返回 null。
 * @param data - the `turn/end` payload.
 * @returns the abort facts, or null when the turn ended normally.
 */
export function abortFromTurnEnd(data: unknown): TurnAbort | null {
  const record = recordOf(data)
  const turn = turnNumber(record?.['turn'])
  if (turn === undefined) return null
  const reason = recordOf(record?.['reason'])
  const kind = reason?.['kind']
  switch (kind) {
    case 'error': {
      const code = recordOf(reason?.['error'])?.['code']
      return {
        turn,
        kind: 'error',
        ...(typeof code === 'string' && code !== '' ? { code } : {}),
      }
    }
    case 'interrupted':
      return { turn, kind: 'interrupted' }
    case 'aborted': {
      const cause = recordOf(reason?.['reason'])?.['kind']
      if (cause !== 'hook' && cause !== 'disposed') return null
      return { turn, kind: 'aborted', cause }
    }
    default:
      // completed / blocked / max-tokens / forked 与插件扩展的收尾都没有失败行。
      return null
  }
}

/**
 * Validate one persisted checkpoint or wire value against the state shape.
 * @param value - candidate state.
 * @returns the state, with absent optional facts normalized to null (and the
 * running-job set to an empty list).
 * @throws when the value is not an object or a field carries a foreign shape,
 * so a foreign checkpoint is dropped instead of folded.
 */
export function parseActivity(value: unknown): ActivityProjection {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('workspaceSidebarActivity: state must be an object')
  }
  const record = value as {
    readonly lastEventAt?: unknown
    readonly failure?: unknown
    readonly openTurn?: unknown
    readonly runningJobs?: unknown
  }
  const time = record.lastEventAt
  if (time !== null && time !== undefined && (typeof time !== 'number' || !Number.isFinite(time))) {
    throw new TypeError('workspaceSidebarActivity: lastEventAt must be a finite number or null')
  }
  return {
    lastEventAt: typeof time === 'number' ? time : null,
    failure: record.failure === undefined || record.failure === null ? null : parseAbort(record.failure),
    openTurn: parseOpenTurn(record.openTurn),
    runningJobs: parseRunningJobs(record.runningJobs),
  }
}

/** Registry definition handed to `ctx.sessionProjections.register()`. */
export const activityProjectionDefinition = {
  key: ACTIVITY_PROJECTION_KEY,
  stateSchema: { parse: parseActivity },
  init: (): ActivityProjection => EMPTY_ACTIVITY,
  apply: foldActivity,
  wire: {
    viewSchema: { parse: parseActivity },
    view: (state: ActivityProjection): ActivityProjection => state,
  },
  // fold 语义变更(新增异常中止与未闭合回合)按契约升版:旧 ver 的持久化
  // checkpoint 行没有这两个字段,而它们对应的 turn/end 早已落在行水位之下、尾部重放
  // 补不回来——只能整份重折。升级后冷会话的标记要等该会话下一次被读到才出现。
  // v4 加上「登记未结算的后台任务」,理由相同:登记事件同样在水位之下,而且旧行
  // 里根本没有这个字段。
  // v5 把 `agent/inbox/spliced` 排除出活动判定:旧 checkpoint 的 lastEventAt 可能已经被
  // 它抬到「通知投递时刻」,只有整份重折才能洗掉这个虚高值。
  stateVersion: 5,
}

/** Advance recency only when the event is genuinely newer (fork/replay must not rewind). */
function advancedTime(current: number | null, time: number): number | null {
  if (!Number.isFinite(time)) return current
  if (current !== null && time <= current) return current
  return time
}

/** 只在确有字段变化时换引用:框架按 `Object.is` 抑制发布。 */
function settled(
  state: ActivityProjection,
  lastEventAt: number | null,
  failure: TurnAbort | null = state.failure,
  openTurn: number | null = state.openTurn,
): ActivityProjection {
  if (state.lastEventAt === lastEventAt && state.failure === failure && state.openTurn === openTurn) return state
  // 走到这里的折叠分支都不动任务集合:借引用,别让 wire view 因为新数组而多发一帧。
  return { lastEventAt, failure, openTurn, runningJobs: state.runningJobs }
}

/** 只把普通对象当负载读;数组/标量读不出字段,按缺字段处理。 */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

/** 回合号是正整数;其他形状一律视为「没有回合号」,不猜。 */
function turnNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** 两条 job 事件都带 `jobId`;缺失或形状不对一律当「没有 id」,不猜。 */
function jobIdOf(data: Record<string, unknown> | undefined): string | undefined {
  const id = data?.['jobId']
  return typeof id === 'string' && id !== '' ? id : undefined
}

/** 持久化/线上的失败事实必须完整可读,坏值抛错让框架丢掉该行。 */
function parseAbort(value: unknown): TurnAbort {
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('workspaceSidebarActivity: failure must be an object or null')
  }
  const record = value as {
    readonly turn?: unknown
    readonly kind?: unknown
    readonly cause?: unknown
    readonly code?: unknown
  }
  const turn = turnNumber(record.turn)
  if (turn === undefined) throw new TypeError('workspaceSidebarActivity: failure.turn must be a positive integer')
  const kind = record.kind
  if (kind !== 'error' && kind !== 'interrupted' && kind !== 'aborted') {
    throw new TypeError('workspaceSidebarActivity: failure.kind is not a known abort kind')
  }
  if (record.cause !== undefined && typeof record.cause !== 'string') {
    throw new TypeError('workspaceSidebarActivity: failure.cause must be a string')
  }
  if (record.code !== undefined && typeof record.code !== 'string') {
    throw new TypeError('workspaceSidebarActivity: failure.code must be a string')
  }
  return {
    turn,
    kind: kind satisfies TurnAbortKind,
    ...(record.cause === undefined ? {} : { cause: record.cause }),
    ...(record.code === undefined ? {} : { code: record.code }),
  }
}

/** 未闭合回合号同样是正整数或 null。 */
function parseOpenTurn(value: unknown): number | null {
  if (value === undefined || value === null) return null
  const turn = turnNumber(value)
  if (turn === undefined) throw new TypeError('workspaceSidebarActivity: openTurn must be a positive integer or null')
  return turn
}

/** 在跑任务的 id 集合:缺省视为空,任一畸形条目让整行被丢弃而不是猜一个。 */
function parseRunningJobs(value: unknown): readonly string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new TypeError('workspaceSidebarActivity: runningJobs must be an array')
  for (const entry of value) {
    if (typeof entry !== 'string' || entry === '') {
      throw new TypeError('workspaceSidebarActivity: runningJobs entries must be non-empty strings')
    }
  }
  return value as string[]
}
