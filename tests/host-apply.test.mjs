// Host 装配的最小面：apply 不抛、装了 `@` 补全的包装（服务缺失时也不抛）、
// 配置里已绑定的会话拿得到工作组的目录候选、会话创建与工具结果只标记索引陈旧、卸载时还原宿主方法。
// 假 ctx 只证明「在期望时机取了期望服务」；宿主里 cordis 的真实注入时序以真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

/** 假 ctx：effect 立即执行并记下 disposer，inject 同步回调（等价于服务已就绪）。 */
function makeContext(service, overrides = {}) {
  const effects = []
  const events = new Map()
  const provided = new Map()
  const contexts = []
  const routes = []
  const ctx = {
    effects,
    events,
    provided,
    contexts,
    routes,
    service,
    sessionProjections: { register: async () => ({ dispose: async () => {} }) },
    systemPrompt: { context: (definition) => { contexts.push(definition); return () => {} } },
    sandboxPolicy: { registerWritableRoot: () => () => {} },
    provide(name, value) {
      provided.set(name, value)
    },
    effect(execute) {
      effects.push(execute())
      return () => {}
    },
    on(name, listener) {
      events.set(name, listener)
      return () => events.delete(name)
    },
    get(name) {
      if (name in overrides) return overrides[name]
      if (name === 'fileReferences') return service
      if (name === 'webServer') {
        return {
          register: (route) => {
            routes.push(route)
            return () => {}
          },
        }
      }
      return undefined
    },
    inject(_names, callback) {
      callback(this)
    },
  }
  return ctx
}

/** 临时 DSH_HOME + 一份已绑定工作组（主目录 app，附加目录 api）。 */
async function makeHome() {
  const home = await mkdtemp(join(tmpdir(), 'dshws-home-'))
  const app = join(home, 'app')
  const api = join(home, 'api')
  await mkdir(join(api, 'src'), { recursive: true })
  await mkdir(app, { recursive: true })
  await writeFile(join(api, 'src', 'useAuth.ts'), 'auth')
  await writeFile(join(home, 'workspace-mods.json'), JSON.stringify({
    version: 4,
    profiles: [{ id: 'p1', name: '一号', root: app, rootAlias: 'app', extras: [{ alias: 'api', path: api }] }],
    sessions: { s1: { profileId: 'p1' } },
  }))
  return { home, app, api }
}

test('apply 包装 fileReferences.list：已绑定的会话拿得到工作组的目录候选，卸载后还原', async () => {
  const { home, app, api } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const original = async () => [{ path: 'src/main.ts', kind: 'file' }]
  const service = { list: original }
  const ctx = makeContext(service)
  try {
    apply(ctx)
    assert.notEqual(service.list, original, '宿主方法应被包装')
    assert.ok(ctx.events.has('session/event'), '应监听工具结果以标记索引陈旧')
    assert.ok(ctx.events.has('agent/created'), '应在会话创建/恢复时标记索引陈旧')

    const rows = await service.list({ session: { id: 's1', header: { cwd: app } } }, 'useauth', new AbortController().signal)
    assert.deepEqual(rows, [
      { path: 'src/main.ts', kind: 'file' },
      { path: join(api, 'src', 'useAuth.ts').replaceAll('\\', '/'), kind: 'file' },
    ])

    // 未绑定的会话不掺工作组的目录
    const unbound = await service.list({ session: { id: 's2', header: { cwd: app } } }, '', new AbortController().signal)
    assert.deepEqual(unbound, [{ path: 'src/main.ts', kind: 'file' }])

    // 索引没有 TTL：陈旧只靠事件里的会话对象解析出补全范围来标记（与查询时是同一个 session）。
    const bound = { session: { id: 's1', header: { cwd: app } } }
    const extrasOf = async (fragment) => {
      const rows = await service.list(bound, fragment, new AbortController().signal)
      return rows.filter(row => row.path !== 'src/main.ts')
    }
    const settleTo = async (fragment, expected) => {
      let rows = []
      for (let attempt = 0; attempt < 100 && rows.length === 0; attempt += 1) {
        rows = await extrasOf(fragment)
        if (rows.length === 0) await new Promise(resolve => setTimeout(resolve, 5))
      }
      assert.deepEqual(rows, expected)
    }

    await writeFile(join(api, 'src', 'useTheme.ts'), 'theme')
    assert.deepEqual(await extrasOf('usetheme'), [], '没有标记就沿用旧索引')
    ctx.events.get('agent/created')({ agent: { session: bound.session } })
    await settleTo('usetheme', [{ path: join(api, 'src', 'useTheme.ts').replaceAll('\\', '/'), kind: 'file' }])

    await writeFile(join(api, 'src', 'useStore.ts'), 'store')
    assert.deepEqual(await extrasOf('usestore'), [], '没有标记就沿用旧索引')
    ctx.events.get('session/event')(bound.session, { type: 'tool/result' })
    await settleTo('usestore', [{ path: join(api, 'src', 'useStore.ts').replaceAll('\\', '/'), kind: 'file' }])

    // 对外服务：绑定给出目录集合（主目录在前），未绑定为 undefined
    const groups = ctx.provided.get('workspaceGroups')
    assert.equal(typeof groups?.directoriesFor, 'function')
    assert.deepEqual(groups.directoriesFor('s1')?.dirs, [app, api])
    assert.equal(groups.directoriesFor('s2'), undefined)
  } finally {
    for (const dispose of ctx.effects) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch (_error) { /* 卸载期的失败不影响断言 */ }
    }
    assert.equal(service.list, original, '卸载后应写回宿主原方法')
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('apply 接线：触碰附加目录文件后，pre-step 把补充指令折进本步批次（reject 不消费）', async () => {
  const { home, app, api } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const ctx = makeContext(undefined)
  await writeFile(join(api, 'AGENTS.md'), '副仓库规则')
  try {
    apply(ctx)
    const touch = ctx.events.get('tools/result')
    const preStep = ctx.events.get('agent/pre-step')
    assert.equal(typeof touch, 'function', '应监听工具结果记录触碰')
    assert.equal(typeof preStep, 'function', '应在 pre-step 结算')

    const session = { id: 's1', header: { cwd: app } }
    const agent = { session }
    touch(
      { name: 'read', arguments: { file_path: join(api, 'src', 'useAuth.ts') }, agent },
      { isError: false },
    )

    const claimed = { role: 'user', content: [] }
    const reject = async () => ({ kind: 'reject' })
    const rejected = await preStep(
      { agent, messages: [claimed], step: 2, signal: new AbortController().signal },
      reject,
    )
    assert.equal(rejected.kind, 'reject', 'reject 不插消息、也不消费待处理项')

    const enter = async () => ({ kind: 'enter', messages: [claimed] })
    const entered = await preStep(
      { agent, messages: [claimed], step: 2, signal: new AbortController().signal },
      enter,
    )
    assert.equal(entered.messages.length, 2)
    assert.equal(entered.messages[0], claimed, '补充消息紧跟已领取的批次之后')
    const text = entered.messages[1].content[0].text
    assert.match(text, /Additional instructions from: /)
    assert.match(text, /副仓库规则/)
    assert.match(text, new RegExp(join(api, 'AGENTS.md').replaceAll('\\', '\\\\')))

    // 结算之后没有新触碰：不再插入。
    const again = await preStep(
      { agent, messages: [claimed], step: 3, signal: new AbortController().signal },
      enter,
    )
    assert.equal(again.messages.length, 1)
  } finally {
    for (const dispose of ctx.effects) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch (_error) { /* 卸载期的失败不影响断言 */ }
    }
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('没有 fileReferences 服务时 apply 不抛（精简组合）', async () => {
  const { home } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const ctx = makeContext(undefined)
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => warnings.push(args)
  try {
    assert.doesNotThrow(() => apply(ctx))
    assert.equal(ctx.events.has('session/event'), true)
    // 精简组合里 @ 补全不可用，但工作组服务仍然要交出去（消费方各自可选）。
    assert.equal(typeof ctx.provided.get('workspaceGroups')?.directoriesFor, 'function')
  } finally {
    console.warn = warn
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('apply 同时注册新旧配置路由：/workspace-mods 为准，旧路径保留过渡别名', async () => {
  const { home } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const ctx = makeContext(undefined)
  try {
    apply(ctx)
    const paths = ctx.routes.map(route => route.path).sort()
    assert.deepEqual(paths, ['/workspace-mods/api/profiles', '/workspace-sidebar/api/profiles'])
    assert.equal(ctx.routes[0].handler, ctx.routes[1].handler)
  } finally {
    for (const dispose of ctx.effects) dispose?.()
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

/** 所有装配用例都走和宿主一致的 output schema 门禁。 */
function toolRegistry(registered) {
  return {
    register(definition) {
      assertHostOutputSchema(definition.output?.schema, definition.name ?? 'tool')
      registered.set(definition.name, definition)
      return () => registered.delete(definition.name)
    },
  }
}

test('注册会话工具（按固定顺序），卸载时一并注销', async () => {
  const { home } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const registered = new Map()
  const ctx = makeContext(undefined, { tools: toolRegistry(registered) })
  try {
    apply(ctx)
    assert.deepEqual([...registered.keys()], [
      'session_recall', 'session_list', 'session_status', 'session_send', 'session_worktree',
      'session_create', 'session_spawn', 'session_read', 'session_stop', 'session_update',
    ])
    for (const dispose of ctx.effects) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch (_error) { /* 卸载期的失败不影响断言 */ }
    }
    assert.equal(registered.size, 0, '卸载后所有已注册工具都应注销')
  } finally {
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('tools 服务缺失时诊断消息列出全部 10 个会话工具且不中断装配', async () => {
  const { home } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const ctx = makeContext(undefined)
  const warnings = []
  const warn = console.warn
  console.warn = (...args) => warnings.push(args.map(String).join(' '))
  try {
    assert.doesNotThrow(() => apply(ctx))
    const message = warnings.find(line => line.includes('session_recall'))
    assert.ok(message, '应输出会话工具缺失诊断')
    for (const name of [
      'session_recall', 'session_list', 'session_status', 'session_send', 'session_worktree',
      'session_create', 'session_spawn', 'session_read', 'session_stop', 'session_update',
    ]) {
      assert.ok(message.includes(name), `诊断消息应列出 ${name}`)
    }
  } finally {
    console.warn = warn
    for (const dispose of ctx.effects) dispose?.()
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('session_create 接线：建会话期间别的实例移除了落地目录，不得改绑默认目录再投递', async () => {
  const { home, app, api } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const tools = new Map()
  const calls = []
  const ctx = makeContext({ list: async () => [] }, {
    tools: toolRegistry(tools),
    workspaceRegistry: { list: () => [], resolveByPath: async () => undefined },
    sessionController: {
      async create({ cwd }) {
        calls.push(cwd)
        await writeFile(join(home, 'workspace-mods.json'), JSON.stringify({
          version: 4, profiles: [{ id: 'p1', name: '一号', root: app, rootAlias: 'app', extras: [] }], sessions: {},
        }))
        return { sessionId: 's-new' }
      },
      async prompt() { calls.push('prompt'); return { accepted: true } },
    },
  })
  try {
    apply(ctx)
    await assert.rejects(
      tools.get('session_create').execute({ workgroup: '一号', main_directory: api, prompt: '测试' }, { agent: { session: { id: 's1' } } }),
      error => error.code === 'SESSION_CREATE_BIND_FAILED' && error.message.includes('s-new'),
    )
    assert.deepEqual(calls, [api])
    assert.equal(ctx.provided.get('workspaceGroups').directoriesFor('s-new'), undefined)
    assert.deepEqual(JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8')).sessions, {})
  } finally {
    for (const dispose of ctx.effects) dispose?.()
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('工作树装配：默认源依次取有效会话主目录、所属工作区、header.cwd，不取工作目录投影', async () => {
  const { home, app, api } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const tools = new Map()
  const ctx = makeContext({ list: async () => [] }, {
    tools: toolRegistry(tools),
    workspaceRegistry: { list: () => [{ path: app, sessionIds: ['fork', 'plain'] }, { path: api, sessionIds: ['old'] }] },
    workingDirectory: { get: () => join(home, 'projection') },
  })
  try {
    await writeFile(join(home, 'workspace-mods.json'), JSON.stringify({
      version: 4, profiles: [{ id: 'p1', name: '一号', root: app, rootAlias: 'app', extras: [{ alias: 'api', path: api }] }],
      sessions: { fork: { profileId: 'p1', mainDir: api }, old: { profileId: 'p1' } },
    }))
    apply(ctx)
    // 临时目录均不是 Git 仓库；预检错误直接报告选中的源，判定不触及检出和用户目录。
    for (const [id, cwd, source] of [['fork', app, api], ['old', api, app], ['plain', undefined, app], ['detached', api, api]]) {
      const agent = { session: { id, header: { cwd } } }
      await assert.rejects(
        tools.get('session_worktree').execute({ name: 'dev' }, { agent }),
        error => error.code === 'WORKTREE_INVALID_BRANCH' && error.message.endsWith(`：${source}`),
        id,
      )
    }
  } finally {
    for (const dispose of ctx.effects) dispose?.()
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('worktree 接线：主检出消失时退出模式并留提示，附加检出消失只摘记录，归档后清记录', async () => {
  const { home, app } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const gone = join(home, 'gone') // 目录不存在 = 被外部删掉的检出
  const alive = join(home, 'alive')
  await mkdir(alive, { recursive: true })
  const aliveExtra = join(home, 'alive-extra')
  await mkdir(aliveExtra, { recursive: true })
  const record = (path, extras = []) => ({ primary: { path, branch: 'dev', source: app }, createdAt: '', extras })
  await writeFile(join(home, 'workspace-mods.json'), JSON.stringify({
    version: 4,
    profiles: [{ id: 'p1', name: '一号', root: app, rootAlias: 'app' }],
    sessions: {},
    worktrees: {
      's-gone': record(gone),
      's-downgrade': record(gone, [{ path: aliveExtra, branch: 'feat', source: join(home, 'api') }]),
      's-extra': record(alive, [{ path: join(home, 'gone-extra'), branch: 'dev', source: join(home, 'api') }]),
      's-archived': record(gone),
    },
  }))
  const moved = []
  const ctx = makeContext(undefined, {
    workingDirectory: { get: () => undefined, async set(_agent, path) { moved.push(path); return path } },
  })
  try {
    apply(ctx)
    const assemble = ctx.events.get('system-prompt/assemble')
    const context = ctx.contexts.find(item => item.name === 'workspace-sidebar:profiles')
    assert.equal(typeof context?.text, 'function', '应注册运行时上下文')
    const next = async () => 'assembled'

    // 主检出没了：切回源目录、清记录，上下文留一行提示；会话销毁后提示作废。
    const goneAgent = { session: { id: 's-gone', header: { cwd: gone } } }
    assert.equal(await assemble({}, { agent: goneAgent }, next), 'assembled')
    assert.deepEqual(moved, [app])
    assert.match(context.text({ agent: goneAgent }), /worktree 已退出/)
    ctx.events.get('agent/disposed')({ agent: goneAgent })
    assert.doesNotMatch(context.text({ agent: goneAgent }), /worktree 已退出/)

    // 只丢了附加检出：会话还在主检出里，不迁移动作，照常给一行 worktree 状态。
    const extraAgent = { session: { id: 's-extra', header: { cwd: alive } } }
    await assemble({}, { agent: extraAgent }, next)
    assert.deepEqual(moved, [app])
    assert.match(context.text({ agent: extraAgent }), /worktree：分支 dev/)

    // 主检出消失但附加检出还在：切回源目录，记录降级为 primary=null、保留存活附加检出。
    const downgradeAgent = { session: { id: 's-downgrade', header: { cwd: gone } } }
    await assemble({}, { agent: downgradeAgent }, next)
    assert.deepEqual(moved, [app, app])
    const downgradedText = context.text({ agent: downgradeAgent })
    assert.match(downgradedText, /已登记 1 个检出/)
    assert.match(downgradedText, /worktree 已退出：主检出/, '降级后仍应保留主检出消失的退出提示')

    // 归档：目录已不存在的检出没有可删的，记录随归档清掉。
    ctx.events.get('workspace/session-archived')({ sessionId: 's-archived' })
    await new Promise(resolve => { setImmediate(resolve) })

    for (const dispose of ctx.effects) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch (_error) { /* 卸载期的失败不影响断言 */ }
    }
    let saved = null
    for (let attempt = 0; attempt < 100; attempt += 1) {
      saved = JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8'))
      if (saved.worktrees?.['s-gone'] === undefined && saved.worktrees?.['s-archived'] === undefined) break
      await new Promise(resolve => { setTimeout(resolve, 10) })
    }
    assert.deepEqual(saved.worktrees, {
      's-downgrade': { primary: null, createdAt: '', extras: [{ path: aliveExtra, branch: 'feat', source: join(home, 'api') }] },
      's-extra': { primary: { path: alive, branch: 'dev', source: app }, createdAt: '', extras: [] },
    })
  } finally {
    for (const dispose of ctx.effects) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch (_error) { /* 卸载期的失败不影响断言 */ }
    }
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})
