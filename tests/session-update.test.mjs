// session_update 核心不变量：参数校验（null 清除 vs 空串拒绝、至少改动一项）、绝不调用 sessionController.selectModel、
// 根会话与子代理写路径分离、预检零写入、固定应用顺序 title → model → context_profile 与部分失败即停。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionUpdateTool, executeSessionUpdate } from '../src/host/session-update.ts'

const SIGNAL = new AbortController().signal
const PROFILES = [
  { id: 'prof-a', name: '档位甲', description: '', workspaceInstructionsOff: false },
  { id: 'prof-b', name: '档位乙', description: '', workspaceInstructionsOff: true },
]

function makeHost(options = {}) {
  const calls = { order: [], modelSelects: [], selects: [], renames: [], titleRenames: [], resolveAgents: [], subagentSelects: [], assign: [], release: [], setRoot: [] }
  const state = {
    titles: new Map([['root-1', '旧标题'], ['root-cold', '冷标题'], ['sub-1', '子标题'], ['sub-cold', '冷子标题']]),
    currentProfiles: new Map([['root-1', 'prof-a'], ['sub-1', 'prof-a']]),
    rootModel: { provider: 'p-cur', model: 'm-cur', reasoningEffort: 'low' },
    subModel: { provider: 'p-sub', model: 'm-sub' },
    projectionModel: new Map([['root-cold', { provider: 'p-cold', model: 'm-cold' }]]),
  }
  const rootSession = { id: 'root-1', header: { cwd: 'D:/w' } }
  const subSession = { id: 'sub-1', header: { cwd: 'D:/w', origin: 'subagent', parentSession: 'root-1' } }
  const makeRootAgent = (id, session) => ({
    status: 'idle',
    session,
    model: {
      current: () => state.rootModel,
      select(selection) {
        calls.order.push('model.select')
        calls.modelSelects.push({ id, selection })
        if (options.modelSelectError) throw options.modelSelectError
        state.rootModel = selection
        state.projectionModel.set(id, selection)
      },
    },
  })
  const agents = new Map([
    ['root-1', makeRootAgent('root-1', rootSession)],
    ['sub-1', { status: 'idle', session: subSession, model: { current: () => state.subModel, select: () => { throw new Error('不应走根 select') } } }],
  ])
  const sessions = new Map([['root-1', rootSession], ['sub-1', subSession]])
  const records = [
    { header: { id: 'root-1', createdAt: 100, cwd: 'D:/w' } },
    { header: { id: 'root-cold', createdAt: 150, cwd: 'D:/w' } },
    { header: { id: 'sub-1', createdAt: 200, origin: 'subagent', parentSession: 'root-1', cwd: 'D:/w' } },
    { header: { id: 'sub-cold', createdAt: 250, origin: 'subagent', parentSession: 'root-1', cwd: 'D:/w' } },
  ]
  const services = {
    sessionQuery: { listSessions: async () => records, getListMetadata: () => ({ lastPromptAt: null }) },
    agents: { get: id => agents.get(id) },
    sessions: { get: id => sessions.get(id) },
    sessionController: {
      async rename(req) {
        calls.order.push('title.rename')
        calls.renames.push(req)
        if (options.renameError) throw options.renameError
        state.titles.set(req.sessionId, req.title)
        return { title: req.title }
      },
      async resolveAgent(id) {
        calls.order.push('resolveAgent')
        calls.resolveAgents.push(id)
        const s = { id, header: { cwd: 'D:/w' } }
        const a = makeRootAgent(id, s)
        agents.set(id, a)
        sessions.set(id, s)
        return { agent: a }
      },
      async selectModel() { calls.selects.push(arguments); throw new Error('绝不能调用 sessionController.selectModel') },
    },
    sessionTitle: {
      rename(session, title) {
        calls.order.push('subagent.title')
        calls.titleRenames.push({ session, title })
        state.titles.set(session.id, title)
        return { title }
      },
    },
    llm: {
      isModelInCatalog: async () => options.listed ?? true,
      resolveCallConfig: async config => config,
    },
    subagents: {
      async selectModel(childId, selection, authority, signal) {
        calls.order.push('subagent.selectModel')
        calls.subagentSelects.push({ childId, selection, authority, signal })
        state.subModel = selection
        state.projectionModel.set(childId, selection)
        return selection
      },
    },
    sessionContextProfiles: {
      protocolVersion: 1,
      listProfiles: () => PROFILES,
      async assign(sessionId, profileId) { calls.order.push('profile.assign'); calls.assign.push({ sessionId, profileId }); state.currentProfiles.set(sessionId, profileId) },
      release(sessionId) { calls.order.push('profile.release'); calls.release.push({ sessionId }); state.currentProfiles.delete(sessionId) },
      assignmentOf: () => null,
      currentProfileOf: id => PROFILES.find(p => p.id === state.currentProfiles.get(id)) ?? null,
      async setRootProfile(sessionId, profileId) {
        calls.order.push('profile.setRoot')
        calls.setRoot.push({ sessionId, profileId })
        if (options.setRootError) throw options.setRootError
        state.currentProfiles.set(sessionId, profileId)
      },
    },
    sessionProjections: {
      snapshot: s => ({ values: { title: state.titles.get(s.id) ?? null, modelSelection: { lastUsed: null, next: state.projectionModel.get(s.id) ?? null } } }),
      getProjectionsFromCache: h => ({ values: { title: state.titles.get(h.id) ?? null, modelSelection: { lastUsed: null, next: state.projectionModel.get(h.id) ?? null } } }),
    },
    ...(options.services ?? {}),
  }
  const host = { get: name => services[name] }
  return { host, calls, services, tool: createSessionUpdateTool(host) }
}

test('参数校验：至少一项改动、空串拒绝 vs null 清除、不暴露 also_set_default', async () => {
  const { tool } = makeHost()
  assert.equal('also_set_default' in tool.parameters.properties, false)

  let touched = 0
  const spy = { get() { touched += 1; return undefined } }
  for (const args of [
    undefined, {}, { session_id: 's1' }, { session_id: 's1', extra: 1 },
    { session_id: 's1', title: '' }, { session_id: 's1', title: null },
    { session_id: 's1', provider: 'p1' }, { session_id: 's1', model: 'm1' },
    { session_id: 's1', provider: 'p1', model: 'm1', reasoning_effort: '' },
    { session_id: 's1', context_profile: '' }, { session_id: 's1', context_profile: '  ' },
  ]) {
    await assert.rejects(executeSessionUpdate(spy, args, { signal: SIGNAL }), e => e.code === 'SESSION_UPDATE_INVALID_ARGS', JSON.stringify(args))
  }
  assert.equal(touched, 0)
})

test('根会话与子代理写路径分离，且绝不调用 sessionController.selectModel', async () => {
  // live 根：rename + agent.model.select + setRootProfile（null → 'none'）
  const root = makeHost()
  const info = await executeSessionUpdate(root.host, {
    session_id: 'root-1', title: '根标题', provider: 'p1', model: 'm1', reasoning_effort: 'high', context_profile: 'prof-b',
  }, { signal: SIGNAL })
  assert.equal(root.calls.selects.length, 0)
  assert.deepEqual(root.calls.modelSelects, [{ id: 'root-1', selection: { provider: 'p1', model: 'm1', reasoningEffort: 'high' } }])
  assert.deepEqual(root.calls.setRoot, [{ sessionId: 'root-1', profileId: 'prof-b' }])
  assert.equal(info.title, '根标题')
  assert.deepEqual(info.model, { provider: 'p1', model: 'm1', reasoning_effort: 'high' })
  assert.deepEqual(info.context_profile, { id: 'prof-b', name: '档位乙' })

  // null 清除 effort 与档位
  await executeSessionUpdate(root.host, { session_id: 'root-1', reasoning_effort: null, context_profile: null }, { signal: SIGNAL })
  assert.deepEqual(root.calls.modelSelects[1].selection, { provider: 'p1', model: 'm1' })
  assert.deepEqual(root.calls.setRoot[1], { sessionId: 'root-1', profileId: 'none' })
  assert.equal(root.calls.selects.length, 0)

  // 冷根改模型走 resolveAgent + agent.model.select
  const cold = makeHost()
  await executeSessionUpdate(cold.host, { session_id: 'root-cold', reasoning_effort: 'high' }, { signal: SIGNAL })
  assert.deepEqual(cold.calls.resolveAgents, ['root-cold'])
  assert.deepEqual(cold.calls.modelSelects, [{ id: 'root-cold', selection: { provider: 'p-cold', model: 'm-cold', reasoningEffort: 'high' } }])
  assert.equal(cold.calls.selects.length, 0)

  // live 子代理：sessionTitle.rename + subagents.selectModel + assign/release；冷子代理改标题报 TITLE_UNSUPPORTED
  const sub = makeHost()
  await executeSessionUpdate(sub.host, {
    session_id: 'sub-1', title: '子新标题', provider: 'p2', model: 'm2', context_profile: 'prof-b',
  }, { signal: SIGNAL })
  assert.equal(sub.calls.renames.length, 0)
  assert.equal(sub.calls.titleRenames.length, 1)
  assert.equal(sub.calls.subagentSelects.length, 1)
  assert.deepEqual(sub.calls.assign, [{ sessionId: 'sub-1', profileId: 'prof-b' }])
  await executeSessionUpdate(sub.host, { session_id: 'sub-1', context_profile: null }, { signal: SIGNAL })
  assert.deepEqual(sub.calls.release, [{ sessionId: 'sub-1' }])
  await assert.rejects(
    executeSessionUpdate(sub.host, { session_id: 'sub-cold', title: 'x' }, { signal: SIGNAL }),
    e => e.code === 'SESSION_UPDATE_TITLE_UNSUPPORTED',
  )
})

test('预检零写入；应用顺序固定 title → model → context_profile；部分失败即停', async () => {
  // 模型预检失败前不得写标题
  const preFail = makeHost({ listed: false })
  await assert.rejects(
    executeSessionUpdate(preFail.host, { session_id: 'root-1', title: '不该写', provider: 'p1', model: 'm1' }, { signal: SIGNAL }),
    e => e.code === 'SESSION_UPDATE_MODEL_UNAVAILABLE',
  )
  assert.equal(preFail.calls.renames.length, 0)

  // 全量写入顺序
  const ordered = makeHost()
  await executeSessionUpdate(ordered.host, {
    session_id: 'root-1', context_profile: 'prof-b', provider: 'p1', model: 'm1', title: '顺序',
  }, { signal: SIGNAL })
  assert.deepEqual(
    ordered.calls.order.filter(s => ['title.rename', 'model.select', 'profile.setRoot'].includes(s)),
    ['title.rename', 'model.select', 'profile.setRoot'],
  )

  // model 失败时 title 已写、profile 不执行
  const midFail = makeHost({ modelSelectError: new Error('select boom') })
  await assert.rejects(
    executeSessionUpdate(midFail.host, {
      session_id: 'root-1', title: '已写标题', provider: 'p1', model: 'm1', context_profile: 'prof-b',
    }, { signal: SIGNAL }),
    e => e.code === 'SESSION_UPDATE_MODEL_FAILED',
  )
  assert.equal(midFail.calls.renames.length, 1)
  assert.equal(midFail.calls.setRoot.length, 0)
})
