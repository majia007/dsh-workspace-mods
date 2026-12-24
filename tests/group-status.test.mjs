// 工作区组头汇总核心边界：运行优先于后台、异常中止顶替完成计数但保留两边一键已读条目、归档不参与汇总。
import test from 'node:test'
import assert from 'node:assert/strict'
import { groupStatusSummary } from '../src/client/tree.ts'

const member = (id, over = {}) => ({
  id, running: false, runningSubagentCount: 0, runningJobCount: 0,
  completed: false, archived: false, updatedAt: 1, ...over,
})

test('运行中优先于后台（子代理/后台任务），独立计数等待与完成', () => {
  assert.deepEqual(
    groupStatusSummary([
      member('run-with-bg', { running: true, runningSubagentCount: 2, runningJobCount: 1 }),
      member('bg-sub', { runningSubagentCount: 1 }),
      member('bg-job', { runningJobCount: 2 }),
      member('bg-both', { runningSubagentCount: 1, runningJobCount: 1 }),
      member('wait', { pendingInteraction: 'question' }),
      member('done', { completed: true, updatedAt: 5 }),
    ]),
    {
      running: 1, backgroundRunning: 3, waiting: 1, completed: 1, aborted: 0,
      completedEntries: [['done', 5]], abortedEntries: [],
    },
  )
})

test('异常中止顶替完成计数不双计，但两边条目均保留以便一键已读全清', () => {
  assert.deepEqual(
    groupStatusSummary([
      member('err', { abort: { turn: 1, kind: 'error' } }),
      member('int', { abort: { turn: 2, kind: 'interrupted' } }),
      member('both', { completed: true, updatedAt: 9, abort: { turn: 3, kind: 'error' } }),
    ]),
    {
      running: 0, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 3,
      completedEntries: [['both', 9]],
      abortedEntries: [['err', 1], ['int', 2], ['both', 3]],
    },
  )
})

test('已归档成员即使处于运行/完成/异常态也不进入组头汇总', () => {
  assert.deepEqual(
    groupStatusSummary([
      member('a', { running: true, completed: true, archived: true, updatedAt: 5 }),
      member('b', { archived: true, abort: { turn: 1, kind: 'error' } }),
      member('c', { archived: true, pendingInteraction: 'approval' }),
    ]),
    { running: 0, backgroundRunning: 0, waiting: 0, completed: 0, aborted: 0, completedEntries: [], abortedEntries: [] },
  )
})
