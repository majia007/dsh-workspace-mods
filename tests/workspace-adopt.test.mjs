// 换工作区保留工作组归属：判定矩阵、包装宿主 openWorkspace 的顺序（认领先于行首帧、
// 绑定先于宿主的草稿搬运）、透传边界、还原与卸载；以及顶部主目录 chip 的取名、
// 「正在移出」意图标记与同会话绑定写入的串行化。
import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldAdoptWorkspaceChange } from '../src/client/profiles/adopt.ts'
import { mainDirView } from '../src/client/profiles/main-dir.ts'
import { isUnbinding, markUnbinding } from '../src/client/profiles/unbinding.ts'
import { installWorkspaceAdoption, skipNonHeroCaller } from '../src/client/profiles/workspace-adopt.ts'
import { installStartInheritance, mainViewSessionId } from '../src/client/profiles/start-inherit.ts'
import { bindProfileSession, sessionMainDirOf, sessionProfileOf } from '../src/client/profiles/ui.ts'
import { claimProfileSession, currentProfileClaims, releaseProfileSession } from '../src/client/profiles/claims.ts'

const GROUP = { root: 'D:\\work\\alpha', extras: [{ path: 'D:\\work\\beta' }] }

/** 基准判定输入：空白会话、已绑定、目标在组内、没在解绑。 */
function adoptInput(over = {}) {
  return {
    currentSessionId: 'cur',
    blank: true,
    profileId: 'ws_a',
    profile: GROUP,
    targetPath: 'D:\\work\\beta',
    unbinding: false,
    ...over,
  }
}

test('换工作区判定：只有「空白会话 + 已绑定 + 目标目录在组里」才保留归属', () => {
  assert.equal(shouldAdoptWorkspaceChange(adoptInput()), true)
  assert.equal(shouldAdoptWorkspaceChange(adoptInput({ targetPath: 'D:\\work\\alpha' })), true, '组默认主目录也算组内')
  // 任一条件不成立都透传；当前会话为空白时还要单独看调用入口。
  for (const over of [
    { blank: false },
    { profileId: undefined },
    { profile: undefined },
    { unbinding: true },
    { currentSessionId: undefined },
    { currentSessionId: '' },
    { targetPath: undefined },
    { targetPath: 'D:\\elsewhere' },
    { targetPath: 'D:\\work\\beta\\sub' },
  ]) {
    assert.equal(shouldAdoptWorkspaceChange(adoptInput(over)), false, `透传：${JSON.stringify(over)}`)
  }
})

/** 假 uiWorkspace：宿主原实现会同步调用一次 beforeOpen（会话成为主视图之前）。 */
function makeService() {
  const calls = []
  const service = {
    async openWorkspace(workspaceId, beforeOpen, options) {
      calls.push(['open', workspaceId, options])
      beforeOpen?.('new-1')
    },
  }
  return { service, calls }
}

function makeDeps(events, over = {}) {
  return {
    currentSessionId: () => 'cur',
    isBlank: () => true,
    profileIdOf: id => (id === 'cur' ? 'ws_a' : undefined),
    profileOf: id => (id === 'ws_a' ? GROUP : undefined),
    workspacePathOf: id => (id === 'w-beta' ? 'D:\\work\\beta' : id === 'w-out' ? 'D:\\elsewhere' : undefined),
    isUnbinding: () => false,
    shouldSkip: () => false,
    claim: (id, profileId) => { events.push(['claim', id, profileId]) },
    release: id => { events.push(['release', id]) },
    bind: async (id, profileId) => { events.push(['bind', id, profileId]); return null },
    note: (_message, _error) => {},
    ...over,
  }
}

const settle = () => new Promise(resolve => { setImmediate(resolve) })

test('组内目录：认领 + 绑定发生在宿主 beforeOpen（搬草稿）之前，且透传宿主回调', async () => {
  const { service, calls } = makeService()
  const events = []
  const restore = installWorkspaceAdoption(service, makeDeps(events))
  await service.openWorkspace('w-beta', id => { events.push(['搬草稿', id]) })
  await settle()
  assert.deepEqual(calls, [['open', 'w-beta', undefined]], '宿主原实现照常跑')
  assert.deepEqual(events, [
    ['claim', 'new-1', 'ws_a'],
    ['bind', 'new-1', 'ws_a'],
    ['搬草稿', 'new-1'],
  ])
  restore()
})

test('组外目录 / 非空白 / 未绑定 / 解绑中 / 显式跳过：一律透传，不认领不写绑定', async () => {
  for (const over of [
    { workspacePathOf: () => 'D:\\elsewhere' },
    { isBlank: () => false },
    { profileIdOf: () => undefined },
    { profileOf: () => undefined },
    { isUnbinding: () => true },
    { shouldSkip: () => true },
    { currentSessionId: () => undefined },
  ]) {
    const { service, calls } = makeService()
    const events = []
    const restore = installWorkspaceAdoption(service, makeDeps(events, over))
    await service.openWorkspace('w-beta', () => {})
    await settle()
    assert.deepEqual(events, [], `透传：${JSON.stringify(Object.keys(over))}`)
    assert.equal(calls.length, 1)
    restore()
  }
})

test('绑定失败：撤回认领并记诊断，不影响宿主创建', async () => {
  const { service } = makeService()
  const events = []
  const notes = []
  const restore = installWorkspaceAdoption(service, makeDeps(events, {
    bind: async () => '该会话的工作区不在工作组里',
    note: (message, error) => { notes.push([message, error]) },
  }))
  await service.openWorkspace('w-beta', () => {})
  await settle()
  assert.deepEqual(events, [['claim', 'new-1', 'ws_a'], ['release', 'new-1']])
  assert.equal(notes.length, 1)
  assert.match(notes[0][0], /workspace adopt bind new-1/)
  restore()
})

test('还原只撤自己的包装；卸载后旧包装只透传；服务缺失时不包装', async () => {
  const { service, calls } = makeService()
  const events = []
  const restore = installWorkspaceAdoption(service, makeDeps(events))
  const stale = service.openWorkspace
  service.openWorkspace = async (workspaceId, beforeOpen, options) => stale(workspaceId, beforeOpen, options)
  restore()
  await service.openWorkspace('w-beta', () => {})
  await settle()
  assert.deepEqual(events, [], '卸载后不再认领/写绑定')
  assert.equal(calls.length, 1, '宿主原实现照常跑')

  const foreign = async () => {}
  const restore2 = installWorkspaceAdoption(service, makeDeps([]))
  service.openWorkspace = foreign
  restore2()
  assert.equal(service.openWorkspace, foreign, '别人换上去的实现不被还原覆盖')

  // 服务缺失/没有 openWorkspace 时返回可安全调用的还原函数，且不包装任何东西。
  const absentRestore = installWorkspaceAdoption(undefined, makeDeps([]))
  assert.equal(typeof absentRestore, 'function')
  absentRestore()
  const bare = {}
  installWorkspaceAdoption(bare, makeDeps([]))
  assert.equal(bare.openWorkspace, undefined)
})

/** Cordis 的方法接收方保留使用者 Context；解包后才是所有代理共用的实例。 */
function asCaller(service, name) {
  const caller = { fiber: { entry: { options: { name } } } }
  return new Proxy(service, {
    get(target, prop, receiver) {
      if (prop === Symbol.for('cordis.original')) return target
      if (prop === Symbol.for('cordis.caller')) return caller
      return Reflect.get(target, prop, receiver)
    },
  })
}

test('两个导航包装共存：仅主 hero 换组内目录才补写；显式新建、草稿、嵌入视图和工作组入口不被接管', async () => {
  const events = []
  const calls = []
  class Navigation {
    openWorkspace(...args) {
      calls.push({ receiver: this, args })
      args[1]?.('new-1')
      return Promise.resolve('原返回值')
    }
    startSession(id, options) {
      // 与宿主 navigation.ts 一致，草稿准备也通过 this.openWorkspace 回到包装。
      return this.openWorkspace(id ?? 'w-beta', options?.prompt ? () => events.push('准备草稿') : undefined, {})
    }
  }
  const real = new Navigation()
  const original = real.openWorkspace
  const plugin = asCaller(real, '@jia-tools/dsh-workspace-mods')
  const hero = asCaller(real, '@deepseek-ai/dsh-client-ui-conversation/client')
  const embedded = asCaller(real, '@deepseek-ai/dsh-client-ui-subagent')
  const deps = makeDeps(events, { shouldSkip: skipNonHeroCaller })
  const uninstallStart = installStartInheritance(plugin, {
    ...deps, profileOf: deps.profileIdOf, mainDirOf: () => GROUP.extras[0].path,
    findWorkspaceId: () => 'w-beta', openWorkspace: (...args) => plugin.openWorkspace(...args),
  })
  const uninstallPick = installWorkspaceAdoption(plugin, deps)
  assert.notEqual(real.openWorkspace, original)
  assert.equal(await real.startSession('w-beta'), '原返回值')
  await real.startSession('w-beta', { clearPreviousDraft: false })
  await real.startSession(undefined, { prompt: '准备' })
  await embedded.openWorkspace('w-beta', () => events.push('嵌入会话'))
  await plugin.openWorkspace('w-beta', () => events.push('显式选择另一个工作组'))
  assert.deepEqual(events, ['准备草稿', '嵌入会话', '显式选择另一个工作组'])
  events.length = 0
  real.startSession(undefined, { agentPreset: 'plan' })
  await settle()
  assert.deepEqual(events, [['claim', 'new-1', 'ws_a'], ['bind', 'new-1', 'ws_a']], '无参继承自己写一次')
  assert.deepEqual(calls.at(-1).args[2], { agentPreset: 'plan' })
  events.length = 0
  assert.equal(await hero.openWorkspace('w-beta', () => events.push('主视图')), '原返回值')
  assert.deepEqual(events, [['claim', 'new-1', 'ws_a'], ['bind', 'new-1', 'ws_a'], '主视图'])
  assert.equal(calls.at(-1).receiver, hero)
  assert.equal(calls.at(-1).args.length, 2)
  uninstallPick()
  uninstallStart()
  assert.equal(real.openWorkspace, original)
  assert.equal(Object.hasOwn(real, 'openWorkspace'), false, '继承的方法不残留实例覆盖')
  assert.equal(Object.hasOwn(real, 'startSession'), false)
})

test('只认本页实际持有的主会话，不用最近视图或别的标签页持久化的选择', () => {
  const byId = { other: { id: 'other', retainedBy: { recentView: 1 } } }
  assert.equal(mainViewSessionId({ byId }), undefined)
  byId.here = { id: 'here', retainedBy: { mainView: 1 } }
  assert.equal(mainViewSessionId({ byId }), 'here')
})

test('宿主草稿搬运失败：原异常中止打开，复用空白上的认领及排队请求都撤销', async t => {
  const failure = new Error('搬草稿失败')
  const requests = t.mock.method(globalThis, 'fetch', async () => { throw new Error('不应发出') })
  const { service } = makeService()
  const restore = installWorkspaceAdoption(service, makeDeps([], {
    claim: claimProfileSession, release: releaseProfileSession, bind: bindProfileSession,
  }))
  await assert.rejects(service.openWorkspace('w-beta', id => {
    assert.equal(currentProfileClaims().get(id), 'ws_a', '已同步认领')
    throw failure
  }), error => error === failure)
  await settle()
  assert.equal(currentProfileClaims().size, 0)
  assert.equal(requests.mock.callCount(), 0)
  restore()
})

test('插件绑定同步抛错或异步拒绝时，认领回收且不妨碍宿主准备与打开', async () => {
  const failure = new Error('不可写')
  for (const bind of [() => { throw failure }, async () => { throw failure }]) {
    const { service } = makeService()
    const events = []
    const restore = installWorkspaceAdoption(service, makeDeps(events, {
      bind, note: (_message, error) => events.push(error),
    }))
    await service.openWorkspace('w-beta', () => events.push('打开'))
    await settle()
    assert.equal(events.filter(item => item === '打开').length, 1)
    assert.ok(events.includes(failure))
    assert.deepEqual(events.filter(Array.isArray), [['claim', 'new-1', 'ws_a'], ['release', 'new-1']])
    restore()
  }
})

test('异步连接期间卸载、解绑、来源变化或被更新导航取代，不补写旧组', async () => {
  for (const action of ['卸载', '解绑', '换组', '首轮已发', '导航取消', '复用原会话']) {
    const gate = Promise.withResolvers()
    let sessionId = 'cur'
    let group = 'ws_a'
    let blank = true
    let unbinding = false
    const events = []
    const service = {
      async openWorkspace(_id, prepare) {
        await gate.promise
        if (action !== '导航取消') prepare(action === '复用原会话' ? 'cur' : 'new')
      },
    }
    const restore = installWorkspaceAdoption(service, makeDeps(events, {
      currentSessionId: () => sessionId, profileIdOf: () => group, isBlank: () => blank,
      isUnbinding: id => id === 'cur' && unbinding,
    }))
    const pending = service.openWorkspace('w-beta', () => events.push('搬草稿'))
    sessionId = 'new'
    if (action === '卸载') restore()
    if (action === '解绑') unbinding = true
    if (action === '换组') group = 'ws_b'
    if (action === '首轮已发') blank = false
    gate.resolve()
    await pending
    assert.deepEqual(events, action === '导航取消' ? [] : ['搬草稿'], action)
    restore()
  }
})

test('保留原 Promise、options、回调与参数个数；宿主拒绝不会触发绑定', async () => {
  const failure = new Error('工作区打开失败')
  const rejected = Promise.reject(failure)
  const calls = []
  const events = []
  const service = { openWorkspace(...args) { calls.push(args); return rejected } }
  const restore = installWorkspaceAdoption(service, makeDeps(events))
  const before = () => {}
  const options = { agentPreset: 'plan' }
  assert.equal(service.openWorkspace('w-beta', before, options), rejected)
  assert.equal(calls[0][1], before)
  assert.equal(calls[0][2], options)
  assert.equal(service.openWorkspace('w-beta'), rejected)
  assert.deepEqual(calls[1], ['w-beta'])
  assert.equal(service.openWorkspace('w-beta', before), rejected)
  await assert.rejects(rejected, error => error === failure)
  assert.deepEqual(events, [])
  restore()
})

test('顶部主目录 chip：显式主目录反查别名，缺失回落组默认主目录，未归属不渲染', () => {
  const snapshot = {
    profiles: [{
      id: 'ws_a', name: '组一', root: 'D:\\work\\alpha', rootAlias: 'alpha',
      extras: [{ alias: 'beta', path: 'D:\\work\\beta' }],
    }],
    sessions: { s1: 'ws_a', s2: 'ws_a' },
    mainDirs: { s1: 'D:\\work\\beta' },
  }
  assert.deepEqual(mainDirView(snapshot, 's1'), {
    label: 'beta',
    path: 'D:\\work\\beta',
    groupName: '组一',
  })
  assert.deepEqual(mainDirView(snapshot, 's2'), {
    label: 'alpha',
    path: 'D:\\work\\alpha',
    groupName: '组一',
  }, '快照没有 mainDirs 时回落组默认主目录（存量绑定）')
  assert.equal(mainDirView(snapshot, 's3'), null, '未绑定不渲染')
  assert.equal(mainDirView(null, 's1'), null)
  assert.equal(mainDirView({ ...snapshot, profiles: [] }, 's1'), null, '配置已删不渲染')
})

test('「正在移出」意图标记：同会话旧请求不能提前结束后一次解绑', () => {
  assert.equal(isUnbinding('s-x'), false)
  const first = markUnbinding('s-x')
  const second = markUnbinding('s-x')
  first()
  assert.equal(isUnbinding('s-x'), true)
  second()
  second()
  assert.equal(isUnbinding('s-x'), false)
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

function snapshot(sessions, mainDirs = {}) {
  return Response.json({ ok: true, profiles: [], sessions, mainDirs, resolved: [] })
}

test('同一会话：点击 × 立即撤认领，首个 POST 未结算前不得发出解绑', async t => {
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
  assert.equal(isUnbinding('s'), true)
  assert.deepEqual(requests[1].body, { action: 'bind', sessionId: 's', profileId: null })
  requests[1].resolve(snapshot({}))
  assert.equal(await last, null)
  assert.equal(isUnbinding('s'), false)
  assert.equal(sessionProfileOf('s'), undefined)
  assert.equal(sessionMainDirOf('s'), undefined)
})

test('绑定拒绝后队列继续；解绑失败保留原归属和原文、清意图且能重试', async t => {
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
  assert.equal(sessionMainDirOf('s'), GROUP.root)
  const retry = bindProfileSession('s', null)
  await settle()
  requests[3].resolve(snapshot({}))
  assert.equal(await retry, null)
  assert.equal(sessionProfileOf('s'), undefined)
  assert.equal(isUnbinding('s'), false)
})

test('不同会话可并发：较早的整表回包不得覆盖另一会话的解绑和主目录', async t => {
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
