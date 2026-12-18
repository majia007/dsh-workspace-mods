// 新会话继承工作组归属：包装客户端 `uiWorkspace.startSession`，无显式工作区且当前主视图
// 会话有归属时改走「从工作组新建会话」同款路径。这层决定「新会话落在哪个工作区」，所以
// 覆盖：判定口径（显式工作区/草稿初始化透传、无归属透传）、主目录补建工作区、介入失败
// 的回退（补建失败回退原调用、openWorkspace 失败不回退只记诊断）、绑定失败撤认领、
// 还原只撤自己的包装、卸载后旧包装不再产生副作用、宿主选择键的只读解析。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  hasDraftInitialization, installStartInheritance, readMainSelectionSessionId,
} from '../src/client/profiles/start-inherit.ts'

/** 等一个微任务轮次，让后台的绑定 Promise 落地。 */
const settle = () => new Promise(resolve => { setTimeout(resolve, 0) })

/** 有归属场景的假依赖；`over` 覆盖单项。 */
function makeDeps(events, notes, over = {}) {
  return {
    currentSessionId: () => 'cur-1',
    profileOf: id => (id === 'cur-1' ? 'ws_a' : undefined),
    mainDirOf: () => undefined,
    profileRootOf: id => (id === 'ws_a' ? 'D:\\work\\alpha' : undefined),
    findWorkspaceId: path => (path === 'D:\\work\\alpha' ? 'ws-alpha' : undefined),
    createWorkspace: async path => `created:${path}`,
    openWorkspace: async (workspaceId, beforeOpen, options) => {
      events.push(['open', workspaceId, options])
      beforeOpen?.('new-session-1')
    },
    claim: (id, profileId) => { events.push(['claim', id, profileId]) },
    release: id => { events.push(['release', id]) },
    bind: async (id, profileId) => { events.push(['bind', id, profileId]); return null },
    note: (message, error) => { notes.push([message, error]) },
    ...over,
  }
}

/** 假 uiWorkspace 服务：只记录宿主原 startSession 实现的调用。 */
function makeService() {
  const calls = { startSession: [] }
  const service = {
    startSession(workspaceId, options) {
      calls.startSession.push({ workspaceId, options })
      return 'ok'
    },
  }
  return { service, calls }
}

test('无参调用且当前会话有归属：改走主工作区并认领写绑定，原实现不被调', async () => {
  const { service, calls } = makeService()
  const events = []
  const restore = installStartInheritance(service, makeDeps(events, []))
  service.startSession()
  await settle()
  assert.deepEqual(calls.startSession, [], '宿主原实现不被调')
  assert.deepEqual(events, [
    ['open', 'ws-alpha', {}],
    ['claim', 'new-session-1', 'ws_a'],
    ['bind', 'new-session-1', 'ws_a'],
  ])
  restore()
})

test('显式工作区与带草稿初始化的调用一律透传', async () => {
  const { service, calls } = makeService()
  const events = []
  const restore = installStartInheritance(service, makeDeps(events, []))
  assert.equal(service.startSession('ws-explicit'), 'ok', '透传保留返回值')
  service.startSession(undefined, { prompt: '跑一下测试' })
  service.startSession(undefined, { whenDraftExists: 'replace' })
  service.startSession(undefined, { clearPreviousDraft: true })
  await settle()
  assert.deepEqual(events, [], '不介入')
  assert.deepEqual(calls.startSession, [
    { workspaceId: 'ws-explicit', options: undefined },
    { workspaceId: undefined, options: { prompt: '跑一下测试' } },
    { workspaceId: undefined, options: { whenDraftExists: 'replace' } },
    { workspaceId: undefined, options: { clearPreviousDraft: true } },
  ])
  restore()
})

test('草稿初始化判定逐字同宿主 initializeDraft', () => {
  assert.equal(hasDraftInitialization(undefined), false)
  assert.equal(hasDraftInitialization({}), false)
  assert.equal(hasDraftInitialization({ clearPreviousDraft: false }), false)
  assert.equal(hasDraftInitialization({ clearPreviousDraft: true }), true)
  assert.equal(hasDraftInitialization({ whenDraftExists: 'append' }), false)
  assert.equal(hasDraftInitialization({ whenDraftExists: 'keep' }), false)
  assert.equal(hasDraftInitialization({ whenDraftExists: 'replace' }), true)
  assert.equal(hasDraftInitialization({ prompt: 'x' }), true)
})

test('带 agentPreset 的无草稿调用：介入并把 preset 透传给 openWorkspace', async () => {
  const { service, calls } = makeService()
  const events = []
  const restore = installStartInheritance(service, makeDeps(events, []))
  service.startSession(undefined, { clearPreviousDraft: false, agentPreset: 'cordis' })
  await settle()
  assert.deepEqual(calls.startSession, [])
  assert.deepEqual(events, [
    ['open', 'ws-alpha', { agentPreset: 'cordis' }],
    ['claim', 'new-session-1', 'ws_a'],
    ['bind', 'new-session-1', 'ws_a'],
  ])
  restore()
})

test('无当前会话、当前会话无归属、配置已删：都按宿主原逻辑走', async () => {
  for (const over of [
    { currentSessionId: () => undefined },
    { profileOf: () => undefined },
    { profileRootOf: () => undefined },
  ]) {
    const { service, calls } = makeService()
    const events = []
    const restore = installStartInheritance(service, makeDeps(events, [], over))
    service.startSession()
    await settle()
    assert.deepEqual(events, [])
    assert.deepEqual(calls.startSession, [{ workspaceId: undefined, options: undefined }])
    restore()
  }
})

test('主目录没有对应工作区：补建后用新工作区开会话', async () => {
  const { service } = makeService()
  const events = []
  const restore = installStartInheritance(service, makeDeps(events, [], {
    findWorkspaceId: () => undefined,
  }))
  service.startSession()
  await settle()
  assert.deepEqual(events, [
    ['open', 'created:D:\\work\\alpha', {}],
    ['claim', 'new-session-1', 'ws_a'],
    ['bind', 'new-session-1', 'ws_a'],
  ])
  restore()
})

test('新会话落在当前会话的主目录（而不是组默认主目录）', async () => {
  const { service } = makeService()
  const events = []
  const restore = installStartInheritance(service, makeDeps(events, [], {
    // 当前会话的主目录是组里的附加目录 beta：新会话也去 beta，而不是默认主目录 alpha。
    mainDirOf: () => 'D:\\work\\beta',
    findWorkspaceId: path => (path === 'D:\\work\\beta' ? 'ws-beta' : undefined),
  }))
  service.startSession()
  await settle()
  assert.deepEqual(events, [
    ['open', 'ws-beta', {}],
    ['claim', 'new-session-1', 'ws_a'],
    ['bind', 'new-session-1', 'ws_a'],
  ])
  restore()
})

test('补建工作区失败：回退宿主原调用并记诊断，不认领', async () => {
  const { service, calls } = makeService()
  const events = []
  const notes = []
  const restore = installStartInheritance(service, makeDeps(events, notes, {
    findWorkspaceId: () => undefined,
    createWorkspace: async () => { throw new Error('主目录打不开') },
  }))
  service.startSession(undefined, { agentPreset: 'cordis' })
  await settle()
  assert.deepEqual(events, [], '没有会话可认领')
  assert.deepEqual(calls.startSession, [{ workspaceId: undefined, options: { agentPreset: 'cordis' } }], '原调用带原参数')
  assert.equal(notes.length, 1)
  assert.match(notes[0][0], /create workspace/)
  restore()
})

test('openWorkspace 失败：不回退（宿主已弹失败提示）只记诊断', async () => {
  const { service, calls } = makeService()
  const events = []
  const notes = []
  const restore = installStartInheritance(service, makeDeps(events, notes, {
    openWorkspace: async () => { throw new Error('session/create 被拒绝') },
  }))
  service.startSession()
  await settle()
  assert.deepEqual(events, [], 'beforeOpen 没跑过')
  assert.deepEqual(calls.startSession, [], '不再建一次会话')
  assert.equal(notes.length, 1)
  assert.match(notes[0][0], /openWorkspace/)
  restore()
})

test('绑定失败与绑定抛错：撤回认领并记诊断，不回退', async () => {
  for (const bind of [async () => '该会话的工作区不在工作组里', async () => { throw new Error('网络断开') }]) {
    const { service, calls } = makeService()
    const events = []
    const notes = []
    const restore = installStartInheritance(service, makeDeps(events, notes, { bind }))
    service.startSession()
    await settle()
    assert.deepEqual(events, [
      ['open', 'ws-alpha', {}],
      ['claim', 'new-session-1', 'ws_a'],
      ['release', 'new-session-1'],
    ])
    assert.deepEqual(calls.startSession, [], '会话已建好，不回退')
    assert.equal(notes.length, 1)
    assert.match(notes[0][0], /bind new-session-1/)
    restore()
  }
})

test('介入判定自身抛错：按透传处理，新会话不被继承失败连坐', async () => {
  const warned = []
  const original = console.warn
  console.warn = (...args) => { warned.push(args) }
  try {
    const { service, calls } = makeService()
    const restore = installStartInheritance(service, makeDeps([], [], {
      currentSessionId: () => { throw new Error('读键失败') },
    }))
    service.startSession()
    await settle()
    assert.deepEqual(calls.startSession, [{ workspaceId: undefined, options: undefined }])
    assert.equal(warned.length, 1)
    restore()
  } finally {
    console.warn = original
  }
})

test('包装保留调用方 this（宿主方法依赖服务实例状态）', () => {
  const service = {
    marker: 'kept',
    startSession(workspaceId, options) { return `${this.marker}:${String(workspaceId)}` },
  }
  const restore = installStartInheritance(service, makeDeps([], []))
  assert.equal(service.startSession('ws-x'), 'kept:ws-x')
  restore()
})

test('还原后透传；别人换掉实现后还原不覆盖；卸载后旧包装不再产生副作用', async () => {
  const { service, calls } = makeService()
  const events = []
  const restore = installStartInheritance(service, makeDeps(events, []))
  restore()
  service.startSession()
  await settle()
  assert.deepEqual(events, [], '还原后不再介入')
  assert.deepEqual(calls.startSession, [{ workspaceId: undefined, options: undefined }])

  // 卸载后旧包装仍被别人的包装链带着调用：只透传。
  const events2 = []
  const restore2 = installStartInheritance(service, makeDeps(events2, []))
  const stale = service.startSession
  service.startSession = (...args) => stale(...args)
  restore2()
  service.startSession()
  await settle()
  assert.deepEqual(events2, [])
  assert.deepEqual(calls.startSession.length, 2, '两次都走宿主原实现')

  // 别人换上去的实现不被还原覆盖。
  const foreign = () => 'foreign'
  const restore3 = installStartInheritance(service, makeDeps([], []))
  service.startSession = foreign
  restore3()
  assert.equal(service.startSession, foreign)
})

test('服务缺失或没有 startSession 时不包装（silent no-op）', () => {
  const absentRestore = installStartInheritance(undefined, makeDeps([], []))
  assert.equal(typeof absentRestore, 'function')
  absentRestore()
  const bare = {}
  installStartInheritance(bare, makeDeps([], []))
  assert.equal(bare.startSession, undefined)
})

test('traceable proxy：包装落在真实实例上', () => {
  const real = { startSession() { return 'ok' } }
  const original = real.startSession
  const proxy = { [Symbol.for('cordis.original')]: real }
  const restore = installStartInheritance(proxy, makeDeps([], []))
  assert.notEqual(real.startSession, original)
  restore()
  assert.equal(real.startSession, original)
})

test('工作区查询抛错回退一次，并保留原调用者和参数', async () => {
  const calls = []
  const events = []
  const service = { startSession(...args) { calls.push([this, ...args]) } }
  const receiver = Object.create(service)
  const restore = installStartInheritance(service, makeDeps(events, [], {
    findWorkspaceId: () => { throw new Error('工作区列表不可用') },
  }))
  receiver.startSession()
  await settle()
  assert.deepEqual(calls, [[receiver]])
  assert.deepEqual(events, [])
  restore()
})

test('补建时被后续导航取代或卸载：迟到的成功和失败都不抢回主视图', async () => {
  for (const cancel of ['卸载', '后续导航']) {
    for (const outcome of ['成功', '失败']) {
      const { service, calls } = makeService()
      const events = []
      const control = new AbortController()
      const gate = Promise.withResolvers()
      const restore = installStartInheritance(service, makeDeps(events, [], {
        findWorkspaceId: () => undefined, beginNavigation: () => control.signal,
        createWorkspace: () => gate.promise,
      }))
      service.startSession()
      if (cancel === '卸载') restore()
      else control.abort()
      if (outcome === '成功') gate.resolve('new')
      else gate.reject(new Error('补建失败'))
      await settle()
      assert.deepEqual(events, [])
      assert.deepEqual(calls.startSession, [])
      restore()
    }
  }
})

test('readMainSelectionSessionId：只读解析宿主选择键，坏值与缺键都按没有', () => {
  const original = globalThis.localStorage
  const store = new Map([['dsh.sessions.current', JSON.stringify({ sessionId: 's-current' })]])
  globalThis.localStorage = { getItem: key => store.get(key) ?? null }
  try {
    assert.equal(readMainSelectionSessionId(), 's-current')
    store.set('dsh.sessions.current', JSON.stringify({}))
    assert.equal(readMainSelectionSessionId(), undefined, '无会话字段')
    store.set('dsh.sessions.current', JSON.stringify({ sessionId: 42 }))
    assert.equal(readMainSelectionSessionId(), undefined, '非字符串')
    store.set('dsh.sessions.current', JSON.stringify({ sessionId: '' }))
    assert.equal(readMainSelectionSessionId(), undefined, '空串')
    store.set('dsh.sessions.current', 'not-json')
    assert.equal(readMainSelectionSessionId(), undefined, '坏 JSON')
    store.delete('dsh.sessions.current')
    assert.equal(readMainSelectionSessionId(), undefined, '缺键')
  } finally {
    if (original === undefined) delete globalThis.localStorage
    else globalThis.localStorage = original
  }
})

test('没有 localStorage 的环境（node 直跑）按没有当前会话处理', () => {
  const original = globalThis.localStorage
  delete globalThis.localStorage
  try {
    assert.equal(readMainSelectionSessionId(), undefined)
  } finally {
    if (original !== undefined) globalThis.localStorage = original
  }
})
