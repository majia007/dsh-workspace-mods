// 子代理运行时上下文与 AGENTS.md 闸门的纯逻辑。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AGENTS_MD_SOURCE_KINDS,
  filterAgentsMdMessages,
  identityContextText,
  renderSubagentProfileContext,
  SUBAGENT_IDENTITY_CONTEXT,
  SUBAGENT_PROFILE_CONTEXT,
} from '../src/host/subagent-context.ts'

const baseRecord = {
  injectAgentsMd: true,
  identity: { mode: 'auto', source: 'default' },
  createdAt: '2026-01-01T00:00:00.000Z',
}

test('闸门只剔两种工作区指令来源，其它消息原样保留', () => {
  assert.deepEqual(AGENTS_MD_SOURCE_KINDS, ['agent-instructions', 'workspace-sidebar-instructions'])
  const messages = [
    { role: 'user', source: { kind: 'user' }, content: [] },
    { role: 'user', source: { kind: 'agent-instructions' }, content: [] },
    { role: 'user', source: { kind: 'workspace-sidebar-instructions' }, content: [] },
    { role: 'user', source: { kind: 'time-context' }, content: [] },
    { role: 'user', content: [] },
    null,
  ]
  const filtered = filterAgentsMdMessages(messages)
  assert.deepEqual(filtered, [messages[0], messages[3], messages[4], messages[5]])
  assert.equal(messages.length, 6, '不修改原数组')
  assert.deepEqual(filterAgentsMdMessages([]), [])
})

test('身份上下文文本：custom 用原文，auto 走模板，none 为空', () => {
  assert.equal(identityContextText({ ...baseRecord, configName: '审查', identity: { mode: 'custom', source: 'config', text: ' 角色说明 ' } }, '审查员'), '角色说明')
  assert.equal(
    identityContextText({ ...baseRecord, configName: '审查', identity: { mode: 'auto', source: 'config' } }, '审查员'),
    '你的身份说明：你是子代理「审查员」，担任具名配置「审查」。请以该身份完成父代理委派的任务；任务内容见父代理发来的消息。',
  )
  assert.equal(
    identityContextText({ ...baseRecord, identity: { mode: 'auto', source: 'default' } }, 'agent-3'),
    '你的身份说明：你是父代理委派的子代理「agent-3」，请专注完成本轮委派任务。',
  )
  assert.equal(identityContextText({ ...baseRecord, identity: { mode: 'none', source: 'tool' } }, 'agent-1'), '')
  // 使用描述信息：auto 带正文时组装「你是{name}：{正文}」；正文为空只留名字、不带冒号。
  assert.equal(identityContextText({ ...baseRecord, identity: { mode: 'auto', source: 'config', text: '预设 lean' } }, '审查员'), '你是审查员：预设 lean')
  assert.equal(identityContextText({ ...baseRecord, identity: { mode: 'auto', source: 'config', text: '' } }, '审查员'), '你是审查员')
})

test('使用说明上下文列出生效值，缺失与档位不可用有明确文案', () => {
  const record = {
    ...baseRecord,
    configName: '代码审查',
    injectAgentsMd: false,
    identity: { mode: 'custom', source: 'config', text: '审查员' },
    name: '审查员',
  }
  const full = renderSubagentProfileContext({
    record,
    sessionId: 'child-1',
    name: '审查员',
    preset: 'standard',
    route: { provider: 'deepseek', model: 'chat', reasoningEffort: 'high' },
    profileServiceAvailable: true,
    profileName: '完整',
  })
  assert.match(full, /子代理名称：审查员/)
  assert.match(full, /具名配置：代码审查/)
  assert.match(full, /生效预设：standard/)
  assert.match(full, /生效模型：deepseek\/chat（思考等级：high）/)
  assert.match(full, /AGENTS\.md 注入：不注入/)
  assert.match(full, /档位：完整/)

  const minimal = renderSubagentProfileContext({
    record: { injectAgentsMd: true, identity: { mode: 'auto', source: 'default' }, createdAt: '2026-01-01T00:00:00.000Z' },
    sessionId: 'child-2',
    name: '',
    preset: null,
    route: null,
    profileServiceAvailable: true,
    profileName: null,
  })
  assert.match(minimal, /子代理名称：child-2/)
  assert.match(minimal, /具名配置：未使用/)
  assert.match(minimal, /生效预设：继承父会话/)
  assert.match(minimal, /生效模型：继承父会话/)
  assert.match(minimal, /AGENTS\.md 注入：注入/)
  assert.match(minimal, /档位：未指派/)

  const noService = renderSubagentProfileContext({
    record: baseRecord,
    sessionId: 'child-3',
    name: 'child-3',
    preset: 'standard',
    route: { provider: 'deepseek', model: 'chat' },
    profileServiceAvailable: false,
    profileName: '完整',
  })
  assert.match(noService, /生效模型：deepseek\/chat（思考等级：模型默认）/)
  assert.match(noService, /档位：档位服务不可用/)
  assert.equal(SUBAGENT_IDENTITY_CONTEXT, 'workspace-mods:subagent-identity')
  assert.equal(SUBAGENT_PROFILE_CONTEXT, 'workspace-mods:subagent-profile')
})
