// session_update：参数校验、预检零副作用、标题/模型/档位写入路径、子代理与冷会话行为、
// 应用顺序与部分失败、禁止调用 sessionController.selectModel、错误码与 schema 门禁。
// 假宿主只证明在期望时机调用了期望服务；真实宿主服务形状以安装版真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionUpdateTool, executeSessionUpdate } from '../src/host/session-update.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const SIGNAL = new AbortController().signal
const iso = value => new Date(value).toISOString()

const PROFILES = [
  { id: 'prof-a', name: '档位甲', description: '', workspaceInstructionsOff: false },
  { id: 'prof-b', name: '档位乙', description: '', workspaceInstructionsOff: true },
]

function makeHost(options = {}) {
  const calls = {
    list: 0,
    order: [],
    catalog: [],
    resolveConfig: [],
    modelSelects: [],
    selects: [],
    renames: [],
    titleRenames: [],
    resolveAgents: [],
    subagentSelects: [],
    assign: [],
    release: [],
    setRoot: [],
    listProfiles: 0,
  }
  const state = {
    titles: new Map(options.titles ?? [
      ['root-1', '主会话旧标题'],
      ['root-cold', '冷主会话旧标题'],
      ['sub-1', '子会话旧标题'],
      ['sub-cold', '冷子会话旧标题'],
    ]),
    profiles: options.profiles ?? PROFILES,
    currentProfiles: new Map(options.currentProfiles ?? [['root-1', 'prof-a'], ['sub-1', 'prof-a']]),
    rootModel: options.rootModel ?? { provider: 'p-cur', model: 'm-cur', reasoningEffort: 'low' },
    subModel: options.subModel ?? { provider: 'p-sub', model: 'm-sub' },
    projectionModel: new Map(Object.entries(options.projectionModels ?? {
      'root-1': { provider: 'p-proj', model: 'm-proj' },
      'root-cold': { provider: 'p-cold', model: 'm-cold' },
      'sub-cold': { provider: 'p-sub-cold', model: 'm-sub-cold' },
    })),
  }
  const rootSession = { id: 'root-1', header: { cwd: 'D:/w' } }
  const subSession = { id: 'sub-1', header: { cwd: 'D:/w', origin: 'subagent', parentSession: 'root-1' } }
  const agents = new Map()
  const sessions = new Map()

  function createRootAgent(id, session) {
    return {
      status: 'idle',
      session,
      model: {
        current() {
          if (options.currentThrows) throw new Error('current boom')
          return state.rootModel
        },
        select(selection) {
          calls.order.push('model.select')
          calls.modelSelects.push({ id, selection, receiver: this })
          if (options.modelSelectError) throw options.modelSelectError
          state.rootModel = selection
          state.projectionModel.set(id, selection)
        },
      },
    }
  }

  const rootAgent = createRootAgent('root-1', rootSession)
  agents.set('root-1', rootAgent)
  sessions.set('root-1', rootSession)
  const subAgent = {
    status: 'idle',
    session: subSession,
    model: {
      current: () => state.subModel,
      select: () => { throw new Error('子代理不应走根 model.select') },
    },
  }
  agents.set('sub-1', subAgent)
  sessions.set('sub-1', subSession)

  const liveValues = session => ({
    title: state.titles.get(session.id) ?? null,
    workspaceSidebarActivity: { lastEventAt: null, failure: null, openTurn: null, runningJobs: [] },
    modelSelection: { lastUsed: null, next: state.projectionModel.get(session.id) ?? null },
  })
  const coldValues = header => ({
    title: state.titles.get(header.id) ?? null,
    workspaceSidebarActivity: { lastEventAt: null, failure: null, openTurn: null, runningJobs: [] },
    modelSelection: { lastUsed: null, next: state.projectionModel.get(header.id) ?? null },
    sessionListMetadata: { blank: false, lastPromptAt: null },
  })

  const records = options.records ?? [
    { header: { id: 'root-1', createdAt: 100, cwd: 'D:/w' } },
    { header: { id: 'root-cold', createdAt: 150, cwd: 'D:/w' } },
    { header: { id: 'sub-1', createdAt: 200, origin: 'subagent', parentSession: 'root-1', cwd: 'D:/w' } },
    { header: { id: 'sub-cold', createdAt: 250, origin: 'subagent', parentSession: 'root-1', cwd: 'D:/w' } },
  ]

  const services = {
    sessionQuery: {
      async listSessions() {
        calls.list += 1
        return records
      },
      getListMetadata: () => ({ lastPromptAt: null }),
    },
    agents: { get: id => agents.get(id) },
    sessions: { get: id => sessions.get(id) },
    sessionController: {
      async rename(request) {
        calls.order.push('title.rename')
        calls.renames.push(request)
        if (options.renameError) throw options.renameError
        state.titles.set(request.sessionId, request.title)
        return { title: request.title, seq: 1 }
      },
      async resolveAgent(id) {
        calls.order.push('resolveAgent')
        calls.resolveAgents.push(id)
        if (options.resolveError) throw options.resolveError
        if (options.resolveResult !== undefined) return options.resolveResult
        const session = { id, header: { cwd: 'D:/w' } }
        const agent = createRootAgent(id, session)
        agents.set(id, agent)
        sessions.set(id, session)
        return { agent }
      },
      async selectModel() {
        calls.selects.push([...arguments])
        throw new Error('sessionController.selectModel 不应被调用')
      },
    },
    sessionTitle: {
      rename(session, title) {
        calls.order.push('subagent.title')
        calls.titleRenames.push({ session, title })
        if (options.titleRenameError) throw options.titleRenameError
        state.titles.set(session.id, title)
        return { title, eventSeq: 1 }
      },
    },
    llm: {
      async isModelInCatalog(provider, model) {
        calls.order.push('catalog')
        calls.catalog.push({ provider, model })
        if (options.catalogError) throw options.catalogError
        if (typeof options.listed === 'function') return options.listed(provider, model)
        return options.listed ?? true
      },
      async resolveCallConfig(config, signal) {
        calls.order.push('resolveConfig')
        calls.resolveConfig.push({ config, signal })
        if (options.resolveConfigError) throw options.resolveConfigError
        return config
      },
    },
    subagents: {
      async selectModel(childId, selection, authority, signal) {
        calls.order.push('subagent.selectModel')
        calls.subagentSelects.push({ childId, selection, authority, signal })
        if (options.subagentSelectError) throw options.subagentSelectError
        state.projectionModel.set(childId, selection)
        state.subModel = selection
        return selection
      },
    },
    sessionContextProfiles: {
      protocolVersion: 1,
      listProfiles() {
        calls.listProfiles += 1
        calls.order.push('listProfiles')
        if (options.listProfilesError) throw options.listProfilesError
        return state.profiles
      },
      async assign(sessionId, profileId) {
        calls.order.push('profile.assign')
        calls.assign.push({ sessionId, profileId })
        if (options.assignError) throw options.assignError
        if (!state.profiles.some(profile => profile.id === profileId)) {
          const error = new Error(`未知档位：${profileId}`)
          error.code = 'SESSION_CONTEXT_UNKNOWN_PROFILE'
          throw error
        }
        state.currentProfiles.set(sessionId, profileId)
      },
      release(sessionId) {
        calls.order.push('profile.release')
        calls.release.push({ sessionId })
        if (options.releaseError) throw options.releaseError
        state.currentProfiles.delete(sessionId)
      },
      assignmentOf: () => null,
      currentProfileOf(sessionId) {
        const id = state.currentProfiles.get(sessionId)
        if (id === undefined || id === 'none') return null
        return state.profiles.find(profile => profile.id === id) ?? null
      },
      async setRootProfile(sessionId, profileId) {
        calls.order.push('profile.setRoot')
        calls.setRoot.push({ sessionId, profileId })
        if (options.setRootError) throw options.setRootError
        state.currentProfiles.set(sessionId, profileId)
      },
    },
    sessionProjections: {
      snapshot: session => ({ values: liveValues(session) }),
      getProjectionsFromCache: header => ({ values: coldValues(header) }),
    },
    typertGateway: { getPendingRemoteEvents: () => [] },
    jobs: { list: () => [] },
    workspaceRegistry: { archivedSessionIds: [] },
    ...(options.services ?? {}),
  }
  const host = { get: name => services[name] }
  return {
    host, services, calls, state, agents, sessions, records,
    tool: createSessionUpdateTool(host),
  }
}

test('工具定义：写操作不并行、无 also_set_default、output schema 门禁与 render', async () => {
  const { tool } = makeHost()
  assert.equal(tool.name, 'session_update')
  assert.equal(tool.isConcurrencySafe(), false)
  assert.equal('also_set_default' in tool.parameters.properties, false)
  assertHostOutputSchema(tool.output.schema, 'session_update')

  const value = await tool.execute({ session_id: 'root-1', title: '新标题' }, { signal: SIGNAL })
  const rendered = tool.output.render({}, value)
  assert.deepEqual(JSON.parse(rendered[0].text), value)
  assert.equal(value.title, '新标题')
  assert.equal(value.session_id, 'root-1')
})

test('参数校验：未知字段、无改动、非法类型/组合/长度都报 INVALID_ARGS 且不触达会话列表', async () => {
  let touched = 0
  const host = { get() { touched += 1; return undefined } }
  const cases = [
    undefined,
    {},
    { session_id: '' },
    { session_id: '   ' },
    { session_id: 42 },
    { session_id: 's1' },
    { session_id: 's1', other: 1 },
    { session_id: 's1', title: '' },
    { session_id: 's1', title: '   ' },
    { session_id: 's1', title: null },
    { session_id: 's1', title: 12 },
    { session_id: 's1', provider: 'p1' },
    { session_id: 's1', model: 'm1' },
    { session_id: 's1', provider: 'p1', model: ' ' },
    { session_id: 's1', provider: 1, model: 'm1' },
    { session_id: 's1', provider: 'p1', model: 'm1', reasoning_effort: '' },
    { session_id: 's1', provider: 'p1', model: 'm1', reasoning_effort: '  ' },
    { session_id: 's1', provider: 'p1', model: 'm1', reasoning_effort: 42 },
    { session_id: 's1', provider: 'p1', model: 'm1', reasoning_effort: false },
    { session_id: 's1', context_profile: '' },
    { session_id: 's1', context_profile: '  ' },
    { session_id: 's1', context_profile: 7 },
    { session_id: 's1', context_profile: false },
    { session_id: 's1', provider: 'p'.repeat(201), model: 'm1' },
    { session_id: 's1', provider: 'p1', model: 'm'.repeat(201) },
    { session_id: 's1', provider: 'p1', model: 'm1', reasoning_effort: 'e'.repeat(201) },
    { session_id: 's1', context_profile: 'x'.repeat(201) },
    'root-1',
    [],
  ]
  for (const args of cases) {
    await assert.rejects(
      executeSessionUpdate(host, args, { signal: SIGNAL }),
      error => error.code === 'SESSION_UPDATE_INVALID_ARGS',
      JSON.stringify(args),
    )
  }
  assert.equal(touched, 0, '参数校验失败前不取任何服务')

  // provider/model 空白视为省略；只给 title 合法。
  const { calls, tool } = makeHost()
  const result = await tool.execute({
    session_id: 'root-1', provider: '  ', model: ' ', title: ' 新标题 ',
  }, { signal: SIGNAL })
  assert.equal(result.title, '新标题')
  assert.equal(calls.catalog.length, 0)
})

test('取消信号已中止时抛出；目标服务缺失/列表失败/未知会话错误码', async () => {
  const aborted = new AbortController()
  aborted.abort(new Error('caller-aborted'))
  const { host, calls } = makeHost()
  await assert.rejects(
    executeSessionUpdate(host, { session_id: 'root-1', title: 'x' }, { signal: aborted.signal }),
    /caller-aborted/,
  )
  assert.equal(calls.list, 0)

  await assert.rejects(
    executeSessionUpdate({ get: () => undefined }, { session_id: 'root-1', title: 'x' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_UNAVAILABLE',
  )
  const failing = makeHost({
    services: { sessionQuery: { async listSessions() { throw new Error('list boom') } } },
  })
  await assert.rejects(
    executeSessionUpdate(failing.host, { session_id: 'root-1', title: 'x' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_FAILED' && /list boom/.test(error.message),
  )
  const { host: host2 } = makeHost()
  await assert.rejects(
    executeSessionUpdate(host2, { session_id: 'missing', title: 'x' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_SESSION_NOT_FOUND',
  )
})

test('标题：live 根走 sessionController.rename；冷根同样经 rename；错误与缺服务映射', async () => {
  const { host, calls, state } = makeHost()
  const info = await executeSessionUpdate(host, { session_id: 'root-1', title: '  根新标题  ' }, { signal: SIGNAL })
  assert.deepEqual(calls.renames, [{ sessionId: 'root-1', title: '根新标题' }])
  assert.equal(info.title, '根新标题')
  assert.equal(info.session_id, 'root-1')
  assert.equal('root-cold' in Object.fromEntries(state.titles), true)

  const cold = await executeSessionUpdate(host, { session_id: 'root-cold', title: '冷根新标题' }, { signal: SIGNAL })
  assert.deepEqual(calls.renames[1], { sessionId: 'root-cold', title: '冷根新标题' })
  assert.equal(cold.title, '冷根新标题')

  const failing = makeHost({ renameError: new Error('rename boom') })
  await assert.rejects(
    executeSessionUpdate(failing.host, { session_id: 'root-1', title: 'x' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_TITLE_FAILED' && /rename boom/.test(error.message),
  )
  const missing = makeHost({ services: { sessionController: { resolveAgent: async () => ({ agent: {} }) } } })
  await assert.rejects(
    executeSessionUpdate(missing.host, { session_id: 'root-1', title: 'x' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_UNAVAILABLE',
  )
})

test('标题子代理：live 走 sessionTitle.rename；冷子代理报 TITLE_UNSUPPORTED；缺服务同报', async () => {
  const { host, calls, sessions } = makeHost()
  const info = await executeSessionUpdate(host, { session_id: 'sub-1', title: '子新标题' }, { signal: SIGNAL })
  assert.equal(calls.renames.length, 0, '子代理不调用根 sessionController.rename')
  assert.equal(calls.titleRenames.length, 1)
  assert.equal(calls.titleRenames[0].session, sessions.get('sub-1'))
  assert.equal(calls.titleRenames[0].title, '子新标题')
  assert.equal(info.title, '子新标题')

  const cold = makeHost()
  await assert.rejects(
    executeSessionUpdate(cold.host, { session_id: 'sub-cold', title: 'x' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_TITLE_UNSUPPORTED',
  )

  const missing = makeHost({ services: { sessionTitle: undefined } })
  await assert.rejects(
    executeSessionUpdate(missing.host, { session_id: 'sub-1', title: 'x' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_TITLE_UNSUPPORTED',
  )

  const failing = makeHost({ titleRenameError: new Error('title boom') })
  await assert.rejects(
    executeSessionUpdate(failing.host, { session_id: 'sub-1', title: 'x' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_TITLE_FAILED' && /title boom/.test(error.message),
  )
})

test('模型：根会话 live 走 agent.model.select；预检组合正确；绝不调用 sessionController.selectModel', async () => {
  const { host, calls, state, agents, tool } = makeHost()
  const info = await tool.execute({
    session_id: 'root-1', provider: 'p1', model: 'm1', reasoning_effort: 'high',
  }, { signal: SIGNAL })
  assert.deepEqual(calls.catalog, [{ provider: 'p1', model: 'm1' }])
  assert.deepEqual(calls.resolveConfig.map(call => call.config), [
    { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
  ])
  assert.equal(calls.resolveConfig[0].signal, SIGNAL)
  assert.deepEqual(calls.modelSelects.map(call => call.selection), [
    { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
  ])
  assert.equal(calls.modelSelects[0].receiver, agents.get('root-1').model, '调用保留 model 的 this')
  assert.equal(calls.selects.length, 0, '绝不调用 sessionController.selectModel')
  assert.deepEqual(state.rootModel, { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
  assert.deepEqual(info.model, { provider: 'p1', model: 'm1', reasoning_effort: 'high' })

  // 只给 provider/model（省略 effort 或 null）：完整选择不带 reasoningEffort，清旧显式档。
  for (const extra of [{}, { reasoning_effort: null }]) {
    const fresh = makeHost()
    await executeSessionUpdate(fresh.host, { session_id: 'root-1', provider: 'p2', model: 'm2', ...extra }, { signal: SIGNAL })
    assert.deepEqual(fresh.calls.resolveConfig.map(call => call.config), [{ provider: 'p2', model: 'm2' }])
    assert.deepEqual(fresh.calls.modelSelects.map(call => call.selection), [{ provider: 'p2', model: 'm2' }])
    assert.equal(Object.hasOwn(fresh.calls.modelSelects[0].selection, 'reasoningEffort'), false)
    assert.equal(fresh.calls.selects.length, 0)
  }

  // 只给 reasoning_effort：当前模型取 live agent.model.current()。
  const onlyEffort = makeHost()
  await executeSessionUpdate(onlyEffort.host, { session_id: 'root-1', reasoning_effort: 'high' }, { signal: SIGNAL })
  assert.deepEqual(onlyEffort.calls.catalog, [{ provider: 'p-cur', model: 'm-cur' }])
  assert.deepEqual(onlyEffort.calls.modelSelects.map(call => call.selection), [
    { provider: 'p-cur', model: 'm-cur', reasoningEffort: 'high' },
  ])

  // 只给 reasoning_effort: null：保持当前模型、清显式档。
  const clearEffort = makeHost()
  await executeSessionUpdate(clearEffort.host, { session_id: 'root-1', reasoning_effort: null }, { signal: SIGNAL })
  assert.deepEqual(clearEffort.calls.resolveConfig.map(call => call.config), [{ provider: 'p-cur', model: 'm-cur' }])
  assert.deepEqual(clearEffort.calls.modelSelects.map(call => call.selection), [{ provider: 'p-cur', model: 'm-cur' }])
})

test('只改 reasoning_effort：live current 抛错/缺失时退回投影 next；无模型可读报 INVALID_ARGS', async () => {
  const fallback = makeHost({ currentThrows: true })
  await executeSessionUpdate(fallback.host, { session_id: 'root-1', reasoning_effort: 'high' }, { signal: SIGNAL })
  assert.deepEqual(fallback.calls.modelSelects.map(call => call.selection), [
    { provider: 'p-proj', model: 'm-proj', reasoningEffort: 'high' },
  ])

  const cold = makeHost()
  await executeSessionUpdate(cold.host, { session_id: 'root-cold', reasoning_effort: 'high' }, { signal: SIGNAL })
  assert.deepEqual(cold.calls.catalog, [{ provider: 'p-cold', model: 'm-cold' }])
  assert.deepEqual(cold.calls.resolveAgents, ['root-cold'])
  assert.deepEqual(cold.calls.modelSelects.map(call => call.selection), [
    { provider: 'p-cold', model: 'm-cold', reasoningEffort: 'high' },
  ])

  const noModel = makeHost({
    projectionModels: { 'root-1': null, 'root-cold': null },
  })
  noModel.agents.get('root-1').model.current = () => undefined
  await assert.rejects(
    executeSessionUpdate(noModel.host, { session_id: 'root-1', reasoning_effort: 'high' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_INVALID_ARGS' && /provider/.test(error.message),
  )
  assert.equal(noModel.calls.catalog.length, 0)
})

test('冷根会话改模型：resolveAgent 成功后写入；失败/缺方法/not-found 映射错误码且不写', async () => {
  const cold = makeHost()
  const info = await executeSessionUpdate(cold.host, { session_id: 'root-cold', provider: 'p1', model: 'm1' }, { signal: SIGNAL })
  assert.deepEqual(cold.calls.resolveAgents, ['root-cold'])
  assert.equal(cold.calls.modelSelects.length, 1)
  assert.equal(cold.calls.modelSelects[0].id, 'root-cold')
  assert.equal(info.agent_available, true)
  assert.equal(info.status, 'idle')
  assert.deepEqual(info.model, { provider: 'p1', model: 'm1', reasoning_effort: null })

  const notFound = makeHost({
    resolveResult: { error: Object.assign(new Error('session not found'), { code: 'session/not-found' }) },
  })
  await assert.rejects(
    executeSessionUpdate(notFound.host, { session_id: 'root-cold', provider: 'p1', model: 'm1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_SESSION_NOT_FOUND',
  )

  const failed = makeHost({ resolveResult: { error: new Error('resume blew up') } })
  await assert.rejects(
    executeSessionUpdate(failed.host, { session_id: 'root-cold', provider: 'p1', model: 'm1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_FAILED' && /resume blew up/.test(error.message),
  )

  const thrown = makeHost({ resolveError: new Error('resolve threw') })
  await assert.rejects(
    executeSessionUpdate(thrown.host, { session_id: 'root-cold', provider: 'p1', model: 'm1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_FAILED' && /resolve threw/.test(error.message),
  )

  const emptyResult = makeHost({ resolveResult: {} })
  await assert.rejects(
    executeSessionUpdate(emptyResult.host, { session_id: 'root-cold', provider: 'p1', model: 'm1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_FAILED',
  )

  const noMethod = makeHost()
  delete noMethod.services.sessionController.resolveAgent
  await assert.rejects(
    executeSessionUpdate(noMethod.host, { session_id: 'root-cold', provider: 'p1', model: 'm1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_UNAVAILABLE',
  )
  assert.equal(noMethod.calls.selects.length, 0)
})

test('模型预检失败零写入：llm/agents 缺失、目录拒绝/抛错、resolveCallConfig 拒绝', async () => {
  const baseArgs = { session_id: 'root-1', title: '不该写入', provider: 'p1', model: 'm1' }
  const cases = [
    { services: { llm: undefined } },
    { services: { llm: { isModelInCatalog: async () => true } } },
    { services: { agents: undefined } },
    { listed: false },
    { catalogError: new Error('catalog down') },
    { resolveConfigError: new Error('effort unsupported') },
  ]
  for (const options of cases) {
    const { host, calls } = makeHost(options)
    await assert.rejects(
      executeSessionUpdate(host, baseArgs, { signal: SIGNAL }),
      error => error.code === 'SESSION_UPDATE_MODEL_UNAVAILABLE',
      JSON.stringify(options.listed ?? options.catalogError?.message ?? options.resolveConfigError?.message ?? 'missing'),
    )
    assert.equal(calls.renames.length, 0, '模型预检失败前不得写标题')
    assert.equal(calls.modelSelects.length, 0)
    assert.equal(calls.selects.length, 0)
  }
})

test('根会话 model.select 缺失或抛错：报 MODEL_FAILED，不写后续档位', async () => {
  const missing = makeHost()
  missing.agents.get('root-1').model = {}
  await assert.rejects(
    executeSessionUpdate(missing.host, {
      session_id: 'root-1', provider: 'p1', model: 'm1', context_profile: 'prof-b',
    }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_FAILED',
  )
  assert.equal(missing.calls.setRoot.length, 0)

  const failing = makeHost({ modelSelectError: new Error('select boom') })
  await assert.rejects(
    executeSessionUpdate(failing.host, {
      session_id: 'root-1', provider: 'p1', model: 'm1', context_profile: 'prof-b',
    }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_FAILED' && /select boom/.test(error.message),
  )
  assert.equal(failing.calls.setRoot.length, 0)
  assert.equal(failing.calls.selects.length, 0)
})

test('子代理改模型：subagents.selectModel(id, selection, {kind:"user"}, signal)，含冷子代理', async () => {
  const { host, calls, state } = makeHost()
  const info = await executeSessionUpdate(host, {
    session_id: 'sub-1', provider: 'p1', model: 'm1', reasoning_effort: 'low',
  }, { signal: SIGNAL })
  assert.equal(calls.modelSelects.length, 0, '子代理不走根 agent.model.select')
  assert.deepEqual(calls.resolveAgents, [])
  assert.equal(calls.subagentSelects.length, 1)
  assert.equal(calls.subagentSelects[0].childId, 'sub-1')
  assert.deepEqual(calls.subagentSelects[0].selection, { provider: 'p1', model: 'm1', reasoningEffort: 'low' })
  assert.deepEqual(calls.subagentSelects[0].authority, { kind: 'user' })
  assert.equal(calls.subagentSelects[0].signal, SIGNAL)
  assert.deepEqual(info.model, { provider: 'p1', model: 'm1', reasoning_effort: 'low' })

  // 冷子代理同样走 selectModel，不解析根 Agent。
  const coldHost = makeHost()
  const coldInfo = await executeSessionUpdate(coldHost.host, {
    session_id: 'sub-cold', provider: 'p2', model: 'm2',
  }, { signal: SIGNAL })
  assert.deepEqual(coldHost.calls.resolveAgents, [])
  assert.equal(coldHost.calls.subagentSelects.length, 1)
  assert.equal(coldHost.calls.subagentSelects[0].childId, 'sub-cold')
  assert.deepEqual(coldInfo.model, { provider: 'p2', model: 'm2', reasoning_effort: null })
  assert.equal(coldInfo.agent_available, false)

  const missing = makeHost({ services: { subagents: {} } })
  await assert.rejects(
    executeSessionUpdate(missing.host, { session_id: 'sub-1', provider: 'p1', model: 'm1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_UNAVAILABLE',
  )
  const failing = makeHost({ subagentSelectError: new Error('child model boom') })
  await assert.rejects(
    executeSessionUpdate(failing.host, { session_id: 'sub-1', provider: 'p1', model: 'm1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_FAILED' && /child model boom/.test(error.message),
  )
  assert.ok(state)
})

test('档位：根走 setRootProfile（null → "none"）；子代理走 assign / release', async () => {
  const root = makeHost()
  const setInfo = await executeSessionUpdate(root.host, { session_id: 'root-1', context_profile: 'prof-b' }, { signal: SIGNAL })
  assert.deepEqual(root.calls.setRoot, [{ sessionId: 'root-1', profileId: 'prof-b' }])
  assert.deepEqual(root.calls.assign, [])
  assert.deepEqual(root.calls.release, [])
  assert.deepEqual(setInfo.context_profile, { id: 'prof-b', name: '档位乙' })

  const clearInfo = await executeSessionUpdate(root.host, { session_id: 'root-1', context_profile: null }, { signal: SIGNAL })
  assert.deepEqual(root.calls.setRoot[1], { sessionId: 'root-1', profileId: 'none' })
  assert.equal(clearInfo.context_profile, null)

  const sub = makeHost()
  const assigned = await executeSessionUpdate(sub.host, { session_id: 'sub-1', context_profile: 'prof-b' }, { signal: SIGNAL })
  assert.deepEqual(sub.calls.assign, [{ sessionId: 'sub-1', profileId: 'prof-b' }])
  assert.deepEqual(sub.calls.setRoot, [])
  assert.deepEqual(assigned.context_profile, { id: 'prof-b', name: '档位乙' })

  const released = await executeSessionUpdate(sub.host, { session_id: 'sub-1', context_profile: null }, { signal: SIGNAL })
  assert.deepEqual(sub.calls.release, [{ sessionId: 'sub-1' }])
  assert.equal(released.context_profile, null)
})

test('档位预检：服务缺失/版本不对/缺方法/缺 setRootProfile/listProfiles 抛错/未知档位都零写入', async () => {
  const cases = [
    { services: { sessionContextProfiles: undefined }, code: 'SESSION_UPDATE_PROFILE_UNAVAILABLE' },
    { services: { sessionContextProfiles: { protocolVersion: 2, listProfiles: () => [], assign() {}, release() {}, currentProfileOf: () => null, setRootProfile() {} } }, code: 'SESSION_UPDATE_PROFILE_UNAVAILABLE' },
    { services: { sessionContextProfiles: { protocolVersion: 1, listProfiles: () => [] } }, code: 'SESSION_UPDATE_PROFILE_UNAVAILABLE' },
    { listProfilesError: new Error('list boom'), code: 'SESSION_UPDATE_PROFILE_UNAVAILABLE' },
    { code: 'SESSION_UPDATE_UNKNOWN_PROFILE', profile: 'ghost' },
    { code: 'SESSION_UPDATE_UNKNOWN_PROFILE', profile: 'none' },
  ]
  for (const entry of cases) {
    const { host, calls } = makeHost(entry)
    await assert.rejects(
      executeSessionUpdate(host, {
        session_id: 'root-1', title: '不该写入', context_profile: entry.profile ?? 'prof-b',
      }, { signal: SIGNAL }),
      error => error.code === entry.code,
      JSON.stringify(entry.code),
    )
    assert.equal(calls.renames.length, 0, '档位预检失败前不得写标题')
    assert.equal(calls.setRoot.length, 0)
  }

  // 根会话缺 setRootProfile：即使其它方法齐全也拒绝；子代理不要求该方法。
  const noRootSetter = makeHost()
  delete noRootSetter.services.sessionContextProfiles.setRootProfile
  await assert.rejects(
    executeSessionUpdate(noRootSetter.host, { session_id: 'root-1', context_profile: 'prof-b' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_PROFILE_UNAVAILABLE',
  )
  const sub = await executeSessionUpdate(noRootSetter.host, { session_id: 'sub-1', context_profile: 'prof-b' }, { signal: SIGNAL })
  assert.deepEqual(sub.context_profile, { id: 'prof-b', name: '档位乙' })
})

test('档位写入失败：setRootProfile/assign/release 抛错包装，unknown 错误码映射', async () => {
  for (const [options, expected] of [
    [{ setRootError: new Error('set root boom') }, 'SESSION_UPDATE_PROFILE_FAILED'],
    [{ assignError: new Error('assign boom') }, 'SESSION_UPDATE_PROFILE_FAILED'],
    [{ releaseError: new Error('release boom') }, 'SESSION_UPDATE_PROFILE_FAILED'],
  ]) {
    const { host } = makeHost(options)
    const session_id = options.releaseError ? 'sub-1' : options.assignError ? 'sub-1' : 'root-1'
    const context_profile = options.releaseError ? null : 'prof-b'
    await assert.rejects(
      executeSessionUpdate(host, { session_id, context_profile }, { signal: SIGNAL }),
      error => error.code === expected && /boom/.test(error.message),
    )
  }

  const unknown = makeHost({
    setRootError: Object.assign(new Error('档位不存在：prof-b'), { code: 'SESSION_CONTEXT_UNKNOWN_PROFILE' }),
  })
  await assert.rejects(
    executeSessionUpdate(unknown.host, { session_id: 'root-1', context_profile: 'prof-b' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_UNKNOWN_PROFILE',
  )
})

test('应用顺序固定 title → model → context_profile；部分失败报错写明已应用字段', async () => {
  const all = makeHost()
  await executeSessionUpdate(all.host, {
    session_id: 'root-1',
    context_profile: 'prof-b',
    reasoning_effort: 'high',
    provider: 'p1',
    model: 'm1',
    title: '顺序标题',
  }, { signal: SIGNAL })
  // 写顺序：title → model → profile（前面有预检 catalog/resolveConfig/listProfiles，不计入写）。
  const writes = all.calls.order.filter(step => ['title.rename', 'model.select', 'profile.setRoot'].includes(step))
  assert.deepEqual(writes, ['title.rename', 'model.select', 'profile.setRoot'])
  assert.deepEqual(all.calls.renames, [{ sessionId: 'root-1', title: '顺序标题' }])
  assert.deepEqual(all.calls.setRoot, [{ sessionId: 'root-1', profileId: 'prof-b' }])

  // 标题成功、模型失败：message 列出 title，档位未写。
  const titleOkModelFail = makeHost({ modelSelectError: new Error('model select down') })
  await assert.rejects(
    executeSessionUpdate(titleOkModelFail.host, {
      session_id: 'root-1', title: '已应用标题', provider: 'p1', model: 'm1', context_profile: 'prof-b',
    }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_MODEL_FAILED'
      && /已应用 title/.test(error.message)
      && /model/.test(error.message)
      && /model select down/.test(error.message),
  )
  assert.equal(titleOkModelFail.calls.renames.length, 1)
  assert.equal(titleOkModelFail.calls.setRoot.length, 0)

  // 标题与模型成功、档位失败：message 列出 title、model，档位未生效。
  const profileFail = makeHost({ setRootError: new Error('profile set down') })
  await assert.rejects(
    executeSessionUpdate(profileFail.host, {
      session_id: 'root-1', title: '已应用标题', provider: 'p1', model: 'm1', context_profile: 'prof-b',
    }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_PROFILE_FAILED'
      && /已应用 title、model/.test(error.message)
      && /context_profile/.test(error.message)
      && /profile set down/.test(error.message),
  )
  assert.equal(profileFail.calls.renames.length, 1)
  assert.equal(profileFail.calls.modelSelects.length, 1)

  // 第一项失败（标题）时消息不带「已应用」。
  const titleFail = makeHost({ renameError: new Error('title down') })
  await assert.rejects(
    executeSessionUpdate(titleFail.host, {
      session_id: 'root-1', title: 'x', provider: 'p1', model: 'm1', context_profile: 'prof-b',
    }, { signal: SIGNAL }),
    error => error.code === 'SESSION_UPDATE_TITLE_FAILED'
      && !/已应用/.test(error.message)
      && /title/.test(error.message),
  )
  assert.equal(titleFail.calls.modelSelects.length, 0)
  assert.equal(titleFail.calls.setRoot.length, 0)
})

test('返回对象与 session_status 同形：完整 SessionInfo 字段与刷新后的值', async () => {
  const { host } = makeHost()
  const info = await executeSessionUpdate(host, {
    session_id: 'root-1', title: '新标题', provider: 'p1', model: 'm1', reasoning_effort: 'high', context_profile: 'prof-b',
  }, { signal: SIGNAL })
  assert.equal(info.session_id, 'root-1')
  assert.equal(info.title, '新标题')
  assert.equal(info.status, 'idle')
  assert.equal(info.agent_available, true)
  assert.equal(info.origin, 'main')
  assert.equal(info.created_at, iso(100))
  assert.equal(info.updated_at, iso(100))
  assert.deepEqual(info.model, { provider: 'p1', model: 'm1', reasoning_effort: 'high' })
  assert.deepEqual(info.context_profile, { id: 'prof-b', name: '档位乙' })
  assert.equal(info.archived, false)
  assert.equal(info.parent_session_id, null)
  assert.equal(info.cwd, 'D:/w')
})
