/**
 * 子代理创建工具（`session_spawn`）的 Host 半边。
 *
 * 把本插件的「具名子代理配置」接到宿主 `ctx.subagents.startActivation`：按配置 →
 * 工具参数 → 默认值的优先级解析出预设、模型路由、AGENTS.md 注入开关、档位与身份说明，
 * 立即启动一个本地 spawn 子代理并返回会话 id、名称与生效值表；被具名配置或档位服务
 * 忽略的工具参数逐项记入 `ignored`。
 *
 * 取舍：
 * - 不 await `result`：`delivery: 'parent'` 下完成通知由宿主自动发回父会话，工具立即
 *   返回会话 id，父代理可以继续派活或等通知。
 * - 能力预检（`subagents` 服务、spawn 后端、预设/模型/深度能力）全部在生成 `childId`
 *   与写登记之前完成，预检失败零副作用；档位服务缺失/版本不匹配/指派失败只降级记录，
 *   不中断创建。
 * - 登记（`rememberSession`）先于启动：闸门与运行时上下文要在子代理首个请求前就能按
 *   会话 id 查到开关与身份；启动失败先 `forgetSession` 再释放已指派的档位。
 * - 登记只存身份的模式/来源/文本，默认身份模板的渲染归上下文模块，这里不做。
 * - 具名配置字段「已设置」以字段存在（非 undefined）为准；配置已设置时对应工具参数一律
 *   忽略并逐项进 `ignored`，不做值相等判断。
 * - 被忽略参数的 `provided`/`effective` 统一字符串化：字符串原样、布尔用 `String`、
 *   对象（如配置里的身份说明）用 `JSON.stringify`、undefined 写「未设置」。
 * - 配置/字段解析、预检/档位/启动、类型分别拆在 `subagent-create-fields.ts`、
 *   `subagent-create-preflight.ts` 与 `subagent-create-types.ts`。
 * @module host/subagent-create
 */
import { randomUUID } from 'node:crypto'
import type {
  SubagentSessionIdentity,
  SubagentSessionRecord,
  SubagentsConfig,
} from '../subagent-config.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import { createSessionCatalogGuidance } from './session-catalog.ts'
import { fail } from './tool-errors.ts'
import { profileNameMap, profileServiceOf, type SessionContextProfilesService } from './profile-catalog.ts'
import { parseSubagentCreateArgs, SESSION_SPAWN_TOOL_NAME } from './subagent-create-args.ts'
import { collectIgnored, labelOf, resolveEffectiveFields, resolveNamedConfig } from './subagent-create-fields.ts'
import {
  assertPresetSupported,
  assertRouteSupported,
  assignProfileForChild,
  capabilitiesOf,
  depthLimitOf,
  safeCurrentProfile,
  spawnProviderOf,
  startSubagent,
  subagentsServiceOf,
} from './subagent-create-preflight.ts'
import {
  SESSION_SPAWN_DESCRIPTION,
  SESSION_SPAWN_OUTPUT_SCHEMA,
  SESSION_SPAWN_PROPERTIES,
} from './subagent-create-schema.ts'
import {
  SPAWN_PROVIDER,
  type ProfileCandidate,
  type ProfileFailure,
  type ProfileSummary,
  type SubagentCreateHost,
  type SubagentCreateReceipt,
} from './subagent-create-types.ts'

export type { SubagentCreateHost, SubagentCreateReceipt } from './subagent-create-types.ts'

/**
 * 执行一次子代理创建。
 *
 * 顺序：校验参数 → 解析具名配置与字段 → 能力预检 → 档位服务/候选 → 生成 childId →
 * 指派档位 → 写登记 → `startActivation`（不 await result）→ 回填名称 → 回执。
 * @param host - 工具宿主面（服务现取、当前子代理配置与登记读写）。
 * @param args - 工具参数。
 * @param exec - 工具执行上下文（完整 `exec.agent` 原样作为 parent 传入，signal 透传）。
 * @returns 会话 id、实际名称、生效值、被忽略参数与给模型看的一句话。
 */
export async function executeSubagentCreate(
  host: SubagentCreateHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SubagentCreateReceipt> {
  exec?.signal?.throwIfAborted()
  const rawArgs = args ?? {}
  const parentAgent = exec?.agent ?? undefined
  const parentSessionId = typeof parentAgent?.session?.id === 'string' ? parentAgent.session.id : undefined
  if (parentAgent === undefined || parentAgent === null || parentSessionId === undefined) {
    throw fail('session_spawn 需要一个调用会话（exec.agent）', 'SESSION_SPAWN_MISSING_AGENT')
  }

  const parsed = parseSubagentCreateArgs(rawArgs)
  const config: SubagentsConfig = host.subagents() ?? { identityFallback: 'auto', items: [] }
  const { configName, configItem } = resolveNamedConfig(config, parsed.configName)
  const profileNames = profileNameMap(host)
  const fields = resolveEffectiveFields(
    configName,
    configItem,
    parsed,
    config.identityFallback,
    profileNames === undefined ? undefined : id => profileNames.get(id),
  )

  // 能力预检：全部在生成 childId、写登记与指派档位之前完成，失败零副作用。
  const subagents = subagentsServiceOf(host)
  const provider = spawnProviderOf(subagents)
  const capabilities = capabilitiesOf(provider)
  assertPresetSupported(host, capabilities, fields.preset)
  assertRouteSupported(host, capabilities, fields.route)
  const maxDepth = depthLimitOf(subagents, capabilities)

  // 档位：显式候选（配置 > 工具参数）优先；没有显式候选且服务可用时才回退父会话当前档位。
  // 父会话当前档位查询不到只是「没有候选」，不记 ignored；指派失败则一律记原因。
  const profileService = profileServiceOf(host)
  let profileCandidate: ProfileCandidate | undefined
  let profileFailure: ProfileFailure | undefined
  if (fields.explicitProfileId !== undefined) {
    if (profileService.ok) {
      profileCandidate = { id: fields.explicitProfileId, source: fields.configProfile !== undefined ? 'config' : 'tool' }
    } else {
      profileFailure = { provided: fields.explicitProfileId, reason: profileService.reason }
    }
  } else if (profileService.ok) {
    const parentSummary = await safeCurrentProfile(profileService.service, parentSessionId)
    if (parentSummary !== undefined) {
      profileCandidate = { id: parentSummary.id, source: 'parent', summary: parentSummary }
    }
  }

  const childId = randomUUID()
  let assignedProfile: ProfileSummary | undefined
  let assignedProfileService: SessionContextProfilesService | undefined
  if (profileCandidate !== undefined && profileService.ok) {
    const assigned = await assignProfileForChild(profileService.service, childId, profileCandidate)
    assignedProfile = assigned.assignedProfile
    assignedProfileService = assigned.assignedProfileService
    if (assigned.failure !== undefined) profileFailure = assigned.failure
  }

  // 生效 AGENTS 开关：显式 false 一律 false（配置或工具）；否则档位关闭工作区指令也 false；否则注入。
  const effectiveInject = fields.requestedInject === false
    ? false
    : assignedProfile?.workspaceInstructionsOff === true ? false : true

  const ignored = collectIgnored(rawArgs, fields, parsed, effectiveInject, assignedProfile, profileFailure)

  const label = labelOf(configName, parsed.prompt)
  const identityRecord: SubagentSessionIdentity = fields.identity.mode === 'custom'
    ? { mode: 'custom', source: fields.identity.source, text: fields.identity.text }
    : fields.identity.mode === 'auto' && fields.identity.text !== undefined
      ? { mode: 'auto', source: fields.identity.source, text: fields.identity.text }
      : { mode: fields.identity.mode, source: fields.identity.source }
  const record: SubagentSessionRecord = {
    ...(configName === undefined ? {} : { configName }),
    injectAgentsMd: effectiveInject,
    identity: identityRecord,
    createdAt: new Date().toISOString(),
  }

  const signal = exec?.signal ?? new AbortController().signal
  const activationSpec: Record<string, unknown> = {
    provider: SPAWN_PROVIDER,
    childId,
    label,
    ...(parsed.name === undefined ? {} : { name: parsed.name }),
    prompt: [{ type: 'text', text: parsed.prompt }],
    parent: parentAgent,
    signal,
    delivery: 'parent',
    ...(fields.preset === undefined ? {} : { agentPreset: fields.preset }),
    // agentOptions 始终带 reasoningEffort 键：未给 effort 时显式 undefined 清掉继承，按模型默认档。
    ...(fields.route === undefined ? {} : {
      agentOptions: { provider: fields.route.provider, model: fields.route.model, reasoningEffort: fields.route.reasoningEffort },
    }),
    ...(maxDepth === undefined ? {} : { maxDepth }),
  }

  const started = await startSubagent(host, subagents, childId, record, activationSpec, assignedProfileService)

  const startedNameValue = started?.name
  const startedName = typeof startedNameValue === 'string' && startedNameValue !== '' ? startedNameValue : undefined
  const finalName = startedName ?? parsed.name
  if (finalName !== undefined) {
    try {
      host.setSessionName(childId, finalName)
    } catch {
      // 回填只是登记补充；子代理已启动成功，不把它变成创建失败。
    }
  }

  const displayName = finalName ?? childId
  const message = `已启动子代理「${displayName}」（会话 ${childId}）。完成通知会自动回到父会话；可用 session_read 查询进度，session_list 不列子代理。`
  return {
    session_id: childId,
    name: displayName,
    config_name: configName ?? null,
    effective: {
      preset: fields.preset ?? null,
      route: fields.route === undefined
        ? null
        : { provider: fields.route.provider, model: fields.route.model, reasoning_effort: fields.route.reasoningEffort ?? null },
      agents_md_injected: effectiveInject,
      identity: { mode: fields.identity.mode, source: fields.identity.source, injected: fields.identity.mode !== 'none' },
      context_profile: assignedProfile === undefined ? null : { id: assignedProfile.id, name: assignedProfile.name },
    },
    ignored,
    message,
  }
}

/**
 * 构造 `session_spawn` 工具定义。
 * @param host - 宿主面；服务与配置在执行期现取。
 * @returns 宿主 `tools.register` 接受的工具定义。
 */
export function createSubagentCreateTool(host: SubagentCreateHost): ToolDefinition<SubagentCreateReceipt> {
  return {
    name: SESSION_SPAWN_TOOL_NAME,
    description: SESSION_SPAWN_DESCRIPTION,
    // 共享目录 guidance（workspace-mods:session-catalog，与 session_create/session_update
    // 同一节）：宿主只在当前作用域能解析到本节任一工具时渲染、只渲一节；正文按在场工具
    // 分支拼（本工具在场出具名目录 + 预设 + 档位三段），每次装配求值、每段各自容错省略。
    guidance: host.sessionCatalogGuidance ?? createSessionCatalogGuidance(host),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: SESSION_SPAWN_PROPERTIES,
      required: ['prompt'],
    },
    output: {
      schema: SESSION_SPAWN_OUTPUT_SCHEMA,
      // 回执含生效值表与 ignored，按 JSON 原样交给模型，不另造摘要。
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    // 创建子代理是写操作，不能与其他调用并行。
    isConcurrencySafe: () => false,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSubagentCreate(host, args, exec)
    },
  }
}
