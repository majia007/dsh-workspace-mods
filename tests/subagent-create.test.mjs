// session_spawn 核心不变量：参数校验（name 与保留名 lead、成对路由、identity XOR identity_mode）、
// 具名配置覆盖与 ignored（含清空 reasoningEffort: undefined、workspaceInstructionsOff 覆盖 inject_agents_md、
// 摘要不可读保守不注入）、能力预检零副作用，以及登记/启动失败回滚（forgetSession + profile.release）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSubagentCreateTool } from '../src/host/subagent-create.ts'

const CALLER = { id: 's-caller', header: { cwd: 'D:/caller' } }
const exec = (agent = { session: CALLER }, signal = undefined) => ({ agent, signal })
const baseConfig = (overrides = {}) => ({ identityFallback: 'auto', items: [], ...overrides })

function makeHost(options = {}) {
  const calls = { order: options.order ?? [], remember: [], forget: [], names: [], starts: [] }
  const capabilities = { agentOptions: true, agentPreset: true, outputSchema: true, depthLimit: true, ...(options.capabilities ?? {}) }
  const services = {
    subagents: {
      async startActivation(spec) {
        calls.order.push('start')
        calls.starts.push(spec)
        if (options.startError !== undefined) throw options.startError
        const started = { childId: spec.childId, result: new Promise(() => {}), dispose: async () => {} }
        if (options.startedName !== null) started.name = options.startedName ?? 'agent-1'
        return started
      },
      getProvider: name => (options.missingProvider || name !== 'spawn' ? undefined : { name: 'spawn', capabilities, continuable: true }),
      resolveMaxDepth: () => (options.maxDepth === null ? undefined : (options.maxDepth ?? 1)),
    },
    agentPresets: { list: () => [] },
    llm: { listProviders: () => [] },
    sessionContextProfiles: options.profileService,
    ...(options.services ?? {}),
  }
  const host = {
    get: name => services[name],
    subagents: () => options.config ?? baseConfig(),
    rememberSession(sessionId, record) {
      calls.order.push('remember')
      calls.remember.push({ sessionId, record })
      if (options.rememberError !== undefined) throw options.rememberError
    },
    forgetSession(sessionId) { calls.order.push('forget'); calls.forget.push(sessionId) },
    setSessionName(sessionId, name) { calls.order.push('name'); calls.names.push({ sessionId, name }) },
  }
  return { tool: createSubagentCreateTool(host), calls }
}

function makeProfileService(options = {}) {
  const order = options.order ?? []
  const calls = { assign: [], release: [] }
  const profiles = options.profiles ?? [
    { id: 'p-default', name: '默认档', description: '', workspaceInstructionsOff: false },
    { id: 'p-off', name: '不注入指令', description: '', workspaceInstructionsOff: true },
  ]
  const state = new Map()
  const service = {
    protocolVersion: options.protocolVersion ?? 1,
    listProfiles() {
      if (options.listError) throw options.listError
      return profiles
    },
    async assign(sessionId, profileId) {
      calls.assign.push({ sessionId, profileId })
      order.push('assign')
      if (options.assignError) throw options.assignError
      if (!profiles.some(p => p.id === profileId)) throw Object.assign(new Error(`未知档位：${profileId}`), { code: 'UNKNOWN_PROFILE' })
      state.set(sessionId, profileId)
    },
    release(sessionId) {
      calls.release.push(sessionId)
      order.push('release')
      if (options.releaseError) throw options.releaseError
      state.delete(sessionId)
    },
    assignmentOf: id => state.get(id) ?? null,
    currentProfileOf(id) {
      if (options.currentOnlyParent) {
        const only = options.parentProfiles?.[id]
        return only ? profiles.find(p => p.id === only) ?? null : null
      }
      const pid = state.get(id) ?? options.parentProfiles?.[id]
      return pid ? profiles.find(p => p.id === pid) ?? null : null
    },
  }
  return { service, calls }
}

test('参数校验：缺 prompt、未知字段、成对路由、identity XOR identity_mode、非法与保留 name 零副作用拒绝', async () => {
  const cases = [
    {},
    { prompt: '  \n ' },
    { prompt: '任务', unknown_field: true },
    { prompt: '任务', provider: 'p' },
    { prompt: '任务', model: 'm' },
    { prompt: '任务', reasoning_effort: 'high' },
    { prompt: '任务', identity: '自定义', identity_mode: 'none' },
    { prompt: '任务', identity: '   ' },
    { prompt: '任务', identity_mode: 'custom' },
    { prompt: '任务', inject_agents_md: 'true' },
    { prompt: '任务', name: 'lead' },
    { prompt: '任务', name: 'Lead' },
    { prompt: '任务', name: '1abc' },
    { prompt: '任务', name: 'a_b' },
    { prompt: '任务', name: 'a'.repeat(33) },
  ]
  for (const args of cases) {
    const { tool, calls } = makeHost()
    await assert.rejects(tool.execute(args, exec()), e => e.code === 'SESSION_SPAWN_INVALID_ARGS', JSON.stringify(args))
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
  const { tool } = makeHost()
  await assert.rejects(tool.execute({ prompt: '任务' }, { agent: { session: {} } }), e => e.code === 'SESSION_SPAWN_MISSING_AGENT')
})

test('具名配置覆盖工具参数与 ignored 规则；显式路由无 effort 时显式带 reasoningEffort: undefined', async () => {
  // 未知配置拒绝
  const unknown = makeHost({ config: baseConfig({ items: [{ name: 'reviewer' }] }) })
  await assert.rejects(unknown.tool.execute({ config: 'missing', prompt: 'x' }, exec()), e => e.code === 'SESSION_SPAWN_UNKNOWN_CONFIG')

  // 配置全面覆盖工具参数并逐项记入 ignored
  const profile = makeProfileService()
  const full = makeHost({
    profileService: profile.service,
    config: baseConfig({
      items: [{
        name: 'reviewer',
        preset: 'config-preset',
        route: { provider: 'cp', model: 'cm' },
        injectAgentsMd: true,
        contextProfile: 'p-default',
        description: { mode: 'custom', text: '你是审查员' },
      }],
    }),
  })
  const res = await full.tool.execute({
    config: 'reviewer',
    prompt: '任务',
    agent_preset: 'tool-preset',
    provider: 'tp',
    model: 'tm',
    reasoning_effort: 'high',
    inject_agents_md: false,
    context_profile: 'p-off',
    identity: '工具身份',
  }, exec())

  const spec = full.calls.starts[0]
  assert.equal(spec.agentPreset, 'config-preset')
  assert.equal(Object.hasOwn(spec.agentOptions, 'reasoningEffort'), true, '显式路由无 effort 必须传 undefined 清继承值')
  assert.deepEqual(spec.agentOptions, { provider: 'cp', model: 'cm', reasoningEffort: undefined })
  assert.deepEqual(profile.calls.assign, [{ sessionId: res.session_id, profileId: 'p-default' }])
  assert.deepEqual(res.ignored.map(i => i.field), [
    'agent_preset', 'provider', 'model', 'reasoning_effort', 'inject_agents_md', 'context_profile', 'identity',
  ])
  assert.deepEqual(res.effective.context_profile, { id: 'p-default', name: '默认档' })
  assert.equal(res.effective.agents_md_injected, true)
  assert.deepEqual(full.calls.remember[0].record.identity, { mode: 'auto', source: 'config', text: '你是审查员' })
})

test('档位 workspaceInstructionsOff 覆盖 inject_agents_md；父回退与摘要不可读保守关闭注入', async () => {
  // 显式 inject=true + 档位关闭工作区指令 -> 最终 false 并记 ignored
  const p1 = makeProfileService()
  const h1 = makeHost({ profileService: p1.service })
  const r1 = await h1.tool.execute({ prompt: '任务', inject_agents_md: true, context_profile: 'p-off' }, exec())
  assert.equal(r1.effective.agents_md_injected, false)
  assert.equal(h1.calls.remember[0].record.injectAgentsMd, false)
  assert.equal(r1.ignored[0].field, 'inject_agents_md')

  // 无显式档位回退父会话当前档位（父档位关指令 -> 子代理同样关指令）
  const p2 = makeProfileService({ parentProfiles: { 's-caller': 'p-off' } })
  const h2 = makeHost({ profileService: p2.service })
  const r2 = await h2.tool.execute({ prompt: '任务' }, exec())
  assert.deepEqual(p2.calls.assign, [{ sessionId: r2.session_id, profileId: 'p-off' }])
  assert.equal(r2.effective.agents_md_injected, false)
  assert.deepEqual(r2.ignored, [])

  // 指派成功但摘要读不到 -> fail-closed（按不注入处理，避免漏注册闸门）
  const p3 = makeProfileService({ currentOnlyParent: true, listError: new Error('catalog down') })
  const h3 = makeHost({ profileService: p3.service })
  const r3 = await h3.tool.execute({ prompt: '任务', context_profile: 'p-default' }, exec())
  assert.equal(r3.effective.agents_md_injected, false)
  assert.equal(h3.calls.remember[0].record.injectAgentsMd, false)

  // 档位服务不可用或版本不匹配 -> 降级记 ignored，不阻断子代理启动
  const p4 = makeProfileService({ protocolVersion: 2 })
  const h4 = makeHost({ profileService: p4.service })
  const r4 = await h4.tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec())
  assert.equal(h4.calls.starts.length, 1)
  assert.equal(r4.effective.context_profile, null)
  assert.equal(r4.ignored[0].field, 'context_profile')
})

test('能力预检失败零副作用（不指派档位、不登记、不启动）', async () => {
  const cases = [
    [{ missingProvider: true }, { prompt: 'x' }, 'SESSION_SPAWN_PROVIDER_UNAVAILABLE'],
    [{ capabilities: { agentPreset: false } }, { prompt: 'x', agent_preset: 'lean' }, 'SESSION_SPAWN_UNSUPPORTED'],
    [{ services: { agentPresets: undefined } }, { prompt: 'x', agent_preset: 'lean' }, 'SESSION_SPAWN_PRESET_UNAVAILABLE'],
    [{ capabilities: { agentOptions: false } }, { prompt: 'x', provider: 'p', model: 'm' }, 'SESSION_SPAWN_UNSUPPORTED'],
    [{ services: { llm: undefined } }, { prompt: 'x', provider: 'p', model: 'm' }, 'SESSION_SPAWN_MODEL_UNAVAILABLE'],
    [{ maxDepth: 2, capabilities: { depthLimit: false } }, { prompt: 'x' }, 'SESSION_SPAWN_UNSUPPORTED'],
  ]
  for (const [opts, args, code] of cases) {
    const profile = makeProfileService()
    const { tool, calls } = makeHost({ ...opts, profileService: profile.service })
    await assert.rejects(tool.execute({ ...args, context_profile: 'p-default' }, exec()), e => e.code === code, code)
    assert.deepEqual(profile.calls.assign, [])
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
})

test('登记或启动失败回滚：forgetSession + profile.release，且启动成功按 assign→remember→start→name 排序并回填名称', async () => {
  // 正常路径不 await result，按顺序执行并回填宿主返回的实际名称
  const okOrder = []
  const okProfile = makeProfileService({ order: okOrder })
  const ok = makeHost({ order: okOrder, profileService: okProfile.service, startedName: 'agent-7' })
  const res = await ok.tool.execute({ prompt: '  首行任务\n第二行  ', name: 'reviewer', context_profile: 'p-default' }, exec())
  assert.equal(res.name, 'agent-7')
  assert.equal(ok.calls.starts[0].label, '首行任务')
  assert.deepEqual(ok.calls.names, [{ sessionId: res.session_id, name: 'agent-7' }])
  assert.deepEqual(ok.calls.order.filter(s => ['assign', 'remember', 'start', 'name'].includes(s)), ['assign', 'remember', 'start', 'name'])

  // startActivation 失败：forgetSession + profile.release（即使 release 也抛错，主因仍是启动错误）
  const failOrder = []
  const failProfile = makeProfileService({ order: failOrder, releaseError: new Error('release boom') })
  const startFail = makeHost({
    order: failOrder,
    profileService: failProfile.service,
    startError: Object.assign(new Error('capacity exhausted'), { code: 'ACTIVATION_LIMIT' }),
  })
  await assert.rejects(
    startFail.tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec()),
    e => e.code === 'SESSION_SPAWN_FAILED' && /capacity exhausted.*ACTIVATION_LIMIT/.test(e.message),
  )
  const childId = startFail.calls.remember[0].sessionId
  assert.deepEqual(startFail.calls.forget, [childId])
  assert.deepEqual(failProfile.calls.release, [childId])

  // rememberSession 失败：不启动，只释放已指派档位
  const remProfile = makeProfileService()
  const remFail = makeHost({ profileService: remProfile.service, rememberError: new Error('disk full') })
  await assert.rejects(
    remFail.tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec()),
    e => e.code === 'SESSION_SPAWN_FAILED' && /disk full/.test(e.message),
  )
  assert.deepEqual(remFail.calls.starts, [])
  assert.deepEqual(remProfile.calls.release, [remFail.calls.remember[0].sessionId])
})
