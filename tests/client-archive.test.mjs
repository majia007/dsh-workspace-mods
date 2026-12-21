// 「快速归档」的候选挑选：阈值解析与「最后活动早于 cutoff」的筛选、置顶排除与整栏归档的
// 名单并集。候选会话由浏览区的快照现算（WorkspaceBrowser 的 archiveSessionsOf），
// 菜单入口与弹窗接线在 scripts/harness.mjs 与真机核对里。
import test from 'node:test'
import assert from 'node:assert/strict'
import { countStalePinnedSessions, DAY_MS, MAX_ARCHIVE_DAYS, parseDays, selectStaleSessions, unionSessionIds } from '../src/client/archive/select.ts'

test('parseDays 只认 1..999 的整数', () => {
  assert.equal(parseDays('30'), 30)
  assert.equal(parseDays(' 7 '), 7)
  assert.equal(parseDays('999'), MAX_ARCHIVE_DAYS)
  for (const bad of ['', '   ', '0', '1000', '2.5', '-3', 'abc', '1e2']) {
    assert.equal(parseDays(bad), null, `${JSON.stringify(bad)} 应判为无效`)
  }
})

test('selectStaleSessions 只留最后活动早于 cutoff 的候选（保持传入顺序）', () => {
  const now = 1_700_000_000_000
  const candidates = [
    { sessionId: 'old', title: '旧会话', lastActivityAt: now - 40 * DAY_MS },
    { sessionId: 'edge', title: '刚好 30 天', lastActivityAt: now - 30 * DAY_MS },
    { sessionId: 'new', title: '今天', lastActivityAt: now - DAY_MS },
    { sessionId: 'older', title: '更旧', lastActivityAt: now - 120 * DAY_MS },
  ]
  assert.deepEqual(selectStaleSessions(candidates, 30, now).map(item => item.sessionId), ['old', 'older'])
  assert.deepEqual(selectStaleSessions(candidates, 90, now).map(item => item.sessionId), ['older'])
  assert.deepEqual(selectStaleSessions(candidates, 365, now), [])
})

test('selectStaleSessions 排除已置顶会话（哪怕很久没动），countStalePinnedSessions 只数超阈值的置顶', () => {
  const now = 1_700_000_000_000
  const candidates = [
    { sessionId: 'pinned-old', title: '置顶的旧会话', lastActivityAt: now - 40 * DAY_MS, pinned: true },
    { sessionId: 'old', title: '旧会话', lastActivityAt: now - 40 * DAY_MS },
    { sessionId: 'pinned-new', title: '置顶的新会话', lastActivityAt: now - DAY_MS, pinned: true },
  ]
  assert.deepEqual(selectStaleSessions(candidates, 30, now).map(item => item.sessionId), ['old'])
  assert.equal(countStalePinnedSessions(candidates, 30, now), 1)
  assert.equal(countStalePinnedSessions(candidates, 0, now), 0)
})

test('selectStaleSessions 对无效阈值返回空表（不猜）', () => {
  const candidates = [{ sessionId: 'old', title: '', lastActivityAt: 0 }]
  assert.deepEqual(selectStaleSessions(candidates, 0, 1_000), [])
  assert.deepEqual(selectStaleSessions(candidates, -1, 1_000), [])
  assert.deepEqual(selectStaleSessions(candidates, 1.5, 1_000), [])
})

test('unionSessionIds 去重并保持首次出现的顺序（整栏归档）', () => {
  // 工作组绑定的会话同时出现在工作区名单里：不去重会让弹窗数量与行数对不上。
  assert.deepEqual(
    unionSessionIds(['a', 'b'], ['b', 'c'], [], ['a', 'd']),
    ['a', 'b', 'c', 'd'],
  )
  assert.deepEqual(unionSessionIds(), [])
})