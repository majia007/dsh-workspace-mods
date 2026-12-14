// session_send：来源头、mode 透传、自环/限流/服务缺失的拒绝，以及 prompt 失败包装。
// 假 ctx 只证明「在期望时机调了期望服务」，真正的投递语义（steer/queue 边界）以宿主实测为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { executeSessionSend } from '../src/host/session-send.ts'

/** 调用方会话（主会话）。 */
function caller(over = {}) {
  return { id: 'caller', header: { origin: 'root' }, ...over }
}

/** 工具执行面。 */
function exec(session = caller()) {
  return { agent: { session }, signal: new AbortController().signal }
}

/** 假宿主：记录 prompt 调用，默认放行限流。 */
function makeHost(over = {}) {
  const calls = []
  const services = {
    sessionController: {
      prompt: async (request, signal) => {
        calls.push({ request, signal })
        return { accepted: true }
      },
    },
    ...over.services,
  }
  return {
    calls,
    host: {
      get: name => services[name],
      checkLimit: over.checkLimit ?? (() => ({ ok: true })),
    },
  }
}

test('正常发送：默认 steer，正文带来源头，requestId 非空', async () => {
  const { calls, host } = makeHost()
  const result = await executeSessionSend(host, { session_id: 'target', text: ' 你好 ' }, exec())
  assert.equal(result.accepted, true)
  assert.equal(result.target_session_id, 'target')
  assert.equal(result.mode, 'steer')
  assert.equal(calls.length, 1)
  const { request } = calls[0]
  assert.equal(request.sessionId, 'target')
  assert.equal(request.mode, 'steer')
  assert.equal(request.content[0].type, 'text')
  assert.equal(request.content[0].text, '[来自会话 caller]\n你好')
  assert.match(request.requestId, /^[0-9a-f-]{36}$/)
})

test('mode=queue 原样透传', async () => {
  const { calls, host } = makeHost()
  await executeSessionSend(host, { session_id: 'target', text: '排队', mode: 'queue' }, exec())
  assert.equal(calls[0].request.mode, 'queue')
})

test('拒绝发给自己', async () => {
  const { calls, host } = makeHost()
  await assert.rejects(
    () => executeSessionSend(host, { session_id: 'caller', text: 'hi' }, exec()),
    error => error.code === 'SESSION_SEND_SELF_TARGET',
  )
  assert.equal(calls.length, 0)
})

test('子代理也能调用：不按 origin 拦截', async () => {
  const { calls, host } = makeHost()
  const result = await executeSessionSend(
    host,
    { session_id: 'target', text: 'hi' },
    exec(caller({ header: { origin: 'subagent' } })),
  )
  assert.equal(result.accepted, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].request.content[0].text, '[来自会话 caller]\nhi')
})

test('目标已归档时拒绝投递，且不占限流记账', async () => {
  let limitCalls = 0
  const { calls, host } = makeHost({
    services: { workspaceRegistry: { archivedSessionIds: ['target'] } },
    checkLimit: () => { limitCalls += 1; return { ok: true } },
  })
  await assert.rejects(
    () => executeSessionSend(host, { session_id: 'target', text: '   ' }, exec()),
    error => error.code === 'SESSION_SEND_INVALID_ARGS',
  )
  await assert.rejects(
    () => executeSessionSend(host, { session_id: 'target', text: 'hi' }, exec()),
    error => error.code === 'SESSION_SEND_ARCHIVED',
  )
  assert.equal(calls.length, 0)
  assert.equal(limitCalls, 0)
})

test('限流拒绝时不再投递，错误说明窗口与上限', async () => {
  const { calls, host } = makeHost({ checkLimit: () => ({ ok: false, windowSeconds: 60, maxMessages: 30 }) })
  await assert.rejects(
    () => executeSessionSend(host, { session_id: 'target', text: 'hi' }, exec()),
    error => error.code === 'SESSION_SEND_LOOP_SUSPECTED' && /60 秒内已互发 30 条/.test(error.message),
  )
  assert.equal(calls.length, 0)
})

test('sessionController 缺失给可用性错误', async () => {
  const { host } = makeHost({ services: { sessionController: undefined } })
  await assert.rejects(
    () => executeSessionSend(host, { session_id: 'target', text: 'hi' }, exec()),
    error => error.code === 'SESSION_SEND_UNAVAILABLE',
  )
})

test('prompt 抛错被包装成 SESSION_SEND_FAILED，保留原文', async () => {
  const { host } = makeHost({
    services: {
      sessionController: { prompt: async () => { throw new Error('session/not-found') } },
    },
  })
  await assert.rejects(
    () => executeSessionSend(host, { session_id: 'target', text: 'hi' }, exec()),
    error => error.code === 'SESSION_SEND_FAILED' && /session\/not-found/.test(error.message),
  )
})

test('空正文与非法 mode 被拒绝', async () => {
  const { host } = makeHost()
  await assert.rejects(
    () => executeSessionSend(host, { session_id: 'target', text: '   ' }, exec()),
    error => error.code === 'SESSION_SEND_INVALID_ARGS',
  )
  await assert.rejects(
    () => executeSessionSend(host, { session_id: 'target', text: 'hi', mode: 'now' }, exec()),
    error => error.code === 'SESSION_SEND_INVALID_ARGS',
  )
})
