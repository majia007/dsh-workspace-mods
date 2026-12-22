/**
 * 共享目录 guidance（workspace-mods:session-catalog）的单测：正文按 available（当前作用域
 * 能解析到的本节工具）分支——具名子代理目录只在 session_spawn 在场时出，预设目录只在
 * create/spawn 在场时出（update 不能设预设），档位目录任一在场都出。
 *
 * 假服务只覆盖渲染面；宿主同名 section 的合并与 available 口径以 checkout 的 tools
 * contracts 为准，真机以安装后实测为准。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionCatalogGuidance } from '../src/host/session-catalog.ts'
import { createSessionCreateTool } from '../src/host/session-create.ts'
import { createSubagentCreateTool } from '../src/host/subagent-create.ts'
import { createSessionUpdateTool } from '../src/host/session-update.ts'

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

function profileService() {
  return {
    protocolVersion: 1,
    listProfiles() {
      return [
        { id: 'prof-a', name: '档位甲' },
        { id: 'none', name: '无' },
      ]
    },
    assign() {},
    release() {},
    assignmentOf() { return null },
    currentProfileOf() { return null },
  }
}

function makeGuidance(options = {}) {
  const calls = { presetLists: 0 }
  const services = {
    agentPresets: {
      async list() {
        calls.presetLists += 1
        return [{ id: 'standard', name: '标准', order: 1 }]
      },
    },
    sessionContextProfiles: profileService(),
    ...options.services,
  }
  const guidance = createSessionCatalogGuidance({
    get: (name) => services[name],
    subagents: () => ({
      identityFallback: 'auto',
      items: [{ name: 'reviewer', description: { mode: 'none' } }],
    }),
  })
  return { guidance, calls }
}

function occurrences(text, marker) {
  return text.split(marker).length - 1
}

test('session-catalog：名单为空时不渲染', async () => {
  const { guidance } = makeGuidance()
  assert.equal(guidance.text([]), '')
})

test('session-catalog：按 available 分支拼行（具名只对 spawn、预设不对 update）', async () => {
  const { guidance, calls } = makeGuidance()
  // 预设目录异步预取：先热一次缓存（create 在场触发拉取）。
  guidance.text(['session_create'])
  await tick()
  assert.equal(calls.presetLists, 1)

  const createOnly = guidance.text(['session_create'])
  assert.match(createOnly, /standard/)
  assert.match(createOnly, /prof-a/)
  assert.doesNotMatch(createOnly, /reviewer/)

  const spawnOnly = guidance.text(['session_spawn'])
  assert.match(spawnOnly, /reviewer/)
  assert.match(spawnOnly, /standard/)
  assert.match(spawnOnly, /prof-a/)

  const updateOnly = guidance.text(['session_update'])
  assert.match(updateOnly, /prof-a/)
  assert.doesNotMatch(updateOnly, /standard|reviewer/)
})

test('session-catalog：update 单独在场不拉预设目录', async () => {
  const { guidance, calls } = makeGuidance()
  assert.match(guidance.text(['session_update']), /prof-a/)
  await tick()
  assert.equal(calls.presetLists, 0)
})

test('session-catalog：三工具同场时每行只出现一次', async () => {
  const { guidance } = makeGuidance()
  guidance.text(['session_create', 'session_spawn', 'session_update'])
  await tick()
  const all = guidance.text(['session_create', 'session_spawn', 'session_update'])
  assert.equal(occurrences(all, 'reviewer'), 1)
  assert.equal(occurrences(all, 'standard'), 1)
  assert.equal(occurrences(all, 'prof-a'), 1)
})

test('session-catalog：注入的同一对象被三工具工厂原样声明', async () => {
  const { guidance } = makeGuidance()
  const base = { get: () => undefined }
  const created = createSessionCreateTool({
    ...base,
    sessionCatalogGuidance: guidance,
    workgroups: { state: () => ({ profiles: [] }), bind: () => ({ ok: true }) },
  })
  const spawned = createSubagentCreateTool({
    ...base,
    sessionCatalogGuidance: guidance,
    subagents: () => ({ identityFallback: 'auto', items: [] }),
    rememberSession() {},
    forgetSession() {},
    setSessionName() {},
  })
  const updated = createSessionUpdateTool({ ...base, sessionCatalogGuidance: guidance })
  assert.equal(created.guidance, guidance)
  assert.equal(spawned.guidance, guidance)
  assert.equal(updated.guidance, guidance)
})

test('session-catalog：session_update 工厂自带 guidance 且只出档位行', async () => {
  const services = { sessionContextProfiles: profileService() }
  const updated = createSessionUpdateTool({ get: (name) => services[name] })
  const text = updated.guidance.text(['session_update'])
  assert.match(text, /prof-a/)
  assert.doesNotMatch(text, /standard|reviewer/)
})
