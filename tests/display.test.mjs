// 侧栏显示规则：默认最多显示条数与早于 N 小时自动折叠（7 种注意力态豁免）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { visibleSessionRows } from '../src/display.ts'

const NOW = Date.parse('2026-12-02T10:00:00Z')
const HOUR = 60 * 60 * 1000

const node = (over = {}) => ({
  id: 's1', title: '', blank: false, running: false,
  runningSubagentCount: 0, runningJobCount: 0, completed: false,
  pinned: false, archived: false, updatedAt: NOW, ...over,
})

const context = (over = {}) => ({
  current: undefined, revealSessionId: undefined, draftIds: new Set(), now: NOW, ...over,
})

test('默认最多显示：只数非空白行，空白行始终可见', () => {
  const sessions = [
    node({ id: 'blank', blank: true }),
    node({ id: 's1', updatedAt: NOW - 1 * HOUR }),
    node({ id: 's2', updatedAt: NOW - 2 * HOUR }),
    node({ id: 's3', updatedAt: NOW - 3 * HOUR }),
  ]
  const visible = visibleSessionRows(sessions, 1, { visibleLimit: 1, collapseHours: 0 }, context(), false)
  assert.deepEqual(visible.rows.map(row => row.id), ['blank', 's1'])
  assert.equal(visible.hiddenCount, 2)
})

test('自动折叠：早于阈值且无注意力的行收起，展开后恢复；条数与时间叠加先水位后时间', () => {
  const sessions = [
    node({ id: 's1', updatedAt: NOW - 1 * HOUR }),
    node({ id: 's2', updatedAt: NOW - 30 * HOUR }),
    node({ id: 's3', updatedAt: NOW - 2 * HOUR }),
  ]
  const config = { visibleLimit: 2, collapseHours: 24 }
  const collapsed = visibleSessionRows(sessions, 2, config, context(), false)
  assert.deepEqual(collapsed.rows.map(row => row.id), ['s1'])
  assert.equal(collapsed.hiddenCount, 2)

  const expanded = visibleSessionRows(sessions, 2, config, context(), true)
  assert.deepEqual(expanded.rows.map(row => row.id), ['s1', 's2'])
  assert.equal(expanded.hiddenCount, 1)
  assert.deepEqual(visibleSessionRows(sessions, 10, config, context(), true).rows.map(row => row.id), ['s1', 's2', 's3'])
})

test('自动折叠：7 种注意力态（运行中/等用户/草稿/当前/露出/异常/完成）不被时间阈值收起', () => {
  const old = NOW - 30 * HOUR
  const sessions = [
    node({ id: 'running', updatedAt: old, running: true }),
    node({ id: 'pending', updatedAt: old, pendingInteraction: 'question' }),
    node({ id: 'draft', updatedAt: old }),
    node({ id: 'current', updatedAt: old }),
    node({ id: 'reveal', updatedAt: old }),
    node({ id: 'aborted', updatedAt: old, abort: { turn: 1, at: old } }),
    node({ id: 'completed', updatedAt: old, completed: true }),
  ]
  const visible = visibleSessionRows(sessions, 10, { visibleLimit: 10, collapseHours: 1 }, context({
    current: 'current', revealSessionId: 'reveal', draftIds: new Set(['draft']),
  }), false)
  assert.deepEqual(visible.rows.map(row => row.id), ['running', 'pending', 'draft', 'current', 'reveal', 'aborted', 'completed'])
  assert.equal(visible.hiddenCount, 0)
})
