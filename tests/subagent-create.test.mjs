/**
 * session_spawn 的单测：参数校验、具名配置优先级与 ignored、能力预检、档位指派与回滚、
 * startActivation 入参、名称回填与输出 schema 门禁。
 *
 * 假 host / 假服务只证明「在期望时机调了期望服务」；真实 subagents / sessionContextProfiles
 * 的形状以 DSH checkout 与 dsh-session-context-config 的契约文档为准，真机行为以安装后实测为准。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSubagentCreateTool } from '../src/host/subagent-create.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const CALLER = { id: 's-caller', header: { cwd: 'D:/caller' } }

function exec(agent = { session: CALLER }, signal = undefined) {
  return { agent, signal }
}

function baseConfig(overrides = {}) {
  return { identityFallback: 'auto', items: [], ...overrides }
}

/**
 * 假宿主：host.get 按默认服务表返回，可用 services 覆盖（显式 undefined 表示缺失）。
 *
 * @param options.config - host.subagents() 返回的当前配置。
 * @param options.capabilities - 假 spawn 提供方的能力位（默认全 true）。
 * @param options.missingProvider - true 时 getProvider('spawn') 返回 undefined。
 * @param options.startError - startActivation 抛出的错误。
 * @param options.startedName - 宿主返回的实际名称；null 表示不返回 name 字段；缺省 agent-1。
 * @param options.resultPromise - startActivation 返回的 result；缺省为永不 resolve 的 Promise。
 * @param options.maxDepth - resolveMaxDepth 的返回值；null 表示 undefined；缺省 1。
 * @param options.services - 服务覆盖表（按名覆盖默认值，undefined 表示服务缺失）。
 * @param options.getErrors - 指定服务在 host.get 时抛错。
 * @param options.profileService - 档位服务桩。
 * @param options.order - 共享调用顺序数组（与 profileService 共用）。
 */
function makeHost(options = {}) {
  const calls = {
    gets: [],
    order: options.order ?? [],
    remember: [],
    forget: [],
    names: [],
    starts: [],
    providerLookups: [],
    maxDepthCalls: [],
    configReads: [],
  }
  const capabilities = {
    agentOptions: true,
    agentPreset: true,
    outputSchema: true,
    depthLimit: true,
    ...(options.capabilities ?? {}),
  }
  const subagentService = {
    async startActivation(spec) {
      calls.order.push('start')
      calls.starts.push(spec)
      if (options.startError !== undefined) throw options.startError
      const started = {
        childId: spec.childId,
        result: options.resultPromise ?? new Promise(() => {}),
        dispose: async () => {},
      }
      if (options.startedName === null) return started
      started.name = options.startedName === undefined ? 'agent-1' : options.startedName
      return started
    },
    getProvider(name) {
      calls.providerLookups.push(name)
      if (options.missingProvider === true || name !== 'spawn') return undefined
      return { name: 'spawn', capabilities, continuable: true, inheritsParentContext: false }
    },
    resolveMaxDepth(configured) {
      calls.maxDepthCalls.push(configured)
      if (options.maxDepth === null) return undefined
      return options.maxDepth === undefined ? 1 : options.maxDepth
    },
  }
  const services = {
    subagents: subagentService,
    agentPresets: { list: () => [] },
    llm: { listProviders: () => [] },
    sessionContextProfiles: options.profileService,
  }
  for (const [name, value] of Object.entries(options.services ?? {})) services[name] = value
  const config = options.config ?? baseConfig()
  const host = {
    get(service) {
      calls.gets.push(service)
      if (options.getErrors?.[service] !== undefined) throw options.getErrors[service]
      return services[service]
    },
    subagents() {
      calls.configReads.push(true)
      return config
    },
    rememberSession(sessionId, record) {
      calls.order.push('remember')
      calls.remember.push({ sessionId, record })
      if (options.rememberError !== undefined) throw options.rememberError
    },
    forgetSession(sessionId) {
      calls.order.push('forget')
      calls.forget.push(sessionId)
    },
    setSessionName(sessionId, name) {
      calls.order.push('name')
      calls.names.push({ sessionId, name })
      if (options.setNameError !== undefined) throw options.setNameError
    },
  }
  return { host, tool: createSubagentCreateTool(host), calls, config }
}

/**
 * 假档位服务（protocolVersion 1 契约的最小面）。
 *
 * @param options.profiles - 档位列表；缺省含 p-default（注入开启）与 p-off（关闭工作区指令）。
 * @param options.parentProfiles - 父会话 id → 档位 id（模拟父会话当前档位）。
 * @param options.protocolVersion - 协议版本；缺省 1。
 * @param options.assignError / options.releaseError / options.listError / options.currentError - 对应方法抛错。
 * @param options.currentOnlyParent - true 时 currentProfileOf 只认 parentProfiles 里的会话（子级查不到摘要）。
 * @param options.order - 共享调用顺序数组。
 */
function makeProfileService(options = {}) {
  const order = options.order ?? []
  const calls = { assign: [], release: [], current: [], list: 0 }
  const profiles = options.profiles ?? [
    { id: 'p-default', name: '默认档', description: '', workspaceInstructionsOff: false },
    { id: 'p-off', name: '不注入指令', description: '', workspaceInstructionsOff: true },
  ]
  const state = new Map()
  const service = {
    protocolVersion: options.protocolVersion === undefined ? 1 : options.protocolVersion,
    listProfiles() {
      calls.list += 1
      order.push('listProfiles')
      if (options.listError !== undefined) throw options.listError
      return profiles
    },
    async assign(sessionId, profileId) {
      calls.assign.push({ sessionId, profileId })
      order.push('assign')
      if (options.assignError !== undefined) throw options.assignError
      if (!profiles.some(profile => profile.id === profileId)) {
        const error = new Error(`未知档位：${profileId}`)
        error.code = 'UNKNOWN_PROFILE'
        throw error
      }
      state.set(sessionId, profileId)
    },
    release(sessionId) {
      calls.release.push(sessionId)
      order.push('release')
      if (options.releaseError !== undefined) throw options.releaseError
      state.delete(sessionId)
    },
    assignmentOf(sessionId) {
      return state.get(sessionId) ?? null
    },
    currentProfileOf(sessionId) {
      calls.current.push(sessionId)
      if (options.currentError !== undefined) throw options.currentError
      if (options.currentOnlyParent === true) {
        const only = options.parentProfiles?.[sessionId]
        if (only === undefined || only === null) return null
        return profiles.find(profile => profile.id === only) ?? null
      }
      const id = state.get(sessionId) ?? options.parentProfiles?.[sessionId]
      if (id === undefined || id === null) return null
      return profiles.find(profile => profile.id === id) ?? null
    },
  }
  return { service, calls, profiles, state }
}

/** 断言拒绝的错误码与消息正则。 */
async function rejectsWith(promise, code, pattern) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `错误码应为 ${code}，实际 ${String(error.code)}：${error.message}`)
    if (pattern !== undefined) assert.match(error.message, pattern)
    return true
  })
}

test('工具注册面通过宿主 output schema 门禁，描述首句与参数说明符合规范', () => {
  const { tool } = makeHost()
  assert.equal(tool.name, 'session_spawn')
  assertHostOutputSchema(tool.output?.schema, 'session_spawn')
  assert.equal(tool.isConcurrencySafe(), false)
  assert.match(tool.description, /^按具名配置或默认值创建一个本地子代理并向它发出任务，立即返回会话 id 与生效值。/)
  assert.match(tool.description, /完成通知/)
  assert.match(tool.description, /session_read/)
  assert.match(tool.description, /session_list/)
  assert.match(tool.description, /子会话/)
  assert.match(tool.description, /send_message/)
  assert.match(tool.description, /session_send/)

  assert.equal(tool.parameters.additionalProperties, false)
  assert.deepEqual(tool.parameters.required, ['prompt'])
  assert.deepEqual(Object.keys(tool.parameters.properties).sort(), [
    'agent_preset', 'config', 'context_profile', 'identity', 'identity_mode', 'inject_agents_md',
    'model', 'name', 'prompt', 'provider', 'reasoning_effort',
  ])
  assert.deepEqual(tool.parameters.properties.identity_mode.enum, ['auto', 'none'])
  assert.equal(tool.parameters.properties.inject_agents_md.type, 'boolean')
  assert.match(tool.parameters.properties.config.description, /优先/)
  assert.match(tool.parameters.properties.reasoning_effort.description, /provider/)
  assert.match(tool.parameters.properties.reasoning_effort.description, /model/)
  assert.match(tool.parameters.properties.identity.description, /互斥/)
  assert.match(tool.parameters.properties.identity_mode.description, /互斥/)
  assert.match(tool.parameters.properties.name.description, /lead/)
  assert.match(tool.parameters.properties.name.description, /agent-N/)
  assert.match(tool.parameters.properties.context_profile.description, /父会话/)

  // render 用 JSON.stringify(value)：生效值表与 ignored 原样交给模型。
  const sample = {
    session_id: 's1',
    name: 'reviewer',
    config_name: null,
    effective: {
      preset: null,
      route: null,
      agents_md_injected: true,
      identity: { mode: 'auto', source: 'default', injected: true },
      context_profile: null,
    },
    ignored: [],
    message: 'ok',
  }
  assert.deepEqual(tool.output.render({}, sample), [{ type: 'text', text: JSON.stringify(sample) }])
})

test('参数校验：缺/空 prompt、未知字段、类型错误、路由与身份互斥、非法 name 均报 INVALID_ARGS 且不触达宿主', async () => {
  const cases = [
    [{}, /prompt/],
    [{ prompt: '   \n ' }, /prompt/],
    [{ prompt: 42 }, /prompt/],
    [{ prompt: null }, /prompt/],
    [{ prompt: '任务', unknown_field: true }, /未知参数.*unknown_field/],
    [{ prompt: '任务', config: 1 }, /config/],
    [{ prompt: '任务', agent_preset: {} }, /agent_preset/],
    [{ prompt: '任务', context_profile: 5 }, /context_profile/],
    [{ prompt: '任务', provider: 'p' }, /成对/],
    [{ prompt: '任务', model: 'm' }, /成对/],
    [{ prompt: '任务', provider: '  ', model: 'm' }, /成对/],
    [{ prompt: '任务', reasoning_effort: 'high' }, /reasoning_effort/],
    [{ prompt: '任务', provider: 'p', model: 'm', reasoning_effort: 5 }, /reasoning_effort/],
    [{ prompt: '任务', identity: '自定义身份', identity_mode: 'none' }, /不能同时传/],
    [{ prompt: '任务', identity: '   ' }, /identity/],
    [{ prompt: '任务', identity: 1 }, /identity/],
    [{ prompt: '任务', identity_mode: 'custom' }, /identity_mode/],
    [{ prompt: '任务', identity_mode: 'AUTO' }, /identity_mode/],
    [{ prompt: '任务', identity_mode: false }, /identity_mode/],
    [{ prompt: '任务', inject_agents_md: 'true' }, /inject_agents_md/],
    [{ prompt: '任务', inject_agents_md: 1 }, /inject_agents_md/],
    [{ prompt: '任务', inject_agents_md: null }, /inject_agents_md/],
    [{ prompt: '任务', name: 'lead' }, /name/],
    [{ prompt: '任务', name: 'Lead' }, /name/],
    [{ prompt: '任务', name: '1abc' }, /name/],
    [{ prompt: '任务', name: 'a_b' }, /name/],
    [{ prompt: '任务', name: 'a'.repeat(33) }, /name/],
    [{ prompt: '任务', name: 5 }, /name/],
  ]
  for (const [args, pattern] of cases) {
    const { tool, calls } = makeHost()
    await rejectsWith(tool.execute(args, exec()), 'SESSION_SPAWN_INVALID_ARGS', pattern)
    assert.deepEqual(calls.gets, [], `参数错误不应取宿主服务：${JSON.stringify(args)}`)
    assert.deepEqual(calls.configReads, [], `参数错误不应读配置：${JSON.stringify(args)}`)
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
})

test('调用方必须有 session.id（缺 agent / 缺 id / 非字符串 id 都报 MISSING_AGENT）', async () => {
  const cases = [undefined, { session: {} }, { session: { id: 5 } }]
  for (const agent of cases) {
    const { tool, calls } = makeHost()
    const execution = agent === undefined ? undefined : { agent }
    await rejectsWith(tool.execute({ prompt: '任务' }, execution), 'SESSION_SPAWN_MISSING_AGENT')
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
})

test('完整 exec.agent 原样作为 parent 传入，显式 signal 透传，未给 signal 时补 AbortSignal', async () => {
  const agent = { session: CALLER, model: { current: () => ({ provider: 'p' }) }, marker: 'keep' }
  const signal = new AbortController().signal
  {
    const { tool, calls } = makeHost()
    await tool.execute({ prompt: '任务' }, exec(agent, signal))
    assert.equal(calls.starts[0].parent, agent)
    assert.equal(calls.starts[0].signal, signal)
  }
  {
    const { tool, calls } = makeHost()
    await tool.execute({ prompt: '任务' }, { agent })
    assert.equal(calls.starts[0].parent, agent)
    assert.ok(calls.starts[0].signal instanceof AbortSignal)
  }
})

test('全未设置：不传预设与路由、默认注入、identityFallback=auto → identity auto/default', async () => {
  const { tool, calls } = makeHost({ config: baseConfig({ identityFallback: 'auto' }), maxDepth: null })
  const result = await tool.execute({ prompt: '  给父代理查一下日志\n第二行  ' }, exec())
  const spec = calls.starts[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.childId, result.session_id)
  assert.equal(spec.label, '给父代理查一下日志')
  assert.equal(spec.delivery, 'parent')
  assert.deepEqual(spec.prompt, [{ type: 'text', text: '给父代理查一下日志\n第二行' }])
  assert.equal('agentPreset' in spec, false)
  assert.equal('agentOptions' in spec, false)
  assert.equal('name' in spec, false)
  assert.equal('maxDepth' in spec, false)

  assert.equal(result.name, 'agent-1')
  assert.equal(result.config_name, null)
  assert.deepEqual(result.effective, {
    preset: null,
    route: null,
    agents_md_injected: true,
    identity: { mode: 'auto', source: 'default', injected: true },
    context_profile: null,
  })
  assert.deepEqual(result.ignored, [])
  assert.match(result.message, /已启动子代理「agent-1」/)
  assert.match(result.message, new RegExp(`会话 ${result.session_id}`))
  assert.match(result.message, /完成通知会自动回到父会话/)
  assert.match(result.message, /session_read/)
  assert.match(result.message, /session_list 不列子代理/)

  assert.equal(calls.remember.length, 1)
  assert.equal(calls.remember[0].sessionId, result.session_id)
  const record = calls.remember[0].record
  assert.deepEqual(record.identity, { mode: 'auto', source: 'default', text: '继承父会话预设；模型路由继承父会话；注入 AGENTS.md；不指派档位' })
  assert.equal(record.injectAgentsMd, true)
  assert.equal(record.name, undefined)
  assert.equal(record.configName, undefined)
  assert.equal(new Date(record.createdAt).toISOString(), record.createdAt)
  assert.deepEqual(calls.names, [{ sessionId: result.session_id, name: 'agent-1' }])
})

test('config 空白串视为省略：不查具名配置、不报未知配置', async () => {
  const { tool, calls } = makeHost()
  const result = await tool.execute({ config: '   ', prompt: '任务' }, exec())
  assert.equal(result.config_name, null)
  assert.equal(calls.starts[0].label, '任务')
  assert.deepEqual(result.ignored, [])
})

test('未知具名配置报 UNKNOWN_CONFIG，消息列出现有名称或「（无）」，不创建', async () => {
  {
    const { tool, calls } = makeHost({ config: baseConfig({ items: [{ name: 'reviewer' }, { name: 'coder' }] }) })
    await rejectsWith(
      tool.execute({ config: 'missing', prompt: '任务' }, exec()),
      'SESSION_SPAWN_UNKNOWN_CONFIG',
      /missing.*reviewer.*coder/,
    )
    assert.deepEqual(calls.starts, [])
    assert.deepEqual(calls.remember, [])
  }
  {
    const { tool, calls } = makeHost()
    await rejectsWith(
      tool.execute({ config: 'missing', prompt: '任务' }, exec()),
      'SESSION_SPAWN_UNKNOWN_CONFIG',
      /（无）/,
    )
    assert.deepEqual(calls.starts, [])
  }
})

test('具名配置字段未设置：工具参数逐项生效且不记 ignored，配置名进入 label 与 config_name', async () => {
  const order = []
  const profile = makeProfileService({ order })
  const { tool, calls } = makeHost({
    order,
    profileService: profile.service,
    config: baseConfig({ items: [{ name: 'reviewer' }] }),
    maxDepth: 3,
  })
  const result = await tool.execute({
    config: '  reviewer  ',
    prompt: '审查改动',
    agent_preset: 'lean',
    provider: 'deepseek',
    model: 'deepseek-chat',
    reasoning_effort: 'high',
    inject_agents_md: false,
    context_profile: 'p-default',
    identity: '你是代码审查员',
  }, exec())

  const spec = calls.starts[0]
  assert.equal(spec.agentPreset, 'lean')
  assert.deepEqual(spec.agentOptions, { provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' })
  assert.equal(spec.maxDepth, 3)
  assert.equal(spec.label, 'reviewer')
  assert.deepEqual(profile.calls.assign, [{ sessionId: result.session_id, profileId: 'p-default' }])

  assert.equal(result.config_name, 'reviewer')
  assert.deepEqual(result.effective, {
    preset: 'lean',
    route: { provider: 'deepseek', model: 'deepseek-chat', reasoning_effort: 'high' },
    agents_md_injected: false,
    identity: { mode: 'custom', source: 'tool', injected: true },
    context_profile: { id: 'p-default', name: '默认档' },
  })
  assert.deepEqual(result.ignored, [])
  assert.deepEqual(calls.remember[0].record.identity, { mode: 'custom', source: 'tool', text: '你是代码审查员' })
  assert.equal(calls.remember[0].record.injectAgentsMd, false)
  assert.equal(calls.remember[0].record.configName, 'reviewer')
  assert.deepEqual(calls.order.filter(step => ['assign', 'remember', 'start', 'name'].includes(step)), ['assign', 'remember', 'start', 'name'])
})

test('具名配置字段已设置：覆盖全部工具参数并逐项进 ignored（field/provided/effective）', async () => {
  const profile = makeProfileService()
  const { tool, calls } = makeHost({
    profileService: profile.service,
    config: baseConfig({
      items: [{
        name: 'reviewer',
        preset: 'config-preset',
        route: { provider: 'cp', model: 'cm', reasoningEffort: 'low' },
        injectAgentsMd: true,
        contextProfile: 'p-default',
        description: { mode: 'custom', text: '你是审查员' },
      }],
    }),
  })
  const result = await tool.execute({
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

  const spec = calls.starts[0]
  assert.equal(spec.agentPreset, 'config-preset')
  assert.deepEqual(spec.agentOptions, { provider: 'cp', model: 'cm', reasoningEffort: 'low' })
  assert.equal('name' in spec, false)
  assert.equal(spec.label, 'reviewer')
  assert.deepEqual(profile.calls.assign, [{ sessionId: result.session_id, profileId: 'p-default' }])
  assert.deepEqual(profile.calls.current.filter(id => id === 's-caller'), [])
  assert.deepEqual(result.ignored, [
    { field: 'agent_preset', provided: 'tool-preset', effective: 'config-preset' },
    { field: 'provider', provided: 'tp', effective: 'cp' },
    { field: 'model', provided: 'tm', effective: 'cm' },
    { field: 'reasoning_effort', provided: 'high', effective: 'low' },
    { field: 'inject_agents_md', provided: 'false', effective: 'true' },
    { field: 'context_profile', provided: 'p-off', effective: 'p-default' },
    { field: 'identity', provided: '工具身份', effective: JSON.stringify({ mode: 'auto' }) },
  ])
  assert.deepEqual(result.effective, {
    preset: 'config-preset',
    route: { provider: 'cp', model: 'cm', reasoning_effort: 'low' },
    agents_md_injected: true,
    identity: { mode: 'auto', source: 'config', injected: true },
    context_profile: { id: 'p-default', name: '默认档' },
  })
  assert.deepEqual(calls.remember[0].record.identity, { mode: 'auto', source: 'config', text: '你是审查员' })
  assert.equal(calls.remember[0].record.injectAgentsMd, true)
  assert.equal(calls.remember[0].record.configName, 'reviewer')
})

test('具名配置描述信息覆盖工具的 identity / identity_mode，ignored 写生效身份对象', async () => {
  {
    const { tool, calls } = makeHost({
      config: baseConfig({ items: [{ name: 'reviewer', description: { mode: 'auto' } }] }),
    })
    const result = await tool.execute({ config: 'reviewer', prompt: '任务', identity: '工具身份' }, exec())
    assert.deepEqual(result.effective.identity, { mode: 'auto', source: 'config', injected: true })
    assert.deepEqual(calls.remember[0].record.identity, { mode: 'auto', source: 'config', text: '继承父会话预设；模型路由继承父会话；注入 AGENTS.md（默认）；不指派档位' })
    assert.deepEqual(result.ignored, [
      { field: 'identity', provided: '工具身份', effective: JSON.stringify({ mode: 'auto' }) },
    ])
  }
  {
    const { tool, calls } = makeHost({
      config: baseConfig({ items: [{ name: 'reviewer', description: { mode: 'none' } }] }),
    })
    const result = await tool.execute({ config: 'reviewer', prompt: '任务', identity_mode: 'auto' }, exec())
    // 描述不携带时正文为空：登记 auto+空正文，渲染只注「你是{name}」，仍算已注入。
    assert.deepEqual(result.effective.identity, { mode: 'auto', source: 'config', injected: true })
    assert.deepEqual(calls.remember[0].record.identity, { mode: 'auto', source: 'config', text: '' })
    assert.deepEqual(result.ignored, [
      { field: 'identity_mode', provided: 'auto', effective: JSON.stringify({ mode: 'auto' }) },
    ])
  }
})

test('身份说明解析：config custom/auto/none、工具 identity/identity_mode、fallback auto/none', async () => {
  const cases = [
    {
      name: 'config custom 描述',
      config: baseConfig({ items: [{ name: 'reviewer', description: { mode: 'custom', text: '你是审查员' } }] }),
      args: { config: 'reviewer' },
      expected: { mode: 'auto', source: 'config', injected: true },
      record: { mode: 'auto', source: 'config', text: '你是审查员' },
    },
    {
      name: 'config auto 描述',
      config: baseConfig({ items: [{ name: 'reviewer', description: { mode: 'auto' } }] }),
      args: { config: 'reviewer' },
      expected: { mode: 'auto', source: 'config', injected: true },
      record: { mode: 'auto', source: 'config', text: '继承父会话预设；模型路由继承父会话；注入 AGENTS.md（默认）；不指派档位' },
    },
    {
      name: 'config none 描述',
      config: baseConfig({ items: [{ name: 'reviewer', description: { mode: 'none' } }] }),
      args: { config: 'reviewer' },
      expected: { mode: 'auto', source: 'config', injected: true },
      record: { mode: 'auto', source: 'config', text: '' },
    },
    {
      name: '工具 identity 自定义',
      config: baseConfig(),
      args: { identity: '我是子代理' },
      expected: { mode: 'custom', source: 'tool', injected: true },
      record: { mode: 'custom', source: 'tool', text: '我是子代理' },
    },
    {
      name: '工具 identity_mode none',
      config: baseConfig(),
      args: { identity_mode: 'none' },
      expected: { mode: 'none', source: 'tool', injected: false },
      record: { mode: 'none', source: 'tool' },
    },
    {
      name: '工具 identity_mode auto',
      config: baseConfig(),
      args: { identity_mode: 'auto' },
      expected: { mode: 'auto', source: 'tool', injected: true },
      record: { mode: 'auto', source: 'tool', text: '继承父会话预设；模型路由继承父会话；注入 AGENTS.md；不指派档位' },
    },
    {
      name: 'fallback auto',
      config: baseConfig({ identityFallback: 'auto' }),
      args: {},
      expected: { mode: 'auto', source: 'default', injected: true },
      record: { mode: 'auto', source: 'default', text: '继承父会话预设；模型路由继承父会话；注入 AGENTS.md；不指派档位' },
    },
    {
      name: 'fallback none',
      config: baseConfig({ identityFallback: 'none' }),
      args: {},
      expected: { mode: 'none', source: 'default', injected: false },
      record: { mode: 'none', source: 'default' },
    },
  ]
  for (const entry of cases) {
    const { tool, calls } = makeHost({ config: entry.config })
    const result = await tool.execute({ prompt: '任务', ...entry.args }, exec())
    assert.deepEqual(result.effective.identity, entry.expected, entry.name)
    assert.deepEqual(calls.remember[0].record.identity, entry.record, entry.name)
  }
})

test('工具路由：未给 effort 时 agentOptions 显式带 reasoningEffort: undefined；给了则带字符串', async () => {
  {
    const { tool, calls } = makeHost()
    const result = await tool.execute({ prompt: '任务', provider: 'p', model: 'm' }, exec())
    const options = calls.starts[0].agentOptions
    assert.equal(Object.hasOwn(options, 'reasoningEffort'), true)
    assert.equal(options.reasoningEffort, undefined)
    assert.deepEqual(options, { provider: 'p', model: 'm', reasoningEffort: undefined })
    assert.deepEqual(result.effective.route, { provider: 'p', model: 'm', reasoning_effort: null })
    assert.deepEqual(result.ignored, [])
  }
  {
    const { tool, calls } = makeHost()
    const result = await tool.execute({ prompt: '任务', provider: 'p', model: 'm', reasoning_effort: 'high' }, exec())
    assert.deepEqual(calls.starts[0].agentOptions, { provider: 'p', model: 'm', reasoningEffort: 'high' })
    assert.deepEqual(result.effective.route, { provider: 'p', model: 'm', reasoning_effort: 'high' })
  }
})

test('config.route 覆盖工具路由：agentOptions 仍带 reasoningEffort: undefined，ignored 的 reasoning_effort 为「未设置」', async () => {
  const { tool, calls } = makeHost({
    config: baseConfig({ items: [{ name: 'reviewer', route: { provider: 'cp', model: 'cm' } }] }),
  })
  const result = await tool.execute({
    config: 'reviewer',
    prompt: '任务',
    provider: 'tp',
    model: 'tm',
    reasoning_effort: 'high',
  }, exec())
  const options = calls.starts[0].agentOptions
  assert.equal(Object.hasOwn(options, 'reasoningEffort'), true)
  assert.equal(options.reasoningEffort, undefined)
  assert.equal(options.provider, 'cp')
  assert.equal(options.model, 'cm')
  assert.deepEqual(result.effective.route, { provider: 'cp', model: 'cm', reasoning_effort: null })
  assert.deepEqual(result.ignored, [
    { field: 'provider', provided: 'tp', effective: 'cp' },
    { field: 'model', provided: 'tm', effective: 'cm' },
    { field: 'reasoning_effort', provided: 'high', effective: '未设置' },
  ])
})

test('subagents 服务缺失或接口不完整报 UNAVAILABLE，不登记不启动', async () => {
  const variants = [
    { services: { subagents: undefined } },
    { services: { subagents: { startActivation: async () => ({}), getProvider: () => undefined } } },
    { getErrors: { subagents: new Error('subagents down') } },
  ]
  for (const variant of variants) {
    const { tool, calls } = makeHost(variant)
    await rejectsWith(tool.execute({ prompt: '任务' }, exec()), 'SESSION_SPAWN_UNAVAILABLE')
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
})

test('spawn 后端未注册报 PROVIDER_UNAVAILABLE，消息说明 spawn 未注册', async () => {
  const { tool, calls } = makeHost({ missingProvider: true })
  await rejectsWith(
    tool.execute({ prompt: '任务' }, exec()),
    'SESSION_SPAWN_PROVIDER_UNAVAILABLE',
    /spawn.*未注册|未注册.*spawn/,
  )
  assert.deepEqual(calls.providerLookups, ['spawn'])
  assert.deepEqual(calls.remember, [])
  assert.deepEqual(calls.starts, [])
})

test('显式预设预检：后端能力缺失报 UNSUPPORTED；agentPresets 缺失或不可读报 PRESET_UNAVAILABLE；预检先于档位', async () => {
  {
    const { tool, calls } = makeHost({ capabilities: { agentPreset: false } })
    await rejectsWith(tool.execute({ prompt: '任务', agent_preset: 'lean' }, exec()), 'SESSION_SPAWN_UNSUPPORTED', /预设|agentPreset/)
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
  {
    // 具名配置里的预设同样算显式预设，且预检在档位服务查询之前。
    const profile = makeProfileService()
    const { tool, calls } = makeHost({
      capabilities: { agentPreset: false },
      config: baseConfig({ items: [{ name: 'reviewer', preset: 'lean' }] }),
      profileService: profile.service,
    })
    await rejectsWith(
      tool.execute({ config: 'reviewer', prompt: '任务', context_profile: 'p-default' }, exec()),
      'SESSION_SPAWN_UNSUPPORTED',
      /预设|agentPreset/,
    )
    assert.deepEqual(profile.calls.assign, [])
    assert.deepEqual(profile.calls.current, [])
    assert.deepEqual(calls.remember, [])
  }
  {
    const { tool, calls } = makeHost({ services: { agentPresets: undefined } })
    await rejectsWith(tool.execute({ prompt: '任务', agent_preset: 'lean' }, exec()), 'SESSION_SPAWN_PRESET_UNAVAILABLE', /agentPresets/)
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
  {
    const { tool, calls } = makeHost({ getErrors: { agentPresets: new Error('presets down') } })
    await rejectsWith(tool.execute({ prompt: '任务', agent_preset: 'lean' }, exec()), 'SESSION_SPAWN_PRESET_UNAVAILABLE')
    assert.deepEqual(calls.starts, [])
  }
})

test('显式路由预检：后端能力缺失报 UNSUPPORTED；llm 缺失或不可读报 MODEL_UNAVAILABLE', async () => {
  {
    const { tool, calls } = makeHost({ capabilities: { agentOptions: false } })
    await rejectsWith(tool.execute({ prompt: '任务', provider: 'p', model: 'm' }, exec()), 'SESSION_SPAWN_UNSUPPORTED', /agentOptions/)
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
  {
    const { tool, calls } = makeHost({ services: { llm: undefined } })
    await rejectsWith(tool.execute({ prompt: '任务', provider: 'p', model: 'm' }, exec()), 'SESSION_SPAWN_MODEL_UNAVAILABLE', /llm|模型/)
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
  {
    const { tool, calls } = makeHost({ getErrors: { llm: new Error('llm down') } })
    await rejectsWith(tool.execute({ prompt: '任务', provider: 'p', model: 'm' }, exec()), 'SESSION_SPAWN_MODEL_UNAVAILABLE')
    assert.deepEqual(calls.starts, [])
  }
})

test('深度：resolveMaxDepth(undefined) 的数字在能力允许时传入，undefined 不传；无 depthLimit 能力报 UNSUPPORTED', async () => {
  {
    const { tool, calls } = makeHost({ maxDepth: 3 })
    await tool.execute({ prompt: '任务' }, exec())
    assert.deepEqual(calls.maxDepthCalls, [undefined])
    assert.equal(calls.starts[0].maxDepth, 3)
  }
  {
    const { tool, calls } = makeHost({ maxDepth: null })
    await tool.execute({ prompt: '任务' }, exec())
    assert.deepEqual(calls.maxDepthCalls, [undefined])
    assert.equal('maxDepth' in calls.starts[0], false)
  }
  {
    const { tool, calls } = makeHost({ maxDepth: 2, capabilities: { depthLimit: false } })
    await rejectsWith(tool.execute({ prompt: '任务' }, exec()), 'SESSION_SPAWN_UNSUPPORTED', /深度|depth/)
    assert.deepEqual(calls.remember, [])
    assert.deepEqual(calls.starts, [])
  }
})

test('档位：显式指派成功记录 childId/profileId，workspaceInstructionsOff 关掉注入，回执给档位摘要', async () => {
  const order = []
  const profile = makeProfileService({ order })
  const { tool, calls } = makeHost({ order, profileService: profile.service })
  const result = await tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec())
  assert.deepEqual(profile.calls.assign, [{ sessionId: result.session_id, profileId: 'p-off' }])
  assert.deepEqual(result.effective.context_profile, { id: 'p-off', name: '不注入指令' })
  assert.equal(result.effective.agents_md_injected, false)
  assert.equal(calls.remember[0].record.injectAgentsMd, false)
  assert.deepEqual(result.ignored, [])
  assert.deepEqual(
    calls.order.filter(step => ['assign', 'remember', 'start', 'name'].includes(step)),
    ['assign', 'remember', 'start', 'name'],
  )
})

test('档位与注入开关：显式 inject=false 仍 false；显式 inject=true + 档位关闭工作区指令 → false', async () => {
  {
    const profile = makeProfileService()
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务', inject_agents_md: false, context_profile: 'p-default' }, exec())
    assert.equal(result.effective.agents_md_injected, false)
    assert.equal(calls.remember[0].record.injectAgentsMd, false)
    assert.deepEqual(result.ignored, [])
  }
  {
    const profile = makeProfileService()
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务', inject_agents_md: true, context_profile: 'p-off' }, exec())
    assert.equal(result.effective.agents_md_injected, false)
    assert.equal(calls.remember[0].record.injectAgentsMd, false)
    assert.deepEqual(result.ignored, [{
      field: 'inject_agents_md',
      provided: 'true',
      effective: 'false',
      reason: '档位关闭了工作区指令，最终不注入',
    }])
  }
  {
    const profile = makeProfileService()
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务', inject_agents_md: true, context_profile: 'p-default' }, exec())
    assert.equal(result.effective.agents_md_injected, true)
    assert.equal(calls.remember[0].record.injectAgentsMd, true)
  }
})

test('具名配置 inject=true 覆盖工具 false，但档位关闭工作区指令时最终 false（ignored 带原因）', async () => {
  const profile = makeProfileService({ parentProfiles: { 's-caller': 'p-off' } })
  const { tool, calls } = makeHost({
    profileService: profile.service,
    config: baseConfig({ items: [{ name: 'reviewer', injectAgentsMd: true }] }),
  })
  const result = await tool.execute({ config: 'reviewer', prompt: '任务', inject_agents_md: false }, exec())
  assert.equal(result.effective.agents_md_injected, false)
  assert.equal(calls.remember[0].record.injectAgentsMd, false)
  assert.deepEqual(result.ignored, [{
    field: 'inject_agents_md',
    provided: 'false',
    effective: 'false',
    reason: '档位关闭了工作区指令，最终不注入',
  }])
})

test('档位指派抛错（未知档位）：ignored 记原因并继续创建；reason 取 error.message，空消息退回 code', async () => {
  {
    const profile = makeProfileService()
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务', context_profile: 'p-missing' }, exec())
    assert.equal(calls.starts.length, 1)
    assert.equal(calls.remember.length, 1)
    assert.equal(result.effective.context_profile, null)
    assert.equal(result.effective.agents_md_injected, true)
    assert.deepEqual(result.ignored, [
      { field: 'context_profile', provided: 'p-missing', effective: '未指派', reason: '未知档位：p-missing' },
    ])
    assert.deepEqual(calls.names, [{ sessionId: result.session_id, name: 'agent-1' }])
  }
  {
    const error = Object.assign(new Error(''), { code: 'UNKNOWN_PROFILE' })
    const profile = makeProfileService({ assignError: error })
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务', context_profile: 'p-x' }, exec())
    assert.equal(calls.starts.length, 1)
    assert.equal(result.effective.context_profile, null)
    assert.deepEqual(result.ignored, [
      { field: 'context_profile', provided: 'p-x', effective: '未指派', reason: 'UNKNOWN_PROFILE' },
    ])
  }
})

test('档位服务缺失或协议版本不匹配：显式档位记 ignored（含原因），创建继续', async () => {
  {
    const { tool, calls } = makeHost()
    const result = await tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec())
    assert.equal(calls.starts.length, 1)
    assert.equal(result.effective.context_profile, null)
    assert.equal(result.effective.agents_md_injected, true)
    assert.deepEqual(result.ignored, [
      { field: 'context_profile', provided: 'p-off', effective: '未指派', reason: '档位服务不可用' },
    ])
  }
  {
    const profile = makeProfileService({ protocolVersion: 2 })
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec())
    assert.equal(calls.starts.length, 1)
    assert.deepEqual(profile.calls.assign, [])
    assert.equal(result.effective.context_profile, null)
    assert.deepEqual(result.ignored, [
      {
        field: 'context_profile',
        provided: 'p-off',
        effective: '未指派',
        reason: '档位服务协议版本不匹配（需要 1，实际 2）',
      },
    ])
  }
})

test('无显式档位时回退父会话当前档位（不写 ignored）；无档位、查询抛错或摘要只能从列表取时都正确降级', async () => {
  {
    const profile = makeProfileService({ parentProfiles: { 's-caller': 'p-default' } })
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务' }, exec())
    assert.ok(profile.calls.current.includes('s-caller'))
    assert.deepEqual(profile.calls.assign, [{ sessionId: result.session_id, profileId: 'p-default' }])
    assert.deepEqual(result.effective.context_profile, { id: 'p-default', name: '默认档' })
    assert.equal(result.effective.agents_md_injected, true)
    assert.deepEqual(result.ignored, [])
    assert.equal(calls.remember[0].record.injectAgentsMd, true)
  }
  {
    // 父会话档位关闭工作区指令：回退后注入开关也跟随变 false。
    const profile = makeProfileService({ parentProfiles: { 's-caller': 'p-off' } })
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务' }, exec())
    assert.deepEqual(profile.calls.assign, [{ sessionId: result.session_id, profileId: 'p-off' }])
    assert.equal(result.effective.agents_md_injected, false)
    assert.equal(calls.remember[0].record.injectAgentsMd, false)
    assert.deepEqual(result.ignored, [])
  }
  {
    const profile = makeProfileService()
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务' }, exec())
    assert.deepEqual(profile.calls.assign, [])
    assert.equal(result.effective.context_profile, null)
    assert.deepEqual(result.ignored, [])
    assert.equal(calls.starts.length, 1)
  }
  {
    // 父会话档位查询抛错：回退失败不进 ignored，照常创建。
    const profile = makeProfileService({ currentError: new Error('profile lookup failed') })
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务' }, exec())
    assert.deepEqual(profile.calls.assign, [])
    assert.equal(result.effective.context_profile, null)
    assert.deepEqual(result.ignored, [])
    assert.equal(calls.starts.length, 1)
  }
  {
    // 子级当前档位查不到摘要时改走 listProfiles；再查不到才用候选兜底。
    const profile = makeProfileService({
      parentProfiles: { 's-caller': 'p-default' },
      currentOnlyParent: true,
    })
    const { tool } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务' }, exec())
    assert.ok(profile.calls.list >= 1)
    assert.deepEqual(result.effective.context_profile, { id: 'p-default', name: '默认档' })
    assert.deepEqual(result.ignored, [])
  }
})

test('档位失败进 ignored：父回退指派失败也记录；配置与工具同传 context_profile 失败只出一条（带原因）', async () => {
  {
    const profile = makeProfileService({
      parentProfiles: { 's-caller': 'p-default' },
      assignError: new Error('assign rejected'),
    })
    const { tool, calls } = makeHost({ profileService: profile.service })
    const result = await tool.execute({ prompt: '任务' }, exec())
    assert.equal(result.effective.context_profile, null)
    assert.equal(calls.starts.length, 1)
    assert.deepEqual(result.ignored, [{
      field: 'context_profile',
      provided: 'p-default',
      effective: '未指派',
      reason: 'assign rejected',
    }])
  }
  {
    const profile = makeProfileService({ assignError: new Error('unknown profile') })
    const { tool } = makeHost({
      profileService: profile.service,
      config: baseConfig({
        items: [{ name: 'reviewer', contextProfile: 'p-default', injectAgentsMd: true }],
      }),
    })
    const result = await tool.execute({ config: 'reviewer', prompt: '任务', context_profile: 'p-off' }, exec())
    assert.equal(result.effective.context_profile, null)
    assert.deepEqual(result.ignored, [{
      field: 'context_profile',
      provided: 'p-off',
      effective: '未指派',
      reason: 'unknown profile',
    }])
  }
})

test('指派已成功但摘要读不到：按关闭工作区指令保守不注入，名称回退候选 id', async () => {
  const profile = makeProfileService({ currentOnlyParent: true, listError: new Error('catalog unavailable') })
  const { tool, calls } = makeHost({ profileService: profile.service })
  const result = await tool.execute({ prompt: '任务', context_profile: 'p-default' }, exec())
  assert.deepEqual(profile.calls.assign, [{ sessionId: result.session_id, profileId: 'p-default' }])
  assert.deepEqual(result.effective.context_profile, { id: 'p-default', name: 'p-default' })
  assert.equal(result.effective.agents_md_injected, false, '摘要不可读时宁可不注入，不能漏注册闸门')
  assert.equal(calls.remember[0].record.injectAgentsMd, false)
})

test('创建成功：startActivation 入参完整、先登记后启动、名称按实际返回值回填、不 await result', async () => {
  const order = []
  const profile = makeProfileService({ order })
  const agent = { session: CALLER, marker: true }
  const signal = new AbortController().signal
  const never = new Promise(() => {})
  const { tool, calls } = makeHost({
    order,
    profileService: profile.service,
    startedName: 'agent-7',
    resultPromise: never,
    maxDepth: 2,
    config: baseConfig({
      items: [{
        name: 'reviewer',
        preset: 'lean',
        route: { provider: 'p', model: 'm', reasoningEffort: 'low' },
        contextProfile: 'p-default',
        injectAgentsMd: true,
      }],
    }),
  })
  let timer
  const result = await Promise.race([
    tool.execute(
      { config: 'reviewer', prompt: '  审查改动  ', name: 'reviewer', context_profile: 'p-off' },
      exec(agent, signal),
    ),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('execute 等待了 result')), 1000)
    }),
  ])
  clearTimeout(timer)

  const spec = calls.starts[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.childId, result.session_id)
  assert.equal(spec.label, 'reviewer')
  assert.equal(spec.name, 'reviewer')
  assert.deepEqual(spec.prompt, [{ type: 'text', text: '审查改动' }])
  assert.equal(spec.parent, agent)
  assert.equal(spec.signal, signal)
  assert.equal(spec.delivery, 'parent')
  assert.equal(spec.agentPreset, 'lean')
  assert.deepEqual(spec.agentOptions, { provider: 'p', model: 'm', reasoningEffort: 'low' })
  assert.equal(spec.maxDepth, 2)

  // config.contextProfile 覆盖工具 context_profile。
  assert.deepEqual(profile.calls.assign, [{ sessionId: result.session_id, profileId: 'p-default' }])
  assert.deepEqual(result.ignored, [{ field: 'context_profile', provided: 'p-off', effective: 'p-default' }])

  assert.deepEqual(
    calls.order.filter(step => ['assign', 'remember', 'start', 'name'].includes(step)),
    ['assign', 'remember', 'start', 'name'],
  )
  assert.equal(calls.remember.length, 1)
  assert.equal(calls.remember[0].sessionId, result.session_id)
  const record = calls.remember[0].record
  assert.equal(record.configName, 'reviewer')
  assert.deepEqual(record.identity, { mode: 'auto', source: 'default', text: '预设 lean；模型路由 p/m（思考等级 low）；注入 AGENTS.md；档位 默认档' })
  assert.equal(record.injectAgentsMd, true)
  assert.equal('name' in record, false)

  // 名称以宿主返回的实际名称为准（请求名已是 reviewer，实际返回 agent-7）。
  assert.equal(result.name, 'agent-7')
  assert.deepEqual(calls.names, [{ sessionId: result.session_id, name: 'agent-7' }])
})

test('名称：请求名合法时透传；宿主返回空名回退请求名；都没有时不回填、回执名称回退会话 id', async () => {
  for (const name of ['a', 'reviewer-2', 'a' + 'b'.repeat(31)]) {
    const { tool, calls } = makeHost({ startedName: name })
    const result = await tool.execute({ prompt: '任务', name }, exec())
    assert.equal(calls.starts[0].name, name)
    assert.equal(result.name, name)
    assert.deepEqual(calls.names, [{ sessionId: result.session_id, name }])
  }
  {
    const { tool, calls } = makeHost({ startedName: '' })
    const result = await tool.execute({ prompt: '任务', name: 'reviewer' }, exec())
    assert.equal(calls.starts[0].name, 'reviewer')
    assert.equal(result.name, 'reviewer')
    assert.deepEqual(calls.names, [{ sessionId: result.session_id, name: 'reviewer' }])
  }
  {
    const { tool, calls } = makeHost({ startedName: null })
    const result = await tool.execute({ prompt: '任务' }, exec())
    assert.equal('name' in calls.starts[0], false)
    assert.equal(result.name, result.session_id)
    assert.deepEqual(calls.names, [])
    assert.match(result.message, /已启动子代理/)
  }
})

test('label：有具名配置用配置名，否则 prompt 首行去空白截 80 字符', async () => {
  {
    const { tool, calls } = makeHost({ config: baseConfig({ items: [{ name: 'reviewer' }] }) })
    await tool.execute({ config: 'reviewer', prompt: '第一行\n第二行' }, exec())
    assert.equal(calls.starts[0].label, 'reviewer')
  }
  {
    const { tool, calls } = makeHost()
    await tool.execute({ prompt: '  第一行任务  \n第二行' }, exec())
    assert.equal(calls.starts[0].label, '第一行任务')
  }
  {
    const long = '长'.repeat(100)
    const { tool, calls } = makeHost()
    await tool.execute({ prompt: `${long}\n第二行` }, exec())
    assert.equal(calls.starts[0].label, '长'.repeat(80))
    assert.equal(calls.starts[0].label.length, 80)
  }
})

test('启动失败：forgetSession 回滚登记、释放已指派档位、保留宿主错误原文与错误码', async () => {
  {
    const hostError = Object.assign(new Error('spawn capacity exhausted'), { code: 'ACTIVATION_LIMIT_REACHED' })
    const { tool, calls } = makeHost({ startError: hostError })
    await rejectsWith(
      tool.execute({ prompt: '任务', name: 'reviewer' }, exec()),
      'SESSION_SPAWN_FAILED',
      /^创建子代理失败：spawn capacity exhausted.*ACTIVATION_LIMIT_REACHED/,
    )
    assert.equal(calls.remember.length, 1)
    const childId = calls.remember[0].sessionId
    assert.deepEqual(calls.forget, [childId])
    assert.deepEqual(calls.names, [])
  }
  {
    const order = []
    const profile = makeProfileService({ order })
    const hostError = Object.assign(new Error('provider disappeared'), { code: 'PROVIDER_CHANGED' })
    const { tool, calls } = makeHost({ order, profileService: profile.service, startError: hostError })
    await rejectsWith(
      tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec()),
      'SESSION_SPAWN_FAILED',
      /provider disappeared.*PROVIDER_CHANGED/,
    )
    const childId = calls.remember[0].sessionId
    assert.deepEqual(profile.calls.assign, [{ sessionId: childId, profileId: 'p-off' }])
    assert.deepEqual(profile.calls.release, [childId])
    assert.deepEqual(calls.forget, [childId])
    assert.deepEqual(
      calls.order.filter(step => ['assign', 'remember', 'start', 'forget', 'release'].includes(step)),
      ['assign', 'remember', 'start', 'forget', 'release'],
    )
  }
})

test('启动失败且档位释放也失败：原创建错误与错误码仍是主因', async () => {
  const profile = makeProfileService({ releaseError: new Error('release failed') })
  const hostError = Object.assign(new Error('start failed'), { code: 'BOOM' })
  const { tool, calls } = makeHost({ profileService: profile.service, startError: hostError })
  await rejectsWith(
    tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec()),
    'SESSION_SPAWN_FAILED',
    /^创建子代理失败：start failed.*BOOM.*release failed/,
  )
  assert.deepEqual(profile.calls.release, [calls.remember[0].sessionId])
  assert.deepEqual(calls.forget, [calls.remember[0].sessionId])
})

test('guidance 段：具名配置、agent 预设与档位目录动态渲染，单段失败只省略该段', async () => {
  const order = []
  const profile = makeProfileService({
    order,
    profiles: [
      { id: 'p-default', name: '默认档' },
      { id: 'p-off', name: '不注入指令' },
    ],
  })
  const { tool } = makeHost({
    config: baseConfig({ items: [{ name: 'reviewer', description: { mode: 'none' } }] }),
    services: {
      agentPresets: {
        async list() {
          return [
            { id: 'standard', name: '标准', order: 1 },
            { id: 'cordis', name: '创造模式', order: 4 },
          ]
        },
      },
    },
    profileService: profile.service,
  })
  assert.equal(tool.guidance.order, 'TOOL_SUBAGENT')
  const first = tool.guidance.text()
  assert.match(first, /可用的具名子代理/)
  assert.match(first, /- reviewer/)
  assert.match(first, /可用会话档位：p-default（默认档）、p-off（不注入指令）/)
  // 预设目录异步预取：首个装配在途时为空，下一次装配就有值。
  assert.doesNotMatch(first, /可用 agent 预设/)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(tool.guidance.text(), /可用 agent 预设：standard（标准）、cordis（创造模式）/)

  const broken = makeHost({ profileService: makeProfileService({ listError: new Error('down') }).service })
  broken.tool.guidance.text()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(broken.tool.guidance.text(), '')
})

test('写登记失败：不启动子代理，释放已指派档位并按创建失败返回', async () => {
  const profile = makeProfileService()
  const { tool, calls } = makeHost({ profileService: profile.service, rememberError: new Error('state write failed') })
  await rejectsWith(
    tool.execute({ prompt: '任务', context_profile: 'p-off' }, exec()),
    'SESSION_SPAWN_FAILED',
    /^创建子代理失败：state write failed/,
  )
  assert.deepEqual(calls.starts, [])
  assert.deepEqual(calls.forget, [])
  assert.deepEqual(profile.calls.release, [calls.remember[0].sessionId])
})
