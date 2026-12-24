// session_send 核心边界：来源头与 mode 透传、禁止发给自己、归档拒绝先于限流记账、限流拒绝与参数校验。
import test from 'node:test'
import assert from 'node:assert/strict'
import { executeSessionSend } from '../src/host/session-send.ts'

const exec = (origin = 'root') => ({
  agent: { session: { id: 'caller', header: { origin } } },
  signal: new AbortController().signal,
})

function makeHost(over = {}) {
  const calls = []
  const services = {
    sessionController: { prompt: async (request) => { calls.push(request); return { accepted: true } } },
    ...over.services,
  }
  return {
    calls,
    host: { get: name => services[name], checkLimit: over.checkLimit ?? (() => ({ ok: true })) },
  }
}

test('来源头格式、默认 steer 与 mode=queue 透传，子代理同样允许调用', async () => {
  const { calls, host } = makeHost()
  const res = await executeSessionSend(host, { session_id: 'target', text: ' 你好 ' }, exec('subagent'))
  assert.equal(res.accepted, true)
  assert.equal(calls[0].mode, 'steer')
  assert.equal(calls[0].content[0].text, '[来自会话 caller]\n你好')

  await executeSessionSend(host, { session_id: 'target', text: '排队', mode: 'queue' }, exec())
  assert.equal(calls[1].mode, 'queue')
})

test('拒绝自发、参数非法与限流超限；目标归档在限流记账前拒绝', async () => {
  let limitCalls = 0
  const { calls, host } = makeHost({
    services: { workspaceRegistry: { archivedSessionIds: ['archived-target'] } },
    checkLimit: () => { limitCalls += 1; return { ok: true } },
  })
  await assert.rejects(executeSessionSend(host, { session_id: 'caller', text: 'hi' }, exec()), e => e.code === 'SESSION_SEND_SELF_TARGET')
  await assert.rejects(executeSessionSend(host, { session_id: 't', text: '   ' }, exec()), e => e.code === 'SESSION_SEND_INVALID_ARGS')
  await assert.rejects(executeSessionSend(host, { session_id: 't', text: 'hi', mode: 'now' }, exec()), e => e.code === 'SESSION_SEND_INVALID_ARGS')
  await assert.rejects(executeSessionSend(host, { session_id: 'archived-target', text: 'hi' }, exec()), e => e.code === 'SESSION_SEND_ARCHIVED')
  assert.equal(limitCalls, 0, '参数非法、自发与归档拒绝均不得消耗限流配额')
  assert.equal(calls.length, 0)

  const limited = makeHost({ checkLimit: () => ({ ok: false, windowSeconds: 60, maxMessages: 30 }) })
  await assert.rejects(
    executeSessionSend(limited.host, { session_id: 'target', text: 'hi' }, exec()),
    e => e.code === 'SESSION_SEND_LOOP_SUSPECTED',
  )
  assert.equal(limited.calls.length, 0)
})
