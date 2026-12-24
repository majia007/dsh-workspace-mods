// session_list 核心行为：子代理/归档/live_only 过滤、updated_at 倒序排序、分页切片与 limit/offset 校验。
import test from 'node:test'
import assert from 'node:assert/strict'
import { executeSessionList } from '../src/host/session-list.ts'

const SIGNAL = new AbortController().signal

function makeHost(gatewayEvents = []) {
  const liveS1 = { id: 's1' }
  const liveS4 = { id: 's4' }
  const liveS6 = { id: 's6' }
  const records = [
    { header: { id: 's1', createdAt: 100 } },
    { header: { id: 's2', createdAt: 200 } },
    { header: { id: 's3', createdAt: 300, origin: 'subagent', parentSession: 's1' } },
    { header: { id: 's4', createdAt: 400 } },
    { header: { id: 's5', createdAt: 500 } },
    { header: { id: 's6', createdAt: 600 } },
  ]
  const services = {
    sessionQuery: {
      listSessions: async () => records,
      getListMetadata: s => ({ lastPromptAt: s === liveS1 ? 1000 : null }),
    },
    agents: { get: id => (id === 's1' ? { status: 'running' } : id === 's4' ? { status: 'idle' } : undefined) },
    sessions: { get: id => (id === 's1' ? liveS1 : id === 's4' ? liveS4 : id === 's6' ? liveS6 : undefined) },
    sessionProjections: {
      snapshot: () => ({ values: {} }),
      getProjectionsFromCache: header => ({
        values: header.id === 's2'
          ? { sessionListMetadata: { blank: false, lastPromptAt: 800 } }
          : header.id === 's3'
            ? { sessionListMetadata: { blank: false, lastPromptAt: 320 } }
            : {},
      }),
    },
    workspaceRegistry: { archivedSessionIds: ['s5'] },
    typertGateway: { getPendingRemoteEvents: () => gatewayEvents },
  }
  return { get: name => services[name] }
}

test('过滤与排序：默认排除子代理与归档，按 updated_at 倒序；include_subagents 与 live_only 生效', async () => {
  const host = makeHost([{ event: 'approval/request', agentId: 's4' }])
  assert.deepEqual((await executeSessionList(host, {}, { signal: SIGNAL })).map(r => r.session_id), ['s1', 's2', 's6', 's4'])

  const withSubs = await executeSessionList(host, { include_subagents: true }, { signal: SIGNAL })
  assert.deepEqual(withSubs.map(r => r.session_id), ['s1', 's2', 's6', 's4', 's3'])
  assert.equal(withSubs.some(r => r.session_id === 's5'), false, '归档恒排除')

  const liveOnly = await executeSessionList(host, { live_only: true }, { signal: SIGNAL })
  assert.deepEqual(liveOnly.map(r => r.session_id), ['s1', 's6', 's4'])
  assert.equal(liveOnly.find(r => r.session_id === 's4')?.status, 'waiting')
})

test('分页切片与 limit/offset 参数校验', async () => {
  const host = makeHost()
  assert.deepEqual((await executeSessionList(host, { limit: 2, offset: 0 }, { signal: SIGNAL })).map(r => r.session_id), ['s1', 's2'])
  assert.deepEqual((await executeSessionList(host, { limit: 2, offset: 2 }, { signal: SIGNAL })).map(r => r.session_id), ['s6', 's4'])
  assert.deepEqual(await executeSessionList(host, { offset: 10 }, { signal: SIGNAL }), [])

  for (const args of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { offset: -1 }, { offset: '0' }]) {
    await assert.rejects(
      () => executeSessionList(host, args, { signal: SIGNAL }),
      error => error.code === 'SESSION_LIST_INVALID_ARGS',
      JSON.stringify(args),
    )
  }
})
