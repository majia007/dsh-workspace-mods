/**
 * 会话修改工具（`session_update`）的 Host 半边。
 *
 * 修改目标会话的名称、模型/思考等级或档位，返回重新读取的完整 `SessionInfo`（与
 * `session_status` / `session_stop` 同一对象）。所有参数与能力预检在 `session-update-preflight.ts`
 * 里先完成，预检失败不写标题、模型或档位（冷根会话改模型时末尾的 `resolveAgent` 会恢复加载，
 * 之后的写入失败不回滚这次加载）。
 *
 * 取舍：
 * - 模型只写目标会话：根会话走 `agent.model.select(...)`，子代理走
 *   `subagents.selectModel(id, selection, { kind: 'user' }, signal)`；**绝不调用**
 *   `sessionController.selectModel`（那条 RPC 会同时保存全局默认模型）。
 * - 根会话 `select` 与子代理 `selectModel` 都按完整选择替换：省略 effort 即按模型默认档
 *   并清除旧显式档；`reasoning_effort: null` 同义；只给 effort 时用当前模型（live
 *   `agent.model.current()`，其次 `modelSelection` 投影 `next`）拼完整选择。
 * - 标题：根类会话走 `sessionController.rename`（冷主会话会恢复/加载）；子代理只支持
 *   live Session 经 `sessionTitle.rename` 改名，冷子代理报 `SESSION_UPDATE_TITLE_UNSUPPORTED`。
 * - 档位：根类会话走 scc `setRootProfile`（`null` → `'none'`），子代理走 `assign` / `release`；
 *   旧 scc 缺 `setRootProfile` 时按特性探测报 `SESSION_UPDATE_PROFILE_UNAVAILABLE`。
 * - 应用顺序固定「title → model → context_profile」；后续字段失败时错误消息明确列出已
 *   应用字段，不返回成功、不静默。
 * - 冷根会话改名/改模型会经宿主恢复加载（返回对象 `agent_available: true`）；冷子代理只
 *   支持改模型（宿主维护式恢复）与档位（预指派），不支持改名。
 * @module host/session-update
 */
import { fail } from './tool-errors.ts'
import { createSessionCatalogGuidance } from './session-catalog.ts'
import { errorCodeOf, messageOf } from './session-host.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import {
  buildSessionInfo,
  createSessionInfoContext,
  findSessionHeader,
  SESSION_INFO_OUTPUT_SCHEMA,
  type SessionInfo,
  type SessionInfoHost,
  type SessionListQueryLike,
  type SessionRecordLike,
} from './session-info.ts'
import { parseUpdateArgs } from './session-update-args.ts'
import { preflightUpdate } from './session-update-preflight.ts'

/**
 * 执行一次会话修改。
 * @param host - 宿主服务面（sessionQuery / agents / sessions / sessionController / sessionTitle / llm / subagents / 档位 / 投影 / gateway / jobs / 归档）。
 * @param args - `session_id` 加至少一个变更字段。
 * @param exec - 工具执行上下文（取消信号）。
 * @returns 修改后重新构建的完整 `SessionInfo`。
 */
export async function executeSessionUpdate(
  host: SessionInfoHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SessionInfo> {
  const signal = exec?.signal
  signal?.throwIfAborted()
  const parsed = parseUpdateArgs(args)

  const query = host.get('sessionQuery') as SessionListQueryLike | undefined
  if (typeof query?.listSessions !== 'function') {
    throw fail('这个 Host 不能修改会话（sessionQuery 缺失）', 'SESSION_UPDATE_UNAVAILABLE')
  }
  let records: SessionRecordLike[]
  try {
    records = await query.listSessions(signal)
  } catch (error) {
    signal?.throwIfAborted()
    throw fail(`修改会话失败：读取会话列表出错：${messageOf(error)}`, 'SESSION_UPDATE_FAILED')
  }
  signal?.throwIfAborted()
  if (!Array.isArray(records)) records = []

  const header = findSessionHeader(records, parsed.targetId)
  if (header === undefined) {
    throw fail(`会话 ${parsed.targetId} 不存在`, 'SESSION_UPDATE_SESSION_NOT_FOUND')
  }
  const plan = await preflightUpdate(host, records, header, parsed, signal)
  signal?.throwIfAborted()

  // ---- 应用（顺序固定：title → model → context_profile；失败带已应用字段） ----
  const applied: string[] = []
  const failStep = (field: string, code: string, error: unknown): Error => {
    const prefix = applied.length === 0
      ? `会话 ${parsed.targetId} 更新 ${field} 失败：`
      : `会话 ${parsed.targetId} 已应用 ${applied.join('、')}，但更新 ${field} 失败：`
    return fail(`${prefix}${messageOf(error)}`, code)
  }

  if (parsed.title !== undefined) {
    signal?.throwIfAborted()
    const title = parsed.title
    try {
      if (plan.isSubagent) {
        await plan.titleService!.rename!.call(plan.titleService, plan.titleTargetSession, title)
      } else {
        await plan.controller!.rename!.call(plan.controller, { sessionId: parsed.targetId, title })
      }
    } catch (error) {
      signal?.throwIfAborted()
      throw failStep('title', 'SESSION_UPDATE_TITLE_FAILED', error)
    }
    applied.push('title')
  }

  if (plan.selection !== undefined) {
    signal?.throwIfAborted()
    if (plan.isSubagent) {
      const modelSignal = signal ?? new AbortController().signal
      try {
        await plan.subagentsService!.selectModel!.call(
          plan.subagentsService,
          parsed.targetId,
          plan.selection,
          { kind: 'user' },
          modelSignal,
        )
      } catch (error) {
        signal?.throwIfAborted()
        throw failStep('model', 'SESSION_UPDATE_MODEL_FAILED', error)
      }
    } else {
      try {
        const model = plan.rootAgent?.model
        if (plan.rootAgent === undefined || model === undefined || model === null || typeof model.select !== 'function') {
          throw new Error('根会话 Agent 没有可用的 model.select')
        }
        await model.select.call(model, plan.selection)
      } catch (error) {
        signal?.throwIfAborted()
        throw failStep('model', 'SESSION_UPDATE_MODEL_FAILED', error)
      }
    }
    applied.push('model')
  }

  if (parsed.profileGiven && plan.profileService !== undefined) {
    signal?.throwIfAborted()
    const value = parsed.profileValue
    try {
      if (plan.isSubagent) {
        if (value === null) {
          await plan.profileService.release.call(plan.profileService, parsed.targetId)
        } else {
          await plan.profileService.assign.call(plan.profileService, parsed.targetId, value)
        }
      } else {
        const setRootProfile = plan.profileService.setRootProfile
        if (typeof setRootProfile !== 'function') {
          throw new Error('档位服务缺少 setRootProfile')
        }
        await setRootProfile.call(plan.profileService, parsed.targetId, value === null ? 'none' : value)
      }
    } catch (error) {
      signal?.throwIfAborted()
      const code = errorCodeOf(error) === 'SESSION_CONTEXT_UNKNOWN_PROFILE'
        ? 'SESSION_UPDATE_UNKNOWN_PROFILE'
        : 'SESSION_UPDATE_PROFILE_FAILED'
      throw failStep('context_profile', code, error)
    }
    applied.push('context_profile')
  }

  const finalContext = createSessionInfoContext(host, records)
  return buildSessionInfo(host, header, finalContext)
}

const SESSION_UPDATE_DESCRIPTION = [
  '修改指定会话的名称、模型、思考等级或会话档位，返回修改后的会话状态。',
  '只改目标会话，不改全局默认模型或工作区默认档位；冷主会话会被加载，冷子代理不支持改名。',
].join('')

/**
 * 构造 `session_update` 工具定义。
 * @param host - 宿主面；执行期才取服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionUpdateTool(host: SessionInfoHost): ToolDefinition<SessionInfo> {
  return {
    name: 'session_update',
    description: SESSION_UPDATE_DESCRIPTION,
    // 共享目录 guidance（workspace-mods:session-catalog，与 create/spawn 同一节）：
    // 本工具在场时只出会话档位行（context_profile 的可选值），不出预设/具名目录——
    // 按 available 分支由共享工厂完成，这里不另拼文本。
    guidance: host.sessionCatalogGuidance ?? createSessionCatalogGuidance(host),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        session_id: {
          type: 'string',
          description: '目标会话 id（字面 id）；主会话与子代理会话都可修改。',
        },
        title: {
          type: 'string',
          description: '新的会话标题（去空白后必须非空）；不能清空标题。',
        },
        provider: {
          type: 'string',
          description: '新模型的 LLM 提供方 id；与 model 成对给出，省略时保持当前模型。',
        },
        model: {
          type: 'string',
          description: '新模型的模型 id；要求同时给出 provider。',
        },
        reasoning_effort: {
          oneOf: [{ type: 'string' }, { type: 'null' }],
          description: '新思考等级 id（去空白后非空）；null 清回模型默认档并清除旧显式档；未给 provider/model 时保持当前模型只改或清档位。',
        },
        context_profile: {
          oneOf: [{ type: 'string' }, { type: 'null' }],
          description: '新会话档位 id；null 清除档位；省略不改。',
        },
      },
      required: ['session_id'],
    },
    output: {
      schema: SESSION_INFO_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    // 写操作（改名/模型/档位），不能与其他调用并行。
    isConcurrencySafe: () => false,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSessionUpdate(host, args, exec)
    },
  }
}
