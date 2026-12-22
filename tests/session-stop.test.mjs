// session_stop：参数校验、禁停自己、运行中/排队/空闲/冷会话语义、等待超时与取消、错误码与 schema 门禁。
// 假宿主只证明在期望时机调用了期望服务；真实 Agent.cancel / whenIdle 契约以宿主 checkout 为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionStopTool, executeSessionStop } from '../src/host/session-stop.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const SIGNAL = new AbortController().signal

function fakeAgent(id, options = {}) {
  const agent = {
    status: options.status ?? 'idle',
    session: { id },
    inbox: options.inbox ?? { nextTurn: [], nextStep: [] },
    cancelCalls: [],
    whenIdleCalls: 0,
    cancel(cause, ...rest) {
      this.cancelCalls.push({ cause, options: rest[0], argCount: 1 + rest.length })
      if (options.onCancel) return options.onCancel.call(this, cause, rest[0])
      this.status = 'idle'
      this.inbox = { nextTurn: [], nextStep: [] }
    },
    whenIdle() {
      this.whenIdleCalls += 1
      if (options.onWhenIdle) return options.onWhenIdle.call(this)
      return Promise.resolve()
    },
  }
  if (options.noCancel === true) delete agent.cancel
  if (options.noWhenIdle === true) delete agent.whenIdle
  return agent
}

function makeHost(options = {}) {
  const records = options.records ?? [
    { header: { id: 's-run', createdAt: 100 } },
    { header: { id: 's-idle', createdAt: 100 } },
    { header: { id: 's-queued', createdAt: 100 } },
    { header: { id: 's-cold', createdAt: 100 } },
    { header: { id: 's-sub-cold', createdAt: 100, origin: 'subagent', parentSession: 's-run' } },
    { header: { id: 's-sub-live', createdAt: 100, origin: 'subagent', parentSession: 's-run' } },
  ]
  const agents = new Map(Object.entries(options.agents ?? {}))
  const sessions = new Map()
  for (const agent of agents.values()) sessions.set(agent.session.id, agent.session)
  const gatewayEvents = options.gatewayEvents ?? []
  const calls = { list: 0, agentGets: 0, interrupts: [], touches: 0 }
  const services = {
    sessionQuery: {
      async listSessions() {
        calls.list += 1
        if (options.listError) throw options.listError
        return records
      },
    },
    agents: {
      get(id) {
        calls.agentGets += 1
        return agents.get(id)
      },
    },
    sessions: { get: id => sessions.get(id) },
    sessionProjections: { snapshot: () => ({ values: {} }), getProjectionsFromCache: () => ({ values: {} }) },
    typertGateway: { getPendingRemoteEvents: () => gatewayEvents },
    ...(options.subagents === undefined ? {} : { subagents: options.subagents }),
    ...(options.extra ?? {}),
  }
  const host = { get: name => services[name] }
  return { host, agents, gatewayEvents, calls }
}

test('工具定义：写操作不并行、output schema 门禁与 render', async () => {
  const { host } = makeHost()
  const tool = createSessionStopTool(host)
  assert.equal(tool.name, 'session_stop')
  assert.equal(tool.isConcurrencySafe(), false)
  assertHostOutputSchema(tool.output.schema, 'session_stop')

  const value = await tool.execute({ session_id: 's-idle' }, { signal: SIGNAL })
  const rendered = tool.output.render({}, value)
  assert.deepEqual(JSON.parse(rendered[0].text), value)
})

test('参数校验：未知字段、非对象、空白 id 与越界 timeout_ms 都报 INVALID_ARGS 且不触达服务', async () => {
  let touched = 0
  const host = { get() { touched += 1; return undefined } }
  const cases = [
    undefined,
    {},
    { session_id: '' },
    { session_id: '   ' },
    { session_id: 12 },
    { session_id: 's-idle', extra: 1 },
    { session_id: 's-cold', timeout_ms: 999 },
    { session_id: 's-cold', timeout_ms: 600_001 },
    { session_id: 's-cold', timeout_ms: 1000.5 },
    { session_id: 's-cold', timeout_ms: '1000' },
    { session_id: 's-cold', timeout_ms: false },
    { session_id: 's-cold', timeout_ms: Number.NaN },
    { session_id: 's-cold', timeout_ms: -1 },
    's-idle',
    [],
  ]
  for (const args of cases) {
    await assert.rejects(
      executeSessionStop(host, args, { agent: { session: { id: 'caller' } } }),
      error => error.code === 'SESSION_STOP_INVALID_ARGS',
      JSON.stringify(args),
    )
  }
  assert.equal(touched, 0)
})

test('禁停自己：与目标相同报 SELF_TARGET 且不读取会话列表；不同调用方放行', async () => {
  const { host, calls } = makeHost()
  await assert.rejects(
    executeSessionStop(host, { session_id: 's-idle' }, { agent: { session: { id: 's-idle' } }, signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_SELF_TARGET',
  )
  assert.equal(calls.list, 0)
  const ok = await executeSessionStop(host, { session_id: 's-idle' }, { agent: { session: { id: 'caller' } }, signal: SIGNAL })
  assert.equal(ok.session_id, 's-idle')
})

test('目标存在性：服务缺失 / 列表失败 / 未知 id / 列表期间中止', async () => {
  await assert.rejects(
    executeSessionStop({ get: () => undefined }, { session_id: 's-idle' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_UNAVAILABLE',
  )
  const failing = makeHost({ listError: new Error('list down') })
  await assert.rejects(
    executeSessionStop(failing.host, { session_id: 's-idle' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_FAILED' && /list down/.test(error.message),
  )
  const { host } = makeHost()
  await assert.rejects(
    executeSessionStop(host, { session_id: 'nope' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_SESSION_NOT_FOUND',
  )

  const controller = new AbortController()
  const abortHost = {
    get: name => name === 'sessionQuery'
      ? {
          async listSessions() {
            controller.abort(new Error('stop-list-aborted'))
            throw new Error('aborted')
          },
        }
      : undefined,
  }
  await assert.rejects(
    executeSessionStop(abortHost, { session_id: 's-idle' }, { signal: controller.signal }),
    /stop-list-aborted/,
  )
})

test('空闲且无排队：不调用 cancel / whenIdle / interrupt，直接返回当前离线状态', async () => {
  const agent = fakeAgent('s-idle', { status: 'idle' })
  const interrupts = []
  const { host } = makeHost({
    agents: { 's-idle': agent },
    subagents: { interrupt: (...args) => { interrupts.push(args) } },
  })
  const info = await executeSessionStop(host, { session_id: 's-idle' }, { signal: SIGNAL })
  assert.equal(info.status, 'idle')
  assert.equal(info.agent_available, true)
  assert.deepEqual(info.queue, { next_turn: 0, next_step: 0 })
  assert.deepEqual(info.pending_input, [])
  assert.equal(agent.cancelCalls.length, 0)
  assert.equal(agent.whenIdleCalls, 0)
  assert.equal(interrupts.length, 0)
})

test('空闲但有排队：调用 cancel({kind:"user"}) 清队列（不传 keepInbox），立即返回不等待', async () => {
  const agent = fakeAgent('s-queued', {
    status: 'idle',
    inbox: { nextTurn: [{ id: 1 }], nextStep: [{ id: 2 }, { id: 3 }] },
  })
  const { host } = makeHost({ agents: { 's-queued': agent } })
  const info = await executeSessionStop(host, { session_id: 's-queued' }, { signal: SIGNAL })
  assert.equal(agent.cancelCalls.length, 1)
  assert.deepEqual(agent.cancelCalls[0].cause, { kind: 'user' })
  assert.equal(agent.cancelCalls[0].argCount, 1, '不传第二个参数（不保留 keepInbox）')
  assert.equal(agent.cancelCalls[0].options, undefined)
  assert.equal(agent.whenIdleCalls, 0)
  assert.equal(info.status, 'idle')
  assert.deepEqual(info.queue, { next_turn: 0, next_step: 0 })
})

test('运行中主会话：cancel 清队列并等待 whenIdle，返回停稳后的状态（pending 清空）', async () => {
  const gatewayEvents = [{ event: 'approval/request', agentId: 's-run' }]
  const agent = fakeAgent('s-run', {
    status: 'running',
    inbox: { nextTurn: [{ id: 1 }], nextStep: [{ id: 2 }] },
    onCancel() {
      this.status = 'idle'
      this.inbox = { nextTurn: [], nextStep: [] }
      gatewayEvents.splice(0)
    },
    onWhenIdle() {
      return Promise.resolve()
    },
  })
  const { host } = makeHost({ agents: { 's-run': agent }, gatewayEvents })
  const info = await executeSessionStop(host, { session_id: 's-run' }, { signal: SIGNAL })
  assert.deepEqual(agent.cancelCalls.map(call => call.cause), [{ kind: 'user' }])
  assert.equal(agent.cancelCalls[0].argCount, 1)
  assert.equal(agent.whenIdleCalls, 1)
  assert.equal(info.status, 'idle')
  assert.deepEqual(info.pending_input, [])
  assert.deepEqual(info.queue, { next_turn: 0, next_step: 0 })
})

test('运行中等待异步 whenIdle：等它 resolve 后才重新读取状态返回', async () => {
  const agent = fakeAgent('s-run', {
    status: 'running',
    onCancel() {
      // 取消后仍 running，由 whenIdle 稍后翻成 idle。
    },
    onWhenIdle() {
      return new Promise(resolve => setTimeout(() => {
        agent.status = 'idle'
        resolve()
      }, 30))
    },
  })
  const { host } = makeHost({ agents: { 's-run': agent } })
  const info = await executeSessionStop(host, { session_id: 's-run', timeout_ms: 1000 }, { signal: SIGNAL })
  assert.equal(agent.whenIdleCalls, 1)
  assert.equal(info.status, 'idle')
})

test('等待超时：到 timeout_ms 静默返回仍 running 的当前状态（无操作结果字段）', async () => {
  const agent = fakeAgent('s-run', {
    status: 'running',
    onCancel() {},
    onWhenIdle: () => new Promise(() => {}),
  })
  const { host } = makeHost({ agents: { 's-run': agent } })
  const startedAt = Date.now()
  const info = await executeSessionStop(host, { session_id: 's-run', timeout_ms: 1000 }, { signal: SIGNAL })
  const elapsed = Date.now() - startedAt
  assert.ok(elapsed >= 900, `应等待约 1000ms，实际 ${elapsed}ms`)
  assert.equal(info.status, 'running')
  assert.equal(info.agent_available, true)
  assert.equal(Object.hasOwn(info, 'stopped'), false)
  assert.equal(Object.hasOwn(info, 'timed_out'), false)
  assert.equal(info.session_id, 's-run')
})

test('等待期间 exec.signal 中止：清理并抛出中止原因', async () => {
  const agent = fakeAgent('s-run', {
    status: 'running',
    onCancel() {},
    onWhenIdle: () => new Promise(() => {}),
  })
  const { host } = makeHost({ agents: { 's-run': agent } })
  const controller = new AbortController()
  const pending = executeSessionStop(host, { session_id: 's-run', timeout_ms: 5000 }, { signal: controller.signal })
  setTimeout(() => controller.abort(new Error('stop-wait-aborted')), 20)
  await assert.rejects(pending, /stop-wait-aborted/)
})

test('whenIdle 缺失时轮询退路：Agent 之后变 idle 即返回', async () => {
  const agent = fakeAgent('s-run', {
    status: 'running',
    noWhenIdle: true,
    onCancel() {
      setTimeout(() => { agent.status = 'idle' }, 30)
    },
  })
  const { host } = makeHost({ agents: { 's-run': agent } })
  const startedAt = Date.now()
  const info = await executeSessionStop(host, { session_id: 's-run', timeout_ms: 1000 }, { signal: SIGNAL })
  const elapsed = Date.now() - startedAt
  assert.equal(info.status, 'idle')
  assert.ok(elapsed < 900, `轮询应在静默后提前返回，实际 ${elapsed}ms`)
})

test('whenIdle reject 或同步抛错：报 SESSION_STOP_FAILED', async () => {
  for (const onWhenIdle of [
    () => Promise.reject(new Error('idle boom')),
    () => { throw new Error('idle sync boom') },
  ]) {
    const agent = fakeAgent('s-run', { status: 'running', onCancel() {}, onWhenIdle })
    const { host } = makeHost({ agents: { 's-run': agent } })
    await assert.rejects(
      executeSessionStop(host, { session_id: 's-run' }, { signal: SIGNAL }),
      error => error.code === 'SESSION_STOP_FAILED' && /idle (boom|sync boom)/.test(error.message),
    )
  }
})

test('agent.cancel 缺失或抛错：报 SESSION_STOP_FAILED；空闲无排队不要求 cancel 存在', async () => {
  const broken = fakeAgent('s-run', { status: 'running', noCancel: true })
  const { host } = makeHost({ agents: { 's-run': broken } })
  await assert.rejects(
    executeSessionStop(host, { session_id: 's-run' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_FAILED' && /cancel/.test(error.message),
  )
  const throwing = fakeAgent('s-run', {
    status: 'running',
    onCancel() { throw new Error('cancel boom') },
  })
  const second = makeHost({ agents: { 's-run': throwing } })
  await assert.rejects(
    executeSessionStop(second.host, { session_id: 's-run' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_FAILED' && /cancel boom/.test(error.message),
  )
  const idleNoCancel = fakeAgent('s-idle', { status: 'idle', noCancel: true })
  const third = makeHost({ agents: { 's-idle': idleNoCancel } })
  const info = await executeSessionStop(third.host, { session_id: 's-idle' }, { signal: SIGNAL })
  assert.equal(info.status, 'idle')
})

test('冷主会话：不动、不恢复，直接返回当前 cold 状态', async () => {
  const interrupts = []
  const { host } = makeHost({
    subagents: { interrupt: (...args) => { interrupts.push(args) } },
  })
  const info = await executeSessionStop(host, { session_id: 's-cold' }, { signal: SIGNAL })
  assert.equal(info.status, 'cold')
  assert.equal(info.agent_available, false)
  assert.equal(interrupts.length, 0)
})

test('冷子代理：经 subagents.interrupt(id, {kind:"user"}) 兜底，服务缺失或 UNAUTHORIZED 不报错', async () => {
  const calls = []
  const { host } = makeHost({
    subagents: { interrupt: (...args) => { calls.push(args) } },
  })
  const info = await executeSessionStop(host, { session_id: 's-sub-cold' }, { signal: SIGNAL })
  assert.equal(info.status, 'cold')
  assert.equal(info.origin, 'subagent')
  assert.deepEqual(calls, [['s-sub-cold', { kind: 'user' }]])

  // 服务缺失 / 方法缺失：静默跳过，仍返回状态。
  const missing = makeHost()
  const missingInfo = await executeSessionStop(missing.host, { session_id: 's-sub-cold' }, { signal: SIGNAL })
  assert.equal(missingInfo.status, 'cold')
  const noMethod = makeHost({ subagents: {} })
  assert.equal((await executeSessionStop(noMethod.host, { session_id: 's-sub-cold' }, { signal: SIGNAL })).status, 'cold')

  // UNAUTHORIZED 忽略；其它错误包装 SESSION_STOP_FAILED。
  const unauthorized = makeHost({
    subagents: {
      interrupt() {
        const error = new Error('not yours')
        error.code = 'UNAUTHORIZED'
        throw error
      },
    },
  })
  assert.equal((await executeSessionStop(unauthorized.host, { session_id: 's-sub-cold' }, { signal: SIGNAL })).status, 'cold')

  const failing = makeHost({
    subagents: { interrupt() { throw new Error('interrupt boom') } },
  })
  await assert.rejects(
    executeSessionStop(failing.host, { session_id: 's-sub-cold' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_FAILED' && /interrupt boom/.test(error.message),
  )
})

test('live 子代理：直接 agent.cancel（清队列），不再调 subagents.interrupt', async () => {
  const agent = fakeAgent('s-sub-live', {
    status: 'running',
    inbox: { nextTurn: [{ id: 1 }], nextStep: [] },
  })
  const interrupts = []
  const { host } = makeHost({
    agents: { 's-sub-live': agent },
    subagents: { interrupt: (...args) => { interrupts.push(args) } },
  })
  const info = await executeSessionStop(host, { session_id: 's-sub-live' }, { signal: SIGNAL })
  assert.equal(agent.cancelCalls.length, 1)
  assert.deepEqual(agent.cancelCalls[0].cause, { kind: 'user' })
  assert.equal(agent.whenIdleCalls, 1)
  assert.equal(interrupts.length, 0)
  assert.equal(info.status, 'idle')
  assert.equal(info.origin, 'subagent')
  assert.equal(info.parent_session_id, 's-run')
})

test('空闲会话也直接停止名下所有后台任务，其他会话与无主 job 不动', async () => {
  const jobs = [
    { id: 'j-run', owner: 's-idle', status: 'running' },
    { id: 'j-stop', owner: 's-idle', status: 'stopping' },
    { id: 'j-done', owner: 's-idle', status: 'completed' },
    { id: 'j-other', owner: 's-run', status: 'running' },
    { id: 'j-unowned', status: 'running' },
  ]
  const listCalls = []
  const killCalls = []
  const jobsService = {
    list(caller) {
      listCalls.push(caller)
      return jobs
    },
    kill(id, caller, reason) {
      killCalls.push([id, caller, reason])
      const job = jobs.find(item => item.id === id)
      job.status = 'killed'
      return 'requested'
    },
  }
  const agent = fakeAgent('s-idle', { status: 'idle' })
  const { host } = makeHost({
    agents: { 's-idle': agent },
    extra: { jobs: jobsService },
  })
  const info = await executeSessionStop(host, { session_id: 's-idle' }, { signal: SIGNAL })
  assert.deepEqual(listCalls, ['s-idle', 's-idle'], '停止动作与返回状态各读一次目标名下 job')
  assert.deepEqual(killCalls, [
    ['j-run', 's-idle', 'session stopped'],
    ['j-stop', 's-idle', 'session stopped'],
    ['j-done', 's-idle', 'session stopped'],
  ])
  assert.equal(info.status, 'idle')
  assert.equal(info.running_jobs, 0)
  assert.equal(agent.cancelCalls.length, 0)
})

test('后台任务停止失败：list 抛错报 FAILED；单个 kill 抛错仍继续处理其余 job', async () => {
  const listDown = makeHost({
    extra: {
      jobs: {
        list() { throw new Error('jobs list down') },
        kill() {},
      },
    },
  })
  await assert.rejects(
    executeSessionStop(listDown.host, { session_id: 's-idle' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_FAILED' && /jobs list down/.test(error.message),
  )

  const attempted = []
  const killBoom = makeHost({
    extra: {
      jobs: {
        list() {
          return [
            { id: 'j1', owner: 's-idle', status: 'running' },
            { id: 'j2', owner: 's-idle', status: 'running' },
          ]
        },
        kill(id) {
          attempted.push(id)
          if (id === 'j1') throw new Error('job kill boom')
        },
      },
    },
  })
  await assert.rejects(
    executeSessionStop(killBoom.host, { session_id: 's-idle' }, { signal: SIGNAL }),
    error => error.code === 'SESSION_STOP_FAILED' && /job kill boom/.test(error.message),
  )
  assert.deepEqual(attempted, ['j1', 'j2'], '单个 job 取消失败不阻断其余 job')
})

