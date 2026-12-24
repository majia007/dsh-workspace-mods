// 会话间消息滑动窗口限流：放行/拒绝/滑出过期、方向独立、运行期改配置即时生效。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSendLimiter } from '../src/host/send-limiter.ts'

test('窗口内达上限后拒绝，最早记录滑出后补位', () => {
  let clock = 0
  const limiter = createSendLimiter(() => ({ windowSeconds: 10, maxMessages: 3 }), () => clock)
  assert.equal(limiter.check('a', 'b').ok, true)
  clock = 1_000
  assert.equal(limiter.check('a', 'b').ok, true)
  clock = 2_000
  assert.equal(limiter.check('a', 'b').ok, true)
  const denied = limiter.check('a', 'b')
  assert.equal(denied.ok, false)
  assert.equal(denied.windowSeconds, 10)
  assert.equal(denied.maxMessages, 3)

  clock = 10_001
  assert.equal(limiter.check('a', 'b').ok, true)
  assert.equal(limiter.check('a', 'b').ok, false)
  clock = 11_001
  assert.equal(limiter.check('a', 'b').ok, true)
})

test('方向与会话对独立，且运行期配置变更即时生效', () => {
  let config = { windowSeconds: 60, maxMessages: 1 }
  const limiter = createSendLimiter(() => config, () => 0)
  assert.equal(limiter.check('a', 'b').ok, true)
  assert.equal(limiter.check('a', 'b').ok, false)
  assert.equal(limiter.check('b', 'a').ok, true)
  assert.equal(limiter.check('c', 'b').ok, true)

  config = { windowSeconds: 60, maxMessages: 2 }
  assert.equal(limiter.check('a', 'b').ok, true)
  assert.equal(limiter.check('a', 'b').ok, false)
})
