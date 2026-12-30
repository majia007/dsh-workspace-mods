// 工作组 @ 补全索引与合并：深层模糊匹配、dotfile 触发、绝对路径钻取与排除目录、
// 工作目录子树去重、stale-while-revalidate 后台重建、同范围共享索引、空查询均分配额与 64 条 LRU 淘汰。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReferenceCompletion } from '../src/host/reference-completion.ts'
import { REFERENCE_MAX_RESULTS, scanRoots } from '../src/host/reference-index.ts'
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
  const { service, restore } = mount(() => ({ cwd: app, roots: [api], slashAsSeparator: false }), async () => official)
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
  assert.deepEqual(runtime.completionRoots({ id: 's1', header: { cwd: 'D:\\work\\app' } }), {
    cwd: 'D:\\work\\app',
    roots: ['D:\\work\\api'],
    maxEntries: 50000,
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
  assert.deepEqual(runtime.completionRoots({ id: 's1', header: { cwd: 'D:\\work\\api' } }), {
    cwd: 'D:\\work\\api',
    roots: ['D:\\work\\app'],
    maxEntries: 50000,
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
  assert.deepEqual(runtime.completionRoots({ id: 's2', header: { cwd: 'D:\\work\\app' } }), {
    cwd: 'D:\\work\\app',
    roots: [],
    maxEntries: 50000,
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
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

test('配置的 @ 匹配目录：.agents 默认命中、cwd 相对展示、隐藏规则与宿主候选去重', async () => {
  const { base, app, api } = await makeTree()
  await mkdir(join(app, '.agents', 'skills', 'foo'), { recursive: true })
  await writeFile(join(app, '.agents', 'skills', 'foo', 'SKILL.md'), 'skill')
  await mkdir(join(app, '.agents', '.secret'), { recursive: true })
  await writeFile(join(app, '.agents', '.secret', 'hidden.md'), 'hidden')
  await mkdir(join(api, '.agents', 'skills'), { recursive: true })
  await writeFile(join(api, '.agents', 'skills', 'api-skill.md'), 'api')
  const matchRoots = [join(app, '.agents'), join(api, '.agents')]
  const { service, restore } = mount(() => ({ cwd: app, roots: [api], matchRoots }))
  const signal = () => new AbortController().signal
  try {
    // 空查询：cwd 下的匹配目录候选显示成相对 cwd（与宿主候选同形），工作组目录下的显示绝对路径
    const empty = await service.list({ session: { id: 's1' } }, '', signal())
    const paths = empty.map(r => r.path)
    assert.ok(paths.includes('.agents/skills'))
    assert.ok(paths.includes(slash(join(api, '.agents', 'skills'))))

    // 点目录内部仍按原隐藏规则：裸片段看不到隐藏文件，查询以 . 开头才显示
    const hidden = await service.list({ session: { id: 's1' } }, 'hidden', signal())
    assert.equal(hidden.some(r => r.path.includes('.secret')), false)
    assert.ok((await service.list({ session: { id: 's1' } }, '.secret', signal()))
      .some(r => r.path === '.agents/.secret/hidden.md'))

    // 裸片段默认命中 .agents 下的文件（不因路径含 .agents 段被过滤，普通根扫描与匹配根扫描去重后可见）
    const fuzzy = await service.list({ session: { id: 's1' } }, 'skill', signal())
    assert.ok(fuzzy.some(r => r.path === '.agents/skills/foo/SKILL.md'))
    assert.ok(fuzzy.some(r => r.path === slash(join(api, '.agents', 'skills', 'api-skill.md'))))

    // 绝对路径钻取：按查询写法展示，不被普通根的隐藏过滤清空
    const drilled = await service.list({ session: { id: 's1' } }, `${slash(join(api, '.agents', 'skills'))}/`, signal())
    assert.ok(drilled.some(r => r.path === slash(join(api, '.agents', 'skills', 'api-skill.md'))))

    // 与宿主候选重复的相对路径只留一份
    const duplicate = mount(() => ({ cwd: app, roots: [api], matchRoots }), async () => [{ path: '.agents/skills', kind: 'directory' }])
    try {
      const rows = await duplicate.service.list({ session: { id: 's1' } }, '', signal())
      assert.equal(rows.filter(r => r.path === '.agents/skills').length, 1)
    } finally {
      duplicate.restore()
    }
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('搜索根自身以 . 开头的段不算隐藏（如 .worktrees 检出路径）', async () => {
  const { base } = await makeTree()
  const worktree = join(base, '.worktrees', 'fix')
  await mkdir(join(worktree, 'src'), { recursive: true })
  await writeFile(join(worktree, 'src', 'app.ts'), 'x')
  const { service, restore } = mount(() => ({ roots: [worktree] }))
  const signal = () => new AbortController().signal
  try {
    const rows = await service.list({ session: { id: 's1' } }, 'app', signal())
    assert.ok(rows.some(r => r.path === slash(join(worktree, 'src', 'app.ts'))))
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('runtime.completionRoots 把配置的匹配目录解析到 cwd 与工作组各条目录', () => {
  const runtime = createProfileRuntime(
    { get: () => undefined, sandboxPolicy: { registerWritableRoot: () => () => {} } },
    {
      state: {
        version: 4,
        profiles: [{ id: 'p1', name: '一号', root: 'D:\\work\\app', rootAlias: 'app', extras: [{ alias: 'api', path: 'D:\\work\\api' }] }],
        sessions: { s1: { profileId: 'p1' } },
        reference: {
          directories: ['.agents', 'docs/.notes'],
          maxEntries: 100000,
          unlimitedOnEmpty: false,
          slashAsSeparator: false,
        },
      },
      persistSoon() {}, persistNow() {}, load() {}, syncFromDisk() {}, flush() {},
    },
    () => {},
  )
  const app = 'D:\\work\\app'
  const api = 'D:\\work\\api'
  assert.deepEqual(runtime.completionRoots({ id: 's1', header: { cwd: app } }), {
    cwd: app,
    roots: [api],
    matchRoots: [
      join(app, '.agents'), join(app, 'docs/.notes'),
      join(api, '.agents'), join(api, 'docs/.notes'),
    ],
    maxEntries: 100000,
    unlimitedOnEmpty: false,
    slashAsSeparator: false,
  })
  assert.deepEqual(runtime.completionRoots({ id: 's9', header: { cwd: app } }), {
    cwd: app,
    roots: [],
    matchRoots: [join(app, '.agents'), join(app, 'docs/.notes')],
    maxEntries: 100000,
    unlimitedOnEmpty: false,
    slashAsSeparator: false,
  })
})

test('每个搜索根独立应用条目预算，合并总数可超过单根预算', async () => {
  const { base } = await makeTree()
  const first = join(base, 'budget-first')
  const second = join(base, 'budget-second')
  await mkdir(first, { recursive: true })
  await mkdir(second, { recursive: true })
  for (const name of ['a-1.ts', 'a-2.ts', 'a-3.ts']) {
    await writeFile(join(first, name), 'x')
    await writeFile(join(second, name), 'x')
  }
  try {
    const entries = await scanRoots(
      [{ path: first }, { path: second }],
      { signal: new AbortController().signal, maxEntries: 2 },
    )
    assert.equal(entries.filter(entry => entry.path.startsWith(slash(first))).length, 2)
    assert.equal(entries.filter(entry => entry.path.startsWith(slash(second))).length, 2)
    assert.equal(entries.length, 4, '总数可以超过单根预算')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('索引预算计入补全范围缓存键并传给扫描', async () => {
  const { base } = await makeTree()
  const root = join(base, 'budget-root')
  await mkdir(root, { recursive: true })
  for (const name of ['b-0.ts', 'b-1.ts', 'b-2.ts']) await writeFile(join(root, name), 'x')
  let maxEntries = 1
  const { service, restore } = mount(() => ({ roots: [root], maxEntries }))
  const signal = () => new AbortController().signal
  try {
    const limited = await service.list({ session: { id: 's1' } }, 'b-', signal())
    assert.equal(limited.length, 1)
    maxEntries = 100
    const full = await service.list({ session: { id: 's1' } }, 'b-', signal())
    assert.equal(full.length, 3)
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('把 / 当作路径分隔符：片段只在单段内模糊匹配、可跳过中间目录并搜索 cwd', async () => {
  const { base, app, api } = await makeTree()
  await mkdir(join(app, 'dsh-test', 'nested'), { recursive: true })
  await writeFile(join(app, 'dsh-test', 'nested', 'file.ts'), 'x')
  await mkdir(join(api, 'aaa111', 'ccc', '22vvvv22'), { recursive: true })
  await writeFile(join(api, 'aaa111', 'ccc', '22vvvv22', 'target.ts'), 'x')
  await mkdir(join(api, 'abc'), { recursive: true })
  await writeFile(join(api, 'abc', 'def.txt'), 'x')
  const scope = { cwd: app, roots: [api], slashAsSeparator: true, unlimitedOnEmpty: false }
  const { service, restore } = mount(() => scope)
  const signal = () => new AbortController().signal
  try {
    // aaa/vvv: aaa 命中 aaa111、vvv 命中后面的 22vvvv22（中间跳过 ccc）
    const gap = await service.list({ session: { id: 's1' } }, 'aaa/vvv', signal())
    assert.ok(gap.some(r => r.path === slash(join(api, 'aaa111', 'ccc', '22vvvv22'))))
    // 单段不能跨目录拼字：ad 跨了 abc/def.txt 两个目录，不应命中
    const across = await service.list({ session: { id: 's1' } }, 'ad/', signal())
    assert.equal(across.some(r => r.path.includes('abc')), false)
    // cwd 也进索引：dsh/ 应命中 cwd 下 dsh-test
    const cwd = await service.list({ session: { id: 's1' } }, 'dsh/', signal())
    assert.ok(cwd.some(r => r.path === 'dsh-test'))
    // 关闭开关时含 / 的相对查询仍交给宿主
    const off = mount(() => ({ ...scope, slashAsSeparator: false }), async () => [{ path: 'src/main.ts', kind: 'file' }])
    try {
      assert.deepEqual(
        await off.service.list({ session: { id: 's1' } }, 'src/', signal()),
        [{ path: 'src/main.ts', kind: 'file' }],
      )
    } finally {
      off.restore()
    }
  } finally {
    restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('空结果时忽略每目录上限继续搜索（开关开/关）', async () => {
  const { base } = await makeTree()
  const root = join(base, 'fallback-root')
  await mkdir(root, { recursive: true })
  await writeFile(join(root, 'a-first.ts'), 'x')
  await writeFile(join(root, 'z-target.ts'), 'x')
  const on = mount(() => ({ roots: [root], maxEntries: 1, unlimitedOnEmpty: true }), async () => [])
  const off = mount(() => ({ roots: [root], maxEntries: 1, unlimitedOnEmpty: false }), async () => [])
  const signal = () => new AbortController().signal
  try {
    // 受限索引只收 a-first.ts，target 在受限索引查不到，走兜底搜索命中
    const hit = await on.service.list({ session: { id: 's1' } }, 'target', signal())
    assert.deepEqual(hit, [{ path: slash(join(root, 'z-target.ts')), kind: 'file' }])
    const miss = await off.service.list({ session: { id: 's1' } }, 'target', signal())
    assert.deepEqual(miss, [])
  } finally {
    on.restore()
    off.restore()
    await rm(base, { recursive: true, force: true })
  }
})

test('重叠搜索根不重复触发 stopWhen 计数', async () => {
  const { base, app } = await makeTree()
  await mkdir(join(app, '.agents'), { recursive: true })
  await writeFile(join(app, '.agents', 'dup.md'), 'x')
  const hits = []
  try {
    await scanRoots(
      [
        { path: join(app, '.agents'), relativeTo: app },
        { path: app, relativeTo: app },
      ],
      {
        cwd: app,
        signal: new AbortController().signal,
        stopWhen(candidate) {
          if (candidate.path === '.agents/dup.md') hits.push(candidate.path)
          return hits.length >= 2
        },
      },
    )
    assert.deepEqual(hits, ['.agents/dup.md'])
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
