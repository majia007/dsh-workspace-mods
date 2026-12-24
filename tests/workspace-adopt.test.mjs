// 换工作区保留工作组归属与同会话绑定串行化：beforeOpen 抛错回滚、异步打开期间状态变化取消、
// 同会话写入严格串行、失败不阻塞后续请求，以及跨会话并发回包乱序保护。
import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldAdoptWorkspaceChange } from '../src/client/profiles/adopt.ts'
import { isUnbinding } from '../src/client/profiles/unbinding.ts'
import { installWorkspaceAdoption } from '../src/client/profiles/workspace-adopt.ts'
import { bindProfileSession, sessionMainDirOf, sessionProfileOf } from '../src/client/profiles/ui.ts'
import { claimProfileSession, currentProfileClaims, releaseProfileSession } from '../src/client/profiles/claims.ts'

const GROUP = { root: 'D:\\work\\alpha', extras: [{ path: 'D:\\work\\beta' }] }
const settle = () => new Promise(resolve => { setImmediate(resolve) })

function makeDeps(events, over = {}) {
  return {
    currentSessionId: () => 'cur',
    isBlank: () => true,
    profileIdOf: id => (id === 'cur' ? 'ws_a' : undefined),
    profileOf: id => (id === 'ws_a' ? GROUP : undefined),
    workspacePathOf: id => (id === 'w-beta' ? 'D:\\work\\beta' : id === 'w-out' ? 'D:\\elsewhere' : undefined),
    isUnbinding: () => false,
    shouldSkip: () => false,
    claim: (id, profileId) => events.push(['claim', id, profileId]),
    release: id => events.push(['release', id]),
    bind: async (id, profileId) => { events.push(['bind', id, profileId]); return null },
    note: () => {},
    ...over,
  }
}

test('shouldAdoptWorkspaceChange：仅空白已绑定且目标在组内、未解绑时返回 true', () => {
  const base = {
    currentSessionId: 'cur', blank: true, profileId: 'ws_a',
    profile: GROUP, targetPath: 'D:\\work\\beta', unbinding: false,
  }
  assert.equal(shouldAdoptWorkspaceChange(base), true)
  assert.equal(shouldAdoptWorkspaceChange({ ...base, targetPath: 'D:\\work\\alpha' }), true)
  for (const over of [
    { blank: false }, { profileId: undefined }, { unbinding: true },
    { targetPath: 'D:\\elsewhere' }, { targetPath: 'D:\\work\\beta\\sub' },
  ]) {
    assert.equal(shouldAdoptWorkspaceChange({ ...base, ...over }), false)
  }
})

test('beforeOpen 抛错回滚认领且不发绑定请求；异步打开期间状态变化则取消补写', async t => {
  const failure = new Error('搬草稿失败')
  const requests = t.mock.method(globalThis, 'fetch', async () => { throw new Error('不应发出') })
  const service = { async openWorkspace(_id, beforeOpen) { beforeOpen?.('new-1') } }
  const restore = installWorkspaceAdoption(service, makeDeps([], {
    claim: claimProfileSession, release: releaseProfileSession, bind: bindProfileSession,
  }))
  await assert.rejects(service.openWorkspace('w-beta', id => {
    assert.equal(currentProfileClaims().get(id), 'ws_a')
    throw failure
  }), error => error === failure)
  await settle()
  assert.equal(currentProfileClaims().size, 0)
  assert.equal(requests.mock.callCount(), 0)
  restore()

  for (const action of ['卸载', '解绑', '换组', '首轮已发', '导航取消', '复用原会话']) {
    const gate = Promise.withResolvers()
    let sessionId = 'cur'
    let group = 'ws_a'
    let blank = true
    let unbinding = false
    const events = []
    const asyncService = {
      async openWorkspace(_id, prepare) {
        await gate.promise
        if (action !== '导航取消') prepare(action === '复用原会话' ? 'cur' : 'new')
      },
    }
    const undo = installWorkspaceAdoption(asyncService, makeDeps(events, {
      currentSessionId: () => sessionId, profileIdOf: () => group, isBlank: () => blank,
      isUnbinding: id => id === 'cur' && unbinding,
    }))
    const pending = asyncService.openWorkspace('w-beta', () => events.push('搬草稿'))
    sessionId = 'new'
    if (action === '卸载') undo()
    if (action === '解绑') unbinding = true
    if (action === '换组') group = 'ws_b'
    if (action === '首轮已发') blank = false
    gate.resolve()
    await pending
    assert.deepEqual(events, action === '导航取消' ? [] : ['搬草稿'], action)
    undo()
  }
})

function deferredWrites(t) {
  const requests = []
  t.mock.method(globalThis, 'fetch', (_url, init) => {
    const pending = Promise.withResolvers()
    requests.push({ ...pending, body: JSON.parse(init.body) })
    return pending.promise
  })
  return requests
}

const snapshot = (sessions, mainDirs = {}) => Response.json({ ok: true, profiles: [], sessions, mainDirs, resolved: [] })

test('同会话写入串行：点 × 立即撤认领，首个 POST 未结算前不发出解绑', async t => {
  const requests = deferredWrites(t)
  claimProfileSession('s', 'ws_a')
  const first = bindProfileSession('s', 'ws_a', GROUP.root)
  const last = bindProfileSession('s', null, GROUP.root)
  assert.equal(isUnbinding('s'), true)
  assert.equal(currentProfileClaims().has('s'), false)
  await settle()
  assert.deepEqual(requests.map(item => item.body), [{ action: 'bind', sessionId: 's', profileId: 'ws_a', mainDir: GROUP.root }])
  requests[0].resolve(snapshot({ s: 'ws_a' }, { s: GROUP.root }))
  assert.equal(await first, null)
  await settle()
  assert.deepEqual(requests[1].body, { action: 'bind', sessionId: 's', profileId: null })
  requests[1].resolve(snapshot({}))
  assert.equal(await last, null)
  assert.equal(isUnbinding('s'), false)
  assert.equal(sessionProfileOf('s'), undefined)
})

test('同会话队列拒绝后继续推进；解绑失败保留原归属、清意图并允许重试', async t => {
  const requests = deferredWrites(t)
  const first = bindProfileSession('s', 'ws_a')
  const second = bindProfileSession('s', 'ws_b')
  await settle()
  requests[0].reject(new Error('网络断开'))
  assert.equal(await first, '网络断开')
  await settle()
  requests[1].resolve(snapshot({ s: 'ws_b' }, { s: GROUP.root }))
  assert.equal(await second, null)

  const failed = bindProfileSession('s', null)
  await settle()
  requests[2].resolve(Response.json({ ok: false, error: '解除被拒绝' }, { status: 400 }))
  assert.equal(await failed, '解除被拒绝')
  assert.equal(isUnbinding('s'), false)
  assert.equal(sessionProfileOf('s'), 'ws_b')

  const retry = bindProfileSession('s', null)
  await settle()
  requests[3].resolve(snapshot({}))
  assert.equal(await retry, null)
  assert.equal(sessionProfileOf('s'), undefined)
})

test('跨会话并发乱序回包：较早的整表回包不得覆盖另一会话的新解绑与主目录', async t => {
  const requests = deferredWrites(t)
  const first = bindProfileSession('one', 'ws_a')
  const second = bindProfileSession('two', null)
  await settle()
  assert.equal(requests.length, 2)
  requests[1].resolve(snapshot({ one: 'ws_a' }, { one: GROUP.root }))
  await second
  requests[0].resolve(snapshot({ one: 'ws_a', two: 'old' }, { one: GROUP.root, two: 'D:/old' }))
  await first
  assert.equal(sessionProfileOf('one'), 'ws_a')
  assert.equal(sessionMainDirOf('one'), GROUP.root)
  assert.equal(sessionProfileOf('two'), undefined)
  assert.equal(sessionMainDirOf('two'), undefined)
})
