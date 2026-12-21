/**
 * `session_spawn` 的工具描述、参数 schema 与输出 schema。
 *
 * 描述只留 schema 表达不了的东西（规范见 docs/session-tools.md「工具定义描述规范」）：
 * 首句即延迟占位摘要，必须独立成句写清用途；字段优先级、互斥与取值归参数说明与 ignored。
 * 输出 schema 按宿主 `tools.register` 的方言书写：null 用 oneOf 分支，required 是父对象上的数组。
 * @module host/subagent-create-schema
 */

/** 工具描述（首句即延迟占位摘要）。 */
export const SESSION_SPAWN_DESCRIPTION = [
  '按具名配置或默认值创建一个本地子代理并向它发出任务，立即返回会话 id 与生效值。',
  '子代理是子会话：后续消息只能用 send_message 等子会话工具发送，不能用 session_send。',
  '它在后台运行，完成通知会自动回到本会话；可用 session_read 查询进度，session_list 不列子代理。',
].join('')

/** 工具参数 schema（也是唯一参数名清单：解析器据此拒绝未知字段）。 */
export const SESSION_SPAWN_PROPERTIES = {
  config: {
    type: 'string',
    description: '具名子代理配置名；配置里已设置的字段优先于对应工具参数，未设置的字段才用工具参数或默认值。',
  },
  prompt: {
    type: 'string',
    description: '发给子代理的初始任务，作为第一条消息投递；只转发用户让你发的内容。',
  },
  agent_preset: {
    type: 'string',
    description: '子代理的 agent 预设 id；省略时继承父会话。',
  },
  provider: {
    type: 'string',
    description: '子代理模型路由的 LLM 提供方 id；与 model 成对，省略时继承父会话。',
  },
  model: {
    type: 'string',
    description: '子代理模型路由的模型 id；要求同时给出 provider。',
  },
  reasoning_effort: {
    type: 'string',
    description: '子代理的思考等级 id；只能随 provider、model 一起用，省略时用所选模型的默认档。',
  },
  inject_agents_md: {
    type: 'boolean',
    description: '是否向子代理注入工作区 AGENTS.md；默认注入。',
  },
  context_profile: {
    type: 'string',
    description: '子代理使用的档位 id；省略时跟随父会话当前档位（档位服务可用时）。',
  },
  identity: {
    type: 'string',
    description: '自定义身份说明文本（不能为空）；与 identity_mode 互斥。',
  },
  identity_mode: {
    type: 'string',
    enum: ['auto', 'none'],
    description: '身份说明模式：auto 默认生成，none 不携带；与 identity 互斥。',
  },
  name: {
    type: 'string',
    description: '子代理名：1–32 位小写字母、数字或连字符，以字母开头，且不能是 lead；省略时由宿主分配 agent-N。',
  },
} as const

/** 输出 schema（宿主工具注册方言）。 */
export const SESSION_SPAWN_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    session_id: { type: 'string' },
    name: { type: 'string' },
    config_name: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    effective: {
      type: 'object',
      additionalProperties: false,
      properties: {
        preset: { oneOf: [{ type: 'string' }, { type: 'null' }] },
        route: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                provider: { type: 'string' },
                model: { type: 'string' },
                reasoning_effort: { oneOf: [{ type: 'string' }, { type: 'null' }] },
              },
              required: ['provider', 'model', 'reasoning_effort'],
            },
            { type: 'null' },
          ],
        },
        agents_md_injected: { type: 'boolean' },
        identity: {
          type: 'object',
          additionalProperties: false,
          properties: {
            mode: { type: 'string', enum: ['custom', 'auto', 'none'] },
            source: { type: 'string', enum: ['config', 'tool', 'default'] },
            injected: { type: 'boolean' },
          },
          required: ['mode', 'source', 'injected'],
        },
        context_profile: {
          oneOf: [
            {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
              },
              required: ['id', 'name'],
            },
            { type: 'null' },
          ],
        },
      },
      required: ['preset', 'route', 'agents_md_injected', 'identity', 'context_profile'],
    },
    ignored: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          field: { type: 'string' },
          provided: { type: 'string' },
          effective: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['field', 'provided', 'effective'],
      },
    },
    message: { type: 'string' },
  },
  required: ['session_id', 'name', 'config_name', 'effective', 'ignored', 'message'],
} as const
