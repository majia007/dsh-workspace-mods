// 子代理配置与登记的共享纯函数：归一化、保存校验、身份模板、有界登记与选项回落。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SUBAGENTS_CONFIG,
  SUBAGENT_IDENTITY_TEXT_MAX,
  SUBAGENT_SESSION_LIMIT,
  normalizeSubagentOptions,
  normalizeSubagentSessions,
  normalizeSubagentsConfig,
  removeSubagentSession,
  renderAutoIdentity,
  renderSubagentCatalog,
  renderSubagentIdentity,
  upsertSubagentSession,
  validateSubagentsForSave,
} from '../src/subagent-config.ts'
import { AGENTS_MD_SOURCE_KINDS, filterAgentsMdMessages, installSubagentRuntime } from '../src/host/subagent-context.ts'

test('子代理配置归一化：缺省用默认值，坏项/未知字段丢弃，重名保留第一条', () => {
  assert.deepEqual(normalizeSubagentsConfig(undefined), DEFAULT_SUBAGENTS_CONFIG)
  assert.deepEqual(normalizeSubagentsConfig({ identityFallback: 'bogus', items: 'x' }), DEFAULT_SUBAGENTS_CONFIG)
  const normalized = normalizeSubagentsConfig({
    identityFallback: 'none',
    items: [
      { name: ' 审查员 ', preset: ' code ', route: { provider: ' p ', model: ' m ', reasoningEffort: ' high ' }, injectAgentsMd: false, contextProfile: ' full ', description: { mode: 'custom', text: ' 你是审查员 ' } },
      { name: '审查员', preset: 'other' },
      { name: '   ' },
      { name: '坏路由', route: { provider: 'p' } },
      { name: '坏身份', description: { mode: 'custom', text: '   ' } },
      { name: '半坏', preset: 42, injectAgentsMd: 'yes', route: { provider: 'p', model: 'm' }, description: { mode: 'auto' } },
    ],
    unknown: true,
  })
  assert.equal(normalized.identityFallback, 'none')
  assert.deepEqual(normalized.items, [
    {
      name: '审查员',
      preset: 'code',
      route: { provider: 'p', model: 'm', reasoningEffort: 'high' },
      injectAgentsMd: false,
      contextProfile: 'full',
      description: { mode: 'custom', text: '你是审查员' },
    },
    { name: '坏路由' },
    { name: '坏身份' },
    { name: '半坏', route: { provider: 'p', model: 'm' }, description: { mode: 'auto' } },
  ])
})

test('子代理配置保存校验：合法值归一化后返回，非法输入拒绝并说明原因', () => {
  const ok = validateSubagentsForSave({
    identityFallback: 'auto',
    items: [{ name: ' 一号 ', preset: 'p', route: { provider: 'x', model: 'y' }, injectAgentsMd: true, contextProfile: 'c', description: { mode: 'none' } }],
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.value.items[0], {
    name: '一号', preset: 'p', route: { provider: 'x', model: 'y' }, injectAgentsMd: true, contextProfile: 'c', description: { mode: 'none' },
  })
  assert.equal(validateSubagentsForSave({}).ok, true, '空对象按缺省配置保存')
  assert.deepEqual(validateSubagentsForSave({}).value, DEFAULT_SUBAGENTS_CONFIG)

  const reject = (input, pattern) => {
    const result = validateSubagentsForSave(input)
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(input)}`)
    assert.match(result.error, pattern)
  }
  reject('x', /必须是对象/)
  reject({ foo: 1 }, /未知配置字段/)
  reject({ identityFallback: 'x' }, /identityFallback/)
  reject({ items: {} }, /items 必须是数组/)
  reject({ items: ['x'] }, /必须是对象/)
  reject({ items: [{ name: 'a', extra: 1 }] }, /未知字段/)
  reject({ items: [{ name: '  ' }] }, /名称不能为空/)
  reject({ items: [{ name: 'x'.repeat(65) }] }, /不能超过 64/)
  reject({ items: [{ name: 'a' }, { name: ' a ' }] }, /重复/)
  reject({ items: [{ name: 'a', preset: '  ' }] }, /预设不能是空白/)
  reject({ items: [{ name: 'a', preset: 'p'.repeat(121) }] }, /预设名不能超过/)
  reject({ items: [{ name: 'a', route: 'x' }] }, /模型路由必须是对象/)
  reject({ items: [{ name: 'a', route: { provider: 'p', model: 'm', x: 1 } }] }, /模型路由未知字段/)
  reject({ items: [{ name: 'a', route: { provider: 'p' } }] }, /必须同时给出提供方与模型/)
  reject({ items: [{ name: 'a', route: { provider: 'p', model: 'm', reasoningEffort: ' ' } }] }, /思考等级不能是空白/)
  reject({ items: [{ name: 'a', injectAgentsMd: 'yes' }] }, /必须是布尔值/)
  reject({ items: [{ name: 'a', contextProfile: '  ' }] }, /档位不能是空白/)
  reject({ items: [{ name: 'a', description: 'auto' }] }, /描述信息必须是对象/)
  reject({ items: [{ name: 'a', description: { mode: 'auto', foo: 1 } }] }, /描述信息未知字段/)
  reject({ items: [{ name: 'a', description: { mode: 'custom' } }] }, /描述信息不能为空/)
  reject({ items: [{ name: 'a', description: { mode: 'custom', text: ' '.repeat(3) } }] }, /描述信息不能为空/)
  reject({ items: [{ name: 'a', description: { mode: 'custom', text: 'x'.repeat(SUBAGENT_IDENTITY_TEXT_MAX + 1) } }] }, /不能超过 2000/)
  reject({ items: [{ name: 'a', description: { mode: 'other' } }] }, /描述信息 mode 只能是/)
  reject({ items: [{ name: 'a', contextPrompt: { mode: 'custom', text: '  ' } }] }, /上下文提示不能为空/)
  reject({ items: [{ name: 'a', contextPrompt: { mode: 'bogus' } }] }, /上下文提示 mode 只能是/)
  reject({ items: Array.from({ length: 101 }, (_, i) => ({ name: `n${i}` })) }, /最多保存 100/)
})

test('AGENTS.md 闸门只剔两种工作区指令来源，其它消息原样保留且不改原数组', () => {
  assert.deepEqual(AGENTS_MD_SOURCE_KINDS, ['agent-instructions', 'workspace-sidebar-instructions'])
  const messages = [
    { role: 'user', source: { kind: 'user' }, content: [] },
    { role: 'user', source: { kind: 'agent-instructions' }, content: [] },
    { role: 'user', source: { kind: 'workspace-sidebar-instructions' }, content: [] },
    { role: 'user', source: { kind: 'time-context' }, content: [] },
    { role: 'user', content: [] },
    null,
  ]
  assert.deepEqual(filterAgentsMdMessages(messages), [messages[0], messages[3], messages[4], messages[5]])
  assert.equal(messages.length, 6)
  assert.deepEqual(filterAgentsMdMessages([]), [])
})

test('身份模板：auto 按具名配置/名称生成，custom 原样，none/缺省为空', () => {
  const withConfig = renderAutoIdentity('审查员', '代码审查')
  assert.match(withConfig, /审查员/)
  assert.match(withConfig, /代码审查/)
  const withoutConfig = renderAutoIdentity('agent-1', undefined)
  assert.match(withoutConfig, /agent-1/)
  assert.notEqual(withConfig, withoutConfig)
  assert.equal(renderSubagentIdentity({ mode: 'custom', text: ' 自定义 ' }, 'a', undefined), '自定义')
  assert.equal(renderSubagentIdentity({ mode: 'auto' }, 'a', '配置'), renderAutoIdentity('a', '配置'))
  assert.equal(renderSubagentIdentity({ mode: 'none' }, 'a', '配置'), '')
  assert.equal(renderSubagentIdentity(undefined, 'a', '配置'), '')
})

test('子代理目录：无配置为空串，全字段/缺省项分别拼成一行摘要', () => {
  assert.equal(renderSubagentCatalog({ identityFallback: 'auto', items: [] }), '')
  const catalog = renderSubagentCatalog({
    identityFallback: 'none',
    items: [
      {
        name: 'coder', preset: 'standard',
        route: { provider: 'magpie-responses', model: 'opencode-go/muse-ember-1.1', reasoningEffort: 'max' },
        injectAgentsMd: false, contextProfile: 'custom-5', description: { mode: 'auto' },
      },
      { name: 'reviewer' },
    ],
  }, id => (id === 'custom-5' ? 'Lite' : undefined))
  const lines = catalog.split('\n')
  assert.equal(lines.length, 3)
  assert.match(lines[1], /^- coder：.*standard.*magpie-responses\/opencode-go\/muse-ember-1\.1.*max.*AGENTS\.md.*Lite/)
  assert.equal(lines[2], '- reviewer')
  const fallback = renderSubagentCatalog({
    identityFallback: 'auto',
    items: [{ name: 'x', contextProfile: 'p1', description: { mode: 'custom', text: '这是描述原文' } }],
  })
  assert.ok(fallback.includes('- x：这是描述原文'), fallback)
})

test('描述信息与上下文提示：存量 identity 读入改名，上下文提示独立归一化', () => {
  const legacy = normalizeSubagentsConfig({ items: [{ name: 'a', identity: { mode: 'custom', text: '旧描述' } }] })
  assert.deepEqual(legacy.items, [{ name: 'a', description: { mode: 'custom', text: '旧描述' } }])
  const withPrompt = normalizeSubagentsConfig({ items: [{ name: 'a', contextPrompt: { mode: 'custom', text: ' 只注入这段 ' } }] })
  assert.deepEqual(withPrompt.items, [{ name: 'a', contextPrompt: { mode: 'custom', text: '只注入这段' } }])
})

test('会话登记归一化：auto 描述正文往返保住（含空串），无正文存量登记不变', () => {
  const registry = normalizeSubagentSessions({
    withBody: { injectAgentsMd: true, identity: { mode: 'auto', source: 'config', text: ' 预设 lean ' }, createdAt: '2026-01-01T00:00:00.000Z' },
    emptyBody: { injectAgentsMd: false, identity: { mode: 'auto', source: 'config', text: '' }, createdAt: '2026-01-02T00:00:00.000Z' },
    legacy: { injectAgentsMd: true, identity: { mode: 'auto', source: 'tool' }, createdAt: '2026-01-03T00:00:00.000Z' },
  })
  assert.deepEqual(registry.withBody.identity, { mode: 'auto', source: 'config', text: '预设 lean' })
  assert.deepEqual(registry.emptyBody.identity, { mode: 'auto', source: 'config', text: '' })
  assert.deepEqual(registry.legacy.identity, { mode: 'auto', source: 'tool' })
  assert.equal(registry.emptyBody.injectAgentsMd, false)
})

test('会话登记归一化：坏条目丢弃、按 createdAt 有界淘汰最旧', () => {
  assert.deepEqual(normalizeSubagentSessions(undefined), {})
  const raw = {
    s1: { injectAgentsMd: false, identity: { mode: 'custom', source: 'config', text: '角色' }, createdAt: '2026-01-01T00:00:00.000Z', configName: '审查', name: '审查员' },
    s2: { injectAgentsMd: true, identity: { mode: 'auto', source: 'default' }, createdAt: '2026-01-02T00:00:00.000Z' },
    bad1: { injectAgentsMd: true, identity: { mode: 'none', source: 'tool' }, createdAt: '' },
    bad2: { injectAgentsMd: 'yes', identity: { mode: 'none', source: 'tool' }, createdAt: '2026-01-01T00:00:00.000Z' },
    bad3: { injectAgentsMd: true, identity: { mode: 'custom', source: 'tool', text: '' }, createdAt: '2026-01-01T00:00:00.000Z' },
    bad4: { injectAgentsMd: true, identity: { mode: 'auto', source: 'bogus' }, createdAt: '2026-01-01T00:00:00.000Z' },
  }
  const registry = normalizeSubagentSessions(raw)
  assert.deepEqual(Object.keys(registry).sort(), ['s1', 's2'])
  assert.equal(registry.s1.name, '审查员')
  assert.equal(registry.s2.identity.mode, 'auto')

  const many = {}
  for (let index = 0; index < SUBAGENT_SESSION_LIMIT + 5; index += 1) {
    many[`s${index}`] = {
      injectAgentsMd: true,
      identity: { mode: 'none', source: 'default' },
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    }
  }
  const bounded = normalizeSubagentSessions(many)
  assert.equal(Object.keys(bounded).length, SUBAGENT_SESSION_LIMIT)
  assert.equal(bounded.s0, undefined, '最旧的被淘汰')
  assert.ok(bounded[`s${SUBAGENT_SESSION_LIMIT + 4}`] !== undefined, '最新的保留')
})

test('会话登记写入/删除：有界替换与不改原表', () => {
  const base = {}
  const record = index => ({
    configName: 'c',
    injectAgentsMd: false,
    identity: { mode: 'auto', source: 'config' },
    name: `n${index}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  })
  const first = upsertSubagentSession(base, 'a', record(0))
  assert.deepEqual(base, {}, '不修改原对象')
  assert.equal(first.a.name, 'n0')
  const second = upsertSubagentSession(first, 'b', record(1))
  assert.equal(Object.keys(second).length, 2)
  // 更新已有会话：覆盖记录，不新增条目
  const updated = upsertSubagentSession(second, 'a', { ...record(0), name: '改名' })
  assert.equal(Object.keys(updated).length, 2)
  assert.equal(updated.a.name, '改名')
  const removed = removeSubagentSession(updated, 'a')
  assert.equal(removed.a, undefined)
  assert.equal(updated.a.name, '改名', '删除返回新对象，不改原表')
  assert.equal(removeSubagentSession(removed, 'ghost'), removed)
  // 空 id 忽略
  assert.equal(upsertSubagentSession(second, '  ', record(9)), second)
})

test('选项归一化：旧 Host 缺字段/坏字段回落不可用，合法项映射', () => {
  const normalized = normalizeSubagentOptions({
    presets: {
      available: true,
      items: [
        { id: 'p1', name: '预设一', description: '说明' },
        { id: 'p2' },
        { id: ' ', name: 'x' },
      ],
    },
    models: {
      available: true,
      items: [
        {
          provider: 'deepseek',
          providerName: 'DeepSeek',
          models: [{ id: 'chat', name: 'Chat', description: 'd', efforts: [{ id: 'high', name: '高', default: true }, { id: 'low' }] }],
        },
        { provider: '' },
      ],
    },
    profiles: {
      available: true,
      protocolVersion: 1,
      items: [{ id: 'full', name: '完整', description: '全开' }, { id: 'bad' }],
    },
  })
  assert.deepEqual(normalized.presets.items, [
    { id: 'p1', name: '预设一', description: '说明' },
    { id: 'p2' },
  ])
  assert.deepEqual(normalized.models.items, [{
    provider: 'deepseek',
    providerName: 'DeepSeek',
    models: [{ id: 'chat', name: 'Chat', description: 'd', efforts: [{ id: 'high', name: '高', default: true }, { id: 'low' }] }],
  }])
  assert.equal(normalized.profiles.available, true)
  assert.equal(normalized.profiles.protocolVersion, 1)
  assert.deepEqual(normalized.profiles.items, [{ id: 'full', name: '完整', description: '全开' }])

  const empty = normalizeSubagentOptions(undefined)
  assert.equal(empty.presets.available, false)
  assert.equal(empty.models.available, false)
  assert.equal(empty.profiles.available, false)
  assert.deepEqual(empty.presets.items, [])
  // 不可用时的 items 被清空
  const off = normalizeSubagentOptions({ presets: { available: false, items: [{ id: 'x' }] } })
  assert.deepEqual(off.presets.items, [])
})

test('子代理名称解析：UNAUTHORIZED 静默回退登记名，非预期错误仍记录诊断', () => {
  const contexts = new Map()
  const notes = []
  let throwError = null
  const ctx = {
    get: name => name === 'subagents'
      ? { namesOf: () => { throw throwError } }
      : undefined,
    systemPrompt: {
      getContextOrder: () => 100,
      context: entry => { contexts.set(entry.name, entry) },
    },
  }
  const runtime = {
    subagentSessionOf: id => id === 'child-1'
      ? { configName: 'c', injectAgentsMd: false, identity: { mode: 'auto', source: 'config' }, name: '审查员', createdAt: '2026-01-01T00:00:00.000Z' }
      : undefined,
  }
  installSubagentRuntime(ctx, runtime, (source, error) => notes.push({ source, error }))
  const identityContext = contexts.get('workspace-mods:subagent-identity')
  assert.ok(identityContext)

  throwError = Object.assign(new Error('agent has no active runtime owner'), { code: 'UNAUTHORIZED' })
  const textUnauthorized = identityContext.text({ agent: { session: { id: 'child-1' } } })
  assert.match(textUnauthorized, /审查员/)
  assert.equal(notes.length, 0, 'UNAUTHORIZED 属预期状态，不刷诊断日志')

  throwError = new Error('boom')
  const textOther = identityContext.text({ agent: { session: { id: 'child-1' } } })
  assert.match(textOther, /审查员/)
  assert.equal(notes.length, 1, '非预期错误仍记录诊断')
  assert.equal(notes[0].source, 'subagent names')
})
