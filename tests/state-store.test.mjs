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
    assert.deepEqual(b.state.sessions, { s1: 'p1' })

    // 磁盘瞬间读到损坏 JSON 时保留合法内存态，且修好文件后下一次跟盘可恢复。
    await writeFile(join(home, 'workspace-sidebar.json'), '{broken json', 'utf8')
    a.syncFromDisk(true)
    assert.equal(a.state.profiles.length, 1, '跟盘失败不应清空内存里的配置')
    assert.ok(notes.some(entry => entry.source === 'sync'))

    await writeFile(join(home, 'workspace-sidebar.json'), JSON.stringify({
      version: 2,
      profiles: [{ id: 'p1', name: '组一改名', root: 'D:\\work\\alpha', rootAlias: 'alpha', extras: [] }],
      sessions: { s1: 'p1' },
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
    const onDisk = JSON.parse(await readFile(join(home, 'workspace-sidebar.json'), 'utf8'))
    assert.equal(onDisk.profiles[0].name, '待落盘')
    store.flush()
  })
})
