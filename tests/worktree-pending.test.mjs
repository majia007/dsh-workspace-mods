import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clearPendingWorktree,
  getPendingWorktree,
  guideTextFor,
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

test('待引导意图：下一条 prompt 追加指引块、只消费一次、原消息照常发', async () => {
  const { service, face, prompts } = fakeSessions()
  const restore = installPendingPromptTrigger(service, {
    guideText: guideTextFor,
    note: () => {},
  })
  service.retain('s1')
  setPendingWorktree('s1', { sources: ['D:/repo'], name: 'dev' })
  await face.prompt([{ type: 'text', text: '你好' }], 'queue')
  assert.equal(prompts.length, 1, '消息照常发')
  assert.equal(prompts[0][0].length, 2, '指引作为独立文本块追加')
  assert.match(prompts[0][0][1].text, /分支 dev/)
  assert.match(prompts[0][0][1].text, /session_worktree/)
  assert.equal(getPendingWorktree('s1'), undefined, '指引后意图应被清掉')
  await face.prompt([{ type: 'text', text: '第二条' }], 'queue')
  assert.equal(prompts[1][0].length, 1, '第二条不再带指引')
  restore()
})

test('分支名留空：指引改为先向用户确认分支名', async () => {
  const { service, face, prompts } = fakeSessions()
  const restore = installPendingPromptTrigger(service, {
    guideText: guideTextFor,
    note: () => {},
  })
  service.retain('s1')
  setPendingWorktree('s1', { sources: ['D:/repo', 'D:/api'] })
  await face.prompt([{ type: 'text', text: '开始' }], 'queue')
  const guide = prompts[0][0].at(-1).text
  assert.match(guide, /先向用户确认分支名/)
  assert.match(guide, /D:\/repo/)
  assert.match(guide, /D:\/api/)
  restore()
})

test('没有意图时不拦截 prompt', async () => {
  const { service, face, prompts } = fakeSessions()
  let calls = 0
  const restore = installPendingPromptTrigger(service, {
    guideText: (pending) => { calls += 1; return guideTextFor(pending) },
    note: () => {},
  })
  service.retain('s1')
  await face.prompt([{ type: 'text', text: '你好' }], 'queue')
  assert.equal(calls, 0)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0][0].length, 1)
  restore()
})

test('指引拼装失败：意图仍被消费、消息照常发（不重试）', async () => {
  const { service, face, prompts } = fakeSessions()
  const restore = installPendingPromptTrigger(service, {
    guideText: () => { throw new Error('boom') },
    note: () => {},
  })
  service.retain('s1')
  setPendingWorktree('s1', { sources: ['D:/repo'] })
  await face.prompt([{ type: 'text', text: '你好' }], 'queue')
  assert.equal(prompts.length, 1)
  assert.equal(getPendingWorktree('s1'), undefined)
  restore()
  clearPendingWorktree('s1')
})
