// 会话间消息的配置与限流：归一化、表单脏检查、滑动窗口的放行/拒绝/过期。
// 纯函数直读 src；工具层与路由另有测试。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_MESSAGING, MESSAGING_MAX_MAX, MESSAGING_WINDOW_MAX, messagingDraftDiffers, normalizeMessaging,
} from '../src/messaging.ts'
import { createSendLimiter } from '../src/host/send-limiter.ts'

test('归一化：缺省用默认值，越界夹紧，小数取整，坏值回落', () => {
  assert.deepEqual(normalizeMessaging(undefined), DEFAULT_MESSAGING)
  assert.deepEqual(normalizeMessaging({}), DEFAULT_MESSAGING)
  assert.deepEqual(normalizeMessaging({ windowSeconds: 0, maxMessages: 0 }), {
    windowSeconds: 1, maxMessages: 1, readMode: 'body', readLimit: 20,
  })
  assert.deepEqual(normalizeMessaging({ windowSeconds: 99999, maxMessages: 99999 }), {
    windowSeconds: MESSAGING_WINDOW_MAX,
    maxMessages: MESSAGING_MAX_MAX,
    readMode: 'body',
    readLimit: 20,
  })
  assert.deepEqual(normalizeMessaging({ windowSeconds: 9.8, maxMessages: 12.3 }), {
    windowSeconds: 9, maxMessages: 12, readMode: 'body', readLimit: 20,
  })
  assert.deepEqual(normalizeMessaging({ windowSeconds: 'x', maxMessages: Number.NaN }), DEFAULT_MESSAGING)
  assert.deepEqual(normalizeMessaging({ readMode: 'full', readLimit: 999 }), {
    windowSeconds: 60, maxMessages: 30, readMode: 'full', readLimit: 100,
  })
  assert.deepEqual(normalizeMessaging({ readMode: 'bogus', readLimit: 0 }), {
    windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 1,
  })
})

test('表单脏检查：只有草稿与已保存值不同才算改动', () => {
  const saved = { windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 }
  assert.equal(messagingDraftDiffers({ windowSeconds: '60', maxMessages: '30' }, saved), false)
  assert.equal(messagingDraftDiffers({ windowSeconds: ' 60 ', maxMessages: ' 30 ' }, saved), false)
  assert.equal(messagingDraftDiffers({ windowSeconds: '61', maxMessages: '30' }, saved), true)
  assert.equal(messagingDraftDiffers({ windowSeconds: '60', maxMessages: '31' }, saved), true)
  assert.equal(messagingDraftDiffers({ windowSeconds: '60', maxMessages: '30', readMode: 'full', readLimit: '20' }, saved), true)
  assert.equal(messagingDraftDiffers({ windowSeconds: '60', maxMessages: '30', readMode: 'body', readLimit: '21' }, saved), true)
})

test('限流：窗口内达到上限后拒绝，最早一条滑出窗口后补位', () => {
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
  // 到 10_001 时 t=0 那条滑出，t=1_000 与 t=2_000 仍在窗口内：补一位后又满。
  clock = 10_001
  assert.equal(limiter.check('a', 'b').ok, true)
  assert.equal(limiter.check('a', 'b').ok, false)
  // 再滑过一秒，t=1_000 也出去，恢复一个名额。
  clock = 11_001
  assert.equal(limiter.check('a', 'b').ok, true)
})

test('限流：方向与会话对相互独立', () => {
  const clock = 0
  const limiter = createSendLimiter(() => ({ windowSeconds: 60, maxMessages: 1 }), () => clock)
  assert.equal(limiter.check('a', 'b').ok, true)
  assert.equal(limiter.check('a', 'b').ok, false)
  // 反向、以及第三方的同一对不受影响
  assert.equal(limiter.check('b', 'a').ok, true)
  assert.equal(limiter.check('c', 'b').ok, true)
})

test('限流：配置运行期变化立即按新值判定', () => {
  let config = { windowSeconds: 60, maxMessages: 2 }
  const clock = 0
  const limiter = createSendLimiter(() => config, () => clock)
  assert.equal(limiter.check('a', 'b').ok, true)
  assert.equal(limiter.check('a', 'b').ok, true)
  assert.equal(limiter.check('a', 'b').ok, false)
  config = { windowSeconds: 60, maxMessages: 3 }
  assert.equal(limiter.check('a', 'b').ok, true)
})
