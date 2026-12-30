// 工作组运行时核心逻辑：DSH 0.4 workspaceRegistry.environments.mainDirectory（含 this 绑定）与旧 path 兼容、
// 对称可写根登记/替换/撤销、绑定与改绑判据、保存冲突确认解绑、mainDirOf 读时回落不反写、
// worktreesForSnapshot 存活裁剪，以及 workspaceGroups 对外服务有效目录与 onChange。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProfileRuntime } from '../src/host/runtime.ts'
import { createRoutes } from '../src/host/routes.ts'

class FakeEnvironments {
  #dirs
  constructor(entries) { this.#dirs = new Map(entries) }
  mainDirectory(id) { return this.#dirs.get(id) }
}

function makeStore(state) {
  return { state, persistSoon() {}, persistNow() {}, load() {}, syncFromDisk() {}, flush() {} }
}

/** 默认使用 DSH 0.4 的 defaultEnvironmentId + environments.mainDirectory（原型方法校验 this 绑定）。 */
function makeCtx({ agents = [], workspaces, legacyWorkspaces } = {}) {
  const calls = []
  const live = { list: () => agents }
  let registry
  if (workspaces !== undefined) {
    const envEntries = []
    const listEntries = workspaces.map((ws, i) => {
      const envId = `env-${i}`
      envEntries.push([envId, ws.path])
      return { defaultEnvironmentId: envId, sessionIds: ws.sessionIds }
    })
    const environments = new FakeEnvironments(envEntries)
    registry = { list: () => listEntries, environments }
  } else if (legacyWorkspaces !== undefined) {
    registry = { list: () => legacyWorkspaces }
  }
  return {
    calls,
    get(name) {
      if (name === 'agents') return live
      if (name === 'workingDirectory') return { get: () => undefined }
      if (name === 'workspaceRegistry') return registry
      return undefined
    },
    sandboxPolicy: {
      registerWritableRoot(session, directory) {
        calls.push({ kind: 'register', sessionId: session.id, directory })
        return () => { calls.push({ kind: 'dispose', sessionId: session.id, directory }) }
      },
    },
  }
}

const profile = (over = {}) => ({ id: 'p1', name: '一号', root: 'D:\\work\\alpha', rootAlias: 'alpha', extras: [], ...over })
const session = (id = 's1', cwd = 'D:\\work\\alpha') => ({ id, header: { cwd } })

test('对称可写根：未绑定不登记，已绑定按对称集合幂等登记/替换/撤销', () => {
  // 未绑定不登记
  const unboundCtx = makeCtx()
  const unboundRt = createProfileRuntime(unboundCtx, makeStore({
    version: 4, profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })], sessions: {},
  }), () => {})
  unboundRt.attach({ session: session() })
  assert.deepEqual(unboundCtx.calls, [])

  // 附加目录作为工作区时主目录也登记，工作目录子目录跳过；重复 refresh 幂等
  const own = session('s1', 'D:\\work\\beta')
  const ctx = makeCtx({
    agents: [{ session: own }],
    workspaces: [{ path: 'D:\\work\\beta', sessionIds: ['s1'] }],
  })
  const store = makeStore({
    version: 4,
    profiles: [profile({ extras: [
      { alias: 'beta', path: 'D:\\work\\beta' },
      { alias: 'inner', path: 'D:\\work\\beta\\docs' },
    ] })],
    sessions: { s1: { profileId: 'p1' } },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  runtime.attach({ session: own })
  runtime.refresh(own)
  assert.deepEqual(ctx.calls, [{ kind: 'register', sessionId: 's1', directory: 'D:\\work\\alpha' }])

  // 配置变更先撤销旧根再登记新根
  const saved = runtime.save({
    id: 'p1', name: '一号', root: 'D:\\work\\alpha', rootAlias: 'alpha',
    extras: [{ alias: 'beta', path: 'D:\\work\\beta' }, { alias: 'two', path: 'D:\\ide\\two' }],
  })
  assert.equal(saved.ok, true)
  assert.deepEqual(ctx.calls.map(c => `${c.kind}:${c.directory}`), [
    'register:D:\\work\\alpha',
    'dispose:D:\\work\\alpha',
    'register:D:\\work\\alpha',
    'register:D:\\ide\\two',
  ])

  // release 撤销
  runtime.release({ session: own })
  assert.equal(ctx.calls.filter(c => c.kind === 'dispose').length, 3)
})

test('向后兼容旧版 workspaceRegistry.list 直接提供 path', () => {
  const ctx = makeCtx({ legacyWorkspaces: [{ path: 'D:\\work\\alpha', sessionIds: ['s1'] }] })
  const runtime = createProfileRuntime(ctx, makeStore({
    version: 4, profiles: [profile()], sessions: { s1: { profileId: 'p1' } },
  }), () => {})
  assert.equal(runtime.workspaceOf('s1'), 'D:\\work\\alpha')
  assert.equal(runtime.resolveFor(session('s1'))?.id, 'p1')
})

test('绑定判据、改绑与失效绑定处理', () => {
  const ctx = makeCtx({
    workspaces: [
      { path: 'D:\\work\\alpha', sessionIds: ['s1', 's9'] },
      { path: 'E:\\other', sessionIds: ['stale'] },
    ],
  })
  const store = makeStore({
    version: 4,
    profiles: [
      profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] }),
      profile({ id: 'p2', name: '二号', root: 'E:\\elsewhere' }),
      profile({ id: 'p3', name: '三号', root: 'D:\\work\\alpha' }),
      profile({ id: 'p4', name: '四号', root: 'E:\\other' }),
    ],
    sessions: { s1: { profileId: 'p1' }, stale: { profileId: 'p1' } },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  assert.equal(runtime.bind(' ', 'p1').ok, false)
  assert.equal(runtime.bind('s1', 'ghost').ok, false)
  assert.equal(runtime.bind('s9', 'p2').ok, false, '工作区不在组内拒绝绑定')

  // 失效绑定按未归属处理且不阻挡改绑
  assert.equal(runtime.resolveFor(session('stale', 'E:\\other')), undefined)
  assert.equal(runtime.contextFor(session('stale', 'E:\\other')), '')
  assert.equal(runtime.bind('stale', 'p4').ok, true)
  assert.deepEqual(store.state.sessions.stale, { profileId: 'p4', mainDir: 'E:\\other' })

  // 已归属会话可直接改绑
  assert.equal(runtime.bind('s1', 'p3').ok, true)
  assert.deepEqual(store.state.sessions.s1, { profileId: 'p3', mainDir: 'D:\\work\\alpha' })

  // 工作区注册表缺失时信任绑定
  const noRegRt = createProfileRuntime(makeCtx(), makeStore({
    version: 4, profiles: [profile({ id: 'p2', root: 'E:\\elsewhere' })], sessions: { s9: { profileId: 'p2' } },
  }), () => {})
  assert.equal(noRegRt.resolveFor(session('s9', 'D:\\work\\alpha'))?.id, 'p2')
})

test('保存冲突先报冲突会话，acknowledgeUnbind 后落盘解绑；删除清绑定并撤可写根', () => {
  const own = session('s1', 'D:\\work\\beta')
  const ctx = makeCtx({
    agents: [{ session: own }],
    workspaces: [{ path: 'D:\\work\\beta', sessionIds: ['s1'] }],
  })
  const store = makeStore({
    version: 4,
    profiles: [profile({ extras: [{ alias: 'beta', path: 'D:\\work\\beta' }] })],
    sessions: { s1: { profileId: 'p1' } },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const withoutBeta = {
    id: 'p1', name: '一号', root: 'D:\\work\\alpha', rootAlias: 'alpha',
    extras: [{ alias: 'gamma', path: 'D:\\work\\gamma' }],
  }

  const conflicted = runtime.save(withoutBeta)
  assert.equal(conflicted.ok, false)
  assert.deepEqual(conflicted.conflicts, ['s1'])
  assert.deepEqual(store.state.sessions, { s1: { profileId: 'p1' } })

  assert.equal(runtime.save(withoutBeta, { acknowledgeUnbind: true }).ok, true)
  assert.deepEqual(store.state.sessions, {})

  // 重新绑定后删除配置应清绑定并撤销可写根
  const ctx2 = makeCtx({ agents: [{ session: session() }] })
  const store2 = makeStore({
    version: 4,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: {},
  })
  const rt2 = createProfileRuntime(ctx2, store2, () => {})
  rt2.bind('s1', 'p1')
  assert.equal(rt2.remove('p1').ok, true)
  assert.deepEqual(store2.state.sessions, {})
  assert.deepEqual(ctx2.calls.map(c => c.kind), ['register', 'dispose'])
})

test('mainDirOf 读时回落不反写；同组重复绑定不覆盖 mainDir；失效提示值退回工作区', () => {
  const beta = 'D:\\work\\beta'
  const gamma = 'D:\\work\\gamma'
  const ctx = makeCtx({ workspaces: [{ path: beta, sessionIds: ['s1', 's2', 'fork'] }] })
  const notes = []
  const store = makeStore({
    version: 4,
    profiles: [profile({ extras: [{ alias: 'beta', path: beta }, { alias: 'gamma', path: gamma }] })],
    sessions: { s1: { profileId: 'p1', mainDir: gamma }, s2: { profileId: 'p1' } },
  })
  const runtime = createProfileRuntime(ctx, store, (src, err) => notes.push(`${src}:${err}`))

  assert.equal(runtime.mainDirOf('s1'), gamma)
  assert.equal(runtime.mainDirOf('s2'), 'D:\\work\\alpha')
  assert.equal(runtime.mainDirOf('s3'), undefined)
  assert.deepEqual(runtime.mainDirsForSnapshot(), { s1: gamma, s2: 'D:\\work\\alpha' })

  // 同组重复绑定不覆盖已有 mainDir、不回填旧记录
  assert.equal(runtime.bind('s1', 'p1', beta).ok, true)
  assert.equal(runtime.bind('s2', 'p1').ok, true)
  assert.deepEqual(store.state.sessions, { s1: { profileId: 'p1', mainDir: gamma }, s2: { profileId: 'p1' } })

  // 显式 mainDir 不在组内时退回会话工作区并记诊断
  assert.equal(runtime.bind('fork', 'p1', 'D:\\elsewhere').ok, true)
  assert.deepEqual(store.state.sessions.fork, { profileId: 'p1', mainDir: beta })
  assert.equal(notes.length, 1)

  // 组编辑移除 gamma 后读时回落默认主目录，但不反写用户持久化记录
  assert.equal(runtime.save(profile({ extras: [{ alias: 'beta', path: beta }] })).ok, true)
  assert.equal(runtime.mainDirOf('s1'), 'D:\\work\\alpha')
  assert.deepEqual(store.state.sessions.s1, { profileId: 'p1', mainDir: gamma })
})

test('@ 匹配目录、索引预算与搜索行为配置严格校验：合法项归一化落盘，非法返回原因且不写状态', () => {
  const store = makeStore({ version: 4, profiles: [], sessions: {} })
  const runtime = createProfileRuntime(makeCtx(), store, () => {})
  const valid = {
    directories: [' .agents/ ', 'docs\\.notes'],
    maxEntries: 100000,
    unlimitedOnEmpty: false,
    slashAsSeparator: true,
  }
  assert.equal('reference' in store.state, false)
  assert.equal(runtime.saveReference(valid).ok, true)
  assert.deepEqual(store.state.reference, {
    directories: ['.agents', 'docs/.notes'],
    maxEntries: 100000,
    unlimitedOnEmpty: false,
    slashAsSeparator: true,
  })

  for (const bad of [
    null,
    { ...valid, directories: 'x' },
    { ...valid, directories: [''] },
    { ...valid, directories: ['/abs'] },
    { ...valid, directories: ['../x'] },
    { ...valid, directories: ['.agents', '.agents/'] },
    { directories: [], maxEntries: 50000 },
    { directories: [], maxEntries: 50000, unlimitedOnEmpty: true },
    { ...valid, maxEntries: 99 },
    { ...valid, maxEntries: 1000001 },
    { ...valid, maxEntries: 1.5 },
    { ...valid, unlimitedOnEmpty: 'yes' },
    { ...valid, slashAsSeparator: 'yes' },
    { ...valid, slashAsSeparator: undefined },
  ]) {
    const result = runtime.saveReference(bad)
    assert.equal(result.ok, false, JSON.stringify(bad))
  }
  assert.deepEqual(store.state.reference, {
    directories: ['.agents', 'docs/.notes'],
    maxEntries: 100000,
    unlimitedOnEmpty: false,
    slashAsSeparator: true,
  }, '非法保存不改状态')
  assert.equal(runtime.saveReference({
    directories: [],
    maxEntries: 50000,
    unlimitedOnEmpty: true,
    slashAsSeparator: false,
  }).ok, true)
  assert.deepEqual(store.state.reference, {
    directories: [],
    maxEntries: 50000,
    unlimitedOnEmpty: true,
    slashAsSeparator: false,
  })
})

test('HTTP reference 路由完整透传匹配目录、预算与两个搜索行为开关', async () => {
  const store = makeStore({ version: 4, profiles: [], sessions: {} })
  const ctx = makeCtx()
  const runtime = createProfileRuntime(ctx, store, () => {})
  const routes = createRoutes(ctx, runtime, () => {}, {
    info: async () => ({}),
    create: async () => ({}),
    restore: async () => ({ moved: false, attached: 0 }),
  })
  const payload = JSON.stringify({
    action: 'reference',
    directories: ['.agents'],
    maxEntries: 80000,
    unlimitedOnEmpty: false,
    slashAsSeparator: false,
  })
  let status = 0
  let body = ''
  const request = {
    method: 'POST',
    headers: { host: '127.0.0.1:3000', 'content-type': 'application/json' },
    on(event, listener) {
      if (event === 'data') listener(Buffer.from(payload, 'utf8'))
      if (event === 'end') listener()
      return this
    },
    destroy() {},
  }
  const response = {
    writeHead(code) { status = code; return this },
    end(text) { body = text ?? ''; return this },
  }
  await routes.handleProfiles(request, response)
  assert.equal(status, 200, body)
  assert.deepEqual(store.state.reference, {
    directories: ['.agents'],
    maxEntries: 80000,
    unlimitedOnEmpty: false,
    slashAsSeparator: false,
  })
})

test('workspaceGroups 对外服务：有效目录随 worktree 切换更新并触发 onChange，可写根同口径', () => {
  const own = session('s1', 'D:\\work\\alpha\\.worktrees\\dev')
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\alpha', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 4,
    profiles: [profile({ extras: [{ alias: 'beta', path: 'D:\\work\\beta' }] })],
    sessions: { s1: { profileId: 'p1' } },
    worktrees: {},
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const api = runtime.groups()
  let notified = 0
  const off = api.onChange(() => { notified += 1 })

  assert.deepEqual(api.directoriesFor('s1')?.dirs, ['D:\\work\\alpha', 'D:\\work\\beta'])
  assert.equal(api.directoriesFor('s2'), undefined)

  runtime.setWorktree('s1', {
    primary: { path: 'D:\\work\\alpha\\.worktrees\\dev', branch: 'dev', source: 'D:\\work\\alpha' },
    createdAt: '2026-01-02T03:04:05.000Z',
    extras: [{ path: 'D:\\work\\beta\\.worktrees\\dev', branch: 'dev', source: 'D:\\work\\beta' }],
  })
  assert.ok(notified >= 1)
  assert.deepEqual(api.directoriesFor('s1')?.dirs, ['D:\\work\\alpha\\.worktrees\\dev', 'D:\\work\\beta\\.worktrees\\dev'])

  runtime.attach({ session: own })
  assert.deepEqual(
    ctx.calls.filter(c => c.kind === 'register').map(c => c.directory),
    ['D:\\work\\beta\\.worktrees\\dev'],
    '可写根登记有效目录而非被覆盖的源目录',
  )

  off()
  const before = notified
  runtime.setWorktree('s1', null)
  assert.equal(notified, before, '取消订阅后不再通知')
  assert.deepEqual(api.directoriesFor('s1')?.dirs, ['D:\\work\\alpha', 'D:\\work\\beta'])
})

test('worktreesForSnapshot 按真实文件系统存活状态裁剪检出记录', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dshwm-snapshot-'))
  try {
    const aliveExtra = join(home, 'extra')
    await mkdir(aliveExtra, { recursive: true })
    const runtime = createProfileRuntime(makeCtx(), makeStore({ version: 4, profiles: [profile()], sessions: {} }), () => {})
    runtime.setWorktree('s-here', { primary: { path: home, branch: 'fix', source: 'D:\\work\\alpha' }, createdAt: '', extras: [] })
    runtime.setWorktree('s-gone', { primary: { path: join(home, 'gone'), branch: 'fix', source: 'D:\\work\\alpha' }, createdAt: '', extras: [] })
    runtime.setWorktree('s-downgrade', {
      primary: { path: join(home, 'gone'), branch: 'fix', source: 'D:\\work\\alpha' },
      createdAt: '',
      extras: [
        { path: aliveExtra, branch: 'dev', source: 'D:\\work\\beta' },
        { path: join(home, 'gone-extra'), branch: 'dev', source: 'D:\\work\\gamma' },
      ],
    })
    const snap = runtime.worktreesForSnapshot()
    assert.deepEqual(Object.keys(snap).sort(), ['s-downgrade', 's-here'])
    assert.equal(snap['s-downgrade'].primary, null)
    assert.deepEqual(snap['s-downgrade'].extras, [{ path: aliveExtra, branch: 'dev', source: 'D:\\work\\beta' }])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
