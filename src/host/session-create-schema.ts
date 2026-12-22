/**
 * `session_create` 的模型可见描述、参数 schema 与输出 schema。
 * 描述只留 schema 表达不了的东西（规范见 docs/session-tools.md「工具定义描述规范」）。
 * @module host/session-create-schema
 */

// 目标选择规则归 workgroup / workspace 参数，必填与可选由 required 表达，
// 工作组名的纠错从报错里就能读到。
export const SESSION_CREATE_DESCRIPTION = [
  '创建一条新的独立会话。',
  '不是委派通道，委派走 subagent 或 workflow。',
  '没有可用工作组或工作组名不存在时，请用户建工作组或确认名称，不要改用其它目标猜。',
].join('')

export const CREATE_PROPERTIES = {
  workgroup: {
    type: 'string',
    description: '工作组名（运行时上下文里「工作组」后面的名字），与 workspace 二选一。任务跨多个工作区、或用户指定了工作组时用。',
  },
  workspace: {
    type: 'string',
    description: '已注册工作区的绝对路径（别填工作组名），与 workgroup 二选一。任务只涉及一份工作区时用。',
  },
  main_directory: {
    type: 'string',
    description: '仅 workgroup：组内某一目录的绝对路径。新会话建在该目录并以它为主目录；省略用组默认主目录。',
  },
  worktree: {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', description: '原始分支名（不要预先 URL 编码）；分支须事先在目标仓库存在，工具不建分支。' },
    },
    required: ['name'],
    description: '建好会话后立刻在目标工作组/工作区的仓库里进入已存在分支的 worktree（每个仓库各一条，子仓库随父检出跟随）；主目录的检出切换会话工作目录，其余只登记为附加检出。',
  },
  prompt: {
    type: 'string',
    description: '首轮提示，作为用户消息投递给新会话；只转发用户让你发的内容。',
  },
  agent_preset: {
    type: 'string',
    description: 'agent 预设名；省略用默认预设。',
  },
  provider: {
    type: 'string',
    description: '新会话使用的 LLM 提供方 id；与 model 成对，省略时用新会话默认模型。',
  },
  model: {
    type: 'string',
    description: '新会话使用的模型 id；要求同时给出 provider。',
  },
  reasoning_effort: {
    type: 'string',
    description: '新会话的思考等级 id；只能随 provider、model 一起用，省略时用所选模型的默认档。',
  },
  context_profile: {
    type: 'string',
    description: '新会话使用的档位 id；省略时不显式设置（按工作区默认档位规则）。',
  },
  title: {
    type: 'string',
    description: '会话标题。',
  },
}

export const SESSION_CREATE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    session_id: { type: 'string' },
    workspace: { type: 'string' },
    workgroup: { type: 'string' },
    prompted: { type: 'boolean' },
    worktree: {
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string' },
        branch: { type: 'string' },
      },
      required: ['path', 'branch'],
    },
    warning: { type: 'string' },
    model: {
      type: 'object',
      additionalProperties: false,
      properties: {
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoning_effort: { oneOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: ['provider', 'model', 'reasoning_effort'],
    },
    message: { type: 'string' },
  },
  required: ['session_id', 'workspace', 'prompted', 'message'],
} as const
