// Session recency, abnormal endings, and running background tasks: the Host
// folds the newest conversation-activity event time, how the last turn ended, and which
// registrations have not settled into the `workspaceSidebarActivity`
// projection; the sidebar shows/sorts by the first, draws the red abort mark
// from the second, and the background glyph from the third. All halves are pure
// functions here; the wiring (registration, control frames) is checked on the
// real Host.
// 组键的成员表不等于侧栏画出来的行:被工作组认领的会话让给工作组那一行,所以组间名次与
// 未分组归属都按「算不算这个组自己的行」重算。空项目过滤也按同一份「画不画得出行」剔除
// 项目组(视图选项里可勾选;名称筛选期间不生效,由调用方分支保证)。
import test from 'node:test'
import assert from 'node:assert/strict'
import { ACTIVITY_PROJECTION_KEY, abortOf, lastEventAt, runningJobCount } from '../src/activity.ts'
import {
  abortFromTurnEnd, activityProjectionDefinition, foldActivity, parseActivity,
} from '../src/host/activity.ts'
import {
  deriveGroups, dropEmptyProjectGroups, frozenRankLookup, newestGroupRecency, orderByRecency, orderGroupsByRecency, sessionAbortOf,
  sessionUpdatedAt, snapshotRecencyRanks,
} from '../src/client/tree.ts'

const TURN_START = 1_700_000_000_000
const LATEST_STEP = TURN_START + 600_000

/** Session list row with the fields the derivation reads. */
function row(id, over = {}) {
  return { id, title: id, displayTitle: id, running: false, retainedBy: {}, blank: false, updatedAt: TURN_START, ...over }
}

/** One workspace over the given session ids. */
function workspace(workspaceId, sessionIds) {
  return { workspaceId, path: `D:/${workspaceId}`, title: workspaceId, createdAt: '2026-01-01T00:00:00.000Z', sessionIds }
}

function list(rows) {
  return { phase: 'ready', ids: rows.map(r => r.id), byId: Object.fromEntries(rows.map(r => [r.id, r])), projectionsBySession: {} }
}

/** Session summary carrying the activity projection value. */
function activityRow(id, over = {}) {
  return row(id, { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP } }, ...over })
}

/** 一行带投影值的会话行（异常中止口径用）。 */
function abortRow(id, projection, over = {}) {
  return row(id, { projectionValues: { [ACTIVITY_PROJECTION_KEY]: projection }, ...over })
}

test('the host fold keeps the newest activity event time', () => {
  let state = activityProjectionDefinition.init(undefined, 0)
  assert.deepEqual(state, { lastEventAt: null, failure: null, openTurn: null, runningJobs: [] })
  state = foldActivity(state, { type: 'user/message', time: 100 })
  assert.deepEqual(state, { lastEventAt: 100, failure: null, openTurn: null, runningJobs: [] })
  state = foldActivity(state, { type: 'assistant/message', time: 250 })
  assert.deepEqual(state, { lastEventAt: 250, failure: null, openTurn: null, runningJobs: [] })
})

test('an older or equal event keeps the state reference (no publication)', () => {
  const state = { lastEventAt: 250, failure: null, openTurn: null, runningJobs: [] }
  assert.equal(foldActivity(state, { type: 'tool/result', time: 249 }), state)
  assert.equal(foldActivity(state, { type: 'tool/result', time: 250 }), state)
  assert.equal(foldActivity(state, { type: 'tool/result', time: Number.NaN }), state)
})

test('a resume marker does not count as activity', () => {
  const state = { lastEventAt: 250, failure: null, openTurn: null, runningJobs: [] }
  // 宿主冷恢复补写的种子边界标记(fork 子会话的 inherited 拼写同理)只标记日志边界,
  // 不推进行时间;stateVersion 升版让已写入标记时间的旧 checkpoint 失效重折。
  assert.equal(foldActivity(state, { type: 'session/end-seed', time: 300 }), state)
  assert.equal(foldActivity(state, { type: 'session/end-seed', time: 200 }), state)
  assert.deepEqual(state, { lastEventAt: 250, failure: null, openTurn: null, runningJobs: [] })
  assert.equal(activityProjectionDefinition.stateVersion, 7)
})

test('an inbox splice is bookkeeping, not activity', () => {
  // 排队/取消待处理输入只改 inbox:用户排队消息与插件投递的通知都写它,会话本身还没做事。
  // 别的插件重载时会往整组会话注入一条告知,按事件时间计会把整排行时间刷成「刚刚」。
  const state = {
    lastEventAt: 250,
    failure: { turn: 2, kind: 'error', code: 'AUTH' },
    openTurn: 3,
    runningJobs: ['pwsh-1'],
  }
  assert.equal(
    foldActivity(state, { type: 'agent/inbox/spliced', time: 900, data: { target: 'next-step', start: 0, inserted: [] } }),
    state,
  )
  assert.equal(
    foldActivity(state, {
      type: 'agent/inbox/spliced',
      time: 900,
      data: { target: 'next-step', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' },
    }),
    state,
  )
})

test('a settings switch is bookkeeping, not activity', () => {
  // 头部设置开关只改下一回合的配置:不发消息切换模型(每一击一条 model/selection)、
  // 权限预设、沙箱模式等都往日志写一事件,按事件时间计会把行时间刷成切换时刻。
  const state = { lastEventAt: 250, failure: null, openTurn: null, runningJobs: [] }
  const settings = [
    'model/selection',
    'agent-preset/selected',
    'permission/preset',
    'sandbox/mode',
    'approval/policy',
    'plan/mode',
    'team/mode',
    'session/title',
    'subagent/model-selection-policy',
    'goal/change',
    'schedule/change',
    'workspace-root/change',
    'working-directory/change',
  ]
  for (const type of settings) {
    assert.equal(foldActivity(state, { type, time: 900 }), state, type)
  }
})

test('only turn-execution events advance recency (whitelist)', () => {
  // 白名单翻转后,未分类与杂散簿记默认不推进:反馈编辑、工作区快照、遥测回执、
  // 宿主以后新增的未知类型都不算活动;漏判新活动类型的代价只是行时间不跟进。
  const state = { lastEventAt: 250, failure: null, openTurn: null, runningJobs: [] }
  for (const type of ['feedback/message-delete', 'workspace/changes', 'session-log-deepseek/delivery-accepted', 'future/unknown-type']) {
    assert.equal(foldActivity(state, { type, time: 900 }), state, type)
  }
  // 发送与开始响应都在名单内:回合打开即落 step/start 与 user/message,不等回复。
  assert.equal(foldActivity(state, { type: 'step/start', time: 900 }).lastEventAt, 900)
  assert.equal(foldActivity(state, { type: 'user/message', time: 900 }).lastEventAt, 900)
  assert.equal(foldActivity(state, { type: 'tool/result', time: 900 }).lastEventAt, 900)
})

test('a fork seed marker drops the inherited turn facts', () => {
  // fork 子会话在继承前缀切点上带 inherited: true:那一刻之前是父会话的历史,
  // 父会话失败的那一轮不能算到子会话头上。
  const inherited = {
    lastEventAt: 500,
    failure: { turn: 3, kind: 'error', code: 'PI_AI_ERROR' },
    openTurn: 4,
    runningJobs: [],
  }
  const seeded = foldActivity(inherited, { type: 'session/end-seed', time: 600, data: { inherited: true } })
  assert.deepEqual(seeded, { lastEventAt: 500, failure: null, openTurn: null, runningJobs: [] })
  // 非 fork 的冷恢复标记(无 inherited)保留自己的历史。
  assert.equal(foldActivity(inherited, { type: 'session/end-seed', time: 600, data: {} }), inherited)
})

test('a failed turn/end becomes the abnormal-ending fact', () => {
  const state = { lastEventAt: 100, failure: null, openTurn: 1, runningJobs: [] }
  assert.deepEqual(
    foldActivity(state, { type: 'turn/end', time: 200, data: { turn: 1, reason: { kind: 'error', error: { message: 'x', code: 'RATE_LIMIT' } } } }),
    { lastEventAt: 200, failure: { turn: 1, kind: 'error', code: 'RATE_LIMIT' }, openTurn: null, runningJobs: [] },
  )
  assert.deepEqual(
    foldActivity(state, { type: 'turn/end', time: 200, data: { turn: 1, reason: { kind: 'interrupted' } } }),
    { lastEventAt: 200, failure: { turn: 1, kind: 'interrupted' }, openTurn: null, runningJobs: [] },
  )
  assert.deepEqual(
    foldActivity(state, { type: 'turn/end', time: 200, data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'disposed' } } } }),
    { lastEventAt: 200, failure: { turn: 1, kind: 'aborted', cause: 'disposed' }, openTurn: null, runningJobs: [] },
  )
})

test('a normal ending clears the previous failure', () => {
  const failed = { lastEventAt: 100, failure: { turn: 1, kind: 'error' }, openTurn: null, runningJobs: [] }
  const completed = foldActivity(failed, { type: 'turn/end', time: 200, data: { turn: 2, reason: { kind: 'completed' } } })
  assert.deepEqual(completed, { lastEventAt: 200, failure: null, openTurn: null, runningJobs: [] })
})

test('a new turn supersedes the previous ending and marks the turn open', () => {
  // 进行中不画标记;崩溃时看到的是「未闭合回合」而不是上一轮的失败原因。
  const failed = { lastEventAt: 100, failure: { turn: 1, kind: 'error', code: 'AUTH' }, openTurn: null, runningJobs: [] }
  assert.deepEqual(
    foldActivity(failed, { type: 'turn/start', time: 200, data: { turn: 2 } }),
    { lastEventAt: 200, failure: null, openTurn: 2, runningJobs: [] },
  )
})

test('a registered job stays open across a turn end until it settles', () => {
  let state = activityProjectionDefinition.init(undefined, 0)
  state = foldActivity(state, { type: 'job/registered', time: 100, data: { jobId: 'pwsh-1', kind: 'pwsh' } })
  assert.deepEqual(state, { lastEventAt: 100, failure: null, openTurn: null, runningJobs: ['pwsh-1'] })
  // 同一 id 的重复登记(重放)不重复计数,也不换引用。
  assert.equal(foldActivity(state, { type: 'job/registered', time: 100, data: { jobId: 'pwsh-1' } }), state)
  // 一轮正常结束不关掉后台任务:它本来就是回合结束后还在跑的东西。
  state = foldActivity(state, { type: 'turn/end', time: 150, data: { turn: 1, reason: { kind: 'completed' } } })
  assert.deepEqual(state.runningJobs, ['pwsh-1'])
  state = foldActivity(state, { type: 'job/settled', time: 200, data: { jobId: 'pwsh-1', status: 'completed' } })
  assert.deepEqual(state, { lastEventAt: 200, failure: null, openTurn: null, runningJobs: [] })
  // 未登记过的结算只推进行时间,不猜 id。
  assert.deepEqual(
    foldActivity(state, { type: 'job/settled', time: 300, data: { jobId: 'ghost' } }),
    { lastEventAt: 300, failure: null, openTurn: null, runningJobs: [] },
  )
  // 没有 id 的畸形事件按纯活动处理,不往集合里塞东西。
  assert.deepEqual(
    foldActivity(state, { type: 'job/registered', time: 400, data: {} }).runningJobs,
    [],
  )
})

test('a lifecycle boundary drops the job registrations of the previous process', () => {
  // 崩溃前登记、没有结算的 job 不跨进程存活:打开会话时宿主补写的冷恢复边界就是
  // 「不再有人替这些登记收尾」的证据;不清掉,该行会一直画成还在跑。
  const stale = { lastEventAt: 100, failure: null, openTurn: null, runningJobs: ['pwsh-1', 'pwsh-2'] }
  assert.deepEqual(
    foldActivity(stale, { type: 'session/end-seed', time: 200, data: {} }),
    { lastEventAt: 100, failure: null, openTurn: null, runningJobs: [] },
  )
  // fork 的 inherited 标记:继承前缀里的登记不属于子会话,中止事实一并清。
  const inherited = {
    lastEventAt: 100, failure: { turn: 2, kind: 'error' }, openTurn: 3, runningJobs: ['pwsh-1'],
  }
  assert.deepEqual(
    foldActivity(inherited, { type: 'session/end-seed', time: 200, data: { inherited: true } }),
    { lastEventAt: 100, failure: null, openTurn: null, runningJobs: [] },
  )
})

test('only abnormal endings count: user, parent, legacy, and ordinary reasons do not', () => {
  const cases = [
    [{ kind: 'completed' }, null],
    [{ kind: 'blocked' }, null],
    [{ kind: 'max-tokens' }, null],
    [{ kind: 'forked' }, null],
    [{ kind: 'aborted', reason: { kind: 'user' } }, null],
    [{ kind: 'aborted', reason: { kind: 'parent' } }, null],
    [{ kind: 'aborted', reason: { kind: 'legacy' } }, null],
    [{ kind: 'aborted', reason: { kind: 'hook', reason: 'deepseek-account/signed-out' } }, { turn: 7, kind: 'aborted', cause: 'hook' }],
    [{ kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } }, { turn: 7, kind: 'error', code: 'UNKNOWN' }],
    [{ kind: 'error', error: { message: 'no code' } }, { turn: 7, kind: 'error' }],
    [{ kind: 'interrupted' }, { turn: 7, kind: 'interrupted' }],
  ]
  for (const [reason, expected] of cases) {
    assert.deepEqual(abortFromTurnEnd({ turn: 7, reason }), expected, JSON.stringify(reason))
  }
  // 缺回合号或负载畸形:不猜。
  assert.equal(abortFromTurnEnd(undefined), null)
  assert.equal(abortFromTurnEnd({ reason: { kind: 'error' } }), null)
  assert.equal(abortFromTurnEnd({ turn: 7 }), null)
})

test('the schemas accept a valid value and reject a foreign shape', () => {
  assert.deepEqual(parseActivity({ lastEventAt: 5 }), { lastEventAt: 5, failure: null, openTurn: null, runningJobs: [] })
  assert.deepEqual(parseActivity({ lastEventAt: null }), { lastEventAt: null, failure: null, openTurn: null, runningJobs: [] })
  assert.deepEqual(parseActivity({}), { lastEventAt: null, failure: null, openTurn: null, runningJobs: [] })
  assert.deepEqual(
    parseActivity({ lastEventAt: 5, failure: { turn: 2, kind: 'aborted', cause: 'hook' }, openTurn: null }),
    { lastEventAt: 5, failure: { turn: 2, kind: 'aborted', cause: 'hook' }, openTurn: null, runningJobs: [] },
  )
  assert.deepEqual(
    parseActivity({ lastEventAt: 5, openTurn: null, runningJobs: ['bash-1', 'workflow-2'] }).runningJobs,
    ['bash-1', 'workflow-2'],
  )
  assert.throws(() => parseActivity(null))
  assert.throws(() => parseActivity({ lastEventAt: '5' }))
  assert.throws(() => parseActivity({ lastEventAt: Number.POSITIVE_INFINITY }))
  assert.throws(() => parseActivity({ failure: { turn: 0, kind: 'error' } }))
  assert.throws(() => parseActivity({ failure: { turn: 2, kind: 'exploded' } }))
  assert.throws(() => parseActivity({ openTurn: -1 }))
  assert.throws(() => parseActivity({ runningJobs: 'bash-1' }))
  assert.throws(() => parseActivity({ runningJobs: [''] }))
  assert.throws(() => parseActivity({ runningJobs: [3] }))
  // The definition is a client-visible unit: the registry publishes its view as-is.
  assert.equal(activityProjectionDefinition.key, 'workspaceSidebarActivity')
  assert.equal(activityProjectionDefinition.wire.summary, undefined)
  const state = { lastEventAt: 7, failure: null, openTurn: null, runningJobs: [] }
  assert.equal(activityProjectionDefinition.wire.view(state), state)
  assert.deepEqual(activityProjectionDefinition.wire.viewSchema.parse(state), state)
})

test('the reader counts the registrations the projection still holds', () => {
  assert.equal(runningJobCount(undefined), 0)
  assert.equal(runningJobCount({ lastEventAt: 1 }), 0)
  assert.equal(runningJobCount({ runningJobs: ['bash-1', 'bash-2'] }), 2)
  // 形状不对的集合按「没有」处理,不猜。
  assert.equal(runningJobCount({ runningJobs: 'bash-1' }), 0)
  assert.equal(runningJobCount({ runningJobs: ['bash-1', '', 'bash-1'] }), 1)
})

test('the derived row carries its running registrations and the group counts them as background', () => {
  const [group] = deriveGroups(
    list([row('a', {
      projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP, runningJobs: ['bash-1'] } },
    })]),
    [workspace('w1', ['a'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    new Map(),
    { expandedGroups: ['w1'] },
  )
  assert.equal(group.sessions[0].runningJobCount, 1)
  assert.equal(group.status.backgroundRunning, 1)
  // 自身回合在跑时后台任务不抢 running 计数。
  const [running] = deriveGroups(
    list([row('a', { running: true, projectionValues: { [ACTIVITY_PROJECTION_KEY]: { runningJobs: ['bash-1'] } } })]),
    [workspace('w1', ['a'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    new Map(),
    { expandedGroups: ['w1'] },
  )
  assert.deepEqual(running.status, { running: 1, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] })
})

test('the reader ignores values that are not the projection shape', () => {
  assert.equal(lastEventAt(undefined), null)
  assert.equal(lastEventAt(null), null)
  assert.equal(lastEventAt('200'), null)
  assert.equal(lastEventAt({ lastEventAt: '200' }), null)
  assert.equal(lastEventAt({ lastEventAt: Number.NaN }), null)
  assert.equal(lastEventAt({ lastEventAt: 200 }), 200)
})

test('the abort reader prefers the recorded failure over an open turn', () => {
  assert.equal(abortOf(undefined), null)
  assert.equal(abortOf({ lastEventAt: 1, failure: null, openTurn: null }), null)
  assert.deepEqual(abortOf({ lastEventAt: 1, failure: { turn: 3, kind: 'error', code: 'AUTH' }, openTurn: 4 }), {
    turn: 3, kind: 'error', code: 'AUTH',
  })
  // 未闭合回合就是崩溃痕迹:宿主事后补写的 closer 会是 interrupted,同一回合号。
  assert.deepEqual(abortOf({ lastEventAt: 1, failure: null, openTurn: 4 }), { turn: 4, kind: 'interrupted' })
  // 形状不认识的失败事实按「没有」处理,退回未闭合回合。
  assert.deepEqual(abortOf({ lastEventAt: 1, failure: { turn: 3, kind: 'weird' }, openTurn: 4 }), { turn: 4, kind: 'interrupted' })
})

test('a row shows the newest event time instead of the turn start', () => {
  assert.equal(sessionUpdatedAt(activityRow('a')), LATEST_STEP)
})

test('a row without the projection keeps the Host time', () => {
  assert.equal(sessionUpdatedAt(row('a')), TURN_START)
  // A stale or malformed value never moves the time backwards.
  assert.equal(sessionUpdatedAt(row('a', {
    projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: TURN_START - 1 } },
  })), TURN_START)
  assert.equal(sessionUpdatedAt(row('a', {
    projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: 'later' } },
  })), TURN_START)
})

test('the derived row carries the newest event time', () => {
  const [group] = deriveGroups(
    list([activityRow('a')]),
    [workspace('w1', ['a'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    new Map(),
    { expandedGroups: ['w1'] },
  )
  assert.equal(group.sessions[0].updatedAt, LATEST_STEP)
})

test('a blank row shows a pinned title before its first turn', () => {
  // 命令会话在空白期就钉了标题：占位行直接显示它，不必等第一个 turn 把 blank 清掉。
  const [group] = deriveGroups(
    list([row('a', { blank: true, retainedBy: { mainView: 1 }, title: '运行 /foo-ps1' })]),
    [workspace('w1', ['a'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    new Map(),
    { expandedGroups: ['w1'] },
  )
  assert.equal(group.sessions[0].title, '运行 /foo-ps1')
  assert.equal(group.sessions[0].blank, true)
  // 没有钉标题的空白行仍是空标题，渲染层本地化成「新会话」。
  const [fresh] = deriveGroups(
    list([row('b', { blank: true, retainedBy: { mainView: 1 }, title: undefined })]),
    [workspace('w1', ['b'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    new Map(),
    { expandedGroups: ['w1'] },
  )
  assert.equal(fresh.sessions[0].title, '')
})

test('recency order follows the newest event time', () => {
  const summaries = {
    fresh: activityRow('fresh'),
    // Turn started later, but nothing committed since: the step-based row wins.
    quiet: row('quiet', { updatedAt: LATEST_STEP + 1 }),
  }
  assert.deepEqual(orderByRecency(['quiet', 'fresh'], summaries), ['quiet', 'fresh'])
  summaries.fresh = activityRow('fresh', {
    projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP + 2 } },
  })
  assert.deepEqual(orderByRecency(['quiet', 'fresh'], summaries), ['fresh', 'quiet'])
})

test('a frozen rank snapshot holds the order while activity advances', () => {
  // 指针停在浏览区时锁住名次：行时间继续更新，但顺序不得把正在点击的行移走。
  const summaries = {
    a: activityRow('a', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP } } }),
    b: activityRow('b', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP + 100 } } }),
  }
  assert.deepEqual(orderByRecency(['a', 'b'], summaries), ['b', 'a'])
  const frozen = snapshotRecencyRanks(list([summaries.a, summaries.b]))
  summaries.a = activityRow('a', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP + 200 } } })
  assert.deepEqual(orderByRecency(['a', 'b'], summaries), ['a', 'b'])
  assert.deepEqual(orderByRecency(['a', 'b'], summaries, frozenRankLookup(frozen)), ['b', 'a'])
})

test('a live lookup without a snapshot orders exactly like the default', () => {
  const summaries = { a: row('a'), b: row('b', { updatedAt: TURN_START + 1 }) }
  assert.deepEqual(
    orderByRecency(['a', 'b'], summaries, frozenRankLookup(null)),
    orderByRecency(['a', 'b'], summaries),
  )
})

test('a session created after the snapshot uses its live recency', () => {
  const frozen = snapshotRecencyRanks(list([row('old')]))
  const summaries = { old: row('old'), fresh: row('fresh', { updatedAt: TURN_START + 1 }) }
  assert.deepEqual(
    orderByRecency(['old', 'fresh'], summaries, frozenRankLookup(frozen)),
    ['fresh', 'old'],
  )
})

test('组间名次只按这个组自己的行算', () => {
  // 会话被移进工作组后仍是宿主工作区的成员:工作区那一组不该再按它的时间参与组间排序,
  // 工作组那一行则照常按绑定成员排。
  const summaries = { own: row('own'), moved: activityRow('moved') }
  const claimed = new Set(['moved'])
  const countsInWorkspace = id => !claimed.has(id)

  assert.equal(newestGroupRecency(['own', 'moved'], summaries, countsInWorkspace), TURN_START)
  assert.equal(newestGroupRecency(['moved'], summaries, () => true), LATEST_STEP)
  // 一个算数成员都没有(空组、或只剩被认领的成员)→ 垫底。
  assert.equal(newestGroupRecency(['moved'], summaries, countsInWorkspace), Number.NEGATIVE_INFINITY)
  assert.equal(newestGroupRecency([], summaries, () => true), Number.NEGATIVE_INFINITY)
  // 摘要还没到的成员不算;悬停冻结的名次口径照旧生效。
  assert.equal(newestGroupRecency(['ghost'], summaries, () => true), Number.NEGATIVE_INFINITY)
  const frozen = snapshotRecencyRanks(list([summaries.own, summaries.moved]))
  summaries.own = row('own', { updatedAt: LATEST_STEP + 400 })
  assert.equal(newestGroupRecency(['own', 'moved'], summaries, countsInWorkspace), LATEST_STEP + 400)
  assert.equal(
    newestGroupRecency(['own', 'moved'], summaries, countsInWorkspace, frozenRankLookup(frozen)),
    TURN_START,
  )
})

test('被工作组认领的会话只出现在工作组行，不会同时掉进未分组', () => {
  // 两个场景共用一条判据「工作区侧不认别人的成员」：
  // ① 工作区行还在时，会话让给工作组行，工作区行不重复；
  // ② 归属工作区被名称筛选整行收掉时，它也不能落进未分组（那时的 accounted 是空的）。
  const summaries = list([row('kept'), row('moved')])
  const workspaces = [workspace('w1', ['kept', 'moved'])]
  const profiles = [{ id: 'p1', name: 'P', root: 'D:/p', sessionIds: ['moved'] }]
  const rowState = { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' }
  const groups = deriveGroups(
    summaries, workspaces, rowState, new Map(), { expandedGroups: ['profile:p1', 'w1'] }, profiles,
  )
  assert.deepEqual(groups.map(group => group.key), ['profile:p1', 'w1'])
  assert.deepEqual(groups[0].sessions.map(node => node.id), ['moved'])
  assert.deepEqual(groups[1].sessions.map(node => node.id), ['kept'])

  const filtered = { ...summaries, ids: ['moved'], byId: { moved: summaries.byId.moved } }
  const onlyProfile = deriveGroups(
    filtered, [], rowState, new Map(), { expandedGroups: ['profile:p1'] }, profiles,
  )
  assert.deepEqual(onlyProfile.map(group => group.key), ['profile:p1'])
})

test('合排顺序由调用方给：工作组不再恒在工作区之前，未分组仍垫底', () => {
  // 缺省（不给 groupOrder）保留旧口径：工作组全在前。给了 order 就由它定组的先后，
  // 只改段间位置，组内成员与折叠状态不受影响；没列进 order 的未分组照旧最后。
  const summaries = list([row('kept'), row('moved'), row('loose')])
  const workspaces = [workspace('w1', ['kept'])]
  const profiles = [{ id: 'p1', name: 'P', root: 'D:/p', sessionIds: ['moved'] }]
  const rowState = { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' }
  const view = { expandedGroups: ['w1', 'profile:p1'] }
  const order = groupOrder => deriveGroups(
    summaries, workspaces, rowState, new Map(), view, profiles, groupOrder,
  ).map(group => group.key)

  assert.deepEqual(order(undefined), ['profile:p1', 'w1', ''])
  assert.deepEqual(order(['w1', 'profile:p1']), ['w1', 'profile:p1', ''])
  assert.deepEqual(order(['profile:p1', 'w1']), ['profile:p1', 'w1', ''])
})

test('工作组与工作区合排：各按自己的行算名次，没有可算行的组垫底', () => {
  // 两类组共用一份名次：工作区只算自己剩下的行（被认领的不算），工作组算绑定成员。
  const summaries = {
    own: row('own'),
    moved: activityRow('moved'),
    fresh: row('fresh', { updatedAt: LATEST_STEP + 600_000 }),
  }
  const claimed = new Set(['moved'])
  const groups = [
    { key: 'w1', memberIds: ['own'], counts: () => true },
    { key: 'profile:p1', memberIds: ['moved'], counts: () => true },
    { key: 'w2', memberIds: ['moved'], counts: id => !claimed.has(id) },
    { key: 'w3', memberIds: ['fresh'], counts: () => true },
    { key: 'profile:p2', memberIds: [], counts: () => true },
  ]
  // 名次：w3 > 工作组 p1 > w1；w2（成员全被认领）与空组 p2 一起垫底，按传入顺序。
  assert.deepEqual(orderGroupsByRecency(groups, summaries), ['w3', 'profile:p1', 'w1', 'w2', 'profile:p2'])
  // 悬停冻结取同一份口径：快照进来后实时时间不再挪组。
  const frozen = snapshotRecencyRanks(list([summaries.own, summaries.moved, summaries.fresh]))
  summaries.fresh = row('fresh', { updatedAt: TURN_START - 1 })
  assert.deepEqual(
    orderGroupsByRecency(groups, summaries, frozenRankLookup(frozen)),
    ['w3', 'profile:p1', 'w1', 'w2', 'profile:p2'],
  )
})

test('空项目过滤只留下画得出行的项目组，顺序与字段都不动', () => {
  // 判据由调用方给（与行派生、组间名次同一份可见性）：归档过滤藏起来的会话、被工作组
  // 认领的会话、非当前空白会话都算画不出行，所以「有会话但一行都画不出」的项目同样消失。
  const groups = [
    { key: 'w1', sessionIds: ['kept', 'hidden'] },
    { key: 'profile:p1', sessionIds: ['claimed'] },
    { key: 'w2', sessionIds: [] },
  ]
  const visible = new Set(['kept'])
  assert.deepEqual(dropEmptyProjectGroups(groups, id => visible.has(id)).map(group => group.key), ['w1'])
  // 都画得出行时保持调用方给的先后（组间名次不被过滤重排），且原样透出组对象。
  const both = dropEmptyProjectGroups(groups.slice(0, 2), () => true)
  assert.deepEqual(both.map(group => group.key), ['w1', 'profile:p1'])
  assert.equal(both[0], groups[0])
  // 全部为空：空数组（调用方落到空态）。
  assert.deepEqual(dropEmptyProjectGroups(groups, () => false), [])
})

test('a row reports its abnormal ending only while it is not running', () => {
  const failed = abortRow('a', { lastEventAt: 1, failure: { turn: 3, kind: 'error', code: 'AUTH' }, openTurn: null })
  assert.deepEqual(sessionAbortOf(failed), { turn: 3, kind: 'error', code: 'AUTH' })
  // 正在跑(新回合)时上一轮的结果不再展示。
  assert.equal(sessionAbortOf(failed, true), undefined)
  // 没有投影值、正常结束、或宿主半边没装载:没有标记。
  assert.equal(sessionAbortOf(row('b')), undefined)
  assert.equal(sessionAbortOf(abortRow('c', { lastEventAt: 1, failure: null, openTurn: null })), undefined)
  // 未闭合回合(崩溃痕迹)同样是一条中止事实。
  assert.deepEqual(sessionAbortOf(abortRow('d', { lastEventAt: 1, failure: null, openTurn: 5 })), {
    turn: 5, kind: 'interrupted',
  })
})

test('the derived row keeps an unread abnormal ending and drops an acknowledged one', () => {
  const failed = abortRow('a', { lastEventAt: 1, failure: { turn: 3, kind: 'error' }, openTurn: null })
  const derive = rowState => deriveGroups(
    list([failed]),
    [workspace('w1', ['a'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default', ...rowState },
    new Map(),
    { expandedGroups: ['w1'] },
  )[0]

  assert.deepEqual(derive({}).sessions[0].abort, { turn: 3, kind: 'error' })
  // 已读回合号不更小即算看过:红点消失,工作区计数也归零。
  assert.equal(derive({ seenAborts: new Map([['a', 3]]) }).sessions[0].abort, undefined)
  assert.equal(derive({ seenAborts: new Map([['a', 3]]) }).status.aborted, 0)
  // 更早的已读记录盖不住新一次失败。
  assert.deepEqual(derive({ seenAborts: new Map([['a', 2]]) }).sessions[0].abort, { turn: 3, kind: 'error' })
  assert.equal(derive({ seenAborts: new Map([['a', 2]]) }).status.aborted, 1)
})
