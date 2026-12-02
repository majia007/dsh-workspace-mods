// 侧栏显示配置：条数/小时的归一化，以及「默认最多显示 + 早于 N 小时折叠」的可见行规则。
// 纯函数直读 src；渲染层（WorkspaceBrowser 的调用）与 Host 路由另有测试。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_DISPLAY, DISPLAY_HOURS_MAX, DISPLAY_LIMIT_MAX, displayDraftDiffers, normalizeDisplay, visibleSessionRows,
} from '../src/display.ts'

const NOW = Date.parse('2026-12-02T10:00:00Z')
const HOUR = 60 * 60 * 1000

/** 造一条会话行；默认是最新、无注意力。 */
function node(over = {}) {
  return {
    id: 's1',
    title: '',
    blank: false,
    running: false,
    runningSubagentCount: 0,
    runningJobCount: 0,
    completed: false,
    pinned: false,
    archived: false,
    updatedAt: NOW,
    ...over,
  }
}

/** 默认上下文：没有当前/露出会话，没有草稿。 */
function context(over = {}) {
  return { current: undefined, revealSessionId: undefined, draftIds: new Set(), now: NOW, ...over }
}

test('归一化：缺省用默认值，越界夹紧，小数取整，坏值回落', () => {
  assert.deepEqual(normalizeDisplay(undefined), DEFAULT_DISPLAY)
  assert.deepEqual(normalizeDisplay({}), DEFAULT_DISPLAY)
  assert.deepEqual(normalizeDisplay({ visibleLimit: 0, collapseHours: -1 }), { visibleLimit: 1, collapseHours: 0 })
  assert.deepEqual(normalizeDisplay({ visibleLimit: 1000, collapseHours: 999999 }), {
    visibleLimit: DISPLAY_LIMIT_MAX,
    collapseHours: DISPLAY_HOURS_MAX,
  })
  assert.deepEqual(normalizeDisplay({ visibleLimit: 2.9, collapseHours: 7.8 }), { visibleLimit: 2, collapseHours: 7 })
  assert.deepEqual(normalizeDisplay({ visibleLimit: 'x', collapseHours: Number.NaN }), DEFAULT_DISPLAY)
})

test('表单脏检查：只有草稿与已保存值不同才算改动', () => {
  const saved = { visibleLimit: 5, collapseHours: 24 }
  assert.equal(displayDraftDiffers({ visibleLimit: '5', collapseHours: '24' }, saved), false)
  assert.equal(displayDraftDiffers({ visibleLimit: ' 5 ', collapseHours: ' 24 ' }, saved), false)
  assert.equal(displayDraftDiffers({ visibleLimit: '6', collapseHours: '24' }, saved), true)
  assert.equal(displayDraftDiffers({ visibleLimit: '5', collapseHours: '0' }, saved), true)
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

test('自动折叠：早于阈值且无注意力的行收起，展开后恢复', () => {
  const sessions = [
    node({ id: 'fresh', updatedAt: NOW - 2 * HOUR }),
    node({ id: 'old', updatedAt: NOW - 30 * HOUR }),
  ]
  const config = { visibleLimit: 10, collapseHours: 24 }
  const collapsed = visibleSessionRows(sessions, 10, config, context(), false)
  assert.deepEqual(collapsed.rows.map(row => row.id), ['fresh'])
  assert.equal(collapsed.hiddenCount, 1)

  const expanded = visibleSessionRows(sessions, 10, config, context(), true)
  assert.deepEqual(expanded.rows.map(row => row.id), ['fresh', 'old'])
  assert.equal(expanded.hiddenCount, 0)
})

test('自动折叠：运行中/等用户/草稿/当前/露出/异常/完成的行不被时间阈值收起', () => {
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
    current: 'current',
    revealSessionId: 'reveal',
    draftIds: new Set(['draft']),
  }), false)
  assert.deepEqual(visible.rows.map(row => row.id), ['running', 'pending', 'draft', 'current', 'reveal', 'aborted', 'completed'])
  assert.equal(visible.hiddenCount, 0)
})

test('自动折叠与条数同时生效：先按条数水位，再按时间收掉窗口内的老行', () => {
  const sessions = [
    node({ id: 's1', updatedAt: NOW - 1 * HOUR }),
    node({ id: 's2', updatedAt: NOW - 30 * HOUR }),
    node({ id: 's3', updatedAt: NOW - 2 * HOUR }),
  ]
  const visible = visibleSessionRows(sessions, 2, { visibleLimit: 2, collapseHours: 24 }, context(), false)
  // 水位只放前两条；s2 老于阈值被收起，s3 超出水位也不画。
  assert.deepEqual(visible.rows.map(row => row.id), ['s1'])
  assert.equal(visible.hiddenCount, 2)
})
