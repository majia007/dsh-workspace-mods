// 子代理配置/会话登记的 Host 运行时写入与读取：落盘、坏值拒绝、有界登记与跨实例跟盘。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createProfileRuntime } from '../src/host/runtime.ts'
import { createProfileStore } from '../src/host/state-store.ts'
import { normalizeProfileState } from '../src/host/profiles.ts'
import { SUBAGENT_SESSION_LIMIT } from '../src/subagent-config.ts'

function makeCtx() {
  return {
    get: () => undefined,
    sandboxPolicy: { registerWritableRoot: () => () => {} },
  }
}

async function withTempHome(run) {
  const home = await mkdtemp(join(tmpdir(), 'dshwm-subagents-'))
  const previous = process.env['DSH_HOME']
  process.env['DSH_HOME'] = home
  try {
    await run(home)
  } finally {
    if (previous === undefined) delete process.env['DSH_HOME']
    else process.env['DSH_HOME'] = previous
    await rm(home, { recursive: true, force: true })
  }
}

function record(index, over = {}) {
  return {
    injectAgentsMd: index % 2 === 0,
    identity: { mode: 'auto', source: 'default' },
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    ...over,
  }
}

test('saveSubagents：合法配置落盘并可被另一实例读到；非法值不落盘', async () => {
  await withTempHome(async (home) => {
    const notes = []
    const a = createProfileStore((source, error) => notes.push({ source, error }))
    a.load()
    const rtA = createProfileRuntime(makeCtx(), a, (source, error) => notes.push({ source, error }))
    const payload = {
      identityFallback: 'none',
      items: [{ name: '审查员', preset: 'standard', route: { provider: 'deepseek', model: 'chat' }, injectAgentsMd: false, contextProfile: 'full', description: { mode: 'custom', text: '你是代码审查员。' } }],
    }
    const saved = rtA.saveSubagents(payload)
    assert.equal(saved.ok, true)
    const onDisk = JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8'))
    assert.deepEqual(onDisk.subagents, payload)
    assert.equal(onDisk.version, 4)

    const b = createProfileStore((source, error) => notes.push({ source, error }))
    b.load()
    const rtB = createProfileRuntime(makeCtx(), b, () => {})
    assert.deepEqual(rtB.state().subagents, payload)

    const rejected = rtB.saveSubagents({ identityFallback: 'auto', items: [{ name: 'a' }, { name: 'a' }] })
    assert.equal(rejected.ok, false)
    assert.match(rejected.error, /重复/)
    assert.deepEqual(JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8')).subagents, payload, '非法保存不覆盖磁盘')
    assert.deepEqual(notes, [])
  })
})

test('会话登记：remember 立即落盘、forget/setName 更新、跨实例可见且受有界上限约束', async () => {
  await withTempHome(async (home) => {
    const a = createProfileStore(() => {})
    a.load()
    const notes = []
    const rtA = createProfileRuntime(makeCtx(), a, (source, error) => notes.push({ source, error }))
    rtA.rememberSubagentSession('child-1', record(0, { configName: '审查', name: '审查员' }))
    const disk = JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8'))
    assert.equal(disk.subagentSessions['child-1'].configName, '审查')
    assert.equal(disk.subagentSessions['child-1'].injectAgentsMd, true)
    assert.deepEqual(rtA.subagentSessionOf('child-1'), disk.subagentSessions['child-1'])

    const b = createProfileStore(() => {})
    b.load()
    const rtB = createProfileRuntime(makeCtx(), b, () => {})
    assert.equal(rtB.subagentSessionOf('child-1')?.name, '审查员')

    rtB.setSubagentSessionName('child-1', '审查员二')
    assert.equal(rtB.subagentSessionOf('child-1')?.name, '审查员二')
    a.syncFromDisk(true)
    assert.equal(rtA.subagentSessionOf('child-1')?.name, '审查员二', '写前跟盘让 A 读到 B 的回填')

    rtB.forgetSubagentSession('child-1')
    assert.equal(rtB.subagentSessionOf('child-1'), undefined)
    assert.equal(JSON.parse(await readFile(join(home, 'workspace-mods.json'), 'utf8')).subagentSessions['child-1'], undefined)
    a.syncFromDisk(true)
    assert.equal(rtA.subagentSessionOf('child-1'), undefined)

    // 有界上限：写满后保留最新的 500 条。
    for (let index = 0; index < SUBAGENT_SESSION_LIMIT + 3; index += 1) {
      rtA.rememberSubagentSession(`s${index}`, record(index))
    }
    const registry = rtA.state().subagentSessions
    assert.equal(Object.keys(registry).length, SUBAGENT_SESSION_LIMIT)
    assert.equal(registry.s0, undefined)
    assert.equal(registry[`s${SUBAGENT_SESSION_LIMIT + 2}`]?.name, undefined)
    assert.deepEqual(notes, [])
  })
})

test('状态归一化 v4：读入子代理配置/登记，坏字段丢弃；v1–v4 任意版本输出都是 4', () => {
  for (const version of [1, 2, 3, 4, 99]) {
    const normalized = normalizeProfileState({
      version,
      profiles: [],
      sessions: {},
      subagents: {
        identityFallback: 'none',
        items: [{ name: ' 审查员 ', description: { mode: 'custom', text: ' 角色 ' } }, { name: '' }],
      },
      subagentSessions: {
        s1: { injectAgentsMd: false, identity: { mode: 'custom', source: 'config', text: '角色' }, createdAt: '2026-01-01T00:00:00.000Z' },
        bad: { injectAgentsMd: 'x' },
      },
    })
    assert.equal(normalized.version, 4)
    assert.equal(normalized.subagents.identityFallback, 'none')
    assert.deepEqual(normalized.subagents.items, [{ name: '审查员', description: { mode: 'custom', text: '角色' } }])
    assert.deepEqual(Object.keys(normalized.subagentSessions), ['s1'])
    assert.deepEqual(normalized.messaging, { windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 })
  }
  const missing = normalizeProfileState({ version: 3, profiles: [], sessions: {}, worktrees: {} })
  assert.equal(missing.version, 4)
  assert.deepEqual(missing.subagents, { identityFallback: 'auto', items: [] })
  assert.deepEqual(missing.subagentSessions, {})
})
