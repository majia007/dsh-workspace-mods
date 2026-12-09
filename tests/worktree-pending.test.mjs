import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clearPendingWorktree,
  getPendingWorktree,
  installPendingPromptTrigger,
  setPendingWorktree,
} from '../src/client/profiles/worktree-pending.ts'

/** 假 sessions 服务：retain 返回一个带共享 session face 的引用。 */
function fakeSessions() {
  const prompts = []
  const face = {
    async prompt(...args) {
      prompts.push(args)
      return { ok: true, value: { accepted: true } }
    },
  }
  const reference = { sessionId: 's1', binding: { session: face } }
  const service = { retain: () => reference }
  return { service, face, prompts }
}

test('待创建意图：prompt 前创建一次、随后放行消息', async () => {
  const { service, face, prompts } = fakeSessions()
  const created = []
  const restore = installPendingPromptTrigger(service, {
    create: async (sessionId, pending) => {
      created.push({ sessionId, pending })
      return null
    },
    note: () => {},
  })
  service.retain('s1')
  setPendingWorktree('s1', { sources: ['D:/repo'], name: 'dev' })
  await face.prompt([], 'queue')
  assert.equal(created.length, 1)
  assert.equal(created[0].sessionId, 's1')
  assert.equal(created[0].pending.name, 'dev')
  assert.equal(getPendingWorktree('s1'), undefined, '创建后意图应被清掉')
  assert.equal(prompts.length, 1, '消息照常发')
  restore()
})

test('创建失败：意图放回去，消息照常发', async () => {
  const { service, face } = fakeSessions()
  const restore = installPendingPromptTrigger(service, {
    create: async () => 'boom',
    note: () => {},
  })
  service.retain('s1')
  setPendingWorktree('s1', { sources: ['D:/repo'] })
  await face.prompt([], 'queue')
  assert.deepEqual(getPendingWorktree('s1')?.sources, ['D:/repo'])
  restore()
  clearPendingWorktree('s1')
})

test('没有意图时不拦截 prompt', async () => {
  const { service, face, prompts } = fakeSessions()
  let calls = 0
  const restore = installPendingPromptTrigger(service, {
    create: async () => { calls += 1; return null },
    note: () => {},
  })
  service.retain('s1')
  await face.prompt([], 'queue')
  assert.equal(calls, 0)
  assert.equal(prompts.length, 1)
  restore()
})
