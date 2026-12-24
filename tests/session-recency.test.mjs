// 会话活跃时间、异常中止与后台任务投影的纯逻辑：白名单折叠、冷恢复/fork 种子边界、
// 回合结束判定、悬停名次冻结，以及工作组认领与组间合排。
import test from 'node:test'
import assert from 'node:assert/strict'
import { ACTIVITY_PROJECTION_KEY, abortOf, runningJobCount } from '../src/activity.ts'
import { abortFromTurnEnd, activityProjectionDefinition, foldActivity, parseActivity } from '../src/host/activity.ts'
import {
  currentRowSessionId, deriveFlat, deriveGroups, dropEmptyProjectGroups, frozenRankLookup, newestGroupRecency,
  orderByRecency, orderGroupsByRecency, sessionAbortOf, sessionUpdatedAt, snapshotRecencyRanks,
} from '../src/client/tree.ts'

const TURN_START = 1_700_000_000_000
const LATEST_STEP = TURN_START + 600_000

const row = (id, over = {}) => ({
  id, title: id, displayTitle: id, running: false, retainedBy: {}, blank: false, updatedAt: TURN_START, ...over,
})
const workspace = (workspaceId, sessionIds) => ({
  workspaceId, path: `D:/${workspaceId}`, title: workspaceId, createdAt: '2026-01-01T00:00:00.000Z', sessionIds,
})
const list = rows => ({
  phase: 'ready', ids: rows.map(r => r.id), byId: Object.fromEntries(rows.map(r => [r.id, r])), projectionsBySession: {},
})
const activityRow = (id, over = {}) => row(id, { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP } }, ...over })

test('foldActivity 白名单：只按执行事件推进时间，设置/inbox/未知事件不推进且不换引用', () => {
  let state = activityProjectionDefinition.init(undefined, 0)
  assert.deepEqual(state, { lastEventAt: null, failure: null, openTurn: null, runningJobs: [] })
  state = foldActivity(state, { type: 'step/start', time: 100 })
  state = foldActivity(state, { type: 'assistant/message', time: 250 })
  assert.equal(state.lastEventAt, 250)
  // 旧时间或相等时间保持引用不变
  assert.equal(foldActivity(state, { type: 'tool/result', time: 249 }), state)
  assert.equal(foldActivity(state, { type: 'tool/result', time: 250 }), state)
  // 设置切换、inbox 变更与未分类事件不推进
  for (const type of [
    'model/selection', 'sandbox/mode', 'session/title', 'agent/inbox/spliced',
    'workspace/changes', 'future/unknown-type',
  ]) {
    assert.equal(foldActivity(state, { type, time: 900 }), state, type)
  }
  assert.equal(foldActivity(state, { type: 'user/message', time: 900 }).lastEventAt, 900)
})

test('foldActivity 回合状态与后台任务：失败记录、正常结束清空、job 跨回合存活', () => {
  let state = { lastEventAt: 100, failure: null, openTurn: 1, runningJobs: [] }
  state = foldActivity(state, { type: 'job/registered', time: 120, data: { jobId: 'pwsh-1' } })
  assert.equal(foldActivity(state, { type: 'job/registered', time: 120, data: { jobId: 'pwsh-1' } }), state)
  state = foldActivity(state, {
    type: 'turn/end', time: 150, data: { turn: 1, reason: { kind: 'error', error: { message: 'x', code: 'RATE_LIMIT' } } },
  })
  assert.deepEqual(state.failure, { turn: 1, kind: 'error', code: 'RATE_LIMIT' })
  assert.equal(state.openTurn, null)
  assert.deepEqual(state.runningJobs, ['pwsh-1'], '回合结束不清除仍在跑的后台任务')

  state = foldActivity(state, { type: 'turn/start', time: 200, data: { turn: 2 } })
  assert.equal(state.failure, null)
  assert.equal(state.openTurn, 2)

  state = foldActivity(state, { type: 'turn/end', time: 220, data: { turn: 2, reason: { kind: 'completed' } } })
  assert.equal(state.failure, null)
  assert.equal(state.openTurn, null)
  state = foldActivity(state, { type: 'job/settled', time: 250, data: { jobId: 'pwsh-1' } })
  assert.deepEqual(state.runningJobs, [])
})

test('session/end-seed：fork inherited 清除继承的回合与 job，冷恢复只清崩溃遗留 job', () => {
  const inherited = { lastEventAt: 500, failure: { turn: 3, kind: 'error', code: 'PI_AI_ERROR' }, openTurn: 4, runningJobs: ['pwsh-1'] }
  assert.deepEqual(
    foldActivity(inherited, { type: 'session/end-seed', time: 600, data: { inherited: true } }),
    { lastEventAt: 500, failure: null, openTurn: null, runningJobs: [] },
  )
  // 冷恢复（非 fork）保留自己的 failure/openTurn，但清掉不跨进程存活的 runningJobs
  assert.deepEqual(
    foldActivity(inherited, { type: 'session/end-seed', time: 600, data: {} }),
    { lastEventAt: 500, failure: { turn: 3, kind: 'error', code: 'PI_AI_ERROR' }, openTurn: 4, runningJobs: [] },
  )
  // 无遗留 job 的冷恢复标记保持原引用且不推进时间
  const clean = { lastEventAt: 500, failure: { turn: 3, kind: 'error' }, openTurn: null, runningJobs: [] }
  assert.equal(foldActivity(clean, { type: 'session/end-seed', time: 600, data: {} }), clean)
})

test('abortFromTurnEnd 与 parseActivity 边界', () => {
  for (const [reason, expected] of [
    [{ kind: 'completed' }, null],
    [{ kind: 'max-tokens' }, null],
    [{ kind: 'aborted', reason: { kind: 'user' } }, null],
    [{ kind: 'aborted', reason: { kind: 'parent' } }, null],
    [{ kind: 'aborted', reason: { kind: 'hook', reason: 'signed-out' } }, { turn: 7, kind: 'aborted', cause: 'hook' }],
    [{ kind: 'error', error: { message: 'boom', code: 'UNKNOWN' } }, { turn: 7, kind: 'error', code: 'UNKNOWN' }],
    [{ kind: 'interrupted' }, { turn: 7, kind: 'interrupted' }],
  ]) {
    assert.deepEqual(abortFromTurnEnd({ turn: 7, reason }), expected, JSON.stringify(reason))
  }
  assert.equal(abortFromTurnEnd(undefined), null)
  assert.equal(abortFromTurnEnd({ turn: 7 }), null)

  assert.deepEqual(parseActivity({ lastEventAt: 5 }), { lastEventAt: 5, failure: null, openTurn: null, runningJobs: [] })
  assert.throws(() => parseActivity(null))
  assert.throws(() => parseActivity({ lastEventAt: '5' }))
  assert.throws(() => parseActivity({ failure: { turn: 0, kind: 'error' } }))
  assert.throws(() => parseActivity({ runningJobs: [''] }))
})

test('投影读取与行时间/异常展示口径', () => {
  assert.equal(runningJobCount({ runningJobs: ['bash-1', '', 'bash-1'] }), 1)
  assert.deepEqual(abortOf({ lastEventAt: 1, failure: { turn: 3, kind: 'error', code: 'AUTH' }, openTurn: 4 }), {
    turn: 3, kind: 'error', code: 'AUTH',
  })
  assert.deepEqual(abortOf({ lastEventAt: 1, failure: null, openTurn: 4 }), { turn: 4, kind: 'interrupted' })

  assert.equal(sessionUpdatedAt(activityRow('a')), LATEST_STEP)
  assert.equal(sessionUpdatedAt(row('a', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: TURN_START - 1 } } })), TURN_START)

  const failed = row('a', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: 1, failure: { turn: 3, kind: 'error' }, openTurn: null } } })
  assert.deepEqual(sessionAbortOf(failed), { turn: 3, kind: 'error' })
  assert.equal(sessionAbortOf(failed, true), undefined, '运行中不展示上一轮异常')
})

test('snapshotRecencyRanks 悬停冻结：已有会话锁定名次，新建会话按实时时间参与排序', () => {
  const summaries = {
    a: activityRow('a', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP } } }),
    b: activityRow('b', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP + 100 } } }),
  }
  const frozen = snapshotRecencyRanks(list([summaries.a, summaries.b]))
  summaries.a = activityRow('a', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: LATEST_STEP + 200 } } })
  assert.deepEqual(orderByRecency(['a', 'b'], summaries), ['a', 'b'])
  assert.deepEqual(orderByRecency(['a', 'b'], summaries, frozenRankLookup(frozen)), ['b', 'a'])

  // 快照之后新建的会话使用实时时间
  summaries.fresh = row('fresh', { updatedAt: LATEST_STEP + 300 })
  assert.deepEqual(orderByRecency(['a', 'b', 'fresh'], summaries, frozenRankLookup(frozen)), ['fresh', 'b', 'a'])
})

test('工作组认领、组间合排、空项目过滤与未分组隔离', () => {
  const summaries = list([row('kept'), activityRow('moved'), row('loose')])
  const workspaces = [workspace('w1', ['kept', 'moved'])]
  const profiles = [{ id: 'p1', name: 'P', root: 'D:/p', sessionIds: ['moved'] }]
  const rowState = { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' }
  const groups = deriveGroups(summaries, workspaces, rowState, new Map(), { expandedGroups: ['profile:p1', 'w1', ''] }, profiles, ['w1', 'profile:p1'])
  assert.deepEqual(groups.map(g => g.key), ['w1', 'profile:p1', ''])
  assert.deepEqual(groups[0].sessions.map(s => s.id), ['kept'])
  assert.deepEqual(groups[1].sessions.map(s => s.id), ['moved'])
  assert.deepEqual(groups[2].sessions.map(s => s.id), ['loose'])

  // 工作区被筛选隐藏时，被工作组认领的会话仍不得掉进未分组
  const filtered = { ...summaries, ids: ['moved'], byId: { moved: summaries.byId.moved } }
  assert.deepEqual(
    deriveGroups(filtered, [], rowState, new Map(), { expandedGroups: ['profile:p1'] }, profiles).map(g => g.key),
    ['profile:p1'],
  )

  // 组间排序：工作区只算未被认领的行，无算数成员的组垫底
  const claimed = new Set(['moved'])
  assert.equal(newestGroupRecency(['kept', 'moved'], summaries.byId, id => !claimed.has(id)), TURN_START)
  assert.equal(newestGroupRecency(['moved'], summaries.byId, id => !claimed.has(id)), Number.NEGATIVE_INFINITY)

  const orderInput = [
    { key: 'w1', memberIds: ['kept'], counts: () => true },
    { key: 'profile:p1', memberIds: ['moved'], counts: () => true },
    { key: 'w2', memberIds: ['moved'], counts: id => !claimed.has(id) },
    { key: 'profile:p2', memberIds: [], counts: () => true },
  ]
  assert.deepEqual(orderGroupsByRecency(orderInput, summaries.byId), ['profile:p1', 'w1', 'w2', 'profile:p2'])

  // 空项目过滤只留画得出行的组并保序
  const projectGroups = [
    { key: 'w1', sessionIds: ['kept'] },
    { key: 'profile:p1', sessionIds: ['moved'] },
    { key: 'w2', sessionIds: [] },
  ]
  assert.deepEqual(dropEmptyProjectGroups(projectGroups, id => id === 'kept').map(g => g.key), ['w1'])
})

test('侧栏行派生：side 会话隐藏、主视图落到父行、行目录跟随工作目录投影', () => {
  // 主视图是子代理或 side 会话时高亮其父行；缺父时停在会话自身。
  assert.equal(
    currentRowSessionId(list([row('p'), row('c', { origin: 'subagent', parentId: 'p', retainedBy: { mainView: 1 } })])),
    'p',
  )
  assert.equal(
    currentRowSessionId(list([row('p'), row('s', { origin: 'side', parentId: 'p', retainedBy: { mainView: 1 } })])),
    'p',
  )
  assert.equal(
    currentRowSessionId(list([row('c', { origin: 'subagent', parentId: 'missing', retainedBy: { mainView: 1 } })])),
    'c',
  )

  // side 会话与子代理会话都不进组行；行目录取工作目录投影，没有投影时回退会话头 cwd。
  const groups = deriveGroups(
    list([
      row('p', { cwd: 'D:/orig', projectionValues: { workingDirectory: 'D:/checkout' } }),
      row('s', { origin: 'side', parentId: 'p' }),
    ]),
    [workspace('w1', ['p', 's'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    new Map(),
    { expandedGroups: ['w1'] },
  )
  assert.deepEqual(groups[0].sessions.map(session => session.id), ['p'])
  assert.equal(groups[0].sessions[0].cwd, 'D:/checkout')
  assert.equal(
    deriveFlat(
      list([row('p', { cwd: 'D:/orig' })]),
      ['p'],
      { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
      new Map(),
    )[0].cwd,
    'D:/orig',
  )
})

test('已读异常中止：回合号不小于故障回合时清除红点，新回合故障重新亮起', () => {
  const failed = row('a', { projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: 1, failure: { turn: 3, kind: 'error' }, openTurn: null } } })
  const run = seenAborts => deriveGroups(
    list([failed]), [workspace('w1', ['a'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default', seenAborts },
    new Map(), { expandedGroups: ['w1'] },
  )[0]
  assert.equal(run(new Map([['a', 3]])).sessions[0].abort, undefined)
  assert.equal(run(new Map([['a', 3]])).status.aborted, 0)
  assert.deepEqual(run(new Map([['a', 2]])).sessions[0].abort, { turn: 3, kind: 'error' })
  assert.equal(run(new Map([['a', 2]])).status.aborted, 1)
})
