// 工作组 @ 补全索引与合并：深层模糊匹配、dotfile 触发、绝对路径钻取与排除目录、
// 工作目录子树去重、stale-while-revalidate 后台重建、同范围共享索引、空查询均分配额与 64 条 LRU 淘汰。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReferenceCompletion } from '../src/host/reference-completion.ts'
import { REFERENCE_MAX_RESULTS } from '../src/host/reference-index.ts'
import { createProfileRuntime } from '../src/host/runtime.ts'

const slash = path => path.replaceAll('\\', '/')

async function eventually(run, done) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await run()
    if (done(rows)) return rows
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  return run()
}

let caseIndex = 0
async function makeTree() {
  caseIndex += 1
  const base = join(tmpdir(), `dshws-ref-${process.pid}-${caseIndex}`)
  await rm(base, { recursive: true, force: true })
  const app = join(base, 'app')
  const api = join(base, 'api')
  await mkdir(join(app, 'src'), { recursive: true })
  await mkdir(join(api, 'src', 'hooks'), { recursive: true })
  await mkdir(join(api, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(app, 'src', 'main.ts'), 'main')
  await writeFile(join(api, 'src', 'hooks', 'useAuth.ts'), 'auth')
  await writeFile(join(api, 'node_modules', 'pkg', 'index.js'), 'x')
  await writeFile(join(api, 'package.json'), '{}')
  await writeFile(join(api, '.hidden.ts'), 'hidden')
  return { base, app, api }
}

function mount(scopeFor, official = async () => []) {
  const notes = []
  const completion = createReferenceCompletion({ scopeFor, note: (...args) => notes.push(args) })
  const service = { list: official }
  const restore = completion.install(service)
  return { completion, service, notes, restore }
}

test('模糊匹配、dotfile 显式触发、绝对路径钻取、排除 node_modules 与相对路径透传', async () => {
  const { base, app, api } = await makeTree()
  const official = [{ path: 'src/main.ts', kind: 'file' }]
  const { service, restore } = mount(() => ({ cwd: app, roots: [api] }), async () => official)
  const signal = () => new AbortController().signal
  try {
    // 空查询：宿主行在前，附加目录第一层在后
    const empty = await service.list({ session: { id: 's1' } }, '', signal())
    assert.deepEqual(empty[0], official[0])
    assert.deepEqual(empty.slice(1).map(r => r.path), [slash(join(api, 'src')), slash(join(api, 'package.json'))])

    // 裸片段深层模糊 + dotfile 需以 . 开头触发
    const fuzzy = await service.list({ session: { id: 's1' } }, 'useh', signal())
    assert.ok(fuzzy.some(r => r.path === slash(join(api, 'src', 'hooks', 'useAuth.ts'))))
    assert.equal((await service.list({ session: { id: 's1' } }, 'hidden', signal())).some(r => r.path.includes('.hidden')), false)
    assert.ok((await service.list({ session: { id: 's1' } }, '.hidden', signal())).some(r => r.path === slash(join(api, '.hidden.ts'))))

    // 绝对路径钻取 + 越界目录与 node_modules 拒绝
    const drilled = await service.list({ session: { id: 's1' } }, `${slash(join(api, 'src'))}/`, signal())
    assert.ok(drilled.some(r => r.path === slash(join(api, 'src', 'hooks'))))
    const partial = await service.list({ session: { id: 's1' } }, slash(join(api, 'src', 'hooks')), signal())
    assert.ok(partial.some(r => r.path === slash(join(api, 'src', 'hooks'))))
    const outside = await service.list({ session: { id: 's1' } }, slash(join(app, 'src')), signal())
    assert.deepEqual(outside, official)
    const nm = await service.list({ session: { id: 's1' } }, `${slash(join(api, 'node_modules'))}/`, signal())
    assert.deepEqual(nm, official)

    // 相对目录查询只交宿主
    assert.deepEqual(await service.list({ session: { id: 's1' } }, 'src/', signal()), official)
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('工作目录子树去重与 runtime.completionRoots 对称范围', async () => {
  const { base, app, api } = await makeTree()
  const { service, restore } = mount(() => ({ cwd: app, roots: [base] }))
  const signal = () => new AbortController().signal
  try {
    const inApp = await service.list({ session: { id: 's1' } }, 'main', signal())
    assert.equal(inApp.some(r => r.path.startsWith(slash(app))), false)
    const sibling = await service.list({ session: { id: 's1' } }, 'auth', signal())
    assert.ok(sibling.some(r => r.path === slash(join(api, 'src', 'hooks', 'useAuth.ts'))))
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }

  const runtime = createProfileRuntime(
    { get: () => undefined, sandboxPolicy: { registerWritableRoot: () => () => {} } },
    {
      state: {
        version: 4,
        profiles: [{ id: 'p1', name: '一号', root: 'D:\\work\\app', rootAlias: 'app', extras: [{ alias: 'api', path: 'D:\\work\\api' }] }],
        sessions: { s1: { profileId: 'p1' } },
      },
      persistSoon() {}, persistNow() {}, load() {}, syncFromDisk() {}, flush() {},
    },
    () => {},
  )
  assert.deepEqual(runtime.completionRoots({ id: 's1', header: { cwd: 'D:\\work\\app' } }), { cwd: 'D:\\work\\app', roots: ['D:\\work\\api'] })
  assert.deepEqual(runtime.completionRoots({ id: 's1', header: { cwd: 'D:\\work\\api' } }), { cwd: 'D:\\work\\api', roots: ['D:\\work\\app'] })
  assert.deepEqual(runtime.completionRoots({ id: 's2', header: { cwd: 'D:\\work\\app' } }), { cwd: 'D:\\work\\app', roots: [] })
})

test('stale-while-revalidate 后台重建与同范围多会话共享索引', async () => {
  const { base, app, api } = await makeTree()
  const { completion, service, restore } = mount(() => ({ cwd: app, roots: [api] }))
  const signal = () => new AbortController().signal
  try {
    assert.deepEqual(await service.list({ session: { id: 's1' } }, 'fresh', signal()), [])
    await writeFile(join(api, 'fresh.ts'), 'new')
    assert.deepEqual(await service.list({ session: { id: 's1' } }, 'fresh', signal()), [], '未作废沿用旧索引')

    completion.invalidate({ id: 's1' })
    assert.deepEqual(await service.list({ session: { id: 's1' } }, 'fresh', signal()), [], '作废后先答旧值')
    const rebuilt = await eventually(() => service.list({ session: { id: 's1' } }, 'fresh', signal()), rows => rows.length > 0)
    assert.deepEqual(rebuilt, [{ path: slash(join(api, 'fresh.ts')), kind: 'file' }])

    // 删掉目录后同范围第二个会话仍命中共享索引
    await rm(api, { recursive: true, force: true })
    assert.deepEqual(await service.list({ session: { id: 's2' } }, 'fresh', signal()), rebuilt)
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('空查询多目录均分配额、合并总上限宿主优先、64 条缓存 LRU 淘汰', async () => {
  const { base, app, api } = await makeTree()
  const first = join(base, 'first')
  const second = join(base, 'second')
  await mkdir(first, { recursive: true })
  await mkdir(second, { recursive: true })
  for (let i = 0; i < 25; i += 1) {
    await writeFile(join(first, `a-${String(i).padStart(2, '0')}.ts`), 'x')
    await writeFile(join(second, `b-${String(i).padStart(2, '0')}.ts`), 'x')
  }
  const signal = () => new AbortController().signal

  const fair = mount(() => ({ roots: [first, second] }))
  try {
    const rows = await fair.service.list({ session: { id: 's1' } }, '', signal())
    assert.equal(rows.length, REFERENCE_MAX_RESULTS)
    assert.equal(rows.filter(r => r.path.startsWith(slash(first))).length, REFERENCE_MAX_RESULTS / 2)
    assert.equal(rows.filter(r => r.path.startsWith(slash(second))).length, REFERENCE_MAX_RESULTS / 2)
  } finally {
    fair.restore()
  }

  // 合并后宿主行优先
  const official = Array.from({ length: REFERENCE_MAX_RESULTS }, (_, i) => ({ path: `src/f-${i}.ts`, kind: 'file' }))
  const capped = mount(() => ({ roots: [first] }), async () => official)
  try {
    assert.deepEqual(await capped.service.list({ session: { id: 's1' } }, 'a', signal()), official)
  } finally {
    capped.restore()
  }

  // 超过 64 条上限淘汰不抛
  const lru = mount(session => ({ cwd: join(app, String(session.id)), roots: [api] }))
  try {
    let rows = []
    for (let i = 0; i < 70; i += 1) {
      rows = await lru.service.list({ session: { id: `s${i}` } }, 'package', signal())
    }
    assert.deepEqual(rows, [{ path: slash(join(api, 'package.json')), kind: 'file' }])
  } finally {
    lru.restore()
    await rm(base, { recursive: true, force: true })
  }
})
