// 工作组 @ 补全（Host 侧）的行为：包装宿主 fileReferences.list 后，组里工作目录之外的目录
// 也要出现在候选里，且路径是可直接插入草稿的绝对路径；空查询列第一层、绝对路径查询钻目录、
// 相对目录查询交给宿主；任一侧失败只丢那一侧；索引按补全范围共享，作废只标记、旧值继续应答。
// 假 service 只证明「调用顺序与合并结果」；宿主那份索引的真实行为以真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReferenceCompletion } from '../src/host/reference-completion.ts'
import { REFERENCE_MAX_RESULTS } from '../src/host/reference-index.ts'
import { createProfileRuntime } from '../src/host/runtime.ts'

/** 候选路径统一成 `/` 分隔（Windows 上文件系统路径是反斜杠）。 */
function slash(path) {
  return path.replaceAll('\\', '/')
}

/**
 * 轮询到后台重建结算：作废走「旧值先答、后台重建」，测试要轮询拿到新结果。
 * @param run - 一次查询。
 * @param done - 判据。
 */
async function eventually(run, done) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const rows = await run()
    if (done(rows)) return rows
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  return run()
}

/**
 * 每个用例一份固定的临时根目录（进程号 + 序号），不用 `mkdtemp` 的随机名：裸片段的模糊
 * 匹配会扫整条绝对路径，随机名里凑巧出现子序列时（如 `after` 命中路径里的 a/f/t/e/r）
 * 会让无关的目录行偶发混进结果，同一个用例时绿时红；固定名让这类命中变成确定的。
 */
let caseIndex = 0

async function makeBase() {
  caseIndex += 1
  const base = join(tmpdir(), `dshws-ref-${process.pid}-${caseIndex}`)
  await rm(base, { recursive: true, force: true })
  return base
}

/** 临时根目录：`<base>/app`（会话工作目录）与 `<base>/api`（组里的附加目录）。 */
async function makeTree() {
  const base = await makeBase()
  const app = join(base, 'app')
  const api = join(base, 'api')
  await mkdir(join(app, 'src'), { recursive: true })
  await mkdir(join(api, 'src', 'hooks'), { recursive: true })
  await writeFile(join(app, 'src', 'main.ts'), 'main')
  await writeFile(join(api, 'src', 'hooks', 'useAuth.ts'), 'auth')
  await writeFile(join(api, 'package.json'), '{}')
  await writeFile(join(api, '.hidden.ts'), 'hidden')
  return { base, app, api }
}

/** 只返回官方（工作目录）结果的假服务；`list` 可替换成任意实现。 */
function makeService(list) {
  return { list }
}

function runtimeFor(state) {
  const ctx = {
    get: () => undefined,
    sandboxPolicy: { registerWritableRoot: () => () => {} },
  }
  return createProfileRuntime(ctx, {
    state,
    persistSoon() {},
    persistNow() {},
    load() {},
    syncFromDisk() {},
    flush() {},
  }, () => {})
}

function profile(root, extras = []) {
  return { id: 'p1', name: '一号', root, rootAlias: 'app', extras }
}

test('未归属工作组时原样返回宿主结果，不碰工作组的目录', async () => {
  const { app } = await makeTree()
  const official = [{ path: 'src/main.ts', kind: 'file' }]
  const notes = []
  const completion = createReferenceCompletion({
    scopeFor: () => ({ cwd: app, roots: [] }),
    note: (...args) => notes.push(args),
  })
  const service = makeService(async () => official)
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1', header: { cwd: app } } }, '', new AbortController().signal)
    assert.deepEqual(rows, official)
    assert.deepEqual(notes, [])
  } finally {
    restore()
  }
})

test('空查询：宿主行在前，工作组的目录第一层以绝对路径跟在后面', async () => {
  const { app, api } = await makeTree()
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const service = makeService(async () => [{ path: 'src', kind: 'directory' }])
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, '', new AbortController().signal)
    assert.deepEqual(rows[0], { path: 'src', kind: 'directory' })
    const extras = rows.slice(1)
    assert.deepEqual(extras.map(row => row.path), [slash(join(api, 'src')), slash(join(api, 'package.json'))])
    assert.deepEqual(extras.map(row => row.kind), ['directory', 'file'])
  } finally {
    restore()
  }
})

test('裸片段模糊匹配工作组的目录里的深层文件（隐藏路径要用户主动点开才出现）', async () => {
  const { app, api } = await makeTree()
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, 'useh', new AbortController().signal)
    assert.deepEqual(rows, [{ path: slash(join(api, 'src', 'hooks', 'useAuth.ts')), kind: 'file' }])
    const hidden = await service.list({ session: { id: 's1' } }, 'hidden', new AbortController().signal)
    assert.deepEqual(hidden, [])
    const explicit = await service.list({ session: { id: 's1' } }, '.hidden', new AbortController().signal)
    assert.deepEqual(explicit, [{ path: slash(join(api, '.hidden.ts')), kind: 'file' }])
  } finally {
    restore()
  }
})

test('绝对路径查询：列该目录，越界目录不返回', async () => {
  const { app, api } = await makeTree()
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    const rows = await service.list(
      { session: { id: 's1' } },
      `${slash(join(api, 'src'))}/`,
      new AbortController().signal,
    )
    assert.deepEqual(rows, [{ path: slash(join(api, 'src', 'hooks')), kind: 'directory' }])
    // 没有尾 `/`：最后一段是正在输入的片段，列它的父目录（与宿主的目录查询同一口径）
    const partial = await service.list(
      { session: { id: 's1' } },
      slash(join(api, 'src', 'hooks')),
      new AbortController().signal,
    )
    assert.deepEqual(partial, [{ path: slash(join(api, 'src', 'hooks')), kind: 'directory' }])
    const outside = await service.list({ session: { id: 's1' } }, slash(join(app, 'src')), new AbortController().signal)
    assert.deepEqual(outside, [])
  } finally {
    restore()
  }
})

test('相对目录查询（带 `/`）只交给宿主，不掺工作组的目录', async () => {
  const { app, api } = await makeTree()
  const notes = []
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: (...args) => notes.push(args) })
  const official = [{ path: 'src/main.ts', kind: 'file' }]
  const service = makeService(async () => official)
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, 'src/', new AbortController().signal)
    assert.deepEqual(rows, official)
    assert.deepEqual(notes, [])
  } finally {
    restore()
  }
})

test('工作组的目录这一侧抛错时宿主结果照常返回，并记一条诊断', async () => {
  const { app } = await makeTree()
  const notes = []
  const completion = createReferenceCompletion({
    scopeFor: () => { throw new Error('配置读坏了') },
    note: (...args) => notes.push(args),
  })
  const official = [{ path: 'src/main.ts', kind: 'file' }]
  const service = makeService(async () => official)
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, '', new AbortController().signal)
    assert.deepEqual(rows, official)
    assert.equal(notes.length, 1)
    assert.match(String(notes[0][1]), /配置读坏了/)
  } finally {
    restore()
  }
})

test('宿主这一侧抛错时工作组的目录结果照常返回，并记一条诊断', async () => {
  const { app, api } = await makeTree()
  const notes = []
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: (...args) => notes.push(args) })
  const service = makeService(async () => { throw new Error('cwd 不见了') })
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, 'package', new AbortController().signal)
    assert.deepEqual(rows, [{ path: slash(join(api, 'package.json')), kind: 'file' }])
    assert.equal(notes.length, 1)
  } finally {
    restore()
  }
})

test('取消不算失败：不记诊断，只返回已拿到的部分', async () => {
  const { app, api } = await makeTree()
  const notes = []
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: (...args) => notes.push(args) })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    const controller = new AbortController()
    controller.abort(new Error('superseded'))
    const rows = await service.list({ session: { id: 's1' } }, 'package', controller.signal)
    assert.deepEqual(rows, [])
    assert.deepEqual(notes, [])
  } finally {
    restore()
  }
})

test('还原：只有包装还在位时才写回原方法', async () => {
  const { app, api } = await makeTree()
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const original = async () => []
  const service = makeService(original)
  const restore = completion.install(service)
  assert.notEqual(service.list, original)
  restore()
  assert.equal(service.list, original)

  // 包装被外部换掉后，还原不能把别人的实现覆盖回原方法。
  const restore2 = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [] }), note: () => {} }).install(service)
  const replacement = async () => ['replaced']
  service.list = replacement
  restore2()
  assert.equal(service.list, replacement)
})

test('索引按补全范围缓存：作废只标记，旧值继续应答、重建放后台', async () => {
  const { base, app, api } = await makeTree()
  const completion = createReferenceCompletion({
    scopeFor: () => ({ cwd: app, roots: [api] }),
    note: () => {},
  })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  const agent = { session: { id: 's1' } }
  const signal = () => new AbortController().signal
  try {
    assert.deepEqual(await service.list(agent, 'fresh', signal()), [])
    await writeFile(join(api, 'fresh.ts'), 'new')

    // 作废不清旧值：下一次查询先用旧索引应答，重建在后台。
    completion.invalidate({ id: 's1' })
    assert.deepEqual(await service.list(agent, 'fresh', signal()), [], '作废后旧索引先应答')
    const rebuilt = await eventually(() => service.list(agent, 'fresh', signal()), rows => rows.length > 0)
    assert.deepEqual(rebuilt, [{ path: slash(join(api, 'fresh.ts')), kind: 'file' }])

    // 没有 TTL：不标记就一直沿用同一份索引（外部改动要等下一次工具结果或会话创建）。
    await mkdir(join(api, 'later'), { recursive: true })
    await writeFile(join(api, 'later', 'after.ts'), 'new')
    assert.deepEqual(await service.list(agent, 'after', signal()), [], '没有标记就沿用旧索引')
    completion.invalidate({ id: 's1' })
    const visible = await eventually(() => service.list(agent, 'after', signal()), rows => rows.length > 0)
    assert.deepEqual(visible, [{ path: slash(join(api, 'later', 'after.ts')), kind: 'file' }])
    await rm(base, { recursive: true, force: true })
  } finally {
    restore()
  }
})

test('同一补全范围的多个会话共享一棵索引：第二个会话不重扫', async () => {
  const { base, app, api } = await makeTree()
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    const first = await service.list({ session: { id: 's1' } }, 'package', new AbortController().signal)
    assert.deepEqual(first, [{ path: slash(join(api, 'package.json')), kind: 'file' }])
    // 目录整个删掉：若第二个会话另扫一棵，只会读到空树；命中共享索引才会照旧返回。
    await rm(api, { recursive: true, force: true })
    const second = await service.list({ session: { id: 's2' } }, 'package', new AbortController().signal)
    assert.deepEqual(second, first, '同范围的两个会话共用已结算索引')
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('扫描不重复收录会话工作目录里的文件（工作目录在工作组的目录之内时）', async () => {
  const { base, app, api } = await makeTree()
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [base] }), note: () => {} })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    // 工作组的目录是工作目录的父目录：工作目录那一支归宿主索引，这一侧不再收录。
    const rows = await service.list({ session: { id: 's1' } }, 'main', new AbortController().signal)
    assert.equal(rows.some(row => row.path.startsWith(slash(app))), false, '工作目录子树不该出现')
    const siblings = await service.list({ session: { id: 's1' } }, 'auth', new AbortController().signal)
    assert.ok(siblings.some(row => row.path === slash(join(api, 'src', 'hooks', 'useAuth.ts'))), '同级的兄弟目录仍要收录')
  } finally {
    restore()
  }
})

test('候选数不超过上限', async () => {
  const base = await makeBase()
  const root = join(base, 'many')
  await mkdir(root, { recursive: true })
  for (let index = 0; index < 30; index += 1) await writeFile(join(root, `file-${String(index).padStart(2, '0')}.ts`), 'x')
  const completion = createReferenceCompletion({ scopeFor: () => ({ roots: [root] }), note: () => {} })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, 'file', new AbortController().signal)
    assert.equal(rows.length, REFERENCE_MAX_RESULTS)
    await rm(base, { recursive: true, force: true })
  } finally {
    restore()
  }
})

test('runtime.completionRoots：返回工作目录之外的目录，未归属时为空', async () => {
  const state = {
    version: 3,
    profiles: [profile('D:\\work\\app', [{ alias: 'api', path: 'D:\\work\\api' }])],
    sessions: { s1: { profileId: 'p1' } },
  }
  const runtime = runtimeFor(state)
  assert.deepEqual(
    runtime.completionRoots({ id: 's1', header: { cwd: 'D:\\work\\app' } }),
    { cwd: 'D:\\work\\app', roots: ['D:\\work\\api'] },
  )
  assert.deepEqual(runtime.completionRoots({ id: 's2', header: { cwd: 'D:\\work\\app' } }), { cwd: 'D:\\work\\app', roots: [] })
  // 会话工作目录是附加目录时，主目录同样要进补全范围（与可写根对称）
  assert.deepEqual(
    runtime.completionRoots({ id: 's1', header: { cwd: 'D:\\work\\api' } }),
    { cwd: 'D:\\work\\api', roots: ['D:\\work\\app'] },
  )
  // 工作目录未知时全部目录都算补全范围之外（不猜）
  assert.deepEqual(runtime.completionRoots({ id: 's1' }), { roots: ['D:\\work\\app', 'D:\\work\\api'] })
})

test('同一实例重复安装：两层包装结果不变，逐层还原回原方法', async () => {
  const { app, api } = await makeTree()
  const original = async () => []
  const service = makeService(original)
  const inner = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const outer = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const restoreInner = inner.install(service)
  const restoreOuter = outer.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, 'package', new AbortController().signal)
    assert.deepEqual(rows, [{ path: slash(join(api, 'package.json')), kind: 'file' }])
  } finally {
    restoreOuter()
    restoreInner()
  }
  assert.equal(service.list, original)
})

test('合并后统一截取到 20 条：宿主行优先保留', async () => {
  const { base, app, api } = await makeTree()
  const many = join(api, 'many')
  await mkdir(many, { recursive: true })
  for (let index = 0; index < 30; index += 1) await writeFile(join(many, `f-${String(index).padStart(2, '0')}.ts`), 'x')
  const official = Array.from(
    { length: REFERENCE_MAX_RESULTS },
    (_, index) => ({ path: `src/f-${index}.ts`, kind: 'file' }),
  )
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const service = makeService(async () => official)
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, 'f', new AbortController().signal)
    assert.equal(rows.length, REFERENCE_MAX_RESULTS)
    assert.deepEqual(rows, official, '截取从合并后的头部开始，宿主行不被工作组的目录挤掉')
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('空查询按目录均分配额：第一个大目录不会吃满第一屏', async () => {
  const base = await makeBase()
  const first = join(base, 'first')
  const second = join(base, 'second')
  await mkdir(first, { recursive: true })
  await mkdir(second, { recursive: true })
  for (let index = 0; index < 25; index += 1) {
    await writeFile(join(first, `a-${String(index).padStart(2, '0')}.ts`), 'x')
    await writeFile(join(second, `b-${String(index).padStart(2, '0')}.ts`), 'x')
  }
  const completion = createReferenceCompletion({ scopeFor: () => ({ roots: [first, second] }), note: () => {} })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    const rows = await service.list({ session: { id: 's1' } }, '', new AbortController().signal)
    assert.equal(rows.length, REFERENCE_MAX_RESULTS)
    assert.equal(rows.filter(row => row.path.startsWith(slash(first))).length, REFERENCE_MAX_RESULTS / 2)
    assert.equal(rows.filter(row => row.path.startsWith(slash(second))).length, REFERENCE_MAX_RESULTS / 2)
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('绝对路径钻取不穿越排除目录（node_modules 进不去）', async () => {
  const { base, app, api } = await makeTree()
  await mkdir(join(api, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(api, 'node_modules', 'pkg', 'index.js'), 'x')
  const completion = createReferenceCompletion({ scopeFor: () => ({ cwd: app, roots: [api] }), note: () => {} })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    const inside = await service.list(
      { session: { id: 's1' } },
      `${slash(join(api, 'node_modules'))}/`,
      new AbortController().signal,
    )
    assert.deepEqual(inside, [])
    const top = await service.list({ session: { id: 's1' } }, `${slash(api)}/`, new AbortController().signal)
    assert.equal(top.some(row => row.path.includes('/node_modules')), false)
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('缓存条目数超过上限后仍然工作（最旧的范围被淘汰，不抛）', async () => {
  const { base, app, api } = await makeTree()
  // 每个会话一个不同的补全范围（cwd 不同），逼出 64 条上限的淘汰。
  const completion = createReferenceCompletion({
    scopeFor: session => ({ cwd: join(app, String(session.id)), roots: [api] }),
    note: () => {},
  })
  const service = makeService(async () => [])
  const restore = completion.install(service)
  try {
    let rows = []
    for (let index = 0; index < 70; index += 1) {
      rows = await service.list({ session: { id: `s${index}` } }, 'package', new AbortController().signal)
    }
    assert.deepEqual(rows, [{ path: slash(join(api, 'package.json')), kind: 'file' }])
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})
