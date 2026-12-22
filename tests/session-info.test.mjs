// session-info：统一状态派生、待处理输入与失败归一化、冷/热投影读取与完整 SessionInfo 构建。
// 假宿主只证明读取路径与降级口径；真实宿主服务形状以安装版真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSessionInfo,
  buildSessionSummary,
  createSessionInfoContext,
  deriveSessionStatus,
  findSessionHeader,
  normalizeLastError,
  normalizePendingInput,
  toIsoOrNull,
} from '../src/host/session-info.ts'

const iso = value => new Date(value).toISOString()

function headerOf(id, extra = {}) {
  return { id, createdAt: 100, ...extra }
}

function recordOf(id, extra = {}) {
  return { header: headerOf(id, extra) }
}

function hostOf(services = {}) {
  return { get: name => services[name] }
}

test('状态四态优先级：pending 非空 → waiting；running；idle（Agent 或 live Session）；cold', () => {
  assert.equal(deriveSessionStatus(['approval'], 'running', true, true), 'waiting')
  assert.equal(deriveSessionStatus(['question'], 'idle', true, false), 'waiting')
  assert.equal(deriveSessionStatus([], 'running', true, true), 'running')
  assert.equal(deriveSessionStatus([], 'idle', true, false), 'idle')
  assert.equal(deriveSessionStatus([], 'running', false, true), 'idle', '仅 live Session 无 Agent 是 idle')
  assert.equal(deriveSessionStatus([], undefined, true, false), 'idle')
  assert.equal(deriveSessionStatus([], 'running', false, false), 'cold')
  assert.equal(deriveSessionStatus([], undefined, false, false), 'cold')
})

test('pending_input：按 agentId 过滤、映射与去重；坏形状按空', () => {
  const events = [
    { event: 'approval/request', agentId: 's1' },
    { event: 'user-questions/request', agentId: 's1' },
    { event: 'something/else', agentId: 's1' },
    { event: 'approval/request', agentId: 's1' },
    { event: 'user-questions/request', agentId: 's2' },
    { event: 'approval/request', agentId: 42 },
    null,
    'bad',
  ]
  assert.deepEqual(normalizePendingInput(events, 's1'), ['approval', 'question', 'other'])
  assert.deepEqual(normalizePendingInput(events, '42'), ['approval'], 'agentId 比较按 String 归一')
  assert.deepEqual(normalizePendingInput(events, 's2'), ['question'])
  assert.deepEqual(normalizePendingInput(events, 'unknown'), [])
  assert.deepEqual(normalizePendingInput(undefined, 's1'), [])
  assert.deepEqual(normalizePendingInput({ event: 'x' }, 's1'), [])
  assert.deepEqual(normalizePendingInput(events, ''), [])
})

test('last_error 归一化：code/cause 缺失填 null；畸形按 null', () => {
  assert.deepEqual(normalizeLastError({ turn: 2, kind: 'error', code: 'RATE_LIMIT' }), {
    turn: 2, kind: 'error', code: 'RATE_LIMIT', cause: null,
  })
  assert.deepEqual(normalizeLastError({ turn: 1, kind: 'interrupted' }), {
    turn: 1, kind: 'interrupted', code: null, cause: null,
  })
  assert.deepEqual(normalizeLastError({ turn: 3, kind: 'aborted', cause: 'hook' }), {
    turn: 3, kind: 'aborted', code: null, cause: 'hook',
  })
  assert.equal(normalizeLastError({ turn: 0, kind: 'error' }), null)
  assert.equal(normalizeLastError({ turn: 1.5, kind: 'error' }), null)
  assert.equal(normalizeLastError({ turn: 1, kind: 'completed' }), null)
  assert.deepEqual(normalizeLastError({ turn: 1, kind: 'error', code: '' }), {
    turn: 1, kind: 'error', code: null, cause: null,
  })
  assert.equal(normalizeLastError(null), null)
  assert.equal(normalizeLastError('x'), null)
})

test('toIsoOrNull：有限数字转 ISO；其余（含越界）返回 null', () => {
  assert.equal(toIsoOrNull(0), iso(0))
  assert.equal(toIsoOrNull(1_700_000_000_000), iso(1_700_000_000_000))
  assert.equal(toIsoOrNull(null), null)
  assert.equal(toIsoOrNull('100'), null)
  assert.equal(toIsoOrNull(Number.NaN), null)
  assert.equal(toIsoOrNull(Number.POSITIVE_INFINITY), null)
  assert.equal(toIsoOrNull(1e20), null)
})

test('完整 SessionInfo：状态、待处理输入、活动/失败、队列、模型、任务与档位', () => {
  const liveS1 = { id: 's1', header: { cwd: 'D:/w' } }
  const liveS2 = { id: 's2', header: { cwd: 'D:/w' } }
  const records = [
    recordOf('s1', { cwd: 'D:/w', createdAt: 100 }),
    recordOf('s2', { cwd: 'D:/w', createdAt: 200 }),
    recordOf('s-child', { origin: 'subagent', parentSession: 's1', createdAt: 300 }),
    recordOf('s-child-idle', { origin: 'subagent', parentSession: 's1', createdAt: 310 }),
    recordOf('s-grandchild', { origin: 'subagent', parentSession: 's-child', createdAt: 320 }),
    recordOf('s-side', { origin: 'side', parentSession: 's1', createdAt: 330 }),
    recordOf('s-arch', { cwd: 'D:/x', createdAt: 400 }),
  ]
  const agents = new Map([
    ['s1', {
      status: 'running',
      session: liveS1,
      model: { current: () => ({ provider: 'p1', model: 'm1', reasoningEffort: 'high' }) },
      inbox: { nextTurn: [1], nextStep: [2, 3] },
    }],
    ['s-child', { status: 'running', session: { id: 's-child' } }],
    ['s-child-idle', { status: 'idle', session: { id: 's-child-idle' } }],
    ['s-grandchild', { status: 'running', session: { id: 's-grandchild' } }],
  ])
  const snapshotValues = new Map([
    [liveS1, {
      title: '一号任务',
      workspaceSidebarActivity: {
        lastEventAt: 500,
        failure: { turn: 2, kind: 'error', code: 'RATE_LIMIT' },
        openTurn: null,
        runningJobs: [],
      },
      modelSelection: { lastUsed: null, next: { provider: 'proj-p', model: 'proj-m' } },
    }],
    [liveS2, {
      title: '空闲会话',
      workspaceSidebarActivity: { lastEventAt: null, failure: null, openTurn: null, runningJobs: [] },
      modelSelection: { lastUsed: { provider: 'p2', model: 'm2' }, next: { provider: 'p2', model: 'm2', reasoningEffort: 'low' } },
    }],
  ])
  const coldValues = {
    's-arch': {
      title: '归档会话',
      workspaceSidebarActivity: {
        lastEventAt: 250,
        failure: { turn: 3, kind: 'interrupted' },
        openTurn: 4,
        runningJobs: [],
      },
      sessionListMetadata: { blank: false, lastPromptAt: 900 },
      modelSelection: { lastUsed: null, next: { provider: 'pc', model: 'mc', reasoningEffort: 'minimal' } },
    },
  }
  const host = hostOf({
    sessionQuery: {
      getListMetadata: session => session === liveS1 ? { lastPromptAt: 1000 } : { lastPromptAt: null },
    },
    agents: { get: id => agents.get(id) },
    sessions: { get: id => id === 's1' ? liveS1 : id === 's2' ? liveS2 : undefined },
    sessionProjections: {
      snapshot: (session) => ({ values: snapshotValues.get(session) ?? {} }),
      getProjectionsFromCache: (header, keys) => ({ values: coldValues[header.id] ?? {} }),
    },
    workspaceRegistry: { archivedSessionIds: ['s-arch', 'not-a-string', 5] },
    typertGateway: {
      getPendingRemoteEvents: () => [
        { event: 'approval/request', agentId: 's1' },
        { event: 'user-questions/request', agentId: 's1' },
      ],
    },
    jobs: {
      list: caller => [
        { owner: 's1', status: 'running' },
        { owner: 's1', status: 'stopping' },
        { owner: 's1', status: 'completed' },
        { owner: 's1', status: 'killed' },
        { owner: 's2', status: 'running' },
        { owner: undefined, status: 'running' },
      ],
    },
    sessionContextProfiles: {
      currentProfileOf: id => id === 's1' ? { id: 'prof-full', name: '完整' } : null,
    },
  })
  const context = createSessionInfoContext(host, records)
  assert.equal(findSessionHeader(records, 's1')?.id, 's1')
  assert.equal(findSessionHeader(records, 'missing'), undefined)

  const info = buildSessionInfo(host, headerOf('s1', { cwd: 'D:/w', createdAt: 100 }), context)
  assert.deepEqual(info, {
    session_id: 's1',
    title: '一号任务',
    status: 'waiting',
    pending_input: ['approval', 'question'],
    agent_available: true,
    archived: false,
    origin: 'main',
    parent_session_id: null,
    cwd: 'D:/w',
    created_at: iso(100),
    updated_at: iso(1000),
    last_prompt_at: iso(1000),
    last_activity_at: iso(500),
    open_turn: null,
    last_error: { turn: 2, kind: 'error', code: 'RATE_LIMIT', cause: null },
    running_jobs: 2,
    running_subagents: 1,
    queue: { next_turn: 1, next_step: 2 },
    model: { provider: 'p1', model: 'm1', reasoning_effort: 'high' },
    context_profile: { id: 'prof-full', name: '完整' },
  })

  // 仅 live Session 无 Agent：idle、agent_available:false，模型取投影 next，队列 null。
  const info2 = buildSessionInfo(host, headerOf('s2', { cwd: 'D:/w', createdAt: 200 }), context)
  assert.equal(info2.status, 'idle')
  assert.equal(info2.agent_available, false)
  assert.equal(info2.title, '空闲会话')
  assert.equal(info2.last_prompt_at, null)
  assert.equal(info2.updated_at, iso(200))
  assert.equal(info2.running_jobs, 1)
  assert.equal(info2.running_subagents, 0)
  assert.equal(info2.queue, null)
  assert.deepEqual(info2.model, { provider: 'p2', model: 'm2', reasoning_effort: 'low' })
  assert.equal(info2.context_profile, null)

  // 冷会话：标题/活动/模型从 getProjectionsFromCache 读；归档标记。
  const archivedHeader = headerOf('s-arch', { cwd: 'D:/x', createdAt: 400 })
  const infoArch = buildSessionInfo(host, archivedHeader, context)
  assert.equal(infoArch.status, 'cold')
  assert.equal(infoArch.archived, true)
  assert.equal(infoArch.title, '归档会话')
  assert.equal(infoArch.created_at, iso(400))
  assert.equal(infoArch.updated_at, iso(900))
  assert.equal(infoArch.last_prompt_at, iso(900))
  assert.equal(infoArch.last_activity_at, iso(250))
  assert.equal(infoArch.open_turn, 4)
  assert.deepEqual(infoArch.last_error, { turn: 3, kind: 'interrupted', code: null, cause: null })
  assert.deepEqual(infoArch.model, { provider: 'pc', model: 'mc', reasoning_effort: 'minimal' })
  assert.equal(infoArch.pending_input.length, 0)
  assert.equal(infoArch.running_jobs, 0)

  // 子代理：origin/parentSession 回传；直接子会话按 origin=subagent 计 running。
  const subInfo = buildSessionInfo(host, headerOf('s-child', { origin: 'subagent', parentSession: 's1' }), context)
  assert.equal(subInfo.origin, 'subagent')
  assert.equal(subInfo.parent_session_id, 's1')
  assert.equal(subInfo.running_subagents, 1, 's-grandchild 是 s-child 的直接子会话且 running')
  assert.equal(subInfo.status, 'running')
  const idleSub = buildSessionInfo(host, headerOf('s-child-idle', { origin: 'subagent', parentSession: 's1' }), context)
  assert.equal(idleSub.status, 'idle')

  // side 会话保持自身 origin。
  assert.equal(buildSessionInfo(host, headerOf('s-side', { origin: 'side', parentSession: 's1' }), context).origin, 'side')
})

test('可选服务缺失/抛错降级：null、[]、0、false，不抛错', () => {
  const header = headerOf('s1', { createdAt: 50 })
  const throwingHost = hostOf({
    sessionProjections: { snapshot: () => { throw new Error('projection boom') } },
    workspaceRegistry: { get archivedSessionIds() { throw new Error('registry boom') } },
    typertGateway: { getPendingRemoteEvents: () => { throw new Error('gateway boom') } },
    sessionContextProfiles: { currentProfileOf: () => { throw new Error('profile boom') } },
  })
  // get 抛错也只降级（服务获取失败）。
  const brokenGet = {
    get(name) {
      if (name === 'jobs') throw new Error('jobs down')
      if (name === 'sessionQuery') throw new Error('query down')
      return undefined
    },
  }
  const context = createSessionInfoContext(throwingHost, [recordOf('s1')])
  const info = buildSessionInfo(brokenGet, header, context)
  assert.equal(info.status, 'cold')
  assert.equal(info.agent_available, false)
  assert.equal(info.archived, false)
  assert.equal(info.title, null)
  assert.equal(info.last_activity_at, null)
  assert.equal(info.open_turn, null)
  assert.equal(info.last_error, null)
  assert.equal(info.running_jobs, null, 'jobs 服务缺失为 null')
  assert.equal(info.running_subagents, 0)
  assert.equal(info.queue, null)
  assert.equal(info.model, null)
  assert.equal(info.context_profile, null)
  assert.equal(info.created_at, iso(50))
  assert.equal(info.updated_at, iso(50))
  assert.equal(info.last_prompt_at, null)

  const noJobsHost = hostOf({ jobs: { list: () => [] } })
  assert.equal(buildSessionInfo(noJobsHost, header, createSessionInfoContext(noJobsHost, [])).running_jobs, 0)
  const throwingJobsHost = hostOf({ jobs: { list: () => { throw new Error('boom') } } })
  assert.equal(buildSessionInfo(throwingJobsHost, header, createSessionInfoContext(throwingJobsHost, [])).running_jobs, null)
})

test('冷投影读取：优先 getProjectionsFromCache；仅方法缺失时回退 cachedSnapshot', () => {
  const header = headerOf('cold-1', { createdAt: 10 })
  let cachedCalls = 0
  const hostWithNew = hostOf({
    sessionProjections: {
      getProjectionsFromCache: (_header, keys) => {
        assert.deepEqual([...keys], ['title', 'workspaceSidebarActivity', 'modelSelection', 'sessionListMetadata'])
        return {
          values: {
            title: '缓存标题',
            workspaceSidebarActivity: { lastEventAt: 777, failure: null, openTurn: null, runningJobs: [] },
            modelSelection: { lastUsed: null, next: { provider: 'p', model: 'm' } },
            sessionListMetadata: { blank: false, lastPromptAt: 888 },
          },
        }
      },
    },
    sessionProjectionCache: {
      cachedSnapshot: () => {
        cachedCalls += 1
        return { values: { title: '不该走到旧路径' } }
      },
    },
  })
  const info = buildSessionInfo(hostWithNew, header, createSessionInfoContext(hostWithNew, [recordOf('cold-1')]))
  assert.equal(info.title, '缓存标题')
  assert.equal(info.last_activity_at, iso(777))
  assert.equal(info.last_prompt_at, iso(888))
  assert.deepEqual(info.model, { provider: 'p', model: 'm', reasoning_effort: null })
  assert.equal(cachedCalls, 0, '有 getProjectionsFromCache 时不得回退旧缓存路径')

  const hostWithOld = hostOf({
    sessionProjectionCache: {
      cachedSnapshot: (_header, keys) => {
        cachedCalls += 1
        assert.ok(keys.includes('title'))
        return {
          values: {
            title: '旧缓存标题',
            sessionListMetadata: { blank: false, lastPromptAt: 999 },
          },
        }
      },
    },
  })
  const oldInfo = buildSessionInfo(hostWithOld, header, createSessionInfoContext(hostWithOld, []))
  assert.equal(oldInfo.title, '旧缓存标题')
  assert.equal(oldInfo.last_prompt_at, iso(999))
  assert.equal(oldInfo.updated_at, iso(999))
  assert.equal(cachedCalls, 1)
})

test('模型回退：live Agent model.current 无效或抛错时退回 modelSelection.next', () => {
  const live = { id: 's1' }
  const values = { modelSelection: { lastUsed: null, next: { provider: 'p-next', model: 'm-next', reasoningEffort: '' } } }
  const host = hostOf({
    agents: { get: () => ({ status: 'idle', session: live, model: { current: () => { throw new Error('boom') } } }) },
    sessions: { get: () => live },
    sessionProjections: { snapshot: () => ({ values }) },
  })
  const info = buildSessionInfo(host, headerOf('s1'), createSessionInfoContext(host, [recordOf('s1')]))
  assert.deepEqual(info.model, { provider: 'p-next', model: 'm-next', reasoning_effort: null })

  // current() 返回坏形状也退回投影。
  const badHost = hostOf({
    agents: { get: () => ({ status: 'idle', session: live, model: { current: () => ({ provider: '', model: 'x' }) } }) },
    sessions: { get: () => live },
    sessionProjections: { snapshot: () => ({ values }) },
  })
  assert.equal(buildSessionInfo(badHost, headerOf('s1'), createSessionInfoContext(badHost, [recordOf('s1')])).model?.provider, 'p-next')
})

test('running_subagents：只计直接子代理里的 running（origin=subagent 且 parentSession 匹配）', () => {
  const records = [
    recordOf('root'),
    recordOf('sub-run', { origin: 'subagent', parentSession: 'root' }),
    recordOf('sub-idle', { origin: 'subagent', parentSession: 'root' }),
    recordOf('sub-gone', { origin: 'subagent', parentSession: 'root' }),
    recordOf('side-run', { origin: 'side', parentSession: 'root' }),
    recordOf('nested', { origin: 'subagent', parentSession: 'sub-run' }),
    recordOf('other', { origin: 'subagent', parentSession: 'other-root' }),
  ]
  const agents = new Map([
    ['sub-run', { status: 'running' }],
    ['sub-idle', { status: 'idle' }],
    ['side-run', { status: 'running' }],
    ['nested', { status: 'running' }],
    ['other', { status: 'running' }],
  ])
  const host = hostOf({ agents: { get: id => agents.get(id) } })
  const context = createSessionInfoContext(host, records)
  assert.equal(buildSessionInfo(host, headerOf('root'), context).running_subagents, 1)
  assert.equal(buildSessionInfo(host, headerOf('sub-run'), context).running_subagents, 1)
  assert.equal(buildSessionInfo(host, headerOf('other-root'), context).running_subagents, 1)
})

test('session_summary 只有 7 个瘦身字段', () => {
  const live = { id: 's1' }
  const host = hostOf({
    agents: { get: () => ({ status: 'idle', session: live, inbox: { nextTurn: [], nextStep: [] } }) },
    sessions: { get: () => live },
    sessionQuery: { getListMetadata: () => ({ lastPromptAt: 1000 }) },
    sessionProjections: {
      snapshot: () => ({
        values: {
          title: '标题',
          workspaceSidebarActivity: { lastEventAt: 1234, failure: { turn: 1, kind: 'error' }, openTurn: null, runningJobs: [] },
        },
      }),
    },
  })
  const summary = buildSessionSummary(host, headerOf('s1'), createSessionInfoContext(host, [recordOf('s1')]))
  assert.deepEqual(Object.keys(summary).sort(), [
    'agent_available', 'last_activity_at', 'pending_input', 'session_id', 'status', 'title', 'updated_at',
  ])
  assert.deepEqual(summary, {
    session_id: 's1',
    title: '标题',
    updated_at: iso(1000),
    last_activity_at: iso(1234),
    status: 'idle',
    pending_input: [],
    agent_available: true,
  })
})

test('活动投影缺失/畸形时 last_activity_at、open_turn、last_error 为 null', () => {
  const host = hostOf({
    sessionProjections: {
      snapshot: () => ({ values: { workspaceSidebarActivity: { lastEventAt: 'bad', failure: { turn: -1, kind: 'error' }, openTurn: 0 } } }),
    },
  })
  const info = buildSessionInfo(host, headerOf('s1'), createSessionInfoContext(host, [recordOf('s1')]))
  assert.equal(info.last_activity_at, null)
  assert.equal(info.open_turn, null)
  assert.equal(info.last_error, null)
})

test('origin 缺省为 main、未知 origin 归 main；parent_session_id/cwd 非字符串为 null', () => {
  const host = hostOf({})
  const info = buildSessionInfo(host, {
    id: 's1', createdAt: 1, origin: 'weird', parentSession: 7, cwd: 9,
  }, createSessionInfoContext(host, []))
  assert.equal(info.origin, 'main')
  assert.equal(info.parent_session_id, null)
  assert.equal(info.cwd, null)
  const rewind = buildSessionInfo(host, { id: 's2', createdAt: 1, origin: 'rewind', parentSession: 'p' }, createSessionInfoContext(host, []))
  assert.equal(rewind.origin, 'rewind')
  assert.equal(rewind.parent_session_id, 'p')
})
