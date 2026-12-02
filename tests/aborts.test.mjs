// 异常中止红点的「已读」记录:纯逻辑直读 src/client/aborts.ts(不加载产物)。
// 覆盖首次运行基线、坏值回退、回合号单调、无存储环境与写失败不抛。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SEEN_ABORTS_KEY, ackAbort, ackAborts, readSeenAborts, writeSeenAborts,
} from '../src/client/aborts.ts'

/** 内存版 Storage:只要 getItem/setItem,测试不依赖浏览器。 */
function memoryStorage(initial) {
  const data = new Map(Object.entries(initial ?? {}))
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    dump: () => Object.fromEntries(data),
  }
}

test('an absent record reads as the first run', () => {
  assert.deepEqual(readSeenAborts(memoryStorage()), { seen: new Map(), fresh: true })
})

test('a bad or foreign record reads as the first run instead of throwing', () => {
  for (const raw of ['not json', 'null', '[]', '{"v":2,"seen":{}}', '{"v":1,"seen":null}', '{"seen":{"a":1}}']) {
    assert.deepEqual(readSeenAborts(memoryStorage({ [SEEN_ABORTS_KEY]: raw })), { seen: new Map(), fresh: true }, raw)
  }
})

test('a valid record keeps its acknowledged turns and skips unusable entries', () => {
  const raw = JSON.stringify({ v: 1, seen: { a: 3, b: 0, c: '4', d: 1.5, e: 7 } })
  const { seen, fresh } = readSeenAborts(memoryStorage({ [SEEN_ABORTS_KEY]: raw }))
  assert.equal(fresh, false)
  assert.deepEqual([...seen], [['a', 3], ['e', 7]])
})

test('a written record round-trips', () => {
  const store = memoryStorage()
  writeSeenAborts(new Map([['a', 4], ['b', 1]]), store)
  const raw = JSON.parse(store.dump()[SEEN_ABORTS_KEY])
  assert.deepEqual(raw, { v: 1, seen: { a: 4, b: 1 } })
  assert.deepEqual(readSeenAborts(store), { seen: new Map([['a', 4], ['b', 1]]), fresh: false })
})

test('acknowledging is monotonic and keeps the reference when already seen', () => {
  const seen = new Map([['a', 3]])
  assert.equal(ackAbort(seen, 'a', 3), seen)
  assert.equal(ackAbort(seen, 'a', 2), seen)
  const next = ackAbort(seen, 'a', 4)
  assert.notEqual(next, seen)
  assert.equal(next.get('a'), 4)
  assert.equal(seen.get('a'), 3, 'the previous map must not be mutated')
  assert.equal(ackAbort(next, 'b', 1).get('b'), 1)
})

test('the first-run baseline acknowledges in bulk without copying when nothing is new', () => {
  const seen = new Map([['a', 3]])
  assert.equal(ackAborts(seen, []), seen)
  assert.equal(ackAborts(seen, [['a', 3]]), seen)
  assert.deepEqual([...ackAborts(seen, [['a', 5], ['b', 2]])], [['a', 5], ['b', 2]])
})

test('a missing or throwing storage never breaks the sidebar', () => {
  // 离线测试/隐私模式:没有 localStorage 时既不基線也不写。
  assert.deepEqual(readSeenAborts(null), { seen: new Map(), fresh: false })
  writeSeenAborts(new Map([['a', 1]]), null)
  const broken = {
    getItem: () => { throw new Error('denied') },
    setItem: () => { throw new Error('quota') },
  }
  assert.deepEqual(readSeenAborts(broken), { seen: new Map(), fresh: false })
  const warn = console.warn
  console.warn = () => {}
  try {
    writeSeenAborts(new Map([['a', 1]]), broken)
  } finally {
    console.warn = warn
  }
})
