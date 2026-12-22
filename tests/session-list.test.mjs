// session_list：过滤（子代理/归档）、四态状态、待处理输入、瘦身 7 字段摘要、冷/热投影读取、
// 排序分页、参数校验与 output schema 门禁。
// 假 ctx 只证明「在期望时机读了期望服务」，宿主真实服务形状以安装版真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionListTool, executeSessionList } from '../src/host/session-list.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const SIGNAL = new AbortController().signal
const iso = value => new Date(value).toISOString()

function record(id, createdAt, origin = undefined, extra = {}) {
  return {
    header: {
      id,
      createdAt,
      ...(origin === undefined ? {} : { origin }),
      ...extra,
    },
  }
}

const liveS1 = { id: 's1' }
const liveS4 = { id: 's4' }
const liveS6 = { id: 's6' }

/**
 * 假宿主：
 * - s1：live Agent running、标题「一号任务」、lastPromptAt 1000、lastActivity 1100；
 * - s2：冷主会话，冷缓存标题「冷二」、lastPromptAt 800、lastActivity 900；
 * - s3：冷子代理会话（默认不列）；
 * - s4：live Agent idle、lastPromptAt null（updated_at 回退 createdAt 400）；
 * - s5：已归档主会话（恒不列）；
 * - s6：只有 live Session、无 Agent（idle、agent_available:false）。
 */
function makeHost(overrides = {}) {
  const calls = { cachedSnapshot: 0, list: 0 }
  const liveValues = new Map([
    [liveS1, {
      title: '一号任务',
      workspaceSidebarActivity: { lastEventAt: 1100, failure: null, openTurn: null, runningJobs: [] },
    }],
    [liveS4, {
      title: '四号',
      workspaceSidebarActivity: { lastEventAt: null, failure: null, openTurn: null, runningJobs: [] },
    }],
    [liveS6, {
      title: '六号',
      workspaceSidebarActivity: { lastEventAt: 650, failure: null, openTurn: null, runningJobs: [] },
    }],
  ])
  const coldValues = {
    s2: {
      title: '冷二',
      workspaceSidebarActivity: { lastEventAt: 900, failure: null, openTurn: null, runningJobs: [] },
      sessionListMetadata: { blank: false, lastPromptAt: 800 },
    },
    s3: {
      title: '子代理三',
      workspaceSidebarActivity: { lastEventAt: 350, failure: null, openTurn: null, runningJobs: [] },
      sessionListMetadata: { blank: false, lastPromptAt: 320 },
    },
  }
  const records = [
    record('s1', 100),
    record('s2', 200),
    record('s3', 300, 'subagent', { parentSession: 's1' }),
    record('s4', 400),
    record('s5', 500),
    record('s6', 600),
  ]
  let gatewayEvents = []
  const services = {
    sessionQuery: {
      async listSessions() {
        calls.list += 1
        return records
      },
      getListMetadata: session => ({ lastPromptAt: session === liveS1 ? 1000 : null }),
    },
    agents: {
      get: id => id === 's1' ? { status: 'running' } : id === 's4' ? { status: 'idle' } : undefined,
    },
    sessions: {
      get: id => id === 's1' ? liveS1 : id === 's4' ? liveS4 : id === 's6' ? liveS6 : undefined,
    },
    sessionProjections: {
      snapshot: session => ({ values: liveValues.get(session) ?? {} }),
      getProjectionsFromCache: (header, keys) => {
        assert.deepEqual([...keys], ['title', 'workspaceSidebarActivity', 'modelSelection', 'sessionListMetadata'])
        return { values: coldValues[header.id] ?? {} }
      },
    },
    workspaceRegistry: { archivedSessionIds: ['s5'] },
    typertGateway: { getPendingRemoteEvents: () => gatewayEvents },
    ...overrides.services,
  }
  return {
    host: { get: name => services[name] },
    calls,
    records,
    setGatewayEvents: events => { gatewayEvents = events },
    services,
  }
}

test('工具定义：无 detail、只读并行、output schema 门禁与 render', async () => {
  const { host } = makeHost()
  const tool = createSessionListTool(host)
  assert.equal(tool.name, 'session_list')
  assert.equal(tool.isConcurrencySafe(), true)
  assert.equal('detail' in tool.parameters.properties, false)
  assertHostOutputSchema(tool.output.schema, 'session_list')

  const value = await tool.execute({}, { signal: SIGNAL })
  const rendered = tool.output.render({}, value)
  assert.deepEqual(JSON.parse(rendered[0].text), value)
})

test('默认：排除子代理与归档，按最近人类提示词时间倒序，摘要固定 7 字段', async () => {
  const { host, calls } = makeHost()
  const rows = await executeSessionList(host, {}, { signal: SIGNAL })
  assert.deepEqual(rows.map(row => row.session_id), ['s1', 's2', 's6', 's4'])
  assert.equal(calls.list, 1)

  assert.deepEqual(rows[0], {
    session_id: 's1',
    title: '一号任务',
    updated_at: iso(1000),
    last_activity_at: iso(1100),
    status: 'running',
    pending_input: [],
    agent_available: true,
  })
  // 冷会话走 getProjectionsFromCache：标题、lastPromptAt、活动时间都读得到。
  assert.deepEqual(rows[1], {
    session_id: 's2',
    title: '冷二',
    updated_at: iso(800),
    last_activity_at: iso(900),
    status: 'cold',
    pending_input: [],
    agent_available: false,
  })
  // 只有 live Session 无 Agent：idle + agent_available:false（与 session_read 口径统一）。
  assert.deepEqual(rows[2], {
    session_id: 's6',
    title: '六号',
    updated_at: iso(600),
    last_activity_at: iso(650),
    status: 'idle',
    pending_input: [],
    agent_available: false,
  })
  // 冷/空活动时间回退创建时间。
  assert.deepEqual(rows[3], {
    session_id: 's4',
    title: '四号',
    updated_at: iso(400),
    last_activity_at: null,
    status: 'idle',
    pending_input: [],
    agent_available: true,
  })
})

test('include_subagents:true 列出子代理会话（仍排除归档）；归档即使指定也不列', async () => {
  const { host } = makeHost()
  const rows = await executeSessionList(host, { include_subagents: true }, { signal: SIGNAL })
  assert.deepEqual(rows.map(row => row.session_id), ['s1', 's2', 's6', 's4', 's3'])
  assert.equal(rows.find(row => row.session_id === 's3').title, '子代理三')
  assert.equal(rows.find(row => row.session_id === 's3').status, 'cold')
  assert.equal(rows.some(row => row.session_id === 's5'), false, '归档会话恒排除')
})

test('归档注册表缺失时不过滤', async () => {
  const { host } = makeHost({ services: { workspaceRegistry: undefined } })
  const rows = await executeSessionList(host, {}, { signal: SIGNAL })
  assert.equal(rows.some(row => row.session_id === 's5'), true)
})

test('live_only 排除 cold（包含只有 live Session 的 idle），且不排除 waiting', async () => {
  const fixture = makeHost()
  fixture.setGatewayEvents([{ event: 'approval/request', agentId: 's4' }])
  const rows = await executeSessionList(fixture.host, { live_only: true }, { signal: SIGNAL })
  assert.deepEqual(rows.map(row => row.session_id), ['s1', 's6', 's4'])
  const s4 = rows.find(row => row.session_id === 's4')
  assert.equal(s4.status, 'waiting')
  assert.deepEqual(s4.pending_input, ['approval'])
})

test('waiting：pending_input 非空压过 running；问题与其它类型映射去重', async () => {
  const fixture = makeHost()
  fixture.setGatewayEvents([
    { event: 'approval/request', agentId: 's1' },
    { event: 'user-questions/request', agentId: 's1' },
    { event: 'other/request', agentId: 's1' },
    { event: 'user-questions/request', agentId: 's1' },
    { event: 'approval/request', agentId: 's2' },
  ])
  const rows = await executeSessionList(fixture.host, {}, { signal: SIGNAL })
  const s1 = rows.find(row => row.session_id === 's1')
  assert.equal(s1.status, 'waiting')
  assert.deepEqual(s1.pending_input, ['approval', 'question', 'other'])
  const s2 = rows.find(row => row.session_id === 's2')
  assert.equal(s2.status, 'waiting', '冷会话有 pending 也进入 waiting')
  assert.deepEqual(s2.pending_input, ['approval'])
})

test('分页：先过滤排序再切片；offset 越界返回空', async () => {
  const { host } = makeHost()
  const first = await executeSessionList(host, { limit: 2, offset: 0 }, { signal: SIGNAL })
  const second = await executeSessionList(host, { limit: 2, offset: 2 }, { signal: SIGNAL })
  assert.deepEqual(first.map(row => row.session_id), ['s1', 's2'])
  assert.deepEqual(second.map(row => row.session_id), ['s6', 's4'])
  const empty = await executeSessionList(host, { offset: 10 }, { signal: SIGNAL })
  assert.deepEqual(empty, [])
})

test('没有 detail 行为：传 detail 不改变输出字段（不读 detail）', async () => {
  const { host } = makeHost()
  const plain = await executeSessionList(host, {}, { signal: SIGNAL })
  const withDetail = await executeSessionList(host, { detail: true }, { signal: SIGNAL })
  assert.deepEqual(withDetail, plain)
})

test('冷投影：优先 getProjectionsFromCache；方法缺失时才回退旧 cachedSnapshot', async () => {
  const fixture = makeHost()
  await executeSessionList(fixture.host, {}, { signal: SIGNAL })
  assert.equal(fixture.calls.cachedSnapshot, 0)

  const fallback = makeHost({
    services: {
      sessionProjections: undefined,
      sessionProjectionCache: {
        cachedSnapshot: () => {
          fallback.calls.cachedSnapshot += 1
          return {
            values: {
              title: '旧缓存标题',
              sessionListMetadata: { blank: false, lastPromptAt: 700 },
            },
          }
        },
      },
    },
  })
  const rows = await executeSessionList(fallback.host, {}, { signal: SIGNAL })
  assert.equal(fallback.calls.cachedSnapshot, 1, '只对默认输出里的冷会话 s2 走旧缓存读取')
  const s2 = rows.find(row => row.session_id === 's2')
  assert.equal(s2.title, '旧缓存标题')
  assert.equal(s2.updated_at, iso(700))
})

test('参数校验：非法 limit/offset 与中止信号给明确错误码', async () => {
  const { host } = makeHost()
  for (const args of [
    { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: '20' },
    { offset: -1 }, { offset: 1.5 }, { offset: '0' },
  ]) {
    await assert.rejects(
      () => executeSessionList(host, args, { signal: SIGNAL }),
      error => error.code === 'SESSION_LIST_INVALID_ARGS',
      JSON.stringify(args),
    )
  }
  const controller = new AbortController()
  controller.abort(new Error('list-aborted'))
  await assert.rejects(
    () => executeSessionList(host, {}, { signal: controller.signal }),
    /list-aborted/,
  )
})

test('服务缺失 / 列表失败 / 列表期间中止', async () => {
  await assert.rejects(
    () => executeSessionList({ get: () => undefined }, {}, { signal: SIGNAL }),
    error => error.code === 'SESSION_LIST_UNAVAILABLE',
  )
  const failing = makeHost({
    services: { sessionQuery: { async listSessions() { throw new Error('list down') } } },
  })
  await assert.rejects(
    () => executeSessionList(failing.host, {}, { signal: SIGNAL }),
    error => error.code === 'SESSION_LIST_FAILED' && /list down/.test(error.message),
  )

  const controller = new AbortController()
  const abortHost = {
    get: name => name === 'sessionQuery'
      ? {
          async listSessions() {
            controller.abort(new Error('during-list'))
            throw new Error('aborted')
          },
        }
      : undefined,
  }
  await assert.rejects(
    () => executeSessionList(abortHost, {}, { signal: controller.signal }),
    /during-list/,
  )
})
