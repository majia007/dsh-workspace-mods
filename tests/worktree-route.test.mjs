// worktree 路由动作的 HTTP 面：`worktree-info` 读对话框数据、`worktree` 的 create/restore
// 转给装配层注入的动作面、业务失败回 400 带错误码。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRoutes } from '../src/host/routes.ts'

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
    state: () => ({ version: 2, profiles: [], sessions: {}, worktrees, display: { visibleLimit: 5, collapseHours: 0 }, messaging: { windowSeconds: 60, maxMessages: 30 } }),
    resolvedSessions: () => [],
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
