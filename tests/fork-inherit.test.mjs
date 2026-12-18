// 分叉继承工作组归属：包装客户端 `sessions.fork`，分叉成功即认领子会话并写 Host 绑定。
// 这层决定「分叉出来的会话落在哪个组行下面」，所以覆盖：原方法原样透传（含 this 与 rejection）、
// 父会话未归属时不写、子会话已有绑定时不重写、绑定失败撤回认领且不外抛、继承动作自身抛错不连坐、
// 卸载后旧包装不再产生副作用、还原只撤自己的包装；认领表的写入/退休规则同文件覆盖。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createForkInheritance, installForkInheritance, realService } from '../src/client/profiles/fork-inherit.ts'
import {
  claimProfileSession, currentProfileClaims, releaseProfileSession, retireSettledProfileClaims,
} from '../src/client/profiles/claims.ts'
import {
  bindProfileSession, profilesError, profilesLoading, runProfileMutation, sessionProfileOf,
} from '../src/client/profiles/ui.ts'

/** 等一个微任务轮次，让后台的绑定 Promise 落地。 */
const settle = () => new Promise(resolve => { setTimeout(resolve, 0) })

test('包装 sessions.fork：原方法透传，成功后按父会话归属认领并写绑定', async () => {
  const requests = []
  const service = {
    fork: async (request) => { requests.push(request); return 'child-1' },
  }
  const bound = []
  const inherit = createForkInheritance({
    profileOf: id => id === 'parent-1' ? 'ws_a' : undefined,
    mainDirOf: id => id === 'parent-1' ? 'D:\\work\\alpha' : undefined,
    claim: (id, profileId) => { bound.push(['claim', id, profileId]) },
    release: id => { bound.push(['release', id]) },
    bind: async (id, profileId, mainDir) => { bound.push(['bind', id, profileId, mainDir]); return null },
    note: () => {},
  })
  const restore = installForkInheritance(service, inherit)
  assert.equal(await service.fork({ sessionId: 'parent-1' }), 'child-1')
  await settle()
  assert.deepEqual(requests, [{ sessionId: 'parent-1' }], '入参原样交给原方法')
  assert.deepEqual(bound, [['claim', 'child-1', 'ws_a'], ['bind', 'child-1', 'ws_a', 'D:\\work\\alpha']])

  // 还原后不再继承，分叉本身照常。
  restore()
  assert.equal(await service.fork({ sessionId: 'parent-1' }), 'child-1')
  await settle()
  assert.equal(bound.length, 2, '还原后只有原来的两条记录')
})

test('父会话未归属：不认领也不写绑定', async () => {
  const calls = []
  const service = { fork: async () => 'child-2' }
  const restore = installForkInheritance(service, createForkInheritance({
    profileOf: () => undefined,
    mainDirOf: () => undefined,
    claim: (...args) => { calls.push(['claim', ...args]) },
    release: id => { calls.push(['release', id]) },
    bind: async (...args) => { calls.push(['bind', ...args]); return null },
    note: () => {},
  }))
  await service.fork({ sessionId: 'parent-2' })
  await settle()
  assert.deepEqual(calls, [])
  restore()
})

test('绑定失败：撤回认领并记诊断，不抛给分叉调用方', async () => {
  const calls = []
  const notes = []
  const service = { fork: async () => 'child-3' }
  const restore = installForkInheritance(service, createForkInheritance({
    profileOf: id => id === 'parent-3' ? 'ws_b' : undefined,
    mainDirOf: () => undefined,
    claim: (id, profileId) => { calls.push(['claim', id, profileId]) },
    release: id => { calls.push(['release', id]) },
    bind: async () => '该会话的工作区不在工作组里',
    note: (message, error) => { notes.push([message, error]) },
  }))
  await service.fork({ sessionId: 'parent-3' })
  await settle()
  assert.deepEqual(calls, [['claim', 'child-3', 'ws_b'], ['release', 'child-3']])
  assert.equal(notes.length, 1)
  assert.match(notes[0][0], /child-3/)
  assert.equal(notes[0][1], '该会话的工作区不在工作组里')
  restore()
})

test('绑定抛错与子会话已有归属都不重复写', async () => {
  const calls = []
  const service = { fork: async () => 'child-4' }
  const restore = installForkInheritance(service, createForkInheritance({
    // 父会话有归属，子会话也已经有归属（重复包装/Host 先写）。
    profileOf: id => id === 'parent-4' ? 'ws_c' : id === 'child-4' ? 'ws_c' : undefined,
    mainDirOf: () => undefined,
    claim: (...args) => { calls.push(['claim', ...args]) },
    release: id => { calls.push(['release', id]) },
    bind: async () => null,
    note: () => {},
  }))
  await service.fork({ sessionId: 'parent-4' })
  await settle()
  assert.deepEqual(calls, [])
  restore()

  // 绑定 Promise 直接 reject 也要撤回认领、只记诊断。
  const released = []
  const notes = []
  const failing = { fork: async () => 'child-5' }
  const restore2 = installForkInheritance(failing, createForkInheritance({
    profileOf: id => id === 'parent-5' ? 'ws_d' : undefined,
    mainDirOf: () => undefined,
    claim: () => {},
    release: id => { released.push(id) },
    bind: async () => { throw new Error('网络断开') },
    note: (_message, error) => { notes.push(error) },
  }))
  await failing.fork({ sessionId: 'parent-5' })
  await settle()
  assert.deepEqual(released, ['child-5'])
  assert.equal(notes.length, 1)
  restore2()
})

test('还原只撤自己的包装，不覆盖别人换上去的实现', () => {
  const service = { fork: async () => 'child' }
  const restore = installForkInheritance(service, () => {})
  const foreign = async () => 'other'
  service.fork = foreign
  restore()
  assert.equal(service.fork, foreign)
})

test('服务缺失或没有 fork 时不包装（silent no-op）', () => {
  const absentRestore = installForkInheritance(undefined, () => {})
  assert.equal(typeof absentRestore, 'function')
  absentRestore()
  const bare = {}
  installForkInheritance(bare, () => {})
  assert.equal(bare.fork, undefined)
})

test('traceable proxy：真实实例经 Symbol.for("cordis.original") 取', () => {
  const real = { fork: async () => 'child' }
  const original = real.fork
  const proxy = { [Symbol.for('cordis.original')]: real }
  assert.equal(realService(proxy), real)
  assert.equal(realService(real), real)
  const restore = installForkInheritance(proxy, () => {})
  assert.notEqual(real.fork, original, '包装落在真实实例上')
  restore()
  assert.equal(real.fork, original)
})

test('分叉创建后改名失败仍继承一次，工作区附着失败不继承，两种异常都原样返回', async () => {
  for (const stage of ['成功', '改名失败', '附着失败']) {
    const failure = new Error(stage)
    if (stage === '附着失败') failure.rpcError = { code: 'session/workspace-attach-failed' }
    const created = []
    const inherited = []
    const service = {
      async fork(request) {
        assert.equal(request.atSeq, 8)
        assert.equal(request.allowMigration, true)
        request.onCreated('child')
        if (stage !== '成功') throw failure
        return 'child'
      },
    }
    const restore = installForkInheritance(service, (...ids) => inherited.push(ids))
    const forked = service.fork({ sessionId: 'p', increaseTitle: true, atSeq: 8, allowMigration: true, onCreated: id => created.push(id) })
    if (stage === '成功') assert.equal(await forked, 'child')
    else await assert.rejects(forked, error => error === failure)
    assert.deepEqual(created, ['child'])
    assert.deepEqual(inherited, stage === '附着失败' ? [] : [['p', 'child']])
    restore()
  }
})

test('继承写入同步抛错不能留下认领；旧请求和旧组快照不能撤掉新认领', () => {
  const failures = []
  createForkInheritance({
    profileOf: id => id === 'parent' ? 'ws_a' : undefined,
    mainDirOf: () => 'D:/beta', claim: claimProfileSession, release: releaseProfileSession,
    bind: () => { throw new Error('绑定失败') }, note: (_label, error) => failures.push(error.message),
  })('parent', 'reused')
  assert.deepEqual(failures, ['绑定失败'])
  assert.equal(currentProfileClaims().has('reused'), false)
  const old = claimProfileSession('reused', 'ws_b')
  claimProfileSession('reused', 'ws_b')
  releaseProfileSession('reused', old)
  retireSettledProfileClaims({ reused: 'ws_a' })
  assert.equal(currentProfileClaims().get('reused'), 'ws_b')
  retireSettledProfileClaims({ reused: 'ws_b' })
  assert.equal(currentProfileClaims().has('reused'), false)
})

test('认领表：claim/release 幂等，快照身份只在变更时更换', () => {
  const before = currentProfileClaims()
  claimProfileSession('s-1', 'ws_x')
  const claimed = currentProfileClaims()
  assert.notEqual(claimed, before)
  assert.equal(claimed.get('s-1'), 'ws_x')
  claimProfileSession('s-1', 'ws_x')
  assert.equal(currentProfileClaims(), claimed, '同一归属重复认领不产生新快照')
  releaseProfileSession('s-1')
  assert.equal(currentProfileClaims().has('s-1'), false)
  const settled = currentProfileClaims()
  releaseProfileSession('s-1')
  assert.equal(currentProfileClaims(), settled, '未认领时撤回不产生新快照')
})

test('静默绑定：失败只回原文、不占面板 error 席位；成功更新快照', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ ok: false, error: '该会话的工作区（D:\\work）不在这份工作组的目录里' }),
    })
    const message = await bindProfileSession('child-quiet', 'ws_q')
    assert.equal(message, '该会话的工作区（D:\\work）不在这份工作组的目录里')
    assert.equal(profilesError(), null, '后台绑定失败不写面板错误：面板只显示它自己的请求')
    assert.equal(sessionProfileOf('child-quiet'), undefined)

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true, profiles: [], sessions: { 'child-quiet': 'ws_q' }, resolved: [],
      }),
    })
    assert.equal(await bindProfileSession('child-quiet', 'ws_q'), null)
    assert.equal(sessionProfileOf('child-quiet'), 'ws_q', '写成功后快照立即更新，页面据此退休认领')

    // 面板自己的写正在途中时，后台静默绑定失败不能复位 loading、也不能占 error。
    let releasePanelWrite
    globalThis.fetch = () => new Promise((resolve) => { releasePanelWrite = resolve })
    const panelWrite = runProfileMutation({ action: 'save', name: 'x' })
    assert.equal(profilesLoading(), true, '面板写自己在途')
    globalThis.fetch = async () => ({
      ok: false, status: 400, text: async () => JSON.stringify({ ok: false, error: '不在这份工作组的目录里' }),
    })
    assert.equal(await bindProfileSession('child-quiet-2', 'ws_q'), '不在这份工作组的目录里')
    assert.equal(profilesLoading(), true, '静默失败不动面板的 loading 席位')
    assert.equal(profilesError(), null, '静默失败不写面板错误')
    releasePanelWrite({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, profiles: [], sessions: {}, resolved: [] }) })
    await panelWrite
    assert.equal(profilesLoading(), false, '面板自己的写结算后才复位')
  } finally {
    globalThis.fetch = original
  }
})

test('包装保留调用方 this（宿主 fork 依赖 this.list/this.manager）', async () => {
  const service = {
    marker: 'kept',
    async fork(request) { return `${this.marker}:${request.sessionId}` },
  }
  const restore = installForkInheritance(service, () => {})
  assert.equal(await service.fork({ sessionId: 'p' }), 'kept:p', 'this 不能丢：丢了宿主 fork 内部会 TypeError')
  restore()
})

test('原方法 reject 原样透出：不认领、不写绑定', async () => {
  const calls = []
  const failure = new Error('session/fork-unavailable')
  const service = { fork: async () => { throw failure } }
  const restore = installForkInheritance(service, createForkInheritance({
    profileOf: () => 'ws_e',
    mainDirOf: () => undefined,
    claim: (...args) => { calls.push(['claim', ...args]) },
    release: id => { calls.push(['release', id]) },
    bind: async (...args) => { calls.push(['bind', ...args]); return null },
    note: () => {},
  }))
  await assert.rejects(service.fork({ sessionId: 'parent-6' }), error => error === failure)
  await settle()
  assert.deepEqual(calls, [], '分叉没成功就没有子会话可认领')
  restore()
})

test('继承动作自身抛错不连坐分叉（只记一条警告）', async () => {
  const warned = []
  const original = console.warn
  console.warn = (...args) => { warned.push(args) }
  try {
    const service = { fork: async () => 'child-7' }
    const restore = installForkInheritance(service, () => { throw new Error('claim 抛错') })
    assert.equal(await service.fork({ sessionId: 'parent-7' }), 'child-7')
    assert.equal(warned.length, 1)
    restore()
  } finally {
    console.warn = original
  }
})

test('卸载后旧包装不再产生副作用（即使仍被别人包装链带着调用）', async () => {
  const seen = []
  const service = { fork: async () => 'child-8' }
  const restore = installForkInheritance(service, (...args) => { seen.push(args) })
  const stale = service.fork
  service.fork = async (request) => stale(request)
  restore()
  assert.equal(await service.fork({ sessionId: 'parent-8' }), 'child-8')
  assert.deepEqual(seen, [], '卸载后不再认领/写绑定')
})

test('认领退休：绑定落进快照即撤，未落进的保留', () => {
  claimProfileSession('retire-1', 'ws_a')
  claimProfileSession('retire-2', 'ws_a')
  retireSettledProfileClaims({ 'retire-1': 'ws_a' })
  assert.equal(currentProfileClaims().has('retire-1'), false)
  assert.equal(currentProfileClaims().get('retire-2'), 'ws_a', '快照里还没有的认领要保留')
  retireSettledProfileClaims({ 'retire-1': 'ws_a' })
  assert.equal(currentProfileClaims().get('retire-2'), 'ws_a', '重复退休幂等')
  releaseProfileSession('retire-2')
  assert.equal(currentProfileClaims().has('retire-2'), false)
})
