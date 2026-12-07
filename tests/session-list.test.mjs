// session_list：过滤（子代理/归档）、状态三态、最近活动排序与分页、参数校验。
// 假 ctx 只证明「在期望时机读了期望服务」，宿主真实服务形状以安装版真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { executeSessionList } from '../src/host/session-list.ts'

const SIGNAL = new AbortController().signal

/** 造一条会话记录。 */
function record(id, createdAt, origin = 'root') {
  return { header: { id, createdAt, origin } }
}

/**
 * 假宿主：默认三条主会话（s1 正在跑、s2 冷、s4 空闲）+ 一条子代理 + 一条归档。
 * @param over - 覆盖任一服务。
 */
function makeHost(over = {}) {
  const services = {
    sessionQuery: {
      listSessions: async () => [
        record('s1', 100),
        record('s2', 200),
        record('s3', 300, 'subagent'),
        record('s4', 400),
        record('s5', 500),
      ],
      getListMetadata: session => (session === liveS1 ? { lastPromptAt: 1000 } : undefined),
    },
    agents: {
      get: id => id === 's1' ? { status: 'running' } : id === 's4' ? { status: 'idle' } : undefined,
    },
    sessions: {
      get: id => id === 's1' ? liveS1 : id === 's4' ? liveS4 : undefined,
    },
    sessionProjections: {
      snapshot: session => ({ values: session === liveS1 ? { title: '一号任务' } : { title: '空闲会话' } }),
    },
    workspaceRegistry: { archivedSessionIds: ['s5'] },
    ...over,
  }
  return { get: name => services[name] }
}

const liveS1 = { id: 's1' }
const liveS4 = { id: 's4' }

test('默认：排除子代理与归档，按最近活动倒序，状态三态', async () => {
  const rows = await executeSessionList(makeHost(), {}, { signal: SIGNAL })
  assert.deepEqual(rows.map(row => row.session_id), ['s1', 's4', 's2'])
  assert.equal(rows[0].title, '一号任务')
  assert.equal(rows[0].status, 'running')
  assert.equal(rows[0].updated_at, new Date(1000).toISOString())
  assert.equal(rows[1].status, 'idle')
  // 冷会话没有元数据：活动时间回退创建时间，标题为 null
  assert.equal(rows[2].status, 'cold')
  assert.equal(rows[2].title, null)
  assert.equal(rows[2].updated_at, new Date(200).toISOString())
})

test('live_only 只返回已加载会话', async () => {
  const rows = await executeSessionList(makeHost(), { live_only: true }, { signal: SIGNAL })
  assert.deepEqual(rows.map(row => row.session_id), ['s1', 's4'])
})

test('分页：先过滤排序再切片', async () => {
  const first = await executeSessionList(makeHost(), { limit: 2, offset: 0 }, { signal: SIGNAL })
  const second = await executeSessionList(makeHost(), { limit: 2, offset: 2 }, { signal: SIGNAL })
  assert.deepEqual(first.map(row => row.session_id), ['s1', 's4'])
  assert.deepEqual(second.map(row => row.session_id), ['s2'])
  const empty = await executeSessionList(makeHost(), { offset: 10 }, { signal: SIGNAL })
  assert.deepEqual(empty, [])
})

test('参数校验：非法 limit/offset 给明确错误码', async () => {
  await assert.rejects(
    () => executeSessionList(makeHost(), { limit: 0 }, { signal: SIGNAL }),
    error => error.code === 'SESSION_LIST_INVALID_ARGS',
  )
  await assert.rejects(
    () => executeSessionList(makeHost(), { offset: -1 }, { signal: SIGNAL }),
    error => error.code === 'SESSION_LIST_INVALID_ARGS',
  )
  await assert.rejects(
    () => executeSessionList(makeHost(), { limit: 101 }, { signal: SIGNAL }),
    error => error.code === 'SESSION_LIST_INVALID_ARGS',
  )
})

test('服务缺失：sessionQuery 不在时给可用性错误', async () => {
  await assert.rejects(
    () => executeSessionList(makeHost({ sessionQuery: undefined }), {}, { signal: SIGNAL }),
    error => error.code === 'SESSION_LIST_UNAVAILABLE',
  )
})
