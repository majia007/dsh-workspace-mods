// session_read：纯消息派生（body/full、附件/未知块、条数与字符/总量截断、last_assistant_text）、
// 参数校验、配置页默认值，以及等待语义的三大核心不变量（排队不早退、abort 清理监听、超时返回当前消息）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionReadTool } from '../src/host/session-read.ts'
import {
  deriveSessionMessages,
  SESSION_READ_MAX_MESSAGE_CHARS,
  SESSION_READ_MAX_TOTAL_CHARS,
  SESSION_READ_TRUNCATED_MARKER,
} from '../src/host/session-read-model.ts'

const text = value => ({ type: 'text', text: value })
const reasoning = value => ({ type: 'reasoning', text: value })
const toolCall = (id, name, args) => ({
  type: 'tool-call', id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args),
})
const userEvent = (...texts) => ({ type: 'user/message', data: { role: 'user', content: texts.map(text) } })
const assistantEvent = (...content) => ({ type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content } } })
const toolResultEvent = (toolCallId, content, isError = false) => ({
  type: 'tool/result',
  data: { turn: 1, step: 1, message: { role: 'tool', toolCallId, isError, content: Array.isArray(content) ? content : [text(content)] } },
})
const exec = (signal) => ({ agent: { session: { id: 'caller' } }, signal: signal ?? new AbortController().signal })

function makeHost(options = {}) {
  const state = {
    surfaces: [],
    eventListeners: new Set(),
    disposedListeners: new Set(),
    events: { ...(options.events ?? {}) },
  }
  const agents = new Map(options.agents ?? [])
  const sessions = new Map(options.sessions ?? [])
  const services = {
    sessionQuery: {
      async readSurface(id) {
        state.surfaces.push(id)
        const events = state.events[id]
        if (events === undefined) throw Object.assign(new Error('not found'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
        return { session: { id }, inheritedEventCount: 0, capturedThroughSeq: events.length, events }
      },
    },
    agents: { get: id => agents.get(id) },
    sessions: { get: id => sessions.get(id) },
  }
  const host = {
    get: name => services[name],
    onSessionEvent(listener) { state.eventListeners.add(listener); return () => state.eventListeners.delete(listener) },
    onAgentDisposed(listener) { state.disposedListeners.add(listener); return () => state.disposedListeners.delete(listener) },
    defaults: () => options.defaults ?? {},
  }
  return {
    tool: createSessionReadTool(host),
    state,
    agents,
    emitSessionEvent: (id, event) => { for (const l of [...state.eventListeners]) l({ id }, event) },
  }
}

test('body 与 full 的内容差异：思考、原始参数、结果文本、description 与三种工具状态', () => {
  const events = [
    userEvent('帮我检查配置'),
    assistantEvent(
      reasoning('先看看文件'),
      text('我来调用工具。'),
      toolCall('c1', 'read', { path: 'a.txt', description: '读取配置' }),
      toolCall('c2', 'bash', { command: 'exit 1' }),
      toolCall('c3', 'write', { path: 'b.txt', description: '写入结果' }),
    ),
    toolResultEvent('c1', '配置内容', false),
    toolResultEvent('c2', '命令失败', true),
    assistantEvent(text('完成了')),
  ]

  const body = deriveSessionMessages(events, 'body', 20)
  assert.deepEqual(body.messages.map(m => m.role), ['user', 'assistant', 'assistant'])
  assert.equal(body.messages[1].text, [
    '我来调用工具。',
    '[工具调用] read（描述：读取配置）— 成功',
    '[工具调用] bash — 失败',
    '[工具调用] write（描述：写入结果）— 未返回',
  ].join('\n'))
  assert.equal(body.last_assistant_text, '完成了')
  for (const hidden of ['先看看文件', '配置内容', '命令失败', 'a.txt', 'exit 1']) {
    assert.equal(body.messages.some(m => m.text.includes(hidden)), false)
  }

  const full = deriveSessionMessages(events, 'full', 20)
  assert.deepEqual(full.messages.map(m => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant'])
  assert.equal(full.messages[1].text, [
    '[思考] 先看看文件',
    '我来调用工具。',
    '[工具调用] read {"path":"a.txt","description":"读取配置"} — 成功',
    '[工具调用] bash {"command":"exit 1"} — 失败',
    '[工具调用] write {"path":"b.txt","description":"写入结果"} — 未返回',
  ].join('\n'))
  assert.equal(full.messages[2].text, '[工具结果 成功]\n配置内容')
  assert.equal(full.messages[3].text, '[工具结果 失败]\n命令失败')
})

test('正文模式 description 归一化；完整模式渲染非文本块且不展开大字段；跳过纯附件/纯思考', () => {
  const descEvents = [assistantEvent(
    toolCall('a', 't1', '{"description":"   "}'),
    toolCall('b', 't2', 'not-json'),
    toolCall('e', 't5', '{"description":"  多  空格\\n换行  "}'),
  )]
  assert.deepEqual(deriveSessionMessages(descEvents, 'body', 10).messages[0].text.split('\n'), [
    '[工具调用] t1 — 未返回',
    '[工具调用] t2 — 未返回',
    '[工具调用] t5（描述：多 空格 换行）— 未返回',
  ])

  const richEvents = [
    {
      type: 'user/message',
      data: {
        role: 'user',
        content: [
          text('看图'),
          { type: 'image', attachment: { attachmentId: 'sha256:abc', mediaType: 'image/png', bytes: 1234, width: 800, height: 600, name: '截图.png' } },
          { type: 'file', attachment: { attachmentId: 'sha256:def', name: '数据.csv', bytes: 99 } },
          { type: 'future-block', payload: 'x'.repeat(5000) },
        ],
      },
    },
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [reasoning('只想不说')] } } },
  ]
  const full = deriveSessionMessages(richEvents, 'full', 10)
  assert.equal(full.messages.length, 2)
  assert.ok(full.messages[0].text.length < 1200 && !full.messages[0].text.includes('x'.repeat(200)))
  assert.deepEqual(deriveSessionMessages(richEvents, 'body', 10).messages, [{ role: 'user', text: '看图' }])
})

test('limit 切片与单条 8000 / 总量 50000 截断边界', () => {
  const events = [
    userEvent('u1'),
    assistantEvent(text('a1'), toolCall('c1', 'read', '{}')),
    toolResultEvent('c1', 'r1'),
    userEvent('u2'),
    assistantEvent(text('a2')),
  ]
  const body = deriveSessionMessages(events, 'body', 2)
  assert.deepEqual(body.messages, [{ role: 'user', text: 'u2' }, { role: 'assistant', text: 'a2' }])
  assert.equal(body.truncated, false)

  const full = deriveSessionMessages(events, 'full', 3)
  assert.deepEqual(full.messages.map(m => m.role), ['tool', 'user', 'assistant'])

  // 单条 8000 边界
  const exact = deriveSessionMessages([userEvent('b'.repeat(SESSION_READ_MAX_MESSAGE_CHARS))], 'body', 10)
  assert.equal(exact.truncated, false)
  const capped = deriveSessionMessages([userEvent('a'.repeat(SESSION_READ_MAX_MESSAGE_CHARS + 500))], 'body', 10)
  assert.equal(capped.truncated, true)
  assert.equal(capped.messages[0].text.length, SESSION_READ_MAX_MESSAGE_CHARS)
  assert.ok(capped.messages[0].text.endsWith(SESSION_READ_TRUNCATED_MARKER))

  // 总量 50000 边界：恰好不截断，超出丢最旧消息
  const exactTotal = deriveSessionMessages([
    ...Array.from({ length: 6 }, () => userEvent('e'.repeat(8000))),
    userEvent('f'.repeat(2000)),
  ], 'body', 20)
  assert.equal(exactTotal.truncated, false)
  assert.equal(exactTotal.messages.reduce((s, m) => s + m.text.length, 0), SESSION_READ_MAX_TOTAL_CHARS)

  const overTotal = deriveSessionMessages(
    Array.from({ length: 8 }, (_, i) => userEvent(`${i}${'x'.repeat(6999)}`)),
    'body', 20,
  )
  assert.equal(overTotal.truncated, true)
  assert.equal(overTotal.messages.length, 7)
  assert.equal(overTotal.messages[0].text.startsWith('1'), true)
})

test('last_assistant_text：只取最终结果末条助手纯正文，超长同步截断，无正文为 null', () => {
  const fullEvents = [
    userEvent('问'),
    assistantEvent(reasoning('想一想'), text('第一段'), toolCall('c1', 'read', '{}'), text('第二段')),
  ]
  assert.equal(deriveSessionMessages(fullEvents, 'full', 20).last_assistant_text, '第一段\n第二段')

  // 末条助手只有思考/工具调用时不回退上一条正文
  const noText = deriveSessionMessages([
    userEvent('问'),
    assistantEvent(text('有正文')),
    assistantEvent(reasoning('只想'), toolCall('c1', 'read', '{}')),
  ], 'full', 20)
  assert.equal(noText.last_assistant_text, null)

  // limit 末条为 tool 结果时无助手消息 -> null
  assert.equal(deriveSessionMessages([
    assistantEvent(text('答案'), toolCall('c1', 'read', '{}')),
    toolResultEvent('c1', '结果'),
  ], 'full', 1).last_assistant_text, null)

  // 超长同步截断
  const longText = 'z'.repeat(SESSION_READ_MAX_MESSAGE_CHARS + 100)
  const capped = deriveSessionMessages([userEvent('问'), assistantEvent(text(longText))], 'body', 20)
  assert.equal(capped.last_assistant_text.length, SESSION_READ_MAX_MESSAGE_CHARS)
  assert.ok(capped.last_assistant_text.endsWith(SESSION_READ_TRUNCATED_MARKER))
})

test('参数校验与配置默认值', async () => {
  const { tool, state } = makeHost({
    events: { s1: [userEvent('u1'), assistantEvent(text('a1')), userEvent('u2')] },
    defaults: { readMode: 'full', readLimit: 2 },
  })
  for (const args of [
    undefined, {}, { session_id: '  ' }, { session_id: 's1', extra: 1 },
    { session_id: 's1', limit: 0 }, { session_id: 's1', limit: 201 },
    { session_id: 's1', mode: 'summary' }, { session_id: 's1', wait: 'yes' },
    { session_id: 's1', timeout_ms: 999 }, { session_id: 's1', timeout_ms: 600001 },
  ]) {
    await assert.rejects(() => tool.execute(args, exec()), e => e.code === 'SESSION_READ_INVALID_ARGS')
  }
  assert.equal(state.surfaces.length, 0)

  const defaulted = await tool.execute({ session_id: 's1' }, exec())
  assert.equal(defaulted.mode, 'full')
  assert.equal(defaulted.messages.length, 2)
})

test('wait 核心不变量：排队 nextTurn 不提前结束、signal 中止清理监听、超时返回当前消息', async t => {
  // 1) 有排队 nextTurn 时，第一轮 turn/end 不提前结束，第二轮排空转 idle 后返回最新消息
  const queued = makeHost({
    events: { s1: [userEvent('第一轮')] },
    agents: [['s1', { status: 'running', inbox: { nextTurn: [{ id: 'q1' }] } }]],
    sessions: [['s1', { id: 's1' }]],
  })
  let settled = false
  const waitQueued = queued.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec()).then(v => {
    settled = true
    return v
  })
  queued.emitSessionEvent('s1', { type: 'turn/end', data: { turn: 1 } })
  await new Promise(r => setTimeout(r, 15))
  assert.equal(settled, false)
  assert.equal(queued.state.eventListeners.size, 1)

  const agent = queued.agents.get('s1')
  agent.inbox.nextTurn = []
  queued.state.events.s1.push(assistantEvent(text('第二轮完成')))
  queued.emitSessionEvent('s1', { type: 'turn/end', data: { turn: 2 } })
  queueMicrotask(() => { agent.status = 'idle' })
  const res = await waitQueued
  assert.equal(res.waited, true)
  assert.equal(res.timed_out, false)
  assert.equal(res.last_assistant_text, '第二轮完成')
  assert.equal(queued.state.eventListeners.size, 0)
  assert.equal(queued.state.disposedListeners.size, 0)

  // 2) signal 中止清理所有监听且不读取
  const aborting = makeHost({
    events: { s1: [userEvent('x')] },
    agents: [['s1', { status: 'running', inbox: { nextTurn: [] } }]],
    sessions: [['s1', { id: 's1' }]],
  })
  const ac = new AbortController()
  const pendingAbort = aborting.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec(ac.signal))
  assert.equal(aborting.state.eventListeners.size, 1)
  ac.abort()
  await assert.rejects(pendingAbort, e => e.name === 'AbortError' || e.code === 'SESSION_READ_ABORTED')
  assert.equal(aborting.state.eventListeners.size, 0)
  assert.equal(aborting.state.disposedListeners.size, 0)
  assert.equal(aborting.state.surfaces.length, 0)

  // 3) 超时返回当前消息与 timed_out=true，并清理监听（mock 定时器避免真实等待 1s）
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const timed = makeHost({
    events: { s1: [userEvent('开始')] },
    agents: [['s1', { status: 'running', inbox: { nextTurn: [] } }]],
    sessions: [['s1', { id: 's1' }]],
  })
  const pendingTimeout = timed.tool.execute({ session_id: 's1', wait: true, timeout_ms: 1000 }, exec())
  timed.state.events.s1.push(assistantEvent(text('进行中')))
  t.mock.timers.tick(1000)
  const timedRes = await pendingTimeout
  assert.equal(timedRes.status, 'running')
  assert.equal(timedRes.waited, true)
  assert.equal(timedRes.timed_out, true)
  assert.equal(timedRes.last_assistant_text, '进行中')
  assert.equal(timed.state.eventListeners.size, 0)
  assert.equal(timed.state.disposedListeners.size, 0)
})
