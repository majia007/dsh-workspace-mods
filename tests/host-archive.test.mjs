// Host 侧「快速归档」的执行面：逐个归档互不影响、逐条失败带原文带回、注册表缺失时报错，
// 以及路由 action 'archive' 的入参校验与回包形状。
// 判定「哪些会话算 x 天以外」在客户端（tests/client-archive.test.mjs），这里只执行。
import test from 'node:test'
import assert from 'node:assert/strict'
import { archiveSessions } from '../src/host/archive.ts'
import { createRoutes } from '../src/host/routes.ts'

/** 类实例形式的注册表：方法依赖 this，用来钉住「不能抽成裸函数调用」。 */
class Registry {
  constructor(ids) {
    this.ids = new Set(ids)
    this.calls = []
  }

  async archiveSession(sessionId) {
    this.calls.push(sessionId)
    if (!this.ids.has(sessionId)) throw new Error(`cannot archive session '${sessionId}': unknown session`)
    this.ids.delete(sessionId)
  }
}

function ctxWith(registry) {
  return { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
}

const note = () => {}

test('archiveSessions 逐个归档：成功进 archived，失败带原文进 failed，互不影响', async () => {
  const registry = new Registry(['s1', 's2'])
  const notes = []
  const outcome = await archiveSessions(ctxWith(registry), ['s1', 'ghost', 's2'], (...args) => notes.push(args))
  assert.deepEqual(outcome.archived, ['s1', 's2'])
  assert.deepEqual(outcome.failed, [
    { sessionId: 'ghost', error: "cannot archive session 'ghost': unknown session" },
  ])
  assert.deepEqual(registry.calls, ['s1', 'ghost', 's2'])
  assert.equal(notes.length, 1, '每个失败写一条诊断')
})

test('archiveSessions 在注册表缺失时抛错（面板显示原文）', async () => {
  await assert.rejects(() => archiveSessions(ctxWith(undefined), ['s1'], note), /工作区注册表不可用/)
})

test('archiveSessions 读注册表抛错时同样按不可用处理', async () => {
  const ctx = { get: () => { throw new Error('boom') } }
  await assert.rejects(() => archiveSessions(ctx, ['s1'], note), /工作区注册表不可用/)
})

/** 假的 POST 请求：同步回放 body，够 handler 用。 */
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

/** 收集响应的假 response。 */
function fakeResponse() {
  const out = { status: 0, body: '' }
  return {
    out,
    writeHead(status) { out.status = status; return this },
    end(body) { out.body = body ?? ''; return this },
  }
}

/** 路由构造只用到 worktree 面的快照片段；归档/显示动作不会进入 create 分支。 */
const worktreeStub = {
  info: () => { throw new Error('unused') },
  create: async () => { throw new Error('unused') },
  restore: async () => { throw new Error('unused') },
}

function routesWith(registry) {
  const runtime = {
    state: () => ({ version: 3, profiles: [], sessions: {}, worktrees: {} }),
    resolvedSessions: () => [],
    mainDirsForSnapshot: () => ({}),
    worktreesForSnapshot: () => ({}),
  }
  return createRoutes(ctxWith(registry), runtime, note, worktreeStub)
}

test("路由 action 'archive' 回成功/失败清单", async () => {
  const registry = new Registry(['s1'])
  const response = fakeResponse()
  await routesWith(registry).handleProfiles(post({ action: 'archive', sessionIds: ['s1', 'ghost'] }), response)
  assert.equal(response.out.status, 200)
  const body = JSON.parse(response.out.body)
  assert.equal(body.ok, true)
  assert.deepEqual(body.archived, ['s1'])
  assert.deepEqual(body.failed, [{ sessionId: 'ghost', error: "cannot archive session 'ghost': unknown session" }])
})

test("路由 action 'archive' 拒绝空清单", async () => {
  const registry = new Registry(['s1'])
  const empty = fakeResponse()
  await routesWith(registry).handleProfiles(post({ action: 'archive', sessionIds: [] }), empty)
  assert.equal(empty.out.status, 400)
  assert.equal(JSON.parse(empty.out.body).ok, false)
})

test("路由 action 'display' 交给运行时并回最新快照", async () => {
  let received
  const runtime = {
    state: () => ({
      version: 3,
      profiles: [],
      sessions: {},
      display: { visibleLimit: 7, collapseHours: 12 },
    }),
    resolvedSessions: () => [],
    mainDirsForSnapshot: () => ({}),
    worktreesForSnapshot: () => ({}),
    saveDisplay: (input) => {
      received = input
      return { ok: true }
    },
  }
  const response = fakeResponse()
  await createRoutes(ctxWith(new Registry([])), runtime, note, worktreeStub)
    .handleProfiles(post({ action: 'display', visibleLimit: 3, collapseHours: 0 }), response)
  assert.equal(response.out.status, 200)
  assert.deepEqual(received, { action: 'display', visibleLimit: 3, collapseHours: 0 })
  assert.deepEqual(JSON.parse(response.out.body).display, { visibleLimit: 7, collapseHours: 12 })
})

test("路由 action 'messaging' 交给运行时并回最新快照", async () => {
  let received
  const runtime = {
    state: () => ({
      version: 3,
      profiles: [],
      sessions: {},
      messaging: { windowSeconds: 120, maxMessages: 50 },
    }),
    resolvedSessions: () => [],
    mainDirsForSnapshot: () => ({}),
    worktreesForSnapshot: () => ({}),
    saveMessaging: (input) => {
      received = input
      return { ok: true }
    },
  }
  const response = fakeResponse()
  await createRoutes(ctxWith(new Registry([])), runtime, note, worktreeStub)
    .handleProfiles(post({ action: 'messaging', windowSeconds: 10, maxMessages: 2 }), response)
  assert.equal(response.out.status, 200)
  assert.deepEqual(received, { action: 'messaging', windowSeconds: 10, maxMessages: 2 })
  assert.deepEqual(JSON.parse(response.out.body).messaging, { windowSeconds: 120, maxMessages: 50 })
})

test("路由 action 'worktree-config' 交给运行时并回最新快照", async () => {
  let received
  const runtime = {
    state: () => ({
      version: 3,
      profiles: [],
      sessions: {},
      worktree: { directory: '.worktrees', depth: 3 },
    }),
    resolvedSessions: () => [],
    mainDirsForSnapshot: () => ({}),
    worktreesForSnapshot: () => ({}),
    saveWorktree: (input) => {
      received = input
      return { ok: true }
    },
  }
  const response = fakeResponse()
  await createRoutes(ctxWith(new Registry([])), runtime, note, worktreeStub)
    .handleProfiles(post({ action: 'worktree-config', directory: '.wt', depth: 2 }), response)
  assert.equal(response.out.status, 200)
  assert.deepEqual(received, { action: 'worktree-config', directory: '.wt', depth: 2 })
  assert.deepEqual(JSON.parse(response.out.body).worktree, { directory: '.worktrees', depth: 3 })
})

test("路由 action 'archive' 不设条数上限：超 200 条也逐个执行", async () => {
  const ids = Array.from({ length: 201 }, (_, index) => `s${index}`)
  const registry = new Registry(ids)
  const response = fakeResponse()
  await routesWith(registry).handleProfiles(post({ action: 'archive', sessionIds: ids }), response)
  assert.equal(response.out.status, 200)
  assert.equal(JSON.parse(response.out.body).archived.length, 201)
  assert.equal(registry.calls.length, 201)
})
