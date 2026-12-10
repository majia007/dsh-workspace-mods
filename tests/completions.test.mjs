// 已完成未读的「已读」记录:纯逻辑直读 src/client/completions.ts(不加载产物)。
// 覆盖无记录=全部未读(没有首次基线)、坏值回退、行时间单调、无存储与写失败不抛。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SEEN_COMPLETIONS_KEY, ackCompletion, ackCompletions, readSeenCompletions, writeSeenCompletions,
} from '../src/client/completions.ts'

/** 内存版 Storage:只要 getItem/setItem,测试不依赖浏览器。 */
function memoryStorage(initial) {
  const data = new Map(Object.entries(initial ?? {}))
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    dump: () => Object.fromEntries(data),
  }
}

test('an absent record reads as all-unread, with no first-run baseline', () => {
  assert.deepEqual(readSeenCompletions(memoryStorage()), new Map())
})

test('a bad or foreign record reads as all-unread instead of throwing', () => {
  for (const raw of ['not json', 'null', '[]', '{"v":2,"seen":{}}', '{"v":1,"seen":null}', '{"seen":{"a":1}}']) {
    assert.deepEqual(readSeenCompletions(memoryStorage({ [SEEN_COMPLETIONS_KEY]: raw })), new Map(), raw)
  }
})

test('a valid record keeps its acknowledged timestamps and skips unusable entries', () => {
  const raw = JSON.stringify({ v: 1, seen: { a: 3000, b: 0, c: '4000', d: 1.5, e: 5000 } })
  const seen = readSeenCompletions(memoryStorage({ [SEEN_COMPLETIONS_KEY]: raw }))
  assert.deepEqual([...seen], [['a', 3000], ['e', 5000]])
})

test('a written record round-trips', () => {
  const store = memoryStorage()
  writeSeenCompletions(new Map([['a', 4000], ['b', 1000]]), store)
  const raw = JSON.parse(store.dump()[SEEN_COMPLETIONS_KEY])
  assert.deepEqual(raw, { v: 1, seen: { a: 4000, b: 1000 } })
  assert.deepEqual(readSeenCompletions(store), new Map([['a', 4000], ['b', 1000]]))
})

test('acknowledging is monotonic and keeps the reference when already seen', () => {
  const seen = new Map([['a', 3000]])
  assert.equal(ackCompletion(seen, 'a', 3000), seen)
  assert.equal(ackCompletion(seen, 'a', 2000), seen)
  const next = ackCompletion(seen, 'a', 4000)
  assert.notEqual(next, seen)
  assert.equal(next.get('a'), 4000)
  assert.equal(seen.get('a'), 3000, 'the previous map must not be mutated')
  assert.equal(ackCompletion(next, 'b', 1000).get('b'), 1000)
})

test('the group acknowledgement records in bulk without copying when nothing is new', () => {
  const seen = new Map([['a', 3000]])
  assert.equal(ackCompletions(seen, []), seen)
  assert.equal(ackCompletions(seen, [['a', 3000]]), seen)
  assert.deepEqual([...ackCompletions(seen, [['a', 5000], ['b', 2000]])], [['a', 5000], ['b', 2000]])
})

test('a missing or throwing storage never breaks the sidebar', () => {
  // 离线测试/隐私模式:没有 localStorage 时读得空表、写是无操作。
  assert.deepEqual(readSeenCompletions(null), new Map())
  writeSeenCompletions(new Map([['a', 1000]]), null)
  const broken = {
    getItem: () => { throw new Error('denied') },
    setItem: () => { throw new Error('quota') },
  }
  assert.deepEqual(readSeenCompletions(broken), new Map())
  const warn = console.warn
  console.warn = () => {}
  try {
    writeSeenCompletions(new Map([['a', 1000]]), broken)
  } finally {
    console.warn = warn
  }
})
