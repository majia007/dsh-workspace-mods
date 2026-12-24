// session-info 纯逻辑与 session_status 参数门禁：四态优先级、pending_input/last_error/toIsoOrNull 归一化、
// running_subagents 直接子代理计数、7 字段摘要形状，以及 session_status 的 session_id 参数校验。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSessionInfo, buildSessionSummary, createSessionInfoContext, deriveSessionStatus,
  normalizeLastError, normalizePendingInput, toIsoOrNull,
} from '../src/host/session-info.ts'
import { executeSessionStatus } from '../src/host/session-status.ts'

const iso = value => new Date(value).toISOString()
const headerOf = (id, extra = {}) => ({ id, createdAt: 100, ...extra })
const recordOf = (id, extra = {}) => ({ header: headerOf(id, extra) })
const hostOf = (services = {}) => ({ get: name => services[name] })

test('四态优先级：waiting > running > idle（Agent 或 live Session） > cold', () => {
  assert.equal(deriveSessionStatus(['approval'], 'running', true, true), 'waiting')
  assert.equal(deriveSessionStatus(['question'], 'idle', true, false), 'waiting')
  assert.equal(deriveSessionStatus([], 'running', true, true), 'running')
  assert.equal(deriveSessionStatus([], 'idle', true, false), 'idle')
  assert.equal(deriveSessionStatus([], 'running', false, true), 'idle')
  assert.equal(deriveSessionStatus([], undefined, true, false), 'idle')
  assert.equal(deriveSessionStatus([], 'running', false, false), 'cold')
  assert.equal(deriveSessionStatus([], undefined, false, false), 'cold')
})

test('归一化：pending_input 过滤映射去重、last_error 与 toIsoOrNull 边界', () => {
  const events = [
    { event: 'approval/request', agentId: 's1' },
    { event: 'user-questions/request', agentId: 's1' },
    { event: 'something/else', agentId: 's1' },
    { event: 'approval/request', agentId: 's1' },
    { event: 'user-questions/request', agentId: 's2' },
    { event: 'approval/request', agentId: 42 },
    null,
  ]
  assert.deepEqual(normalizePendingInput(events, 's1'), ['approval', 'question', 'other'])
  assert.deepEqual(normalizePendingInput(events, '42'), ['approval'])
  assert.deepEqual(normalizePendingInput(events, ''), [])
  assert.deepEqual(normalizePendingInput(undefined, 's1'), [])

  assert.deepEqual(normalizeLastError({ turn: 2, kind: 'error', code: 'RATE_LIMIT' }), {
    turn: 2, kind: 'error', code: 'RATE_LIMIT', cause: null,
  })
  assert.deepEqual(normalizeLastError({ turn: 3, kind: 'aborted', cause: 'hook' }), {
    turn: 3, kind: 'aborted', code: null, cause: 'hook',
  })
  assert.equal(normalizeLastError({ turn: 0, kind: 'error' }), null)
  assert.equal(normalizeLastError({ turn: 1, kind: 'completed' }), null)
  assert.equal(normalizeLastError(null), null)

  assert.equal(toIsoOrNull(0), iso(0))
  assert.equal(toIsoOrNull(Number.NaN), null)
  assert.equal(toIsoOrNull(1e20), null)
})

test('running_subagents 只计直接子代理（origin=subagent 且 parentSession 匹配）的 running', () => {
  const records = [
    recordOf('root'),
    recordOf('sub-run', { origin: 'subagent', parentSession: 'root' }),
    recordOf('sub-idle', { origin: 'subagent', parentSession: 'root' }),
    recordOf('side-run', { origin: 'side', parentSession: 'root' }),
    recordOf('nested', { origin: 'subagent', parentSession: 'sub-run' }),
  ]
  const agents = new Map([
    ['sub-run', { status: 'running' }],
    ['sub-idle', { status: 'idle' }],
    ['side-run', { status: 'running' }],
    ['nested', { status: 'running' }],
  ])
  const host = hostOf({ agents: { get: id => agents.get(id) } })
  const context = createSessionInfoContext(host, records)
  assert.equal(buildSessionInfo(host, headerOf('root'), context).running_subagents, 1)
  assert.equal(buildSessionInfo(host, headerOf('sub-run'), context).running_subagents, 1)
})

test('buildSessionSummary 固定 7 字段；冷读优先 getProjectionsFromCache；未知 origin 归 main', () => {
  const live = { id: 's1' }
  const host = hostOf({
    agents: { get: () => ({ status: 'idle', session: live }) },
    sessions: { get: () => live },
    sessionQuery: { getListMetadata: () => ({ lastPromptAt: 1000 }) },
    sessionProjections: {
      snapshot: () => ({ values: { title: '标题', workspaceSidebarActivity: { lastEventAt: 1234, failure: null, openTurn: null, runningJobs: [] } } }),
      getProjectionsFromCache: () => ({ values: { title: '冷标题', sessionListMetadata: { blank: false, lastPromptAt: 888 } } }),
    },
  })
  const summary = buildSessionSummary(host, headerOf('s1'), createSessionInfoContext(host, [recordOf('s1')]))
  assert.deepEqual(Object.keys(summary).sort(), [
    'agent_available', 'last_activity_at', 'pending_input', 'session_id', 'status', 'title', 'updated_at',
  ])
  assert.equal(summary.updated_at, iso(1000))
  assert.equal(summary.last_activity_at, iso(1234))

  const coldHost = hostOf({
    sessionProjections: {
      getProjectionsFromCache: () => ({ values: { title: '冷标题', sessionListMetadata: { blank: false, lastPromptAt: 888 } } }),
    },
  })
  const cold = buildSessionInfo(coldHost, { id: 'c1', createdAt: 1, origin: 'weird', parentSession: 7, cwd: 9 }, createSessionInfoContext(coldHost, []))
  assert.equal(cold.title, '冷标题')
  assert.equal(cold.origin, 'main')
  assert.equal(cold.parent_session_id, null)
  assert.equal(cold.cwd, null)
  assert.equal(cold.updated_at, iso(888))
})

test('session_status 参数校验：非法或缺失 session_id / 未知字段在触达服务前报错', async () => {
  let touched = 0
  const host = { get() { touched += 1; return undefined } }
  const signal = new AbortController().signal
  for (const args of [undefined, {}, { session_id: '' }, { session_id: '   ' }, { session_id: 42 }, { session_id: 's1', extra: true }]) {
    await assert.rejects(
      executeSessionStatus(host, args, { signal }),
      error => error.code === 'SESSION_STATUS_INVALID_ARGS',
      JSON.stringify(args),
    )
  }
  assert.equal(touched, 0)
})
