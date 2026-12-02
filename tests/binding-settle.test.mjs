// 跨页面绑定自愈：判定「列表里出现、快照里还没绑定、重试次数没用完」的会话。
// 这里只测判定与记账（合并重读的调度在浏览区组件里），覆盖：新会话取出、已绑定跳过、
// 同一会话最多两次重试、输入顺序保持、次数集合被就地累加。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BINDING_SETTLE_ATTEMPTS, BINDING_SETTLE_MS, takeUnsettledSessions,
} from '../src/client/profiles/settle.ts'

test('新出现的未绑定会话被取出，最多重试两次', () => {
  const attempts = new Map()
  const bound = {}
  assert.deepEqual(takeUnsettledSessions(['s1', 's2'], bound, attempts), ['s1', 's2'])
  assert.deepEqual(takeUnsettledSessions(['s1', 's2'], bound, attempts), ['s1', 's2'], '第一次重读后仍未绑定，允许再试一次')
  assert.deepEqual(takeUnsettledSessions(['s1', 's2'], bound, attempts), [], '次数用完就停')
  assert.deepEqual([...attempts].sort(), [['s1', BINDING_SETTLE_ATTEMPTS], ['s2', BINDING_SETTLE_ATTEMPTS]])
})

test('已有绑定的会话不触发重读，也不占次数', () => {
  const attempts = new Map()
  assert.deepEqual(
    takeUnsettledSessions(['bound', 'loose'], { bound: 'ws_a' }, attempts),
    ['loose'],
  )
  assert.deepEqual([...attempts.keys()], ['loose'])
})

test('次数在会话中途绑上后保留，不影响别的会话', () => {
  const attempts = new Map()
  takeUnsettledSessions(['a', 'b'], {}, attempts)
  assert.deepEqual(takeUnsettledSessions(['a', 'b'], { a: 'ws_a' }, attempts), ['b'])
})

test('记账不因输入里重复出现而多算', () => {
  const attempts = new Map()
  assert.deepEqual(takeUnsettledSessions(['dup', 'dup'], {}, attempts), ['dup'])
  assert.equal(attempts.get('dup'), 1)
})

test('空列表与全已处理都不排重读', () => {
  const attempts = new Map([['only', BINDING_SETTLE_ATTEMPTS]])
  assert.deepEqual(takeUnsettledSessions([], {}, attempts), [])
  assert.deepEqual(takeUnsettledSessions(['only'], {}, attempts), [])
})

test('等待窗口与次数上限都是正数', () => {
  assert.ok(Number.isFinite(BINDING_SETTLE_MS) && BINDING_SETTLE_MS > 0)
  assert.ok(Number.isInteger(BINDING_SETTLE_ATTEMPTS) && BINDING_SETTLE_ATTEMPTS > 0)
})
