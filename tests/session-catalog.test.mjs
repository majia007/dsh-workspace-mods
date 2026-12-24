// 共享目录 guidance（workspace-mods:session-catalog）：按 available 工具分支动态渲染与异步预取缓存。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionCatalogGuidance } from '../src/host/session-catalog.ts'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

function makeGuidance() {
  let presetLists = 0
  const services = {
    agentPresets: {
      async list() {
        presetLists += 1
        return [{ id: 'standard', name: '标准', order: 1 }]
      },
    },
    sessionContextProfiles: {
      protocolVersion: 1,
      listProfiles: () => [{ id: 'prof-a', name: '档位甲' }, { id: 'none', name: '无' }],
      assign() {}, release() {}, assignmentOf: () => null, currentProfileOf: () => null,
    },
  }
  const guidance = createSessionCatalogGuidance({
    get: name => services[name],
    subagents: () => ({ identityFallback: 'auto', items: [{ name: 'reviewer', description: { mode: 'none' } }] }),
  })
  return { guidance, get presetLists() { return presetLists } }
}

test('session-catalog：空名单不渲染；update 不触发预设预取；按三工具分支拼行且同场不重复', async () => {
  const ctx = makeGuidance()
  assert.equal(ctx.guidance.text([]), '')

  // update 单独在场只出档位行、不拉预设
  const updateOnly = ctx.guidance.text(['session_update'])
  assert.match(updateOnly, /prof-a/)
  assert.doesNotMatch(updateOnly, /standard|reviewer/)
  await tick()
  assert.equal(ctx.presetLists, 0)

  // create 在场触发一次预设预取并缓存
  ctx.guidance.text(['session_create'])
  await tick()
  assert.equal(ctx.presetLists, 1)

  const createOnly = ctx.guidance.text(['session_create'])
  assert.match(createOnly, /standard/)
  assert.match(createOnly, /prof-a/)
  assert.doesNotMatch(createOnly, /reviewer/)

  const spawnOnly = ctx.guidance.text(['session_spawn'])
  assert.match(spawnOnly, /reviewer/)
  assert.match(spawnOnly, /standard/)
  assert.match(spawnOnly, /prof-a/)

  const all = ctx.guidance.text(['session_create', 'session_spawn', 'session_update'])
  for (const marker of ['reviewer', 'standard', 'prof-a']) {
    assert.equal(all.split(marker).length - 1, 1, `${marker} 只能出现一次`)
  }
})
