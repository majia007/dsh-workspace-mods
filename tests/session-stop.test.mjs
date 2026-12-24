// session_stop 核心语义：参数校验与禁停自己、cancel({kind:'user'}) 清队列不传 keepInbox、
// 空闲无排队不调 cancel、冷子代理经 subagents.interrupt 兜底、按 owner 强杀全部后台任务且单个失败不阻断其余、等待超时返回当前状态。
import test from 'node:test'
import assert from 'node:assert/strict'
import { executeSessionStop } from '../src/host/session-stop.ts'

const SIGNAL = new AbortController().signal

function fakeAgent(id, options = {}) {
  return {
    status: options.status ?? 'idle',
    session: { id },
    inbox: options.inbox ?? { nextTurn: [], nextStep: [] },
    cancelCalls: [],
    whenIdleCalls: 0,
    cancel(cause, opts) {
      this.cancelCalls.push({ cause, opts })
      if (options.onCancel) return options.onCancel.call(this)
      this.status = 'idle'
      this.inbox = { nextTurn: [], nextStep: [] }
    },
    whenIdle() {
      this.whenIdleCalls += 1
      return options.onWhenIdle ? options.onWhenIdle.call(this) : Promise.resolve()
    },
  }
}

function makeHost(options = {}) {
  const records = [
    { header: { id: 's-run', createdAt: 100 } },
    { header: { id: 's-idle', createdAt: 100 } },
    { header: { id: 's-queued', createdAt: 100 } },
    { header: { id: 's-cold', createdAt: 100 } },
    { header: { id: 's-sub-cold', createdAt: 100, origin: 'subagent', parentSession: 's-run' } },
  ]
  const agents = new Map(Object.entries(options.agents ?? {}))
  const sessions = new Map([...agents.values()].map(a => [a.session.id, a.session]))
  const services = {
    sessionQuery: { listSessions: async () => records },
    agents: { get: id => agents.get(id) },
    sessions: { get: id => sessions.get(id) },
    sessionProjections: { snapshot: () => ({ values: {} }), getProjectionsFromCache: () => ({ values: {} }) },
    typertGateway: { getPendingRemoteEvents: () => [] },
    ...(options.subagents === undefined ? {} : { subagents: options.subagents }),
    ...(options.jobs === undefined ? {} : { jobs: options.jobs }),
  }
  return { get: name => services[name] }
}

test('参数校验与禁停自己均在触达服务前拒绝', async () => {
  let touched = 0
  const spy = { get() { touched += 1; return undefined } }
  for (const args of [
    undefined, {}, { session_id: '  ' }, { session_id: 's', extra: 1 },
    { session_id: 's', timeout_ms: 999 }, { session_id: 's', timeout_ms: 600_001 },
  ]) {
    await assert.rejects(executeSessionStop(spy, args, { agent: { session: { id: 'caller' } } }), e => e.code === 'SESSION_STOP_INVALID_ARGS')
  }
  await assert.rejects(
    executeSessionStop(spy, { session_id: 'self' }, { agent: { session: { id: 'self' } }, signal: SIGNAL }),
    e => e.code === 'SESSION_STOP_SELF_TARGET',
  )
  assert.equal(touched, 0)
})

test('cancel 语义：运行中与空闲有排队均调 cancel({kind:"user"}) 不传 keepInbox；空闲无排队不调 cancel', async () => {
  const idle = fakeAgent('s-idle', { status: 'idle' })
  await executeSessionStop(makeHost({ agents: { 's-idle': idle } }), { session_id: 's-idle' }, { signal: SIGNAL })
  assert.equal(idle.cancelCalls.length, 0)
  assert.equal(idle.whenIdleCalls, 0)

  const queued = fakeAgent('s-queued', { status: 'idle', inbox: { nextTurn: [{ id: 1 }], nextStep: [] } })
  const qInfo = await executeSessionStop(makeHost({ agents: { 's-queued': queued } }), { session_id: 's-queued' }, { signal: SIGNAL })
  assert.deepEqual(queued.cancelCalls, [{ cause: { kind: 'user' }, opts: undefined }])
  assert.equal(queued.whenIdleCalls, 0)
  assert.deepEqual(qInfo.queue, { next_turn: 0, next_step: 0 })

  const running = fakeAgent('s-run', { status: 'running', inbox: { nextTurn: [{ id: 1 }], nextStep: [] } })
  const rInfo = await executeSessionStop(makeHost({ agents: { 's-run': running } }), { session_id: 's-run' }, { signal: SIGNAL })
  assert.deepEqual(running.cancelCalls, [{ cause: { kind: 'user' }, opts: undefined }])
  assert.equal(running.whenIdleCalls, 1)
  assert.equal(rInfo.status, 'idle')
})

test('冷子代理经 subagents.interrupt 兜底（UNAUTHORIZED 忽略），冷主会话不动', async () => {
  const calls = []
  const host = makeHost({ subagents: { interrupt: (...args) => calls.push(args) } })
  await executeSessionStop(host, { session_id: 's-cold' }, { signal: SIGNAL })
  assert.deepEqual(calls, [])

  const sub = await executeSessionStop(host, { session_id: 's-sub-cold' }, { signal: SIGNAL })
  assert.equal(sub.status, 'cold')
  assert.deepEqual(calls, [['s-sub-cold', { kind: 'user' }]])

  const unauth = makeHost({
    subagents: { interrupt() { throw Object.assign(new Error('not yours'), { code: 'UNAUTHORIZED' }) } },
  })
  assert.equal((await executeSessionStop(unauth, { session_id: 's-sub-cold' }, { signal: SIGNAL })).status, 'cold')
})

test('按 owner 强杀名下全部状态 job，其他会话不动；单个 kill 失败不阻断其余 job', async () => {
  const jobs = [
    { id: 'j-run', owner: 's-idle', status: 'running' },
    { id: 'j-done', owner: 's-idle', status: 'completed' },
    { id: 'j-other', owner: 's-run', status: 'running' },
    { id: 'j-unowned', status: 'running' },
  ]
  const killed = []
  const host = makeHost({
    agents: { 's-idle': fakeAgent('s-idle') },
    jobs: {
      list: () => jobs,
      kill(id, caller, reason) { killed.push([id, caller, reason]); jobs.find(j => j.id === id).status = 'killed' },
    },
  })
  const info = await executeSessionStop(host, { session_id: 's-idle' }, { signal: SIGNAL })
  assert.deepEqual(killed, [['j-run', 's-idle', 'session stopped'], ['j-done', 's-idle', 'session stopped']])
  assert.equal(info.running_jobs, 0)

  const attempted = []
  const failing = makeHost({
    jobs: {
      list: () => [{ id: 'j1', owner: 's-idle', status: 'running' }, { id: 'j2', owner: 's-idle', status: 'running' }],
      kill(id) { attempted.push(id); if (id === 'j1') throw new Error('kill boom') },
    },
  })
  await assert.rejects(executeSessionStop(failing, { session_id: 's-idle' }, { signal: SIGNAL }), e => e.code === 'SESSION_STOP_FAILED')
  assert.deepEqual(attempted, ['j1', 'j2'])
})

test('等待超时返回仍 running 的当前状态（mock 定时器）', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stuck = fakeAgent('s-run', { status: 'running', onCancel() {}, onWhenIdle: () => new Promise(() => {}) })
  const pending = executeSessionStop(makeHost({ agents: { 's-run': stuck } }), { session_id: 's-run', timeout_ms: 1000 }, { signal: SIGNAL })
  await Promise.resolve()
  await Promise.resolve()
  t.mock.timers.tick(1000)
  const info = await pending
  assert.equal(info.status, 'running')
  assert.equal(Object.hasOwn(info, 'timed_out'), false)
})
