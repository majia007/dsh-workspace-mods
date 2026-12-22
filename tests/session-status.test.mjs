// session_status：参数校验、未知会话、服务降级、完整 SessionInfo 返回与 output schema 门禁。
// 假宿主只证明读取口径；真实宿主服务形状以安装版真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionStatusTool, executeSessionStatus } from '../src/host/session-status.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const SIGNAL = new AbortController().signal
const iso = value => new Date(value).toISOString()

const liveS1 = { id: 's1', header: { cwd: 'D:/w' } }
const liveSub1 = { id: 'sub1', header: { origin: 'subagent', parentSession: 's1' } }
const liveSub2 = { id: 'sub2', header: { origin: 'subagent', parentSession: 's1' } }

function makeHost(overrides = {}) {
  const calls = { list: 0, gets: [] }
  const records = [
    { header: { id: 's1', createdAt: 100, cwd: 'D:/w' } },
    { header: { id: 'sub1', createdAt: 200, origin: 'subagent', parentSession: 's1', cwd: 'D:/w' } },
    { header: { id: 'sub2', createdAt: 250, origin: 'subagent', parentSession: 's1', cwd: 'D:/w' } },
    { header: { id: 'cold1', createdAt: 300, cwd: 'D:/cold' } },
    { header: { id: 'arch1', createdAt: 350, cwd: 'D:/arch' } },
  ]
  const agents = new Map([
    ['s1', {
      status: 'running',
      session: liveS1,
      model: { current: () => ({ provider: 'p1', model: 'm1', reasoningEffort: 'high' }) },
      inbox: { nextTurn: [{ id: 1 }], nextStep: [] },
    }],
    ['sub1', { status: 'idle', session: liveSub1 }],
    ['sub2', { status: 'running', session: liveSub2 }],
  ])
  const sessions = new Map([['s1', liveS1], ['sub1', liveSub1], ['sub2', liveSub2]])
  const liveValues = new Map([
    [liveS1, {
      title: '主会话',
      workspaceSidebarActivity: {
        lastEventAt: 900,
        failure: { turn: 2, kind: 'aborted', cause: 'hook' },
        openTurn: 3,
        runningJobs: [],
      },
      modelSelection: { lastUsed: null, next: { provider: 'proj', model: 'model' } },
    }],
    [liveSub1, { title: '子一号' }],
    [liveSub2, { title: '子二号' }],
  ])
  const coldValues = {
    cold1: {
      title: '冷标题',
      workspaceSidebarActivity: { lastEventAt: 400, failure: null, openTurn: null, runningJobs: [] },
      sessionListMetadata: { blank: false, lastPromptAt: 500 },
      modelSelection: { lastUsed: null, next: { provider: 'pc', model: 'mc' } },
    },
    arch1: { title: '归档标题' },
  }
  const services = {
    sessionQuery: {
      async listSessions() {
        calls.list += 1
        return records
      },
      getListMetadata: session => session === liveS1 ? { lastPromptAt: 1000 } : { lastPromptAt: null },
    },
    agents: { get: id => agents.get(id) },
    sessions: { get: id => sessions.get(id) },
    sessionProjections: {
      snapshot: session => ({ values: liveValues.get(session) ?? {} }),
      getProjectionsFromCache: header => ({ values: coldValues[header.id] ?? {} }),
    },
    workspaceRegistry: { archivedSessionIds: ['arch1'] },
    typertGateway: { getPendingRemoteEvents: () => [{ event: 'approval/request', agentId: 's1' }] },
    jobs: { list: caller => caller === 's1' ? [{ owner: 's1', status: 'running' }] : [] },
    sessionContextProfiles: { currentProfileOf: id => id === 's1' ? { id: 'p1', name: '档位一' } : null },
    ...overrides,
  }
  return { host: { get: name => services[name] }, calls }
}

test('工具定义：只读并行、output schema 门禁与 render', async () => {
  const { host } = makeHost()
  const tool = createSessionStatusTool(host)
  assert.equal(tool.name, 'session_status')
  assert.equal(tool.isConcurrencySafe(), true)
  assertHostOutputSchema(tool.output.schema, 'session_status')

  const value = await tool.execute({ session_id: 'sub1' }, { signal: SIGNAL })
  const rendered = tool.output.render({}, value)
  assert.equal(rendered.length, 1)
  assert.equal(rendered[0].type, 'text')
  assert.deepEqual(JSON.parse(rendered[0].text), value)
})

test('参数校验：未知字段、非对象、空白/非字符串 session_id 都报 INVALID_ARGS 且不触达服务', async () => {
  let touched = 0
  const host = { get() { touched += 1; return undefined } }
  const cases = [
    undefined,
    {},
    { session_id: '' },
    { session_id: '   ' },
    { session_id: 42 },
    { session_id: null },
    { session_id: 's1', extra: true },
    { session_id: 's1', detail: true },
    's1',
    [],
  ]
  for (const args of cases) {
    await assert.rejects(
      executeSessionStatus(host, args, { signal: SIGNAL }),
      error => error.code === 'SESSION_STATUS_INVALID_ARGS',
      JSON.stringify(args),
    )
  }
  assert.equal(touched, 0, '参数校验失败前不取任何服务')
})

test('取消信号已中止时抛出，不触达服务', async () => {
  const controller = new AbortController()
  controller.abort(new Error('caller-abort'))
  let touched = 0
  const host = { get() { touched += 1; return undefined } }
  await assert.rejects(
    executeSessionStatus(host, { session_id: 's1' }, { signal: controller.signal }),
    /caller-abort/,
  )
  assert.equal(touched, 0)
})

test('服务不可用 / 列表失败 / 未知会话错误码', async () => {
  await assert.rejects(
    executeSessionStatus({ get: () => undefined }, { session_id: 's1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STATUS_UNAVAILABLE',
  )
  const { host: failing } = makeHost({
    sessionQuery: { async listSessions() { throw new Error('disk down') } },
  })
  await assert.rejects(
    executeSessionStatus(failing, { session_id: 's1' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STATUS_FAILED' && /disk down/.test(error.message),
  )
  const { host } = makeHost()
  await assert.rejects(
    executeSessionStatus(host, { session_id: 'missing-id' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STATUS_SESSION_NOT_FOUND',
  )
})

test('列表期间信号中止：按中止原因抛出，不包装成 FAILED', async () => {
  const controller = new AbortController()
  const host = {
    get: name => name === 'sessionQuery'
      ? {
          async listSessions() {
            controller.abort(new Error('list-aborted'))
            throw new Error('aborted')
          },
        }
      : undefined,
  }
  await assert.rejects(
    executeSessionStatus(host, { session_id: 's1' }, { signal: controller.signal }),
    /list-aborted/,
  )
})

test('完整状态：主会话 waiting 与各项计数、子代理、冷会话、归档会话', async () => {
  const { host, calls } = makeHost()
  const main = await executeSessionStatus(host, { session_id: '  s1  ' }, { signal: SIGNAL })
  assert.deepEqual(main, {
    session_id: 's1',
    title: '主会话',
    status: 'waiting',
    pending_input: ['approval'],
    agent_available: true,
    archived: false,
    origin: 'main',
    parent_session_id: null,
    cwd: 'D:/w',
    created_at: iso(100),
    updated_at: iso(1000),
    last_prompt_at: iso(1000),
    last_activity_at: iso(900),
    open_turn: 3,
    last_error: { turn: 2, kind: 'aborted', code: null, cause: 'hook' },
    running_jobs: 1,
    running_subagents: 1,
    queue: { next_turn: 1, next_step: 0 },
    model: { provider: 'p1', model: 'm1', reasoning_effort: 'high' },
    context_profile: { id: 'p1', name: '档位一' },
  })

  const sub = await executeSessionStatus(host, { session_id: 'sub1' }, { signal: SIGNAL })
  assert.equal(sub.origin, 'subagent')
  assert.equal(sub.parent_session_id, 's1')
  assert.equal(sub.status, 'idle')
  assert.equal(sub.agent_available, true)
  assert.equal(sub.title, '子一号')
  assert.equal(sub.running_subagents, 0)

  const cold = await executeSessionStatus(host, { session_id: 'cold1' }, { signal: SIGNAL })
  assert.equal(cold.status, 'cold')
  assert.equal(cold.agent_available, false)
  assert.equal(cold.title, '冷标题')
  assert.equal(cold.last_activity_at, iso(400))
  assert.equal(cold.last_prompt_at, iso(500))
  assert.equal(cold.updated_at, iso(500))
  assert.deepEqual(cold.model, { provider: 'pc', model: 'mc', reasoning_effort: null })
  assert.equal(cold.running_jobs, 0)

  const archived = await executeSessionStatus(host, { session_id: 'arch1' }, { signal: SIGNAL })
  assert.equal(archived.archived, true)
  assert.equal(archived.status, 'cold')
  assert.equal(archived.title, '归档标题')
  assert.equal(calls.list, 4)
})
