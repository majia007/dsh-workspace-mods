// apply 装配面的子代理集成：上下文注册与文本、AGENTS.md 闸门、两个新工具经 Host 服务的接线。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const NOTE = () => {}

async function makeHome() {
  const home = await mkdtemp(join(tmpdir(), 'dshwm-subagent-int-'))
  const app = join(home, 'app')
  const state = {
    version: 4,
    profiles: [],
    sessions: {},
    worktrees: {},
    display: { visibleLimit: 5, collapseHours: 0 },
    messaging: { windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 },
    worktree: { directory: '.worktrees', depth: 3 },
    subagents: {
      identityFallback: 'auto',
      items: [{
        name: '审查',
        preset: 'standard',
        route: { provider: 'deepseek', model: 'chat' },
        injectAgentsMd: false,
        contextProfile: 'full',
        description: { mode: 'custom', text: '你是代码审查员。' },
      }],
    },
    subagentSessions: {
      'child-1': {
        configName: '审查',
        injectAgentsMd: false,
        identity: { mode: 'custom', source: 'config', text: '你是代码审查员。' },
        name: '审查员',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      'child-2': {
        injectAgentsMd: true,
        identity: { mode: 'auto', source: 'default' },
        name: '自动身份',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
    },
  }
  await writeFile(join(home, 'workspace-mods.json'), JSON.stringify(state), 'utf8')
  return { home, app }
}

function makeContext(overrides = {}) {
  const contexts = []
  const events = new Map()
  const provided = new Map()
  const effects = []
  const routes = []
  const preStepRegistrations = []
  const tools = new Map()
  let preStepDisposed = 0
  const on = (name, listener, options) => {
    const list = events.get(name) ?? []
    list.push({ listener, options })
    events.set(name, list)
    return () => {
      const current = events.get(name) ?? []
      events.set(name, current.filter(entry => entry.listener !== listener))
      if (name === 'agent/pre-step' && options?.prepend === true && options?.__scoped) preStepDisposed += 1
    }
  }
  const fakeAgentCtxOn = (name, listener, options) => {
    preStepRegistrations.push({ name, listener, options })
    return () => { preStepDisposed += 1 }
  }
  const ctx = {
    contexts,
    events,
    provided,
    effects,
    routes,
    preStepRegistrations,
    get preStepDisposed() { return preStepDisposed },
    fakeAgentCtxOn,
    sessionProjections: { register: async () => ({ dispose: async () => {} }) },
    systemPrompt: {
      getContextOrder: name => (name === 'SUBAGENT_DELEGATION' ? 120 : 0),
      context(definition) { contexts.push(definition); return () => {} },
    },
    sandboxPolicy: { registerWritableRoot: () => () => {} },
    provide(name, value) { provided.set(name, value) },
    effect(execute) { const dispose = execute(); if (typeof dispose === 'function') effects.push(dispose); return () => {} },
    on,
    get(name) {
      if (name in overrides) return overrides[name]
      if (name === 'webServer') {
        return { register: (route) => { routes.push(route); return () => {} } }
      }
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
    toolsMap: tools,
  }
  return ctx
}

function emit(ctx, name, ...args) {
  for (const entry of [...(ctx.events.get(name) ?? [])]) entry.listener(...args)
}

function fakeAgent(sessionId, extra = {}) {
  return {
    id: `agent-${sessionId}`,
    session: { id: sessionId, header: { cwd: extra.cwd ?? 'D:/app', ...(extra.header ?? {}) } },
    ctx: { on: extra.on ?? undefined },
    ...extra.agent,
  }
}

test('apply 注册两个子代理上下文（required、紧跟 SUBAGENT_DELEGATION），按登记会话产出身份与使用说明', async () => {
  const { home } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const profileSummary = { id: 'full', name: '完整', description: '', workspaceInstructionsOff: false }
  const ctx = makeContext({
    sessionContextProfiles: {
      protocolVersion: 1,
      listProfiles: () => [profileSummary],
      assign: async () => {},
      release: () => {},
      assignmentOf: () => null,
      currentProfileOf: sessionId => (sessionId === 'child-1' ? profileSummary : null),
    },
    subagents: {
      namesOf: agent => ({ self: agent?.session?.id === 'child-2' ? 'names-of-child' : '审查员' }),
    },
  })
  try {
    apply(ctx)
    const identity = ctx.contexts.find(item => item.name === 'workspace-mods:subagent-identity')
    const profile = ctx.contexts.find(item => item.name === 'workspace-mods:subagent-profile')
    assert.ok(identity, '应注册身份说明上下文')
    assert.ok(profile, '应注册使用说明上下文')
    assert.equal(identity.order, 121)
    assert.equal(profile.order, 122)
    assert.equal(identity.required, true)
    assert.equal(profile.required, true)
    assert.equal(identity.interpolate, false)
    assert.equal(profile.interpolate, false)

    const child1 = fakeAgent('child-1')
    const child2 = fakeAgent('child-2')
    const unregistered = fakeAgent('root-1')
    assert.equal(identity.text({ agent: child1 }), '你是代码审查员。')
    assert.equal(identity.text({ agent: child2 }), '你的身份说明：你是父代理委派的子代理「names-of-child」，请专注完成本轮委派任务。')
    assert.equal(identity.text({ agent: unregistered }), '')
    assert.equal(identity.text({}), '')

    const profileText = profile.text({
      agent: child1,
      modelSelection: { provider: 'deepseek', model: 'chat', reasoningEffort: 'high' },
    })
    assert.match(profileText, /子代理运行信息/)
    assert.match(profileText, /子代理名称：审查员/)
    assert.match(profileText, /具名配置：审查/)
    assert.match(profileText, /生效预设：继承父会话/)
    assert.match(profileText, /生效模型：deepseek\/chat（思考等级：high）/)
    assert.match(profileText, /AGENTS\.md 注入：不注入/)
    assert.match(profileText, /档位：完整/)
    assert.equal(profile.text({ agent: unregistered }), '')
    assert.equal(profile.text({}), '')
  } finally {
    for (const dispose of ctx.effects) { try { dispose() } catch { /* ignore */ } }
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('AGENTS.md 闸门：只为登记且不注入的子代理按 agent 作用域 prepend 注册；过滤两种指令来源；dispose 撤销、resume 重注册', async () => {
  const { home } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const ctx = makeContext()
  try {
    apply(ctx)
    const child1 = fakeAgent('child-1', { on: ctx.fakeAgentCtxOn })
    const child2 = fakeAgent('child-2', { on: ctx.fakeAgentCtxOn })
    emit(ctx, 'agent/created', { agent: child1 })
    assert.equal(ctx.preStepRegistrations.length, 1, '不注入的子代理应注册一个 pre-step 过滤器')
    const registration = ctx.preStepRegistrations[0]
    assert.equal(registration.name, 'agent/pre-step')
    assert.equal(registration.options.prepend, true)

    const decision = {
      kind: 'enter',
      messages: [
        { role: 'user', source: { kind: 'user' } },
        { role: 'user', source: { kind: 'agent-instructions' } },
        { role: 'user', source: { kind: 'workspace-sidebar-instructions' } },
        { role: 'assistant', source: { kind: 'assistant' } },
      ],
    }
    const filtered = await registration.listener(
      { agent: child1, messages: [], step: 1, signal: new AbortController().signal },
      async () => decision,
    )
    assert.deepEqual(filtered.messages, [decision.messages[0], decision.messages[3]])

    // reject 与已中止不改 decision
    const rejected = { kind: 'reject', messages: [] }
    assert.equal(await registration.listener({ signal: new AbortController().signal }, async () => rejected), rejected)
    const aborted = new AbortController()
    aborted.abort()
    const unchanged = await registration.listener({ signal: aborted.signal }, async () => decision)
    assert.equal(unchanged, decision)

    emit(ctx, 'agent/created', { agent: child2 })
    assert.equal(ctx.preStepRegistrations.length, 1, '注入 AGENTS.md 的子代理不注册闸门')

    emit(ctx, 'agent/disposed', { agent: child1 })
    assert.equal(ctx.preStepDisposed, 1, 'dispose 应撤销过滤器')
    const resumed = fakeAgent('child-1', { on: ctx.fakeAgentCtxOn })
    emit(ctx, 'agent/created', { agent: resumed })
    assert.equal(ctx.preStepRegistrations.length, 2, 'resume 的 agent/created 重新注册')
    emit(ctx, 'agent/disposed', { agent: resumed })
    assert.equal(ctx.preStepDisposed, 2)
  } finally {
    for (const dispose of ctx.effects) { try { dispose() } catch { /* ignore */ } }
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})

test('接线：session_read 与 session_spawn 经 Host 注册并可执行（含子代理配置覆盖/档位指派与落盘）', async () => {
  const { home } = await makeHome()
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  const profileSummary = { id: 'full', name: '完整', description: '', workspaceInstructionsOff: false }
  const assignments = new Map()
  const started = []
  const surface = {
    session: { id: 'target-1' },
    events: [
      { type: 'user/message', seq: 1, data: { role: 'user', content: [{ type: 'text', text: '任务开始' }] } },
      {
        type: 'assistant/message', seq: 2,
        data: {
          message: {
            role: 'assistant',
            content: [
              { type: 'reasoning', text: '先看看文件' },
              { type: 'text', text: '我先读取文件' },
              { type: 'tool-call', id: 'c1', name: 'read', arguments: '{"path":"a.ts","description":"读取入口"}' },
            ],
          },
        },
      },
      { type: 'tool/result', seq: 3, data: { message: { role: 'tool', toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '文件内容' }] } } },
      { type: 'assistant/message', seq: 4, data: { message: { role: 'assistant', content: [{ type: 'text', text: '完成' }] } } },
    ],
  }
  const ctx = makeContext({
    sessionQuery: { readSurface: async id => (id === 'target-1' ? surface : Promise.reject(Object.assign(new Error('missing'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' }))) },
    sessions: { get: id => (id === 'target-1' ? { id, header: {} } : undefined) },
    agents: { get: id => (id === 'target-1' ? { session: { id }, status: 'idle', inbox: { nextTurn: [] } } : undefined) },
    agentPresets: { list: async () => [{ id: 'standard', name: '标准' }] },
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'chat', name: 'Chat' }],
      resolveModelInfo: async () => ({ reasoning: { defaultEffort: 'high', efforts: [{ id: 'high', name: '高' }] } }),
      resolveCallConfig: async config => config,
    },
    subagents: {
      namesOf: () => ({ self: '审查员' }),
      getProvider: name => (name === 'spawn' ? {
        id: 'spawn',
        continuable: true,
        capabilities: { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true },
      } : undefined),
      resolveMaxDepth: () => 1,
      async startActivation(spec) {
        started.push(spec)
        return { childId: spec.childId, name: spec.name ?? '审查员', messageId: 'msg-1', result: new Promise(() => {}), dispose: async () => {} }
      },
    },
    sessionContextProfiles: {
      protocolVersion: 1,
      listProfiles: () => [profileSummary],
      assign: async (sessionId, profileId) => {
        if (profileId !== 'full') throw new Error('unknown profile')
        assignments.set(sessionId, profileId)
      },
      release: sessionId => { assignments.delete(sessionId) },
      assignmentOf: sessionId => assignments.get(sessionId) ?? null,
      currentProfileOf: sessionId => {
        if (sessionId === 'child-1') return profileSummary
        return assignments.get(sessionId) === 'full' ? profileSummary : null
      },
    },
  })
  try {
    apply(ctx)
    const tools = ctx.toolsMap
    assert.deepEqual([...tools.keys()].sort(), [
      'session_create', 'session_list', 'session_read', 'session_recall', 'session_send', 'session_spawn',
      'session_status', 'session_stop', 'session_update', 'session_worktree',
    ])

    // session_read：经注册的 Host 服务读 body 模式（默认来自配置页）
    const readResult = await tools.get('session_read').execute({ session_id: 'target-1' }, { signal: new AbortController().signal })
    assert.equal(readResult.status, 'idle')
    assert.equal(readResult.mode, 'body')
    assert.equal(readResult.messages.length, 3)
    assert.equal(readResult.messages[0].text, '任务开始')
    assert.match(readResult.messages[1].text, /我先读取文件/)
    assert.match(readResult.messages[1].text, /\[工具调用\] read（描述：读取入口）— 成功/)
    assert.doesNotMatch(readResult.messages[1].text, /先看看文件/)
    assert.equal(readResult.messages[2].text, '完成')
    assert.equal(readResult.last_assistant_text, '完成')

    // session_spawn：命中具名配置（preset/route/inject/档位/identity）并写登记
    const receipt = await tools.get('session_spawn').execute(
      { config: '审查', prompt: '请审查这个改动', name: 'reviewer' },
      { agent: { id: 'parent-agent', session: { id: 'parent-1', header: { cwd: 'D:/app' } } }, signal: new AbortController().signal },
    )
    assert.equal(receipt.config_name, '审查')
    assert.equal(receipt.name, 'reviewer')
    assert.equal(receipt.effective.preset, 'standard')
    assert.deepEqual(receipt.effective.route, { provider: 'deepseek', model: 'chat', reasoning_effort: null })
    assert.deepEqual(started[0].agentOptions, { provider: 'deepseek', model: 'chat', reasoningEffort: undefined })
    assert.equal(Object.hasOwn(started[0].agentOptions, 'reasoningEffort'), true, '显式路由未给 effort 时清继承值')
    assert.equal(receipt.effective.agents_md_injected, false)
    assert.equal(receipt.effective.identity.mode, 'auto')
    assert.equal(receipt.effective.identity.injected, true)
    assert.deepEqual(receipt.effective.context_profile, { id: 'full', name: '完整' })
    assert.equal(started.length, 1)
    assert.equal(started[0].provider, 'spawn')
    assert.equal(started[0].parent.session.id, 'parent-1')
    assert.equal(started[0].delivery, 'parent')
    assert.equal(started[0].maxDepth, 1)
    assert.equal(assignments.get(receipt.session_id), 'full')

    const saved = JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8'))
    const record = saved.subagentSessions[receipt.session_id]
    assert.equal(record.configName, '审查')
    assert.equal(record.injectAgentsMd, false)
    assert.equal(record.identity.text, '你是代码审查员。')
    assert.equal(record.name, 'reviewer')

    // 新登记会话立刻可被身份上下文读到（内存登记与落盘一致）
    const identity = ctx.contexts.find(item => item.name === 'workspace-mods:subagent-identity')
    const newChild = fakeAgent(receipt.session_id)
    assert.equal(identity.text({ agent: newChild }), '你是审查员：你是代码审查员。')
  } finally {
    for (const dispose of ctx.effects) { try { dispose() } catch { /* ignore */ } }
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
})
