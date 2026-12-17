// 子代理选项目录：三类数据独立容错，按快照契约映射。
import test from 'node:test'
import assert from 'node:assert/strict'
import { collectSubagentOptions } from '../src/host/subagent-options.ts'

test('三类选项均可用时映射为选项结构（预设按 order 排序、跳 broken；模型带 efforts；档位带协议版本）', async () => {
  const host = {
    get(name) {
      if (name === 'agentPresets') {
        return {
          async list() {
            return [
              { id: 'b', name: '乙', order: 2 },
              { id: 'a', name: '甲', description: '描述', order: 1 },
              { id: 'broken', name: '坏', broken: 'oops' },
              { id: 7 },
            ]
          },
        }
      }
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'other', name: 'Other' }],
          async listModels(provider) {
            if (provider === 'deepseek') {
              return [{ provider, id: 'chat', name: 'Chat', description: '对话' }, { provider, id: 'reasoner', name: 'R' }]
            }
            throw new Error('目录不可读')
          },
          async resolveModelInfo(provider, model) {
            if (model === 'chat') return { reasoning: { defaultEffort: 'high', efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高', description: '默认' }] } }
            throw new Error('解析失败')
          },
        }
      }
      if (name === 'sessionContextProfiles') {
        return {
          protocolVersion: 1,
          listProfiles: () => [{ id: 'full', name: '完整', description: '全开' }, { id: 'none' }, { id: 'x', name: 'X' }],
        }
      }
      return undefined
    },
  }
  const options = await collectSubagentOptions(host)
  assert.equal(options.presets.available, true)
  assert.deepEqual(options.presets.items, [
    { id: 'a', name: '甲', description: '描述' },
    { id: 'b', name: '乙' },
  ])
  assert.equal(options.models.available, true)
  assert.deepEqual(options.models.items, [
    {
      provider: 'deepseek',
      providerName: 'DeepSeek',
      models: [
        { id: 'chat', name: 'Chat', description: '对话', efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高', description: '默认', default: true }] },
        { id: 'reasoner', name: 'R', efforts: [] },
      ],
    },
  ])
  assert.equal(options.profiles.available, true)
  assert.equal(options.profiles.protocolVersion, 1)
  assert.deepEqual(options.profiles.items, [
    { id: 'full', name: '完整', description: '全开' },
    { id: 'x', name: 'X' },
  ])
})

test('服务缺失/失败时逐类降级并给出原因，不互相拖垮', async () => {
  const empty = await collectSubagentOptions({ get: () => undefined })
  assert.deepEqual(empty.presets, { available: false, reason: 'agent 预设服务不可用', items: [] })
  assert.deepEqual(empty.models, { available: false, reason: 'LLM 模型目录服务不可用', items: [] })
  assert.deepEqual(empty.profiles, { available: false, reason: '档位服务不可用', items: [] })

  // 预设 list 抛错、llm 所有 provider listModels 失败、档位协议版本不匹配（2）。
  const host = {
    get(name) {
      if (name === 'agentPresets') return { list: async () => { throw new Error('registry down') } }
      if (name === 'llm') {
        return {
          listProviders: () => [{ id: 'p1', name: 'P1' }],
          listModels: async () => { throw new Error('catalog down') },
        }
      }
      if (name === 'sessionContextProfiles') return { protocolVersion: 2, listProfiles: () => [] }
      return undefined
    },
  }
  const options = await collectSubagentOptions(host)
  assert.equal(options.presets.available, false)
  assert.match(options.presets.reason, /预设目录读取失败.*registry down/)
  assert.equal(options.models.available, false)
  assert.match(options.models.reason, /模型目录读取失败.*catalog down/)
  assert.equal(options.profiles.available, false)
  assert.match(options.profiles.reason, /协议版本不匹配.*需要 1.*实际 2/)
  assert.equal(options.profiles.protocolVersion, 2)

  // listProviders 抛错、listProfiles 抛错时各自不可用。
  const broken = await collectSubagentOptions({
    get(name) {
      if (name === 'llm') return { listProviders: () => { throw new Error('no providers') }, listModels: async () => [] }
      if (name === 'sessionContextProfiles') return { protocolVersion: 1, listProfiles: () => { throw new Error('list failed') } }
      return undefined
    },
  })
  assert.equal(broken.models.available, false)
  assert.match(broken.models.reason, /模型目录读取失败.*no providers/)
  assert.equal(broken.profiles.available, false)
  assert.match(broken.profiles.reason, /档位列表读取失败.*list failed/)
})

test('host.get 本身抛错时三类各自降级并带原因，不拖垮其余类也不向外抛', async () => {
  const options = await collectSubagentOptions({
    get() { throw new Error('service lookup exploded') },
  })
  assert.equal(options.presets.available, false)
  assert.match(options.presets.reason, /service lookup exploded/)
  assert.equal(options.models.available, false)
  assert.match(options.models.reason, /service lookup exploded/)
  assert.equal(options.profiles.available, false)
  assert.match(options.profiles.reason, /service lookup exploded/)
})
