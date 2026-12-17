// session_read：参数校验、状态与等待语义、消息派生（body/full）、截断、输出 schema 门禁。
// 假 host 只证明「在期望时机读了/订阅了期望服务」；宿主真实事件顺序（turn/end 时 driver
// 仍 running）以 DSH checkout 的 agent-loop 为准，这里用延时复查路径模拟。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionReadTool } from '../src/host/session-read.ts'
import {
  deriveSessionMessages,
  SESSION_READ_MAX_MESSAGE_CHARS,
  SESSION_READ_MAX_TOTAL_CHARS,
  SESSION_READ_TRUNCATED_MARKER,
} from '../src/host/session-read-model.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

const text = value => ({ type: 'text', text: value })
const reasoning = value => ({ type: 'reasoning', text: value })
const toolCall = (id, name, args) => ({
  type: 'tool-call',
  id,
  name,
  arguments: typeof args === 'string' ? args : JSON.stringify(args),
})

/** 一条 user/message surface 事件（data 就是 UserMessage）。 */
function userEvent(...texts) {
  return { type: 'user/message', data: { role: 'user', content: texts.map(text) } }
}

/** 一条 assistant/message surface 事件（content 在 data.message.content）。 */
function assistantEvent(...content) {
  return { type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content } } }
}

/** 一条 tool/result surface 事件（content 在 data.message.content）。 */
function toolResultEvent(toolCallId, content, isError = false) {
  return {
    type: 'tool/result',
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'tool',
        toolCallId,
        isError,
        content: Array.isArray(content) ? content : [text(content)],
      },
    },
  }
}

/** 工具执行面；session_read 不需要调用会话，只需要 signal。 */
function exec(signal) {
  return { agent: { session: { id: 'caller' } }, signal: signal ?? new AbortController().signal }
}

/**
 * 假宿主：服务表 + 可手动触发的 session/event 与 agent/disposed 订阅。
 * @param options.events - 初始 `{ [sessionId]: events[] }`（数组可继续 push，读取时现取）。
 * @param options.agents - `[id, agent]` 对；默认无 Agent（冷会话）。
 * @param options.sessions - `[id, session]` 对；默认无 live 会话。
 * @param options.services - 覆盖任意服务。
 * @param options.readSurface - 覆盖读取实现。
 * @param options.defaults - 配置页默认值；`defaultsError` 让 defaults() 抛错。
 * @param options.withDisposed - false 时不提供 onAgentDisposed（旧装配/可选面）。
 */
function makeHost(options = {}) {
  const state = {
    surfaces: [],
    defaultsCalls: 0,
    offSessionCalls: 0,
    offDisposedCalls: 0,
    eventListeners: new Set(),
    disposedListeners: new Set(),
    events: { ...(options.events ?? {}) },
  }
  const agents = new Map(options.agents ?? [])
  const sessions = new Map(options.sessions ?? [])
  const sessionQuery = {
    async readSurface(id) {
      state.surfaces.push(id)
      if (typeof options.readSurface === 'function') return options.readSurface(id, state)
      const events = state.events[id]
      if (events === undefined) {
        throw Object.assign(new Error(`session "${id}" not found`), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      }
      return { session: { id }, inheritedEventCount: 0, capturedThroughSeq: events.length, events }
    },
  }
  const services = {
    sessionQuery,
    agents: { get: id => agents.get(id) },
    sessions: { get: id => sessions.get(id) },
    ...options.services,
  }
  const host = {
    get: name => services[name],
    onSessionEvent(listener) {
      state.eventListeners.add(listener)
      return () => {
        state.eventListeners.delete(listener)
        state.offSessionCalls += 1
      }
    },
    defaults() {
      state.defaultsCalls += 1
      if (options.defaultsError !== undefined) throw options.defaultsError
      return options.defaults ?? {}
    },
  }
  if (options.withDisposed !== false) {
    host.onAgentDisposed = (listener) => {
      state.disposedListeners.add(listener)
      return () => {
        state.disposedListeners.delete(listener)
        state.offDisposedCalls += 1
      }
    }
  }
  const emitSessionEvent = (sessionId, event) => {
    for (const listener of [...state.eventListeners]) listener({ id: sessionId }, event)
  }
  const emitDisposed = (sessionId) => {
    for (const listener of [...state.disposedListeners]) listener({ session: { id: sessionId } })
  }
  const tool = createSessionReadTool(host)
  return { host, tool, state, agents, sessions, emitSessionEvent, emitDisposed }
}

/** 运行中的目标：running + 空队列 + live 会话。 */
function runningHarness(events = [userEvent('开始')], extra = {}) {
  return makeHost({
    events: { s1: events },
    agents: [['s1', { status: 'running', inbox: { nextTurn: [] } }]],
    sessions: [['s1', { id: 's1' }]],
    ...extra,
  })
}

test('工具定义：名称、并发安全、参数面与 output schema 门禁', () => {
  const { tool } = makeHost()
  assert.equal(tool.name, 'session_read')
  assert.equal(tool.isConcurrencySafe(), true)
  assert.equal(tool.parameters.type, 'object')
  assert.equal(tool.parameters.additionalProperties, false)
  assert.deepEqual(tool.parameters.required, ['session_id'])
  assert.deepEqual(Object.keys(tool.parameters.properties).sort(), [
    'limit', 'mode', 'session_id', 'timeout_ms', 'wait',
  ])
  assert.deepEqual(tool.parameters.properties.mode.enum, ['body', 'full'])
  assert.equal(tool.parameters.properties.limit.type, 'integer')
  assert.equal(tool.parameters.properties.timeout_ms.type, 'integer')
  assert.equal(tool.parameters.properties.wait.type, 'boolean')
  assertHostOutputSchema(tool.output?.schema, 'session_read')
  assert.match(tool.description, /^按正文或完整模式读取指定会话的最近消息/)
  assert.match(tool.description, /session_list 不列子代理与归档会话/)
  assert.match(tool.description, /只读，不唤醒目标/)
  const value = {
    session_id: 's1',
    status: 'cold',
    waited: false,
    timed_out: false,
    mode: 'body',
    messages: [],
    last_assistant_text: null,
    truncated: false,
  }
  assert.deepEqual(tool.output.render({}, value), [{ type: 'text', text: JSON.stringify(value) }])
})

test('参数校验：缺 session_id、空白/非字符串、未知字段与非法值都报 SESSION_READ_INVALID_ARGS 且不触达读取', async () => {
  const { tool, state } = makeHost({ events: { s1: [] } })
  const badArgs = [
    undefined,
    {},
    { session_id: '' },
    { session_id: '   ' },
    { session_id: 42 },
    { session_id: 's1', extra: true },
    { session_id: 's1', limit: 0 },
    { session_id: 's1', limit: 201 },
    { session_id: 's1', limit: 1.5 },
    { session_id: 's1', limit: '10' },
    { session_id: 's1', mode: 'summary' },
    { session_id: 's1', mode: 1 },
    { session_id: 's1', wait: 'yes' },
    { session_id: 's1', timeout_ms: 999 },
    { session_id: 's1', timeout_ms: 600001 },
    { session_id: 's1', timeout_ms: 1000.5 },
    { session_id: 's1', timeout_ms: '1000' },
  ]
  for (const args of badArgs) {
    await assert.rejects(
      () => tool.execute(args, exec()),
      error => error.code === 'SESSION_READ_INVALID_ARGS',
      `应拒绝 ${JSON.stringify(args)}`,
    )
  }
  assert.equal(state.surfaces.length, 0, '参数不合法时不应调用 readSurface')
})

test('参数边界：limit=1/200、timeout_ms=1000/600000 均可接受', async () => {
  const { tool } = makeHost({
    events: { s1: [userEvent('u0'), userEvent('u1'), userEvent('u2')] },
  })
  const wide = await tool.execute(
    { session_id: 's1', limit: 200, mode: 'full', wait: false, timeout_ms: 600000 },
    exec(),
  )
  assert.equal(wide.mode, 'full')
  assert.equal(wide.messages.length, 3)
  const narrow = await tool.execute({ session_id: 's1', limit: 1, timeout_ms: 1000 }, exec())
  assert.equal(narrow.mode, 'body')
  assert.deepEqual(narrow.messages, [{ role: 'user', text: 'u2' }])
})

test('省略 mode/limit 时取配置页默认；defaults 抛错或返回坏值回落 body / 20', async () => {
  const events = {
    s1: [userEvent('u1'), assistantEvent(text('a1')), userEvent('u2'), assistantEvent(text('a2'))],
  }
  let harness = makeHost({ events, defaults: { readMode: 'full', readLimit: 2 } })
  let result = await harness.tool.execute({ session_id: 's1' }, exec())
  assert.equal(result.mode, 'full')
  assert.equal(result.messages.length, 2)
  assert.equal(harness.state.defaultsCalls, 1)

  // 两个都显式给出时不读配置默认值。
  harness = makeHost({ events, defaults: { readMode: 'full', readLimit: 2 } })
  result = await harness.tool.execute({ session_id: 's1', mode: 'body', limit: 1 }, exec())
  assert.equal(result.mode, 'body')
  assert.equal(result.messages.length, 1)
  assert.equal(harness.state.defaultsCalls, 0)

  harness = makeHost({ events, defaultsError: new Error('状态还没加载') })
  result = await harness.tool.execute({ session_id: 's1' }, exec())
  assert.equal(result.mode, 'body')
  assert.equal(result.messages.length, 4)

  harness = makeHost({ events, defaults: { readMode: 'weird', readLimit: 0 } })
  result = await harness.tool.execute({ session_id: 's1' }, exec())
  assert.equal(result.mode, 'body')
  assert.equal(result.messages.length, 4)
})

test('未知会话映射为 SESSION_READ_SESSION_NOT_FOUND，不返回空结果', async () => {
  const { tool, state } = makeHost()
  await assert.rejects(
    () => tool.execute({ session_id: 'missing' }, exec()),
    error => error.code === 'SESSION_READ_SESSION_NOT_FOUND' && /missing/.test(error.message),
  )
  assert.deepEqual(state.surfaces, ['missing'])
})

test('sessionQuery 缺失或 readSurface 非函数报 SESSION_READ_UNAVAILABLE', async () => {
  for (const sessionQuery of [undefined, {}, { readSurface: 'not-a-function' }]) {
    const { tool } = makeHost({ services: { sessionQuery } })
    await assert.rejects(
      () => tool.execute({ session_id: 's1' }, exec()),
      error => error.code === 'SESSION_READ_UNAVAILABLE',
    )
  }
})

test('返回的 session.id 与目标不一致时报 SESSION_READ_SESSION_MISMATCH', async () => {
  for (const session of [{ id: 'other' }, undefined, null, {}]) {
    const { tool } = makeHost({ readSurface: async () => ({ session, events: [] }) })
    await assert.rejects(
      () => tool.execute({ session_id: 's1' }, exec()),
      error => error.code === 'SESSION_READ_SESSION_MISMATCH',
    )
  }
})

test('其它读取错误原样上抛，不伪装成未知会话', async () => {
  const { tool } = makeHost({
    readSurface: async () => {
      throw Object.assign(new Error('会话日志损坏'), { code: 'SESSION_QUERY_CORRUPT_SESSION' })
    },
  })
  await assert.rejects(
    () => tool.execute({ session_id: 's1' }, exec()),
    error => error.code === 'SESSION_QUERY_CORRUPT_SESSION',
  )
})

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
  assert.deepEqual(body.messages.map(message => message.role), ['user', 'assistant', 'assistant'])
  assert.equal(body.messages[0].text, '帮我检查配置')
  assert.equal(
    body.messages[1].text,
    [
      '我来调用工具。',
      '[工具调用] read（描述：读取配置）— 成功',
      '[工具调用] bash — 失败',
      '[工具调用] write（描述：写入结果）— 未返回',
    ].join('\n'),
  )
  assert.equal(body.messages[2].text, '完成了')
  assert.equal(body.last_assistant_text, '完成了')
  // 思考、结果正文、原始参数都不出现在正文模式。
  for (const hidden of ['先看看文件', '配置内容', '命令失败', 'a.txt', 'exit 1']) {
    assert.equal(body.messages.some(message => message.text.includes(hidden)), false, `正文模式不应出现 ${hidden}`)
  }
  assert.equal(body.truncated, false)

  const full = deriveSessionMessages(events, 'full', 20)
  assert.deepEqual(full.messages.map(message => message.role), ['user', 'assistant', 'tool', 'tool', 'assistant'])
  assert.equal(full.messages[0].text, '帮我检查配置')
  assert.equal(
    full.messages[1].text,
    [
      '[思考] 先看看文件',
      '我来调用工具。',
      '[工具调用] read {"path":"a.txt","description":"读取配置"} — 成功',
      '[工具调用] bash {"command":"exit 1"} — 失败',
      '[工具调用] write {"path":"b.txt","description":"写入结果"} — 未返回',
    ].join('\n'),
  )
  assert.equal(full.messages[2].text, '[工具结果 成功]\n配置内容')
  assert.equal(full.messages[3].text, '[工具结果 失败]\n命令失败')
  assert.equal(full.messages[4].text, '完成了')
  assert.equal(full.last_assistant_text, '完成了')
  assert.equal(full.truncated, false)
})

test('正文模式 description：非对象参数、非字符串、空白都省略；多空白压成单空格', () => {
  const events = [assistantEvent(
    toolCall('a', 't1', '{"description":"   "}'),
    toolCall('b', 't2', '{"description":123}'),
    toolCall('c', 't3', 'not-json'),
    toolCall('d', 't4', '[1,2]'),
    toolCall('e', 't5', '{"description":"  多  空格\\n换行  "}'),
  )]
  const lines = deriveSessionMessages(events, 'body', 10).messages[0].text.split('\n')
  assert.deepEqual(lines, [
    '[工具调用] t1 — 未返回',
    '[工具调用] t2 — 未返回',
    '[工具调用] t3 — 未返回',
    '[工具调用] t4 — 未返回',
    '[工具调用] t5（描述：多 空格 换行）— 未返回',
  ])
})

test('完整模式渲染 image/file/未知块且不展开大字段；正文模式忽略非文本块', () => {
  const events = [{
    type: 'user/message',
    data: {
      role: 'user',
      content: [
        text('看图'),
        {
          type: 'image',
          attachment: {
            attachmentId: 'sha256:abc',
            mediaType: 'image/png',
            bytes: 1234,
            width: 800,
            height: 600,
            name: '截图.png',
          },
        },
        { type: 'file', attachment: { attachmentId: 'sha256:def', name: '数据.csv', bytes: 99 } },
        { type: 'tool-addition', toolName: 'web_search' },
        { type: 'future-block', payload: 'x'.repeat(5000) },
      ],
    },
  }]
  const full = deriveSessionMessages(events, 'full', 10)
  const rendered = full.messages[0].text
  const lines = rendered.split('\n')
  assert.equal(lines[0], '看图')
  assert.equal(lines[1], '[image] {"name":"截图.png","mediaType":"image/png","width":800,"height":600,"bytes":1234}')
  assert.equal(lines[2], '[file] {"name":"数据.csv","bytes":99}')
  assert.equal(lines[3], '[tool-addition] {"toolName":"web_search"}')
  assert.match(lines[4], /^\[future-block\] \{/)
  assert.ok(rendered.length < 1200, `未知块不能把大字段展开：实际 ${rendered.length} 字符`)
  assert.equal(rendered.includes('x'.repeat(200)), false, '长字符串值必须被截短')
  assert.equal(full.truncated, false)

  const body = deriveSessionMessages(events, 'body', 10)
  assert.deepEqual(body.messages, [{ role: 'user', text: '看图' }])
})

test('正文模式跳过纯附件用户消息与只有思考的助手消息，不产出空白条占 limit', () => {
  const events = [
    {
      type: 'user/message',
      data: {
        role: 'user',
        content: [{ type: 'image', attachment: { attachmentId: 'sha256:only', mediaType: 'image/png', bytes: 10, width: 1, height: 1 } }],
      },
    },
    { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: '只想不说' }] } } },
    userEvent('有效正文'),
  ]
  const body = deriveSessionMessages(events, 'body', 10)
  assert.deepEqual(body.messages, [{ role: 'user', text: '有效正文' }])
  const full = deriveSessionMessages(events, 'full', 10)
  assert.equal(full.messages.length, 3, '完整模式仍逐条保留附件与思考块')
  assert.match(full.messages[0].text, /^\[image\]/)
})

test('条数：正文模式工具结果不计数，完整模式单独计条；按 limit 切片不算截断', () => {
  const events = [
    userEvent('u1'),
    assistantEvent(text('a1'), toolCall('c1', 'read', '{}')),
    toolResultEvent('c1', 'r1'),
    userEvent('u2'),
    assistantEvent(text('a2')),
  ]
  // 正文模式：u1 / a1 / u2 / a2，四条，工具结果并入 a1 不计条。
  let body = deriveSessionMessages(events, 'body', 10)
  assert.deepEqual(body.messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant'])
  body = deriveSessionMessages(events, 'body', 2)
  assert.deepEqual(body.messages, [
    { role: 'user', text: 'u2' },
    { role: 'assistant', text: 'a2' },
  ])
  assert.equal(body.truncated, false, 'limit 切片不是字符截断')

  // 完整模式：多一条 tool 消息，单独计条。
  let full = deriveSessionMessages(events, 'full', 10)
  assert.deepEqual(full.messages.map(message => message.role), ['user', 'assistant', 'tool', 'user', 'assistant'])
  full = deriveSessionMessages(events, 'full', 3)
  assert.deepEqual(full.messages.map(message => message.role), ['tool', 'user', 'assistant'])
  assert.equal(full.messages[0].text, '[工具结果 成功]\nr1')
  assert.equal(full.truncated, false)

  // limit 大于条数时返回全部。
  assert.equal(deriveSessionMessages(events, 'body', 200).messages.length, 4)
})

test('单条超 8000 字符：截到 8000（含标记）并置 truncated；恰好 8000 不截断', () => {
  const longText = 'a'.repeat(SESSION_READ_MAX_MESSAGE_CHARS + 500)
  const capped = deriveSessionMessages([userEvent(longText)], 'body', 10)
  assert.equal(capped.truncated, true)
  assert.equal(capped.messages[0].text.length, SESSION_READ_MAX_MESSAGE_CHARS)
  assert.ok(capped.messages[0].text.endsWith(SESSION_READ_TRUNCATED_MARKER))
  assert.equal(capped.last_assistant_text, null)

  const exact = deriveSessionMessages([userEvent('b'.repeat(SESSION_READ_MAX_MESSAGE_CHARS))], 'body', 10)
  assert.equal(exact.truncated, false)
  assert.equal(exact.messages[0].text.length, SESSION_READ_MAX_MESSAGE_CHARS)
})

test('总量恰好 50000 不截断；超 50000 从最旧丢消息并置 truncated', () => {
  // 6 × 8000 + 2000 = 50000，逐条未超单条上限。
  const exactEvents = [
    ...Array.from({ length: 6 }, () => userEvent('e'.repeat(8000))),
    userEvent('f'.repeat(2000)),
  ]
  const exact = deriveSessionMessages(exactEvents, 'body', 20)
  assert.equal(exact.truncated, false)
  assert.equal(exact.messages.length, 7)
  const exactTotal = exact.messages.reduce((sum, message) => sum + message.text.length, 0)
  assert.equal(exactTotal, SESSION_READ_MAX_TOTAL_CHARS)

  // 8 × 7000 = 56000 → 丢最旧 1 条后 49000，保留最近七条。
  const overEvents = Array.from({ length: 8 }, (_, index) => userEvent(`${String(index)}${'x'.repeat(6999)}`))
  const over = deriveSessionMessages(overEvents, 'body', 20)
  assert.equal(over.truncated, true)
  assert.equal(over.messages.length, 7)
  assert.equal(over.messages[0].text.startsWith('1'), true)
  assert.equal(over.messages[0].text.length, 7000)
  assert.equal(over.messages.at(-1).text.startsWith('7'), true)
  const total = over.messages.reduce((sum, message) => sum + message.text.length, 0)
  assert.ok(total <= SESSION_READ_MAX_TOTAL_CHARS)

  // 同样的事件按 limit 只取最近三条时不触发总量截断。
  const limited = deriveSessionMessages(overEvents, 'body', 3)
  assert.equal(limited.truncated, false)
  assert.equal(limited.messages.length, 3)
})

test('冷会话 wait:true 也立即读取：waited/timed_out 均 false，不订阅事件', async () => {
  const harness = makeHost({ events: { cold: [userEvent('历史'), assistantEvent(text('答复'))] } })
  const result = await harness.tool.execute({ session_id: 'cold', wait: true, timeout_ms: 5000 }, exec())
  assert.equal(result.status, 'cold')
  assert.equal(result.waited, false)
  assert.equal(result.timed_out, false)
  assert.equal(result.mode, 'body')
  assert.deepEqual(result.messages, [
    { role: 'user', text: '历史' },
    { role: 'assistant', text: '答复' },
  ])
  assert.equal(result.last_assistant_text, '答复')
  assert.deepEqual(harness.state.surfaces, ['cold'])
  assert.equal(harness.state.eventListeners.size, 0)
  assert.equal(harness.state.disposedListeners.size, 0)
  assert.equal(harness.state.offSessionCalls, 0)
})

test('idle 目标立即读取：waited false；有 live 会话但没有 Agent 同样立即读', async () => {
  // 有 Agent 但空闲且无排队。
  let harness = makeHost({
    events: { s1: [userEvent('hi')] },
    agents: [['s1', { status: 'idle', inbox: { nextTurn: [] } }]],
    sessions: [['s1', { id: 's1' }]],
  })
  let result = await harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec())
  assert.equal(result.status, 'idle')
  assert.equal(result.waited, false)
  assert.equal(result.timed_out, false)
  assert.equal(harness.state.eventListeners.size, 0)

  // 有 live 会话、没有 Agent：仍按 idle 报告并立即读。
  harness = makeHost({
    events: { s2: [userEvent('live')] },
    sessions: [['s2', { id: 's2' }]],
  })
  result = await harness.tool.execute({ session_id: 's2', wait: true, timeout_ms: 5000 }, exec())
  assert.equal(result.status, 'idle')
  assert.equal(result.waited, false)
  assert.equal(result.timed_out, false)
  assert.equal(harness.state.eventListeners.size, 0)
})

test('wait:false 时运行中的目标立即读并报告 running', async () => {
  const harness = runningHarness([userEvent('进行中')])
  const result = await harness.tool.execute({ session_id: 's1' }, exec())
  assert.equal(result.status, 'running')
  assert.equal(result.waited, false)
  assert.equal(result.timed_out, false)
  assert.equal(harness.state.eventListeners.size, 0)
  assert.equal(harness.state.disposedListeners.size, 0)
})

test('running：收到 turn/end 且无排队后返回，waited true，并在等待结束后读取最新消息', async () => {
  const harness = runningHarness()
  const pending = harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec())
  // 同步部分已订阅；等待期间不先读取。
  assert.equal(harness.state.eventListeners.size, 1)
  assert.equal(harness.state.disposedListeners.size, 1)
  assert.equal(harness.state.surfaces.length, 0)

  // 其它会话的 turn/end 不能结束等待。
  harness.emitSessionEvent('other', { type: 'turn/end', data: { turn: 1 } })
  // 等待期间追加消息：完成后的读取必须看到它。
  harness.state.events.s1.push(assistantEvent(text('做完了')))
  // 模拟宿主：turn/end 追加时 driver 仍 running，随后在微任务里才翻成 idle。
  harness.emitSessionEvent('s1', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  harness.agents.get('s1').status = 'idle'

  const result = await pending
  assert.equal(result.status, 'idle')
  assert.equal(result.waited, true)
  assert.equal(result.timed_out, false)
  assert.deepEqual(result.messages.map(message => message.text), ['开始', '做完了'])
  assert.equal(result.last_assistant_text, '做完了')
  assert.equal(harness.state.eventListeners.size, 0)
  assert.equal(harness.state.disposedListeners.size, 0)
  assert.equal(harness.state.offSessionCalls, 1)
  assert.equal(harness.state.offDisposedCalls, 1)
})

test('turn/end 到达时状态已空闲：立即收尾', async () => {
  const harness = runningHarness([userEvent('x')])
  const pending = harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec())
  harness.agents.get('s1').status = 'idle'
  harness.emitSessionEvent('s1', { type: 'turn/end', data: { turn: 1 } })
  const result = await pending
  assert.equal(result.status, 'idle')
  assert.equal(result.waited, true)
  assert.equal(result.timed_out, false)
})

test('有排队下一轮：首轮 turn/end 不结束，第二轮 turn/end 且空闲后才返回', async () => {
  const harness = makeHost({
    events: { s1: [userEvent('第一轮'), assistantEvent(text('第一轮答复'))] },
    agents: [['s1', { status: 'running', inbox: { nextTurn: [{ id: 'queued-1' }] } }]],
    sessions: [['s1', { id: 's1' }]],
  })
  let resolved = false
  const pending = harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec()).then((value) => {
    resolved = true
    return value
  })
  const agent = harness.agents.get('s1')

  // 第一轮 turn/end：状态仍 running，队列里还排着下一轮 → 不能收尾。
  harness.emitSessionEvent('s1', { type: 'turn/end', data: { turn: 1 } })
  await delay(20)
  assert.equal(resolved, false, '有排队下一轮时第一轮结束不能结束等待')
  assert.equal(harness.state.eventListeners.size, 1)

  // 第二轮开始：队列被取走，driver 仍 running；第二轮结束随后翻 idle。
  agent.inbox.nextTurn = []
  harness.state.events.s1.push(userEvent('第二轮'), assistantEvent(text('第二轮答复')))
  harness.emitSessionEvent('s1', { type: 'turn/end', data: { turn: 2 } })
  queueMicrotask(() => {
    agent.status = 'idle'
  })
  const result = await pending
  assert.equal(result.status, 'idle')
  assert.equal(result.waited, true)
  assert.equal(result.timed_out, false)
  assert.deepEqual(result.messages.map(message => message.text), [
    '第一轮', '第一轮答复', '第二轮', '第二轮答复',
  ])
  assert.equal(result.last_assistant_text, '第二轮答复')
  assert.equal(harness.state.eventListeners.size, 0)
  assert.equal(harness.state.disposedListeners.size, 0)
})

test('status 空闲但队列里排着下一轮：仍进入等待，turn/end 后空闲才返回', async () => {
  const harness = makeHost({
    events: { s1: [userEvent('排队')] },
    agents: [['s1', { status: 'idle', inbox: { nextTurn: [{ id: 'queued' }] } }]],
    sessions: [['s1', { id: 's1' }]],
  })
  const pending = harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec())
  assert.equal(harness.state.eventListeners.size, 1, '有排队下一轮时不能立即读')
  assert.equal(harness.state.surfaces.length, 0)
  const agent = harness.agents.get('s1')
  agent.status = 'running'
  agent.inbox.nextTurn = []
  harness.emitSessionEvent('s1', { type: 'turn/end', data: { turn: 1 } })
  queueMicrotask(() => {
    agent.status = 'idle'
  })
  const result = await pending
  assert.equal(result.status, 'idle')
  assert.equal(result.waited, true)
  assert.equal(result.timed_out, false)
  assert.equal(harness.state.eventListeners.size, 0)
})

test('等待超时：返回已有消息，timed_out true，status 仍 running，订阅与定时器清理', async () => {
  const harness = runningHarness([userEvent('开始')])
  const pending = harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 1000 }, exec())
  assert.equal(harness.state.eventListeners.size, 1)
  harness.state.events.s1.push(assistantEvent(text('进行中的输出')))
  const result = await pending
  assert.equal(result.status, 'running')
  assert.equal(result.waited, true)
  assert.equal(result.timed_out, true)
  assert.deepEqual(result.messages.map(message => message.text), ['开始', '进行中的输出'])
  assert.equal(result.last_assistant_text, '进行中的输出')
  assert.equal(result.truncated, false)
  assert.equal(harness.state.eventListeners.size, 0)
  assert.equal(harness.state.disposedListeners.size, 0)
  assert.equal(harness.state.offSessionCalls, 1)
  assert.equal(harness.state.offDisposedCalls, 1)
})

test('等待期间 signal 中止：清理订阅/定时器并 reject，不再读取', async () => {
  const harness = runningHarness([userEvent('x')])
  const controller = new AbortController()
  const pending = harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec(controller.signal))
  assert.equal(harness.state.eventListeners.size, 1)
  controller.abort()
  await assert.rejects(
    pending,
    error => error.name === 'AbortError' || error.code === 'SESSION_READ_ABORTED',
  )
  assert.equal(harness.state.eventListeners.size, 0)
  assert.equal(harness.state.disposedListeners.size, 0)
  assert.equal(harness.state.surfaces.length, 0, '中止后不应再读取会话')
})

test('已中止的 signal 在读取前直接 reject', async () => {
  const harness = runningHarness([userEvent('x')])
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => harness.tool.execute({ session_id: 's1', wait: true }, exec(controller.signal)),
    error => error.name === 'AbortError',
  )
  assert.equal(harness.state.eventListeners.size, 0)
  assert.equal(harness.state.surfaces.length, 0)
})

test('等待期间目标 Agent 被销毁：提前结束等待并读取当前状态', async () => {
  const harness = makeHost({
    events: { s1: [userEvent('半路'), assistantEvent(text('做了一半'))] },
    agents: [['s1', { status: 'running', inbox: { nextTurn: [] } }]],
    sessions: [['s1', { id: 's1' }]],
  })
  const pending = harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec())
  // 别的会话销毁不能结束等待。
  harness.emitDisposed('other')
  await delay(10)
  assert.equal(harness.state.surfaces.length, 0)

  harness.agents.delete('s1')
  harness.sessions.delete('s1')
  harness.emitDisposed('s1')
  const result = await pending
  assert.equal(result.status, 'cold')
  assert.equal(result.waited, true)
  assert.equal(result.timed_out, false)
  assert.deepEqual(result.messages.map(message => message.text), ['半路', '做了一半'])
  assert.equal(result.last_assistant_text, '做了一半')
  assert.equal(harness.state.eventListeners.size, 0)
  assert.equal(harness.state.disposedListeners.size, 0)
})

test('宿主没有 onAgentDisposed 时：Agent 不存在的 turn/end 也能收尾', async () => {
  const harness = makeHost({
    events: { s1: [userEvent('x')] },
    agents: [['s1', { status: 'running', inbox: { nextTurn: [] } }]],
    sessions: [['s1', { id: 's1' }]],
    withDisposed: false,
  })
  assert.equal(harness.host.onAgentDisposed, undefined)
  const pending = harness.tool.execute({ session_id: 's1', wait: true, timeout_ms: 5000 }, exec())
  assert.equal(harness.state.disposedListeners.size, 0)
  harness.agents.delete('s1')
  harness.emitSessionEvent('s1', { type: 'turn/end', data: { turn: 1 } })
  const result = await pending
  assert.equal(result.status, 'idle', 'Agent 没了但 live 会话还在 → idle')
  assert.equal(result.waited, true)
  assert.equal(result.timed_out, false)
  assert.equal(harness.state.eventListeners.size, 0)
})

test('last_assistant_text：取最终结果最后一条助手的纯正文，不含工具调用行与思考；无正文为 null', () => {
  // 正文模式：最后助手带工具调用行，只取正文。
  const bodyEvents = [
    userEvent('问'),
    assistantEvent(text('阶段一'), toolCall('c1', 'read', { description: '读文件' })),
    toolResultEvent('c1', '内容'),
    assistantEvent(text('阶段二'), toolCall('c2', 'write', '{}')),
  ]
  assert.equal(deriveSessionMessages(bodyEvents, 'body', 20).last_assistant_text, '阶段二')

  // 完整模式：最后助手带思考与工具调用，只取 text 块；多个 text 块换行拼接。
  const fullEvents = [
    userEvent('问'),
    assistantEvent(reasoning('想一想'), text('第一段'), toolCall('c1', 'read', '{}'), text('第二段')),
  ]
  assert.equal(deriveSessionMessages(fullEvents, 'full', 20).last_assistant_text, '第一段\n第二段')

  // 没有助手消息 → null。
  assert.equal(deriveSessionMessages([userEvent('只有用户')], 'body', 20).last_assistant_text, null)

  // 最后助手只有思考/工具调用、没有正文 → null（不拿上一轮的正文顶替）。
  const noText = deriveSessionMessages([
    userEvent('问'),
    assistantEvent(text('有正文')),
    assistantEvent(reasoning('只想'), toolCall('c1', 'read', '{}')),
  ], 'full', 20)
  assert.equal(noText.last_assistant_text, null)

  // 完整模式 limit=1 且最后一条是工具结果：最终结果里没有助手消息 → null。
  const toolTail = [
    userEvent('问'),
    assistantEvent(text('答案'), toolCall('c1', 'read', '{}')),
    toolResultEvent('c1', '结果'),
  ]
  const tail = deriveSessionMessages(toolTail, 'full', 1)
  assert.equal(tail.messages.length, 1)
  assert.equal(tail.messages[0].role, 'tool')
  assert.equal(tail.last_assistant_text, null)

  // 助手正文超长时同步截到 8000 并带标记。
  const longText = 'z'.repeat(SESSION_READ_MAX_MESSAGE_CHARS + 100)
  const capped = deriveSessionMessages([userEvent('问'), assistantEvent(text(longText))], 'body', 20)
  assert.equal(capped.truncated, true)
  assert.equal(capped.messages[1].text.length, SESSION_READ_MAX_MESSAGE_CHARS)
  assert.equal(capped.last_assistant_text.length, SESSION_READ_MAX_MESSAGE_CHARS)
  assert.ok(capped.last_assistant_text.endsWith(SESSION_READ_TRUNCATED_MARKER))
})
