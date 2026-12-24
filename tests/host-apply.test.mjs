// Host 装配冒烟：apply 挂载/卸载不抛、全部已注册工具过宿主 output schema 门禁、
// DSH 0.4 workspaceRegistry.environments.mainDirectory（带 this 绑定）工作区解析、
// 以及子代理 AGENTS.md pre-step 闸门的注册/过滤/卸载/恢复重挂、`tools` 服务晚到经
// `ctx.inject` 等待后注册。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

class FakeEnvironments {
  #dirs
  constructor(entries) { this.#dirs = new Map(entries) }
  mainDirectory(id) { return this.#dirs.get(id) }
}

function makeContext(overrides = {}) {
  const effects = []
  const events = new Map()
  const provided = new Map()
  const routes = []
  const tools = new Map()
  const on = (name, listener, options) => {
    const list = events.get(name) ?? []
    list.push({ listener, options })
    events.set(name, list)
    return () => {
      events.set(name, (events.get(name) ?? []).filter(entry => entry.listener !== listener))
    }
  }
  const ctx = {
    effects,
    events,
    provided,
    routes,
    tools,
    sessionProjections: { register: async () => ({ dispose: async () => {} }) },
    systemPrompt: {
      getContextOrder: name => (name === 'SUBAGENT_DELEGATION' ? 120 : 0),
      context: () => () => {},
    },
    sandboxPolicy: { registerWritableRoot: () => () => {} },
    provide(name, value) { provided.set(name, value) },
    effect(execute) {
      const dispose = execute()
      if (typeof dispose === 'function') effects.push(dispose)
      return () => {}
    },
    on,
    get(name) {
      if (name in overrides) return overrides[name]
      if (name === 'webServer') return { register: (route) => { routes.push(route); return () => {} } }
      if (name === 'tools') {
        return {
          register(definition) {
            assertHostOutputSchema(definition.output?.schema, definition.name ?? 'tool')
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
          },
        }
      }
      return undefined
    },
    inject(_names, callback) { callback(this) },
  }
  return ctx
}

function emit(ctx, name, ...args) {
  for (const entry of [...(ctx.events.get(name) ?? [])]) entry.listener(...args)
}

async function withHome(stateFactory, fn) {
  const home = await mkdtemp(join(tmpdir(), 'dshws-apply-'))
  const app = join(home, 'app')
  const api = join(home, 'api')
  await mkdir(app, { recursive: true })
  await mkdir(api, { recursive: true })
  await writeFile(join(home, 'workspace-mods.json'), JSON.stringify(stateFactory({ app, api })), 'utf8')
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  try {
    await fn({ home, app, api })
  } finally {
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
}

test('apply 挂载/卸载干净：全部工具通过 output schema 门禁，无可选服务也不抛', async () => {
  await withHome(({ app, api }) => ({
    version: 4,
    profiles: [{ id: 'p1', name: '一号', root: app, rootAlias: 'app', extras: [{ alias: 'api', path: api }] }],
    sessions: { s1: { profileId: 'p1' } },
  }), async () => {
    const ctx = makeContext()
    apply(ctx)
    assert.ok(ctx.tools.size > 0, '应注册会话工具')
    assert.equal(typeof ctx.provided.get('workspaceGroups')?.directoriesFor, 'function')
    assert.ok(ctx.routes.some(route => route.path === '/workspace-mods/api/profiles'))

    for (const dispose of ctx.effects) dispose()
    assert.equal(ctx.tools.size, 0, '卸载后全部已注册工具应注销')

    const minimal = makeContext({ tools: undefined })
    const warn = console.warn
    console.warn = () => {}
    try {
      assert.doesNotThrow(() => apply(minimal))
      assert.equal(typeof minimal.provided.get('workspaceGroups')?.directoriesFor, 'function')
    } finally {
      console.warn = warn
      for (const dispose of minimal.effects) dispose()
    }
  })
})

test('tools 服务晚到：apply 先等它出现再注册会话工具，卸载清理干净', async () => {
  await withHome(() => ({
    version: 4,
    profiles: [],
    sessions: {},
  }), async () => {
    const deferrals = []
    const ctx = makeContext({ tools: undefined })
    ctx.inject = (names, callback) => {
      deferrals.push({ names, callback })
      return () => {}
    }
    const warn = console.warn
    console.warn = () => {}
    try {
      apply(ctx)
      assert.equal(ctx.tools.size, 0, 'tools 未就绪时不注册会话工具')
      const pending = deferrals.find(entry => entry.names.includes('tools'))
      assert.ok(pending, '应通过 ctx.inject 等待 tools 服务')

      const toolRegistry = {
        register(definition) {
          assertHostOutputSchema(definition.output?.schema, definition.name ?? 'tool')
          ctx.tools.set(definition.name, definition)
          return () => ctx.tools.delete(definition.name)
        },
      }
      const originalGet = ctx.get
      ctx.get = name => name === 'tools' ? toolRegistry : originalGet(name)
      pending.callback(ctx)
      assert.deepEqual([...ctx.tools.keys()].sort(), [
        'session_create',
        'session_list',
        'session_read',
        'session_recall',
        'session_send',
        'session_spawn',
        'session_status',
        'session_stop',
        'session_update',
        'session_worktree',
      ])

      for (const dispose of ctx.effects) dispose()
      assert.equal(ctx.tools.size, 0, '卸载后全部已注册工具应注销')
    } finally {
      console.warn = warn
    }
  })
})

test('DSH 0.4 workspaceRegistry.environments.mainDirectory（带 this 绑定）正确解析工作区', async () => {
  await withHome(({ app, api }) => ({
    version: 4,
    profiles: [{ id: 'p1', name: '一号', root: app, rootAlias: 'app', extras: [{ alias: 'api', path: api }] }],
    sessions: { bound: { profileId: 'p1', mainDir: api } },
  }), async ({ app, api }) => {
    const environments = new FakeEnvironments([['env-app', app], ['env-api', api]])
    const ctx = makeContext({
      workspaceRegistry: {
        environments,
        list: () => [
          { defaultEnvironmentId: 'env-app', sessionIds: ['plain'] },
          { defaultEnvironmentId: 'env-api', sessionIds: ['bound'] },
        ],
      },
      workingDirectory: { get: () => join(app, 'subdir') },
    })
    try {
      apply(ctx)
      assert.deepEqual(ctx.provided.get('workspaceGroups').directoriesFor('bound')?.dirs, [app, api])
      // 临时目录均非 Git 仓库，session_worktree 预检失败信息会报告选中的源目录：
      // plain 应从 environments.mainDirectory('env-app') 命中 app（而非工作目录投影）。
      await assert.rejects(
        ctx.tools.get('session_worktree').execute({ name: 'dev' }, { agent: { session: { id: 'plain', header: {} } } }),
        error => error.code === 'WORKTREE_INVALID_BRANCH' && error.message.endsWith(`：${app}`),
      )
    } finally {
      for (const dispose of ctx.effects) dispose()
    }
  })
})

test('子代理 AGENTS.md 闸门：仅对不注入的子代理 prepend 注册，dispose 撤销，resume 重挂', async () => {
  await withHome(() => ({
    version: 4,
    profiles: [],
    sessions: {},
    subagentSessions: {
      'child-off': {
        configName: '审查',
        injectAgentsMd: false,
        identity: { mode: 'custom', source: 'config', text: '审查员' },
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      'child-on': {
        injectAgentsMd: true,
        identity: { mode: 'auto', source: 'default' },
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    },
  }), async ({ app }) => {
    const ctx = makeContext()
    const preStepRegistrations = []
    let disposed = 0
    const agentOn = (name, listener, options) => {
      preStepRegistrations.push({ name, listener, options })
      return () => { disposed += 1 }
    }
    const fakeAgent = id => ({ id: `agent-${id}`, session: { id, header: { cwd: app } }, ctx: { on: agentOn } })
    try {
      apply(ctx)
      const childOff = fakeAgent('child-off')
      const childOn = fakeAgent('child-on')

      emit(ctx, 'agent/created', { agent: childOff })
      assert.equal(preStepRegistrations.length, 1)
      assert.equal(preStepRegistrations[0].name, 'agent/pre-step')
      assert.equal(preStepRegistrations[0].options?.prepend, true)

      const decision = {
        kind: 'enter',
        messages: [
          { role: 'user', source: { kind: 'user' } },
          { role: 'user', source: { kind: 'agent-instructions' } },
          { role: 'user', source: { kind: 'workspace-sidebar-instructions' } },
          { role: 'assistant', source: { kind: 'assistant' } },
        ],
      }
      const filtered = await preStepRegistrations[0].listener(
        { agent: childOff, messages: [], step: 1, signal: new AbortController().signal },
        async () => decision,
      )
      assert.deepEqual(filtered.messages, [decision.messages[0], decision.messages[3]])

      const rejected = { kind: 'reject', messages: [] }
      assert.equal(await preStepRegistrations[0].listener({ signal: new AbortController().signal }, async () => rejected), rejected)
      const aborted = new AbortController()
      aborted.abort()
      assert.equal(await preStepRegistrations[0].listener({ signal: aborted.signal }, async () => decision), decision)

      emit(ctx, 'agent/created', { agent: childOn })
      assert.equal(preStepRegistrations.length, 1, '注入 AGENTS.md 的子代理不注册闸门')

      emit(ctx, 'agent/disposed', { agent: childOff })
      assert.equal(disposed, 1)
      const resumed = fakeAgent('child-off')
      emit(ctx, 'agent/created', { agent: resumed })
      assert.equal(preStepRegistrations.length, 2, 'resume 后重新注册')
      emit(ctx, 'agent/disposed', { agent: resumed })
      assert.equal(disposed, 2)
    } finally {
      for (const dispose of ctx.effects) dispose()
    }
  })
})
