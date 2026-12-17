// 状态文件存取器（createProfileStore）的跨实例跟盘、防抖保护、写前强制同步与坏盘容错。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProfileRuntime } from '../src/host/runtime.ts'
import { createProfileStore } from '../src/host/state-store.ts'

function makeCtx() {
  return {
    get: () => undefined,
    sandboxPolicy: { registerWritableRoot: () => () => {} },
  }
}

async function withTempHome(run) {
  const home = await mkdtemp(join(tmpdir(), 'dshwm-store-'))
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  try {
    await run(home)
  } finally {
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
}

test('createProfileStore：跨实例跟盘、写前强制同步与坏盘不清空内存态', async () => {
  await withTempHome(async (home) => {
    const notes = []
    const a = createProfileStore((source, error) => { notes.push({ source, error }) })
    const b = createProfileStore((source, error) => { notes.push({ source, error }) })
    a.load()
    b.load()

    const rtA = createProfileRuntime(makeCtx(), a, () => {})
    const rtB = createProfileRuntime(makeCtx(), b, () => {})
    assert.equal(rtA.save({ id: 'p1', name: '组一', root: 'D:\\work\\alpha', rootAlias: 'alpha', extras: [] }).ok, true)

    // 即使落在 50ms 节流窗口内，rtB 写操作前强制跟盘也不应覆盖 rtA 刚保存的配置。
    assert.equal(rtB.bind('s1', 'p1').ok, true)
    b.syncFromDisk(true)
    assert.equal(b.state.profiles.length, 1)
    assert.deepEqual(b.state.sessions, { s1: { profileId: 'p1' } })

    // 磁盘瞬间读到损坏 JSON 时保留合法内存态，且修好文件后下一次跟盘可恢复。
    await writeFile(join(home, 'workspace-mods.json'), '{broken json', 'utf8')
    a.syncFromDisk(true)
    assert.equal(a.state.profiles.length, 1, '跟盘失败不应清空内存里的配置')
    assert.ok(notes.some(entry => entry.source === 'sync'))

    await writeFile(join(home, 'workspace-mods.json'), JSON.stringify({
      version: 4,
      profiles: [{ id: 'p1', name: '组一改名', root: 'D:\\work\\alpha', rootAlias: 'alpha', extras: [] }],
      sessions: { s1: { profileId: 'p1' } },
    }), 'utf8')
    a.syncFromDisk(true)
    assert.equal(a.state.profiles[0].name, '组一改名', '损坏未推进 stamp，修复后下一次跟盘恢复')
  })
})

test('createProfileStore：有待落盘防抖写入时 syncFromDisk 先冲刷本实例改动', async () => {
  await withTempHome(async (home) => {
    const store = createProfileStore(() => {})
    store.load()
    store.state = {
      ...store.state,
      profiles: [{ id: 'p1', name: '待落盘', root: 'D:\\work\\alpha', rootAlias: 'alpha', extras: [] }],
    }
    store.persistSoon()
    // 读取 state 触发 syncFromDisk：应先落盘，不被旧文件冲掉。
    assert.equal(store.state.profiles[0].name, '待落盘')
    const onDisk = JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8'))
    assert.equal(onDisk.profiles[0].name, '待落盘')
    store.flush()
  })
})

test('v2 只读不升级；多实例首写 v4 时保留旧绑定缺省和主检出，后续写不丢新主目录', async () => {
  await withTempHome(async home => {
    const root = join(home, 'app')
    const api = join(home, 'api')
    const primary = { source: root, path: join(root, '.worktrees', 'dev'), branch: 'dev' }
    const file = join(home, 'workspace-mods.json')
    const old = {
      version: 2, profiles: [{ id: 'p1', name: '组一', root, rootAlias: 'app', extras: [{ alias: 'api', path: api }] }],
      sessions: { old: 'p1' }, worktrees: { old: { primary, extras: [], createdAt: '' } },
    }
    await writeFile(file, JSON.stringify(old))
    const open = () => {
      const store = createProfileStore(() => {})
      store.load()
      return createProfileRuntime(makeCtx(), store, () => {})
    }
    const a = open()
    const b = open()
    assert.equal(a.mainDirOf('old'), root)
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), old)
    assert.equal(a.bind('new', 'p1', api).ok, true)
    b.saveDisplay({ visibleLimit: 11, collapseHours: 3 })
    const saved = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(saved.version, 4)
    assert.deepEqual(saved.sessions, { old: { profileId: 'p1' }, new: { profileId: 'p1', mainDir: api } })
    assert.deepEqual(saved.worktrees, old.worktrees)
    assert.equal(b.mainDirOf('new'), api)
  })
})

test('绑定或解除写盘失败不发布错误快照，原归属仍在且可以重试', async () => {
  await withTempHome(async home => {
    const store = createProfileStore(() => {})
    const runtime = createProfileRuntime(makeCtx(), store, () => {})
    const root = join(home, 'app')
    runtime.save({ id: 'p1', name: '一号', root, rootAlias: 'app', extras: [] })
    runtime.bind('s1', 'p1', root)
    let published = 0
    runtime.groups().onChange(() => { published++ })
    // 用普通文件挡住临时目录的创建，稳定制造写失败，不依赖本机权限。
    const blocked = join(home, 'blocked')
    await writeFile(blocked, 'x')
    process.env.DSH_HOME = blocked
    try {
      assert.throws(() => runtime.bind('s1', null), /EEXIST|ENOTDIR/)
      assert.equal(runtime.mainDirOf('s1'), root)
      assert.throws(() => runtime.bind('s2', 'p1', root), /EEXIST|ENOTDIR/)
      assert.equal(runtime.mainDirOf('s2'), undefined)
      assert.equal(published, 0)
    } finally {
      process.env.DSH_HOME = home
    }
    assert.equal(runtime.bind('s1', null).ok, true)
    assert.equal(published, 1)
    assert.deepEqual(JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8')).sessions, {})
  })
})

test('旧状态文件自动迁移：读旧 workspace-sidebar.json、写新 workspace-mods.json 并把旧文件改名 .migrated', async () => {
  await withTempHome(async (home) => {
    const root = join(home, 'app')
    const old = {
      version: 3,
      profiles: [{ id: 'p1', name: '旧组', root, rootAlias: 'app', extras: [] }],
      sessions: { s1: { profileId: 'p1' } },
      display: { visibleLimit: 9, collapseHours: 2 },
      messaging: { windowSeconds: 10, maxMessages: 5 },
      worktree: { directory: '.wt', depth: 1 },
    }
    await writeFile(join(home, 'workspace-sidebar.json'), JSON.stringify(old), 'utf8')
    const notes = []
    const store = createProfileStore((source, error) => { notes.push({ source, error }) })
    store.load()
    assert.equal(store.state.version, 4)
    assert.equal(store.state.profiles[0].name, '旧组')
    assert.deepEqual(store.state.sessions, { s1: { profileId: 'p1' } })
    assert.deepEqual(store.state.display, { visibleLimit: 9, collapseHours: 2 })
    assert.deepEqual(store.state.messaging, { windowSeconds: 10, maxMessages: 5, readMode: 'body', readLimit: 20 })
    assert.deepEqual(store.state.worktree, { directory: '.wt', depth: 1 })
    assert.equal(store.state.subagents.identityFallback, 'auto')
    assert.deepEqual(store.state.subagents.items, [])
    assert.deepEqual(store.state.subagentSessions, {})
    assert.deepEqual(notes, [], '正常迁移不应记诊断')

    const migrated = JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8'))
    assert.equal(migrated.version, 4)
    assert.equal(migrated.profiles[0].name, '旧组')
    assert.equal(migrated.subagents.identityFallback, 'auto')
    // 旧文件改名保留备份；再次 load 读新文件，不再触发迁移。
    const backup = JSON.parse(await readFile(join(home, 'workspace-sidebar.json.migrated'), 'utf8'))
    assert.equal(backup.version, 3)
    await assert.rejects(() => readFile(join(home, 'workspace-sidebar.json'), 'utf8'), /ENOENT/)
    store.load()
    assert.equal(store.state.profiles[0].name, '旧组')
    assert.deepEqual(notes, [])
  })
})

test('迁移失败不覆盖旧文件：旧文件损坏时记诊断并回落默认，新文件写入保留', async () => {
  await withTempHome(async (home) => {
    await writeFile(join(home, 'workspace-sidebar.json'), '{broken json', 'utf8')
    const notes = []
    const store = createProfileStore((source, error) => { notes.push({ source, error }) })
    store.load()
    assert.equal(store.state.version, 4)
    assert.deepEqual(store.state.profiles, [])
    assert.ok(notes.some(entry => entry.source === 'load legacy'))
    const backup = await readFile(join(home, 'workspace-sidebar.json'), 'utf8')
    assert.equal(backup, '{broken json')
  })
})
