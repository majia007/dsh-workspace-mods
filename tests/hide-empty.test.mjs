// 「隐藏空项目」开关的本机记录:纯逻辑直读 src/client/hide-empty.ts(不加载产物)。
// 覆盖缺省/坏值/往返/删键、无存储环境与读写抛错不抛。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  HIDE_EMPTY_PROJECTS_KEY, readHideEmptyProjects, writeHideEmptyProjects,
} from '../src/client/hide-empty.ts'

/** 内存版 Storage:getItem/setItem/removeItem,测试不依赖浏览器。 */
function memoryStorage(initial) {
  const data = new Map(Object.entries(initial ?? {}))
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
    removeItem: key => { data.delete(key) },
    dump: () => Object.fromEntries(data),
  }
}

/** 每次读写都抛错的存储面(隐私模式/被拒绝)。 */
function brokenStorage() {
  return {
    getItem: () => { throw new Error('denied') },
    setItem: () => { throw new Error('denied') },
    removeItem: () => { throw new Error('denied') },
  }
}

test('缺键、非 1 的坏值都读作关闭', () => {
  assert.equal(readHideEmptyProjects(memoryStorage()), false)
  for (const raw of ['true', '0', '', 'yes']) {
    assert.equal(readHideEmptyProjects(memoryStorage({ [HIDE_EMPTY_PROJECTS_KEY]: raw })), false, raw)
  }
})

test('打开写 1、关闭删键，往返一致', () => {
  const store = memoryStorage()
  writeHideEmptyProjects(true, store)
  assert.equal(store.dump()[HIDE_EMPTY_PROJECTS_KEY], '1')
  assert.equal(readHideEmptyProjects(store), true)
  writeHideEmptyProjects(false, store)
  assert.equal(HIDE_EMPTY_PROJECTS_KEY in store.dump(), false)
  assert.equal(readHideEmptyProjects(store), false)
})

test('没有存储面或读写抛错时退回关闭、写不抛', () => {
  assert.equal(readHideEmptyProjects(null), false)
  assert.equal(readHideEmptyProjects(brokenStorage()), false)
  assert.doesNotThrow(() => { writeHideEmptyProjects(true, brokenStorage()) })
  assert.doesNotThrow(() => { writeHideEmptyProjects(true, null) })
  assert.doesNotThrow(() => { writeHideEmptyProjects(false, brokenStorage()) })
})
