// 子代理配置路由面：快照版本/新字段/选项、action=subagents 的校验与落盘回包。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRoutes } from '../src/host/routes.ts'
import { DEFAULT_SUBAGENTS_CONFIG } from '../src/subagent-config.ts'
import { DEFAULT_MESSAGING } from '../src/messaging.ts'

function ctxWith(services = {}) {
  return { get: (name) => (name in services ? services[name] : undefined) }
}

function post(body) {
  const chunks = [Buffer.from(JSON.stringify(body))]
  return {
    method: 'POST',
    headers: { host: '127.0.0.1:23456', 'content-type': 'application/json' },
    on(event, listener) {
      if (event === 'data') for (const chunk of chunks) listener(chunk)
      if (event === 'end') listener()
      return this
    },
    destroy() {},
  }
}

function get() {
  return {
    method: 'GET',
    headers: { host: '127.0.0.1:23456' },
    on() { return this },
    destroy() {},
  }
}

function fakeResponse() {
  const out = { status: 0, body: '' }
  return {
    out,
    writeHead(status) { out.status = status; return this },
    end(body) { out.body = body ?? ''; return this },
  }
}

const worktreeStub = { info: async () => ({}), create: async () => ({}), restore: async () => ({}) }
const note = () => {}

function makeRuntime(initial = {}) {
  let state = {
    version: 4,
    profiles: [],
    sessions: {},
    worktrees: {},
    display: { visibleLimit: 5, collapseHours: 0 },
    messaging: { windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 },
    worktree: { directory: '.worktrees', depth: 3 },
    subagents: { identityFallback: 'auto', items: [{ name: '审查员', preset: 'standard' }] },
    subagentSessions: {},
    ...initial,
  }
  let lastSaved
  return {
    get lastSaved() { return lastSaved },
    state: () => state,
    resolvedSessions: () => [],
    mainDirsForSnapshot: () => ({}),
    worktreesForSnapshot: () => ({}),
    saveSubagents(input) {
      lastSaved = input
      if (input?.items?.[0]?.name === '') return { ok: false, error: '第 1 项：名称不能为空' }
      state = { ...state, subagents: input }
      return { ok: true, state }
    },
  }
}

test('GET 快照：带版本、子代理配置与选项降级原因', async () => {
  const runtime = makeRuntime()
  const response = fakeResponse()
  await createRoutes(ctxWith(), runtime, note, worktreeStub).handleProfiles(get(), response)
  assert.equal(response.out.status, 200)
  const body = JSON.parse(response.out.body)
  assert.equal(body.ok, true)
  assert.equal(body.version, 4)
  assert.deepEqual(body.subagents, { identityFallback: 'auto', items: [{ name: '审查员', preset: 'standard' }] })
  assert.deepEqual(body.messaging, { windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 })
  assert.equal(body.subagentOptions.presets.available, false)
  assert.equal(body.subagentOptions.models.available, false)
  assert.equal(body.subagentOptions.profiles.available, false)
})

test('GET 快照：三类选项服务可用时随快照返回', async () => {
  const runtime = makeRuntime()
  const services = {
    agentPresets: { list: async () => [{ id: 'standard', name: '标准' }] },
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'chat', name: 'Chat' }],
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'high', name: '高' }] } }),
    },
    sessionContextProfiles: {
      protocolVersion: 1,
      listProfiles: () => [{ id: 'full', name: '完整', workspaceInstructionsOff: false }],
    },
  }
  const response = fakeResponse()
  await createRoutes(ctxWith(services), runtime, note, worktreeStub).handleProfiles(get(), response)
  const body = JSON.parse(response.out.body)
  assert.deepEqual(body.subagentOptions.presets.items, [{ id: 'standard', name: '标准' }])
  assert.equal(body.subagentOptions.models.items[0].models[0].efforts[0].id, 'high')
  assert.equal(body.subagentOptions.profiles.available, true)
  assert.deepEqual(body.subagentOptions.profiles.items, [{ id: 'full', name: '完整' }])
})

test("POST action 'subagents'：交给运行时校验保存并返回快照", async () => {
  const runtime = makeRuntime()
  const payload = { identityFallback: 'none', items: [{ name: '新子代理', identity: { mode: 'auto' } }] }
  const response = fakeResponse()
  await createRoutes(ctxWith(), runtime, note, worktreeStub)
    .handleProfiles(post({ action: 'subagents', subagents: payload }), response)
  assert.equal(response.out.status, 200)
  assert.deepEqual(runtime.lastSaved, payload)
  const body = JSON.parse(response.out.body)
  assert.deepEqual(body.subagents, payload)
})

test("POST action 'subagents'：运行时拒绝时返回 400 与原因，不回成功快照", async () => {
  const runtime = makeRuntime()
  const response = fakeResponse()
  await createRoutes(ctxWith(), runtime, note, worktreeStub)
    .handleProfiles(post({ action: 'subagents', subagents: { identityFallback: 'auto', items: [{ name: '' }] } }), response)
  assert.equal(response.out.status, 400)
  assert.deepEqual(JSON.parse(response.out.body), { ok: false, error: '第 1 项：名称不能为空' })
})

test('缺省运行时快照回落默认子代理配置与选项', async () => {
  const response = fakeResponse()
  const runtime = {
    state: () => ({ version: 4, profiles: [], sessions: {}, worktrees: {}, messaging: DEFAULT_MESSAGING }),
    resolvedSessions: () => [],
    mainDirsForSnapshot: () => ({}),
    worktreesForSnapshot: () => ({}),
  }
  await createRoutes(ctxWith(), runtime, note, worktreeStub).handleProfiles(get(), response)
  const body = JSON.parse(response.out.body)
  assert.deepEqual(body.subagents, DEFAULT_SUBAGENTS_CONFIG)
  assert.equal(body.subagentOptions.profiles.available, false)
})
