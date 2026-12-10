// The Workspace header summarizes what its group hides (activity spinner,
// waiting, completion and abnormal-ending counts). The derivation sees every
// member even while a group is folded, so it owns that summary; this lane covers
// the pure function and the derivation's use of it on the TypeScript sources.
// The summary also carries per-member entries (session id + row time / turn)
// so the header's mark-read button can acknowledge the whole group at once.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ACTIVITY_PROJECTION_KEY } from '../src/activity.ts'
import { deriveGroups, groupStatusSummary } from '../src/client/tree.ts'

/** Session list row with the fields the derivation reads. */
function row(id, over = {}) {
  return { id, title: id, displayTitle: id, running: false, retainedBy: {}, blank: false, updatedAt: 1, ...over }
}

/** One workspace over the given session ids. */
function workspace(workspaceId, sessionIds) {
  return { workspaceId, path: `D:/${workspaceId}`, title: workspaceId, createdAt: '2026-01-01T00:00:00.000Z', sessionIds }
}

/** Status fact per session; the harness reports whatever the case needs. */
function status(statuses) {
  return new Map(Object.entries(statuses))
}

function list(rows) {
  return { phase: 'ready', ids: rows.map(r => r.id), byId: Object.fromEntries(rows.map(r => [r.id, r])), projectionsBySession: {} }
}

function derive(over = {}) {
  const input = {
    list: list([row('run'), row('asks'), row('done')]),
    workspaces: [workspace('w1', ['run', 'asks', 'done'])],
    rowState: { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    statuses: status({
      run: { running: true, pendingInteraction: undefined, completionUnread: false },
      asks: { running: false, pendingInteraction: { key: 'k', kind: 'question', sessionId: 'asks' }, completionUnread: false },
      done: { running: false, pendingInteraction: undefined, completionUnread: true },
    }),
    expandedGroups: [],
    ...over,
  }
  return deriveGroups(input.list, input.workspaces, input.rowState, input.statuses, {
    expandedGroups: input.expandedGroups,
  })
}

test('the summary counts live work, owed answers, and unopened completions', () => {
  assert.deepEqual(
    groupStatusSummary([
      { id: 'a', running: true, runningSubagentCount: 0, runningJobCount: 0, completed: false, archived: false },
      { id: 'b', running: false, runningSubagentCount: 1, runningJobCount: 0, completed: false, archived: false },
      { id: 'c', running: false, runningSubagentCount: 0, runningJobCount: 0, completed: false, pendingInteraction: 'question', archived: false },
      { id: 'd', running: false, runningSubagentCount: 0, runningJobCount: 0, completed: true, archived: false, updatedAt: 5 },
    ]),
    { running: 1, backgroundRunning: 1, waiting: 1, completed: 1, aborted: 0, completedEntries: [['d', 5]], abortedEntries: [] },
  )
})

test('abnormally ended members are counted separately from completions', () => {
  assert.deepEqual(
    groupStatusSummary([
      { id: 'a', running: false, runningSubagentCount: 0, runningJobCount: 0, completed: false, archived: false, abort: { turn: 1, kind: 'error' } },
      { id: 'b', running: false, runningSubagentCount: 0, runningJobCount: 0, completed: false, archived: false, abort: { turn: 2, kind: 'interrupted' } },
      { id: 'c', running: false, runningSubagentCount: 0, runningJobCount: 0, completed: false, archived: false },
      // 失败的那一轮同样会置 completionUnread;计数上红点顶替绿点不双计,
      // 但一键已读的条目两边都要带:只清红边会留下绿徽标。
      { id: 'd', running: false, runningSubagentCount: 0, runningJobCount: 0, completed: true, archived: false, updatedAt: 9, abort: { turn: 3, kind: 'error' } },
    ]),
    {
      running: 0, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 3,
      completedEntries: [['d', 9]], abortedEntries: [['a', 1], ['b', 2], ['d', 3]],
    },
  )
})

test('archived members never advertise state: their rows cannot be opened', () => {
  assert.deepEqual(
    groupStatusSummary([
      { id: 'a', running: true, runningSubagentCount: 0, runningJobCount: 0, completed: true, archived: true, updatedAt: 5 },
      { id: 'b', running: false, runningSubagentCount: 0, runningJobCount: 0, completed: false, archived: true, abort: { turn: 1, kind: 'error' } },
    ]),
    { running: 0, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] },
  )
})

test('a folded group still reports its members', () => {
  const [folded] = derive()
  assert.deepEqual(folded.sessions, [])
  assert.deepEqual(folded.status, { running: 1, backgroundRunning: 0, waiting: 1, completed: 1, aborted: 0, completedEntries: [['done', 1]], abortedEntries: [] })
})

test('an expanded group renders its rows and keeps the same summary', () => {
  const [expanded] = derive({ expandedGroups: ['w1'] })
  assert.equal(expanded.sessions.length, 3)
  assert.deepEqual(expanded.status, { running: 1, backgroundRunning: 0, waiting: 1, completed: 1, aborted: 0, completedEntries: [['done', 1]], abortedEntries: [] })
})

test('a running direct child counts as background work on its parent group', () => {
  const parent = row('parent')
  const withChild = list([parent])
  withChild.byId.child = row('child')
  withChild.projectionsBySession.parent = { values: { subagentCatalog: [{ id: 'child' }] } }
  const [group] = deriveGroups(
    withChild,
    [workspace('w1', ['parent'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    status({ child: { running: true, pendingInteraction: undefined, completionUnread: false } }),
    { expandedGroups: [] },
  )
  assert.deepEqual(group.status, { running: 0, backgroundRunning: 1, waiting: 0, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] })
})

test("a member's registered background task counts as background work", () => {
  // 宿主给每次 shell 调用都登记 job(前台调用也在册),所以「还有未结算的登记」只
  // 在会话自身回合停着时才读成后台活动;汇总与行、搜索行同一口径。
  assert.deepEqual(
    groupStatusSummary([
      { id: 'a', running: false, runningSubagentCount: 0, runningJobCount: 2, completed: false, archived: false },
      { id: 'b', running: false, runningSubagentCount: 1, runningJobCount: 1, completed: false, archived: false },
      { id: 'c', running: true, runningSubagentCount: 0, runningJobCount: 1, completed: false, archived: false },
    ]),
    { running: 1, backgroundRunning: 2, waiting: 0, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] },
  )
})

test("the session's own loop outranks its background subagents in the summary", () => {
  assert.deepEqual(
    groupStatusSummary([
      { id: 'a', running: true, runningSubagentCount: 2, runningJobCount: 0, completed: false, archived: false },
    ]),
    { running: 1, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] },
  )
})

test('an archived member dropped by the filter does not reach the summary', () => {
  const [group] = derive({
    rowState: { pinnedSessionIds: [], archivedSessionIds: ['done'], archivedFilter: 'default' },
  })
  assert.deepEqual(group.status, { running: 1, backgroundRunning: 0, waiting: 1, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] })
})

test('archived members stay out even when the filter shows their rows', () => {
  const [group] = derive({
    rowState: { pinnedSessionIds: [], archivedSessionIds: ['done'], archivedFilter: 'show' },
    expandedGroups: ['w1'],
  })
  assert.equal(group.sessions.some(node => node.id === 'done'), true)
  assert.deepEqual(group.status, { running: 1, backgroundRunning: 0, waiting: 1, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] })
})

test('a folded group advertises an unread abnormal ending from its projection value', () => {
  const failed = row('failed', {
    projectionValues: { [ACTIVITY_PROJECTION_KEY]: { lastEventAt: 2, failure: { turn: 2, kind: 'error', code: 'AUTH' }, openTurn: null } },
  })
  const [group] = deriveGroups(
    list([failed]),
    [workspace('w1', ['failed'])],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    status({ failed: { running: false, pendingInteraction: undefined, completionUnread: false } }),
    { expandedGroups: [] },
  )
  assert.deepEqual(group.status, { running: 0, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 1, completedEntries: [], abortedEntries: [['failed', 2]] })
})

test('the ungrouped bucket summarizes loose sessions too', () => {
  const groups = deriveGroups(
    list([row('loose')]),
    [],
    { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
    status({ loose: { running: true, pendingInteraction: undefined, completionUnread: false } }),
    { expandedGroups: [] },
  )
  assert.equal(groups.length, 1)
  assert.equal(groups[0].workspaceId, undefined)
  assert.deepEqual(groups[0].status, { running: 1, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] })
})

test('a locally seen completion leaves the summary until the row time advances', () => {
  // 组行一键已读按行时间记已读:行时间停在已读点上时不再是未读,推进后重新亮起。
  const [seenGroup] = derive({
    rowState: {
      pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default',
      seenCompletions: new Map([['done', 1]]),
    },
  })
  assert.deepEqual(seenGroup.status, {
    running: 1, backgroundRunning: 0, waiting: 1, completed: 0, aborted: 0,
    completedEntries: [], abortedEntries: [],
  })
  const [again] = deriveGroups(
    list([row('done', { updatedAt: 2 })]),
    [workspace('w1', ['done'])],
    {
      pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default',
      seenCompletions: new Map([['done', 1]]),
    },
    status({ done: { running: false, pendingInteraction: undefined, completionUnread: true } }),
    { expandedGroups: [] },
  )
  assert.deepEqual(again.status, {
    running: 0, backgroundRunning: 0, waiting: 0, completed: 1, aborted: 0,
    completedEntries: [['done', 2]], abortedEntries: [],
  })
})
