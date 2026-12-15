// worktree 路由动作的 HTTP 面：`worktree-info` 读对话框数据、`worktree` 的 create/restore
// 转给装配层注入的动作面、业务失败回 400 带错误码。
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { createRoutes } from '../src/host/routes.ts'
import { createProfileRuntime } from '../src/host/runtime.ts'

/** 假的 POST 请求：同步回放 body。 */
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

function fakeResponse() {
  const out = { status: 0, body: '' }
  return {
    out,
    writeHead(status) { out.status = status; return this },
    end(body) { out.body = body ?? ''; return this },
  }
}

const ctx = { get: () => undefined }
const note = () => {}

function runtimeStub(worktrees = {}) {
  return {
    state: () => ({ version: 3, profiles: [], sessions: {}, worktrees, display: { visibleLimit: 5, collapseHours: 0 }, messaging: { windowSeconds: 60, maxMessages: 30 } }),
    resolvedSessions: () => [],
    mainDirsForSnapshot: () => ({}),
    worktreesForSnapshot: () => worktrees,
  }
}

/** 动作面的完整桩；每个用例只覆盖自己关心的那几个。 */
function actions(overrides = {}) {
  return {
    info: () => { throw new Error('unused') },
    create: async () => { throw new Error('unused') },
    restore: async () => { throw new Error('unused') },
    ...overrides,
  }
}

test('绑定快照：同一份工作区成员表过滤失效绑定，旧绑定回落默认主目录且不改盘', async () => {
  const app = resolve('app')
  const api = resolve('api')
  let reads = 0
  const workspaceRegistry = {
    list() {
      reads += 1
      return [{ path: api, sessionIds: ['s1', 'old'] }, { path: resolve('outside'), sessionIds: ['stale'] }]
    },
  }
  const agents = { list: () => ['s1', 'stale'].map(id => ({ session: { id } })) }
  const host = { get: name => ({ workspaceRegistry, agents })[name] }
  const state = {
    version: 3, profiles: [{ id: 'p1', name: '组一', root: app, rootAlias: 'app', extras: [{ alias: 'api', path: api }] }],
    sessions: { s1: { profileId: 'p1', mainDir: api }, old: { profileId: 'p1' }, stale: { profileId: 'p1' }, detached: { profileId: 'p1' } },
  }
  const runtime = createProfileRuntime(host, { state }, note)
  const response = fakeResponse()
  await createRoutes(host, runtime, note, actions()).handleProfiles({ ...post({}), method: 'GET' }, response)
  assert.equal(response.out.status, 200)
  const body = JSON.parse(response.out.body)
  assert.deepEqual(body.sessions, { s1: 'p1', old: 'p1', detached: 'p1' })
  assert.deepEqual(body.mainDirs, { s1: api, old: app, detached: app })
  assert.deepEqual(body.resolved, [{ sessionId: 's1', profileId: 'p1', name: '组一' }, { sessionId: 'stale' }])
  assert.equal(reads, 1, '不得按每条绑定或每个活跃会话重新扫描工作区注册表')
  assert.deepEqual(state.sessions.old, { profileId: 'p1' })
  assert.deepEqual(state.sessions.stale, { profileId: 'p1' })
})

test('bind 路由不信任 mainDir 参数：拒绝非文本，越界回退工作区，解绑同步移除两张表', async () => {
  const root = resolve('app')
  const api = resolve('api')
  const host = { get: name => name === 'workspaceRegistry' ? { list: () => [{ path: api, sessionIds: ['s1'] }] } : undefined }
  const profile = { id: 'p1', name: '组一', root, rootAlias: 'app', extras: [{ alias: 'api', path: api }] }
  const store = { state: { version: 3, profiles: [profile], sessions: {} }, syncFromDisk() {}, persistNow() {} }
  const routes = createRoutes(host, createProfileRuntime(host, store, note), note, actions())
  const bind = async (profileId, mainDir, status) => {
    const response = fakeResponse()
    await routes.handleProfiles(post({ action: 'bind', sessionId: 's1', profileId, mainDir }), response)
    assert.equal(response.out.status, status)
    return JSON.parse(response.out.body)
  }
  await bind('p1', { path: root }, 400)
  assert.deepEqual(store.state.sessions, {})
  const fallback = await bind('p1', resolve('outside'), 200)
  assert.deepEqual(fallback.sessions, { s1: 'p1' })
  assert.deepEqual(fallback.mainDirs, { s1: api })
  const unbound = await bind(null, undefined, 200)
  assert.deepEqual(unbound.sessions, {})
  assert.deepEqual(unbound.mainDirs, {})
})

test("worktree-info 返回装配层给的对话框数据", async () => {
  const info = { sessionId: 's1', profileName: '组一', worktree: null, dirs: [{ alias: 'a', path: 'D:/a', repo: true, current: true }] }
  let asked = null
  const routes = createRoutes(ctx, runtimeStub(), note, actions({
    info: (sessionId) => { asked = sessionId; return info },
  }))
  const response = fakeResponse()
  await routes.handleProfiles(post({ action: 'worktree-info', sessionId: 's1' }), response)
  assert.equal(response.out.status, 200)
  assert.equal(asked, 's1')
  assert.deepEqual(JSON.parse(response.out.body), { ok: true, info })
})

test("worktree-info 等装配层的异步探测（要跑 git，不能把 Promise 发出去）", async () => {
  const routes = createRoutes(ctx, runtimeStub(), note, actions({
    info: async () => ({ sessionId: 's1', dirs: [] }),
  }))
  const response = fakeResponse()
  await routes.handleProfiles(post({ action: 'worktree-info', sessionId: 's1' }), response)
  assert.deepEqual(JSON.parse(response.out.body), { ok: true, info: { sessionId: 's1', dirs: [] } })
})

test("worktree create 转给装配层并回最新快照（带部分失败明细）", async () => {
  const calls = []
  const created = {
    primary: { path: 'D:/repo/.worktrees/wt-1', branch: 'wt-1', baseCommit: 'abc', repositoryRoot: 'D:/repo', source: 'D:/repo' },
    extras: [],
    failures: [{ source: 'D:/api', message: 'branch exists' }],
  }
  const routes = createRoutes(ctx, runtimeStub(), note, actions({
    create: async (sessionId, request) => { calls.push({ sessionId, request }); return created },
  }))
  const response = fakeResponse()
  await routes.handleProfiles(post({ action: 'worktree', op: 'create', sessionId: 's1', sources: ['D:/repo'], name: 'wt-1' }), response)
  assert.equal(response.out.status, 200)
  assert.deepEqual(calls, [{ sessionId: 's1', request: { sources: ['D:/repo'], name: 'wt-1' } }])
  const body = JSON.parse(response.out.body)
  assert.deepEqual(body.worktrees, {})
  assert.deepEqual(body.worktreeResult.failures, [{ source: 'D:/api', message: 'branch exists' }])
})

test("worktree restore 转给装配层；业务失败回 400 + 错误码", async () => {
  const restored = []
  const routes = createRoutes(ctx, runtimeStub(), note, actions({
    restore: async (sessionId) => { restored.push(sessionId); return { path: 'D:/repo' } },
  }))
  const ok = fakeResponse()
  await routes.handleProfiles(post({ action: 'worktree', op: 'restore', sessionId: 's1' }), ok)
  assert.equal(ok.out.status, 200)
  assert.deepEqual(restored, ['s1'])

  const failing = createRoutes(ctx, runtimeStub(), note, actions({
    create: async () => {
      const error = new Error('目标会话正在运行')
      error.code = 'WORKTREE_TARGET_BUSY'
      throw error
    },
  }))
  const failed = fakeResponse()
  await failing.handleProfiles(post({ action: 'worktree', op: 'create', sessionId: 's1', source: 'D:/repo', name: 'wt-1' }), failed)
  assert.equal(failed.out.status, 400)
  assert.deepEqual(JSON.parse(failed.out.body), { ok: false, error: '目标会话正在运行', code: 'WORKTREE_TARGET_BUSY' })
})
