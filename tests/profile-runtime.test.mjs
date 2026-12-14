// 工作组运行时的行为：绑定判据（工作组的目录包含会话工作区）、已归属允许直接改绑、
// 工作区不可解析时信任绑定、目录集合对称（会话工作区是附加目录时主目录也登记）、
// 提示的别名表覆盖组里每条目录并标出当前工作目录、保存冲突先报后确认解绑。
// 归属不依赖会话创建事件（`sessions.create` 会复用空白会话，那条路径没有 `agent/created`）。
// 假 ctx 只证明「在期望时机调用了 sandboxPolicy.registerWritableRoot 并正确释放」，
// 宿主是否真的放行写入仍以真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProfileRuntime } from '../src/host/runtime.ts'
import { DISPLAY_HOURS_MAX } from '../src/display.ts'
import { MESSAGING_MAX_MAX, MESSAGING_WINDOW_MIN } from '../src/messaging.ts'
import { DEFAULT_WORKTREE, WORKTREE_DEPTH_MAX } from '../src/worktree-config.ts'

function makeStore(state) {
  return {
    state,
    persistSoon() {},
    persistNow() {},
    load() {},
    syncFromDisk() {},
    flush() {},
  }
}

function makeCtx({ agents = [], workspaces } = {}) {
  const calls = []
  const live = { list: () => agents }
  return {
    calls,
    get(name) {
      if (name === 'agents') return live
      if (name === 'workingDirectory') return { get: () => undefined }
      if (name === 'workspaceRegistry') return workspaces === undefined ? undefined : { list: () => workspaces }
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

function profile(over = {}) {
  return { id: 'p1', name: '一号', root: 'D:\\work\\alpha', rootAlias: 'alpha', extras: [], ...over }
}

function session(id = 's1', cwd = 'D:\\work\\alpha') {
  return { id, header: { cwd } }
}

test('没有绑定时不注入也不登记：目录相同也不会自动归属', () => {
  const ctx = makeCtx()
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: {},
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  runtime.attach({ session: session() })

  assert.deepEqual(ctx.calls, [])
  assert.deepEqual(store.state.sessions, {})
})

test('已绑定的会话：附加目录登记为可写根，与工作目录重叠的项跳过', () => {
  const ctx = makeCtx()
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [
      { alias: 'ide', path: 'D:\\ide\\harness' },
      { alias: 'inner', path: 'D:\\work\\alpha\\docs' },
    ] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  runtime.attach({ session: session() })

  assert.deepEqual(ctx.calls, [{ kind: 'register', sessionId: 's1', directory: 'D:\\ide\\harness' }])
  assert.deepEqual(store.state.sessions, { s1: 'p1' }, '已有绑定不被改写')
})

test('bind 立即登记、解除立即撤销（配置面板的显式选择走这条）', () => {
  const ctx = makeCtx({ agents: [{ session: session() }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: {},
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  const bound = runtime.bind('s1', 'p1')
  assert.equal(bound.ok, true)
  assert.deepEqual(ctx.calls, [{ kind: 'register', sessionId: 's1', directory: 'D:\\ide\\harness' }])

  runtime.bind('s1', null)
  assert.deepEqual(store.state.sessions, {})
  assert.deepEqual(ctx.calls.map(call => call.kind), ['register', 'dispose'])
})

test('bind 拒绝空会话 id 与不存在的配置', () => {
  const ctx = makeCtx()
  const runtime = createProfileRuntime(ctx, makeStore({ version: 2, profiles: [profile()], sessions: {} }), () => {})
  assert.deepEqual(runtime.bind(' ', 'p1'), { ok: false, error: '会话 id 不能为空' })
  assert.deepEqual(runtime.bind('s1', 'ghost'), { ok: false, error: '配置不存在' })
})

test('重复刷新同一配置不重复登记', () => {
  const ctx = makeCtx()
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const own = session()

  runtime.refresh(own)
  runtime.refresh(own)

  assert.equal(ctx.calls.filter(call => call.kind === 'register').length, 1)
})

test('配置改为另一组附加目录时先撤销旧登记再登记新的', () => {
  const own = session()
  // save 的刷新走宿主 Agent 注册表；假 ctx 要把该会话列进去。
  const ctx = makeCtx({ agents: [{ session: own }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'one', path: 'D:\\ide\\one' }] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  runtime.attach({ session: own })

  const saved = runtime.save({
    id: 'p1',
    name: '一号',
    root: 'D:\\work\\alpha',
    rootAlias: 'alpha',
    extras: [{ alias: 'two', path: 'D:\\ide\\two' }],
  })

  assert.equal(saved.ok, true)
  assert.deepEqual(ctx.calls.map(call => `${call.kind}:${call.directory}`), [
    'register:D:\\ide\\one',
    'dispose:D:\\ide\\one',
    'register:D:\\ide\\two',
  ])
})

test('对外服务 workspaceGroups：绑定给出目录集合，未绑定为 undefined，写操作触发通知', () => {
  const ctx = makeCtx()
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const api = runtime.groups()
  let notified = 0
  const off = api.onChange(() => { notified += 1 })

  const view = api.directoriesFor('s1')
  assert.equal(view?.profileId, 'p1')
  assert.equal(view?.name, '一号')
  assert.equal(view?.root, 'D:\\work\\alpha')
  assert.deepEqual(view?.dirs, ['D:\\work\\alpha', 'D:\\ide\\harness'], '主目录在前，顺序即配置顺序')
  assert.equal(api.directoriesFor('s2'), undefined, '未绑定为 undefined')
  assert.equal(api.directoriesFor(''), undefined)

  runtime.bind('s1', null)
  assert.equal(notified, 1, '解绑要通知消费方')

  off()
  runtime.bind('s1', 'p1')
  assert.equal(notified, 1, '取消订阅后不再通知')
})

test('保存时校验失败不落盘、不刷新', () => {
  const ctx = makeCtx()
  const runtime = createProfileRuntime(ctx, makeStore({ version: 2, profiles: [], sessions: {} }), () => {})
  const result = runtime.save({ name: 'x', root: 'relative', rootAlias: 'x', extras: [] })
  assert.equal(result.ok, false)
  assert.match(result.error, /绝对路径/)
})

test('会话销毁时撤销它自己的登记', () => {
  const ctx = makeCtx()
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: { s1: 'p1' },
  })
  const own = session()
  const runtime = createProfileRuntime(ctx, store, () => {})
  runtime.attach({ session: own })
  runtime.release({ session: own })

  assert.deepEqual(ctx.calls.map(call => call.kind), ['register', 'dispose'])
})

test('工作区不可解析时信任绑定：注册表缺失或会话不在任何工作区都不额外校验', () => {
  const ctx = makeCtx()
  const elsewhere = profile({ id: 'p2', name: '二号', root: 'E:\\elsewhere' })
  const store = makeStore({
    version: 2,
    profiles: [profile(), elsewhere],
    sessions: { s9: 'p2' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  assert.equal(runtime.resolveFor(session('s9', 'D:\\work\\alpha'))?.id, 'p2')
  assert.equal(runtime.resolveFor(session('s8', 'D:\\work\\alpha')), undefined)

  // 绑定指向已删除的配置时视为未绑定
  store.state = { ...store.state, sessions: { s9: 'gone' } }
  assert.equal(runtime.resolveFor(session('s9', 'D:\\work\\alpha')), undefined)
})

test('绑定判据：目录集合必须包含会话工作区；已归属的会话可以直接改绑', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\alpha', sessionIds: ['s1', 's9'] }] })
  const store = makeStore({
    version: 2,
    profiles: [
      profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] }),
      profile({ id: 'p2', name: '二号', root: 'E:\\elsewhere' }),
      profile({ id: 'p3', name: '三号', root: 'D:\\work\\alpha' }),
    ],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  // 工作区不在该组的目录里：拒绝（未归属的会话）
  const mismatch = runtime.bind('s9', 'p2')
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.error, /不在这份工作组的目录里/)
  // 已归属：任务中途换归属是正常操作，直接覆盖旧绑定
  const rebind = runtime.bind('s1', 'p3')
  assert.equal(rebind.ok, true)
  assert.deepEqual(store.state.sessions, { s1: 'p3' })
})

test('失效绑定不挡改绑：工作区已不在原组时直接覆盖', () => {
  // s1 的工作区在 E:\other，原绑定 p1 只含 D:\work\alpha + D:\ide\harness。
  const ctx = makeCtx({ workspaces: [{ path: 'E:\\other', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile(), profile({ id: 'p3', name: '三号', root: 'E:\\other' })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  // 运行时与界面都按未归属处理
  assert.equal(runtime.resolveFor(session('s1', 'E:\\other')), undefined)
  const rebound = runtime.bind('s1', 'p3')
  assert.equal(rebound.ok, true)
  assert.deepEqual(store.state.sessions, { s1: 'p3' })
})

test('绑定与工作区不匹配时按未归属处理：不注入提示、不登记可写根', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'E:\\other', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const own = session('s1', 'E:\\other')

  assert.equal(runtime.resolveFor(own), undefined)
  assert.equal(runtime.contextFor(own), '')
  runtime.refresh(own)
  assert.deepEqual(ctx.calls, [])
})

test('会话工作区是附加目录时：主目录也登记为可写根（目录集合对称）', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\beta', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'beta', path: 'D:\\work\\beta' }] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const own = session('s1', 'D:\\work\\beta')

  runtime.attach({ session: own })

  // 工作目录 beta 跳过，主目录 alpha 与 extras 同等待遇被登记
  assert.deepEqual(ctx.calls, [{ kind: 'register', sessionId: 's1', directory: 'D:\\work\\alpha' }])
})

test('提示文本的别名表覆盖每条目录、只标注当前工作目录（别名不随相对可达而省略）', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\ide\\harness', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  // 工作目录是附加目录：两条目录都在表里，只有附加目录带标记（否则模型认不出自己的别名）
  const fromExtra = runtime.contextFor(session('s1', 'D:\\ide\\harness'))
  assert.match(fromExtra, /当前工作目录：D:\\ide\\harness/)
  assert.ok(fromExtra.includes('- alpha → D:\\work\\alpha'))
  assert.ok(!fromExtra.includes('- alpha → D:\\work\\alpha（当前工作目录）'))
  assert.ok(fromExtra.includes('- ide → D:\\ide\\harness（当前工作目录）'))
  assert.match(fromExtra, /提到不在当前工作目录下的目录时/)

  // 工作目录是主目录：主目录那一行才有标记
  const fromRoot = runtime.contextFor(session('s1', 'D:\\work\\alpha'))
  assert.ok(fromRoot.includes('- alpha → D:\\work\\alpha（当前工作目录）'))
  assert.ok(fromRoot.includes('- ide → D:\\ide\\harness'))
  assert.ok(!fromRoot.includes('- ide → D:\\ide\\harness（当前工作目录）'))
  assert.match(fromRoot, /提到不在当前工作目录下的目录时/)
})

test('worktree 记录在：工作组说明按有效目录渲染（别名指向检出并标注源）、对外服务同口径', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\alpha', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'beta', path: 'D:\\work\\beta' }] })],
    sessions: { s1: 'p1' },
    worktrees: {
      s1: {
        primary: { path: 'D:\\work\\alpha\\.worktrees\\dev', branch: 'dev', source: 'D:\\work\\alpha' },
        createdAt: '2026-01-02T03:04:05.000Z',
        extras: [{ path: 'D:\\work\\beta\\.worktrees\\dev', branch: 'dev', source: 'D:\\work\\beta' }],
      },
    },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const own = session('s1', 'D:\\work\\alpha\\.worktrees\\dev')

  const text = runtime.contextFor(own)
  assert.ok(text.includes('- alpha → D:\\work\\alpha\\.worktrees\\dev（当前工作目录；源 D:\\work\\alpha）'), text)
  assert.ok(text.includes('- beta → D:\\work\\beta\\.worktrees\\dev（源 D:\\work\\beta）'), text)
  assert.ok(!text.includes('同一分支还在'), '附加检出已进别名表，不再单独附录')

  // 对外服务 workspaceGroups.directoriesFor 与说明同一口径（有效目录）。
  const view = runtime.groups().directoriesFor('s1')
  assert.deepEqual(view.dirs, ['D:\\work\\alpha\\.worktrees\\dev', 'D:\\work\\beta\\.worktrees\\dev'])
  assert.equal(view.root, 'D:\\work\\alpha\\.worktrees\\dev')

  // 可写根：被覆盖的源目录不登记（已是有效目录口径），未被覆盖的照常。
  runtime.attach({ session: own })
  assert.deepEqual(ctx.calls.filter(call => call.kind === 'register').map(call => call.directory), ['D:\\work\\beta\\.worktrees\\dev'])
})

test('setWorktree 写记录触发 onChange（enter/exit 后对外服务跟改）', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\alpha', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile()],
    sessions: { s1: 'p1' },
    worktrees: {},
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  let notified = 0
  runtime.groups().onChange(() => { notified += 1 })
  runtime.setWorktree('s1', {
    primary: { path: 'D:\\work\\alpha\\.worktrees\\dev', branch: 'dev', source: 'D:\\work\\alpha' },
    createdAt: '2026-01-02T03:04:05.000Z', extras: [],
  })
  assert.ok(notified >= 1)
  assert.deepEqual(runtime.groups().directoriesFor('s1').dirs, ['D:\\work\\alpha\\.worktrees\\dev'])
  runtime.setWorktree('s1', null)
  assert.deepEqual(runtime.groups().directoriesFor('s1').dirs, ['D:\\work\\alpha'])
})

test('单目录的工作组也写成「工作组…的目录」', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\alpha', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ id: 'p4', name: '单目录' })],
    sessions: { s1: 'p4' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  const text = runtime.contextFor(session('s1', 'D:\\elsewhere'))
  assert.match(text, /工作组「单目录」的目录（当前工作目录：D:\\elsewhere）/)
  assert.match(text, /- alpha → D:\\work\\alpha/)
  assert.match(text, /提到不在当前工作目录下的目录时/)
})

test('单目录的工作组且工作目录就是该目录：别名照常告知，不下发解析纪律', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\alpha', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ id: 'p4', name: '单目录' })],
    sessions: { s1: 'p4' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})

  const text = runtime.contextFor(session('s1', 'D:\\work\\alpha'))
  assert.ok(text.includes('- alpha → D:\\work\\alpha（当前工作目录）'))
  assert.ok(!text.includes('提到不在当前工作目录下的目录时'), '没有工作目录之外的目录时不提绝对路径')
})

test('工作目录未知：别名照常列出、不标当前工作目录', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\alpha', sessionIds: ['s1'] }] })
  const store = makeStore({ version: 2, profiles: [profile()], sessions: { s1: 'p1' } })
  const runtime = createProfileRuntime(ctx, store, () => {})

  const text = runtime.contextFor({ id: 's1', header: {} })
  assert.ok(text.includes('- alpha → D:\\work\\alpha'))
  assert.ok(!text.includes('（当前工作目录）'))
  assert.match(text, /提到这些目录时按别名对应到绝对路径/)
})

test('保存冲突：先报出会被解绑的会话，确认后才保存并解绑', () => {
  const ctx = makeCtx({ workspaces: [{ path: 'D:\\work\\beta', sessionIds: ['s1'] }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'beta', path: 'D:\\work\\beta' }] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const withoutBeta = {
    id: 'p1',
    name: '一号',
    root: 'D:\\work\\alpha',
    rootAlias: 'alpha',
    extras: [{ alias: 'gamma', path: 'D:\\work\\gamma' }],
  }

  const conflicted = runtime.save(withoutBeta)
  assert.equal(conflicted.ok, false)
  assert.deepEqual(conflicted.conflicts, ['s1'])
  assert.deepEqual(store.state.sessions, { s1: 'p1' }, '未确认前不落盘')

  const saved = runtime.save(withoutBeta, { acknowledgeUnbind: true })
  assert.equal(saved.ok, true)
  assert.deepEqual(store.state.sessions, {}, '确认后解绑')
  assert.equal(store.state.profiles[0].extras[0].alias, 'gamma')
})

test('删除配置时清掉指向它的绑定', () => {
  const ctx = makeCtx({ agents: [{ session: session() }] })
  const store = makeStore({
    version: 2,
    profiles: [profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })],
    sessions: { s1: 'p1' },
  })
  const runtime = createProfileRuntime(ctx, store, () => {})
  runtime.bind('s1', 'p1')

  const removed = runtime.remove('p1')
  assert.equal(removed.ok, true)
  assert.deepEqual(store.state.sessions, {})
  assert.deepEqual(ctx.calls.map(call => call.kind), ['register', 'dispose'])
})

test('saveDisplay 归一化条数与小时，并保留工作组与绑定', () => {
  const ctx = makeCtx()
  const store = makeStore({ version: 2, profiles: [profile()], sessions: { s1: 'p1' } })
  const runtime = createProfileRuntime(ctx, store, () => {})

  const result = runtime.saveDisplay({ visibleLimit: 0, collapseHours: 999999 })
  assert.equal(result.ok, true)
  assert.deepEqual(store.state.display, { visibleLimit: 1, collapseHours: DISPLAY_HOURS_MAX })
  assert.deepEqual(store.state.sessions, { s1: 'p1' })
  assert.equal(store.state.profiles.length, 1)
})

test('saveMessaging 归一化窗口与条数，并保留工作组与绑定', () => {
  const ctx = makeCtx()
  const store = makeStore({ version: 2, profiles: [profile()], sessions: { s1: 'p1' } })
  const runtime = createProfileRuntime(ctx, store, () => {})

  const result = runtime.saveMessaging({ windowSeconds: 0, maxMessages: 99999 })
  assert.equal(result.ok, true)
  assert.deepEqual(store.state.messaging, {
    windowSeconds: MESSAGING_WINDOW_MIN,
    maxMessages: MESSAGING_MAX_MAX,
  })
  assert.deepEqual(store.state.sessions, { s1: 'p1' })
  assert.equal(store.state.profiles.length, 1)
})

test('存活会话的解析结果只列绑定的那一份', () => {
  const ctx = makeCtx({ agents: [{ session: session('s1') }, { session: session('s2', 'E:\\other') }] })
  const store = makeStore({ version: 2, profiles: [profile()], sessions: { s1: 'p1' } })
  const runtime = createProfileRuntime(ctx, store, () => {})

  assert.deepEqual(runtime.resolvedSessions(), [
    { sessionId: 's1', profileId: 'p1', name: '一号' },
    { sessionId: 's2' },
  ])
})

test('saveWorktree 归一化目录与深度，并保留工作组与绑定', () => {
  const ctx = makeCtx()
  const store = makeStore({ version: 2, profiles: [profile()], sessions: { s1: 'p1' } })
  const runtime = createProfileRuntime(ctx, store, () => {})

  const result = runtime.saveWorktree({ directory: '/abs', depth: 99 })
  assert.equal(result.ok, true)
  assert.deepEqual(store.state.worktree, { directory: DEFAULT_WORKTREE.directory, depth: WORKTREE_DEPTH_MAX })
  assert.deepEqual(store.state.sessions, { s1: 'p1' })
  assert.equal(store.state.profiles.length, 1)
})

test('worktree 记录：写入、读取、清除；空会话 id 不写', () => {
  const ctx = makeCtx()
  const store = makeStore({ version: 2, profiles: [profile()], sessions: {} })
  const runtime = createProfileRuntime(ctx, store, () => {})
  const record = { primary: { path: 'D:\\checkouts\\fix', branch: 'fix', source: 'D:\\work\\alpha' }, createdAt: '', extras: [] }

  runtime.setWorktree('s1', record)
  assert.deepEqual(runtime.worktreeOf('s1'), record)
  runtime.setWorktree(' ', record)
  assert.equal(runtime.worktreeOf(' '), undefined)
  assert.deepEqual(runtime.worktreeOf(undefined), undefined)

  runtime.setWorktree('s1', null)
  assert.equal(runtime.worktreeOf('s1'), undefined)
})

test('快照只带检出目录还在的 worktree 记录', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dshwm-snapshot-'))
  try {
    const ctx = makeCtx()
    const store = makeStore({ version: 2, profiles: [profile()], sessions: {} })
    const runtime = createProfileRuntime(ctx, store, () => {})
    const aliveExtra = join(home, 'extra')
    await mkdir(aliveExtra, { recursive: true })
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
