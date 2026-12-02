/**
 * 草稿标记的纯逻辑：宿主 conversation store 的两种持久化形态、空判定、
 * 按会话集合收集，以及轮询对账用的集合比较。localStorage 用内存桩替换。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  collectDraftSessionIds, DRAFT_POLL_MS, hasDraftContent, readDraftText, sameIdSet, storedDraftText,
} from '../src/client/drafts.ts'

/** localStorage 替身：模块直接读浏览器全局，测试只提供最小接口。 */
class MemoryStorage {
  constructor() {
    this.map = new Map()
  }

  getItem(key) {
    return this.map.has(key) ? this.map.get(key) : null
  }

  setItem(key, value) {
    this.map.set(key, String(value))
  }

  removeItem(key) {
    this.map.delete(key)
  }
}

/** 装一个空存储跑一段断言，结束后还原原来的全局（Node 可能自带只读的 localStorage）。 */
function withStorage(run) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { value: new MemoryStorage(), configurable: true, writable: true })
  try {
    return run(globalThis.localStorage)
  } finally {
    if (original === undefined) delete globalThis.localStorage
    else Object.defineProperty(globalThis, 'localStorage', original)
  }
}

test('轮询间隔要跟上打字节奏，远快于待答轮询', () => {
  assert.ok(DRAFT_POLL_MS > 0 && DRAFT_POLL_MS <= 1000, `unexpected poll interval: ${DRAFT_POLL_MS}`)
})

test('storedDraftText 接受旧版字符串和当前的快照对象', () => {
  assert.equal(storedDraftText({ draft: 'hello' }), 'hello')
  assert.equal(storedDraftText({ draft: { text: 'hello', references: [] } }), 'hello')
  assert.equal(storedDraftText({ draft: { text: '', references: [] } }), '')
  assert.equal(storedDraftText({ draft: { text: 'x', references: [], quotes: [] } }), 'x')
})

test('storedDraftText 对缺字段与畸形形状返回 undefined', () => {
  assert.equal(storedDraftText(null), undefined)
  assert.equal(storedDraftText(undefined), undefined)
  assert.equal(storedDraftText('hello'), undefined)
  assert.equal(storedDraftText({}), undefined)
  assert.equal(storedDraftText({ view: 'chat' }), undefined)
  assert.equal(storedDraftText({ draft: { references: [] } }), undefined)
  assert.equal(storedDraftText({ draft: { text: 42 } }), undefined)
})

test('hasDraftContent 只认非空文本（纯空白不算）', () => {
  assert.equal(hasDraftContent('hello'), true)
  assert.equal(hasDraftContent('  hi  '), true)
  assert.equal(hasDraftContent('/goal 整理这段'), true)
  assert.equal(hasDraftContent(''), false)
  assert.equal(hasDraftContent(' \n\t '), false)
  assert.equal(hasDraftContent(undefined), false)
})

test('readDraftText 读宿主键，缺键与坏 JSON 都当没有草稿', () => {
  withStorage((storage) => {
    storage.setItem('dsh.conversation.session-a', JSON.stringify({ draft: { text: '未发送', references: [] } }))
    storage.setItem('dsh.conversation.session-b', JSON.stringify({ draft: 'old shape' }))
    storage.setItem('dsh.conversation.session-c', JSON.stringify({ draft: '' }))
    storage.setItem('dsh.conversation.session-d', '{not json')
    assert.equal(readDraftText('session-a'), '未发送')
    assert.equal(readDraftText('session-b'), 'old shape')
    assert.equal(readDraftText('session-c'), '')
    assert.equal(readDraftText('session-d'), undefined)
    assert.equal(readDraftText('session-missing'), undefined)
  })
})

test('collectDraftSessionIds 只收非空草稿，且忽略别的存储键', () => {
  withStorage((storage) => {
    storage.setItem('dsh.conversation.session-a', JSON.stringify({ draft: { text: 'a', references: [] } }))
    storage.setItem('dsh.conversation.session-b', JSON.stringify({ draft: '   ' }))
    storage.setItem('dsh.conversation.session-c', JSON.stringify({ draft: 'c' }))
    storage.setItem('dsh.workspace.view.v5', JSON.stringify({ draft: 'not a conversation store' }))
    const ids = collectDraftSessionIds(['session-a', 'session-b', 'session-c', 'session-none'])
    assert.deepEqual([...ids].sort(), ['session-a', 'session-c'])
  })
})

test('没有 localStorage 时返回空集合而不抛错', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  // 直接删掉全局，模拟宿主脚本在无浏览器存储的运行时里求值。
  delete globalThis.localStorage
  try {
    assert.equal(readDraftText('session-a'), undefined)
    assert.equal(collectDraftSessionIds(['session-a']).size, 0)
  } finally {
    if (original !== undefined) Object.defineProperty(globalThis, 'localStorage', original)
  }
})

test('sameIdSet 按成员比较，不看引用', () => {
  assert.equal(sameIdSet(new Set(['a', 'b']), new Set(['b', 'a'])), true)
  assert.equal(sameIdSet(new Set(['a']), new Set(['a', 'b'])), false)
  assert.equal(sameIdSet(new Set(['a']), new Set(['b'])), false)
  assert.equal(sameIdSet(new Set(), new Set()), true)
})
