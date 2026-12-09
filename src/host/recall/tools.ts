import { executeRecall } from './recall.ts'
import { STRATEGIES } from './constants.ts'
import type { RecallHost, RecallResult, ToolDefinition, ToolExecution } from './types.ts'

// 描述只留 schema 表达不了的用途边界（规范见 docs/session-tools.md「工具定义描述规范」）：
// 「非指令」声明由结果首行承担，未知 id 的报错与结果头部模型从结果里就能看到，不在这里重复。
const RECALL_DESCRIPTION = [
  '只读召回本 profile 中任意会话（运行中或已结束，不限工作区）的较早消息。',
  '查会话身份或翻会话历史用本工具，不要用 shell 命令。',
].join('')

export function createRecallTool(host: RecallHost): ToolDefinition<RecallResult> {
  return {
    name: 'session_recall',
    description: RECALL_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session_id: {
          type: 'string',
          description: '目标会话 id；传 current 表示调用方自己的会话。',
        },
        query: {
          type: 'string',
          description: '全文检索查询；relevant 策略使用。',
        },
        strategy: {
          type: 'string',
          enum: [...STRATEGIES],
          description: 'relevant：全文检索并可从 cursor 继续；handoff：取最近若干条 user/assistant 消息。默认 relevant。',
        },
        max_tokens: {
          type: 'integer',
          description: '返回文本的 token 预算，1..12000，默认 3000。',
        },
        cursor: {
          type: 'string',
          description: '上一页返回的 next_cursor；省略表示第一页。',
        },
      },
      required: ['session_id', 'query'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string' },
          session_id: { type: 'string' },
          strategy: { type: 'string' },
          truncated: { type: 'boolean' },
          next_cursor: { type: 'string' },
        },
        required: ['text', 'session_id', 'strategy', 'truncated'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    // 只读且不改共享状态,可以与其他只读调用并行。
    isConcurrencySafe: () => true,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeRecall(host, args, exec)
    },
  }
}
