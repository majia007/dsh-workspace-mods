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
 * @module host/subagent-create
 */
import { randomUUID } from 'node:crypto'
import {
  renderDescriptionBody,
  renderSubagentCatalog,
  type NamedSubagent,
  type SubagentRoute,
  type SubagentDescription,
  type SubagentContextPrompt,
  type SubagentSessionIdentity,
  type SubagentSessionRecord,
  type SubagentsConfig,
} from '../subagent-config.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import { presetCatalogText, type PresetCatalogCache } from './session-create.ts'
import { fail } from './tool-errors.ts'
import {
  describeIdentity,
  describeValue,
  parseSubagentCreateArgs,
  providedValue,
  SESSION_SPAWN_TOOL_NAME,
  type ParsedArgs,
} from './subagent-create-args.ts'
import {
  SESSION_SPAWN_DESCRIPTION,
  SESSION_SPAWN_OUTPUT_SCHEMA,
  SESSION_SPAWN_PROPERTIES,
} from './subagent-create-schema.ts'

/** 工具名。 */
const TOOL_NAME = SESSION_SPAWN_TOOL_NAME
/** 固定使用本地 spawn 后端；外部后端不在本工具范围内。 */
const SPAWN_PROVIDER = 'spawn'
/** `label` 从 prompt 首行截取的最长字符数。 */
const LABEL_MAX_LENGTH = 80
/** prompt 首行为空时的兜底 label。 */
const DEFAULT_LABEL = '子代理任务'
/** 档位未能指派时 ignored.effective 的固定文本。 */
const UNASSIGNED_PROFILE = '未指派'

/** 工具宿主面：服务一律 `get`，配置与登记由 Lead 的装配提供。 */
export interface SubagentCreateHost {
  get(service: string): unknown
  /** 当前子代理配置（Host 运行时读盘归一化后的值）。 */
  subagents(): SubagentsConfig
  /** 登记子代理会话（Lead 保证写入内存 + 落盘；有界淘汰）。 */
  rememberSession(sessionId: string, record: SubagentSessionRecord): void
  forgetSession(sessionId: string): void
  /** `startActivation` 返回实际名称后回填。 */
  setSessionName(sessionId: string, name: string): void
}

/** 工具返回：会话 id、实际名称、具名配置名、生效值表、被忽略参数与给模型看的一句话。 */
export interface SubagentCreateReceipt {
  session_id: string
  name: string
  config_name: string | null
  effective: {
    preset: string | null
    route: { provider: string; model: string; reasoning_effort: string | null } | null
    agents_md_injected: boolean
    identity: { mode: 'custom' | 'auto' | 'none'; source: 'config' | 'tool' | 'default'; injected: boolean }
    context_profile: { id: string; name: string } | null
  }
  ignored: Array<{ field: string; provided: string; effective: string; reason?: string }>
  message: string
}

/** 宿主 `subagents` 服务的最小面。 */
interface SubagentsService {
  startActivation(spec: Record<string, unknown>): Promise<SubagentActivationLike> | SubagentActivationLike
  getProvider(name: string): SubagentProviderLike | undefined
  resolveMaxDepth(configured?: number | 'provider-managed'): number | undefined
}

/** `startActivation` 返回值里本工具用到的最小面（`result` 不 await，只做类型占位）。 */
interface SubagentActivationLike {
  readonly childId?: unknown
  readonly name?: unknown
  readonly result?: unknown
  readonly dispose?: unknown
}

/** 提供方描述里本工具用到的能力位。 */
interface SubagentCapabilitiesLike {
  readonly agentOptions?: unknown
  readonly agentPreset?: unknown
  readonly depthLimit?: unknown
  readonly outputSchema?: unknown
}

/** 子代理提供方的最小面。 */
interface SubagentProviderLike {
  readonly capabilities?: SubagentCapabilitiesLike | null
}

/** 档位摘要：`workspaceInstructionsOff` 为 true 时，即使未显式关闭也不注入工作区指令。 */
interface ProfileSummary {
  readonly id: string
  readonly name: string
  readonly workspaceInstructionsOff: boolean
}

/** 档位服务 `sessionContextProfiles`（protocolVersion 1）的最小面。 */
interface SessionContextProfilesService {
  listProfiles(): unknown
  assign(sessionId: string, profileId: string): unknown
  release(sessionId: string): unknown
  assignmentOf(sessionId: string): unknown
  currentProfileOf(sessionId: string): unknown
}

/** 档位服务可用性判断结果。 */
type ProfileServiceLookup =
  | { readonly ok: true; readonly service: SessionContextProfilesService }
  | { readonly ok: false; readonly reason: string }

/** 档位候选：显式（配置或工具参数）或父会话回退。 */
interface ProfileCandidate {
  readonly id: string
  readonly source: 'config' | 'tool' | 'parent'
  /** 父会话回退时顺带记下摘要，子级摘要读不到时仍能给出名称与注入开关。 */
  readonly summary?: ProfileSummary
}

/** 生效模型路由：`reasoningEffort` 缺省表示按所选模型默认档（传 `undefined` 清掉继承）。 */
interface EffectiveRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** 身份说明来源。 */
type IdentitySource = 'config' | 'tool' | 'default'

/** 解析后的生效身份说明；custom 一定带文本，auto 可带描述正文（使用描述信息时渲染组装），none 不带。 */
type EffectiveIdentity =
  | { readonly mode: 'custom'; readonly source: IdentitySource; readonly text: string }
  | { readonly mode: 'auto'; readonly source: IdentitySource; readonly text?: string }
  | { readonly mode: 'none'; readonly source: IdentitySource }

/** 具名配置解析结果：没传 `config` 或没命中时均为 undefined。 */
interface ResolvedConfig {
  readonly configName: string | undefined
  readonly configItem: NamedSubagent | undefined
}

/** 按名称精确匹配具名配置；找不到时列出当前配置名或「（无）」。 */
function resolveNamedConfig(config: SubagentsConfig, requested: string | undefined): ResolvedConfig {
  if (requested === undefined) return { configName: undefined, configItem: undefined }
  const items = Array.isArray(config.items) ? config.items : []
  const item = items.find(entry => entry.name === requested)
  if (item === undefined) {
    const names = items
      .map(entry => entry.name)
      .filter((name): name is string => typeof name === 'string' && name !== '')
    throw fail(
      names.length === 0
        ? `具名子代理配置「${requested}」不存在；当前没有具名配置（无）`
        : `具名子代理配置「${requested}」不存在；现有配置：${names.join('、')}`,
      'SESSION_SPAWN_UNKNOWN_CONFIG',
    )
  }
  return { configName: item.name, configItem: item }
}

/** `label`：用配置时取配置名，否则取 prompt 首行去空白后截 80 字符。 */
function labelOf(configName: string | undefined, prompt: string): string {
  if (configName !== undefined) return configName
  const firstLine = prompt.split(/\r?\n/, 1)[0]?.trim() ?? ''
  const clipped = firstLine.slice(0, LABEL_MAX_LENGTH)
  return clipped === '' ? DEFAULT_LABEL : clipped
}

/**
 * 解析生效注入身份：上下文提示（自定义/不注入）> 使用描述信息（按描述正文渲染，登记只存正文、
 * `你是{name}` 的组装在渲染时做）> 工具参数 > 默认。
 * 描述与提示都未设置时：工具 identity 原文直注、identity_mode=auto 按生效字段拼标准格式正文。
 */
function resolveIdentity(
  configItem: NamedSubagent | undefined,
  parsed: ParsedArgs,
  fallback: SubagentsConfig['identityFallback'],
  profileNameOf: ((profileId: string) => string | undefined) | undefined,
  autoBody: string,
): EffectiveIdentity {
  const configPrompt = configItem?.contextPrompt
  if (configPrompt?.mode === 'custom') return { mode: 'custom', source: 'config', text: configPrompt.text }
  if (configPrompt?.mode === 'none') return { mode: 'none', source: 'config' }
  if (configPrompt?.mode === 'description' || configItem?.description !== undefined) {
    const body = configItem === undefined ? '' : renderDescriptionBody(configItem, fallback, profileNameOf)
    return { mode: 'auto', source: 'config', text: body }
  }
  if (parsed.identity !== undefined) return { mode: 'custom', source: 'tool', text: parsed.identity }
  if (parsed.identityMode === 'none') return { mode: 'none', source: 'tool' }
  if (parsed.identityMode === 'auto') return { mode: 'auto', source: 'tool', text: autoBody }
  return fallback === 'none'
    ? { mode: 'none', source: 'default' }
    : { mode: 'auto', source: 'default', text: autoBody }
}

/** 读取 `subagents` 服务；缺失或接口不完整报 SESSION_SPAWN_UNAVAILABLE。 */
function subagentsServiceOf(host: SubagentCreateHost): SubagentsService {
  let raw: unknown
  try {
    raw = host.get('subagents')
  } catch {
    raw = undefined
  }
  if (typeof raw !== 'object' || raw === null) {
    throw fail('这个 Host 不能创建子代理（subagents 服务缺失）；请确认已挂载子代理运行时', 'SESSION_SPAWN_UNAVAILABLE')
  }
  const service = raw as Partial<SubagentsService>
  if (typeof service.startActivation !== 'function'
    || typeof service.getProvider !== 'function'
    || typeof service.resolveMaxDepth !== 'function') {
    throw fail(
      '这个 Host 不能创建子代理（subagents 服务缺少 startActivation / getProvider / resolveMaxDepth）',
      'SESSION_SPAWN_UNAVAILABLE',
    )
  }
  return raw as SubagentsService
}

/** 取固定的 spawn 后端；未注册报 SESSION_SPAWN_PROVIDER_UNAVAILABLE。 */
function spawnProviderOf(service: SubagentsService): SubagentProviderLike {
  let provider: SubagentProviderLike | undefined
  try {
    provider = service.getProvider.call(service, SPAWN_PROVIDER)
  } catch {
    provider = undefined
  }
  if (typeof provider !== 'object' || provider === null) {
    throw fail(
      '子代理后端 spawn 未注册（subagents.getProvider("spawn") 无结果）；请确认 spawn 提供方已加载',
      'SESSION_SPAWN_PROVIDER_UNAVAILABLE',
    )
  }
  return provider
}

/** 取提供方能力位；缺 capabilities 对象时视为全不支持。 */
function capabilitiesOf(provider: SubagentProviderLike): SubagentCapabilitiesLike {
  const capabilities = provider.capabilities
  return typeof capabilities === 'object' && capabilities !== null ? capabilities : {}
}

/** 显式预设预检：后端要支持独立预设，且预设服务必须在位。 */
function assertPresetSupported(
  host: SubagentCreateHost,
  capabilities: SubagentCapabilitiesLike,
  preset: string | undefined,
): void {
  if (preset === undefined) return
  if (capabilities.agentPreset !== true) {
    throw fail('子代理后端 spawn 不支持独立 agent 预设（能力 agentPreset 不可用）', 'SESSION_SPAWN_UNSUPPORTED')
  }
  let presets: unknown
  try {
    presets = host.get('agentPresets')
  } catch {
    presets = undefined
  }
  if (presets === undefined || presets === null) {
    throw fail('agent 预设服务不可用（agentPresets 缺失）；去掉预设或启用预设服务后重试', 'SESSION_SPAWN_PRESET_UNAVAILABLE')
  }
}

/** 显式路由预检：后端要支持子级 agentOptions，且模型目录（llm 服务）可读。 */
function assertRouteSupported(
  host: SubagentCreateHost,
  capabilities: SubagentCapabilitiesLike,
  route: EffectiveRoute | undefined,
): void {
  if (route === undefined) return
  if (capabilities.agentOptions !== true) {
    throw fail('子代理后端 spawn 不支持子级模型路由（能力 agentOptions 不可用）', 'SESSION_SPAWN_UNSUPPORTED')
  }
  let llm: unknown
  try {
    llm = host.get('llm')
  } catch {
    throw fail('模型目录不可用（llm 服务不可读）；无法校验显式模型路由', 'SESSION_SPAWN_MODEL_UNAVAILABLE')
  }
  if (llm === undefined || llm === null) {
    throw fail('模型目录不可用（llm 服务缺失）；无法校验显式模型路由', 'SESSION_SPAWN_MODEL_UNAVAILABLE')
  }
}

/** 读当前深度上限；为数字时要求后端具备 depthLimit 能力，消息说明不支持深度。 */
function depthLimitOf(service: SubagentsService, capabilities: SubagentCapabilitiesLike): number | undefined {
  const resolved = service.resolveMaxDepth.call(service, undefined)
  if (typeof resolved !== 'number') return undefined
  if (capabilities.depthLimit !== true) {
    throw fail(
      `子代理后端 spawn 不支持深度限制（能力 depthLimit 不可用），但当前最大深度为 ${String(resolved)}；请调低或移除深度设置`,
      'SESSION_SPAWN_UNSUPPORTED',
    )
  }
  return resolved
}

/** 档位服务可用性：对象、protocolVersion === 1，且五个必需方法都是函数。 */
function profileServiceOf(host: SubagentCreateHost): ProfileServiceLookup {
  let raw: unknown
  try {
    raw = host.get('sessionContextProfiles')
  } catch {
    raw = undefined
  }
  if (typeof raw !== 'object' || raw === null) return { ok: false, reason: '档位服务不可用' }
  const record = raw as Record<string, unknown>
  const version = record['protocolVersion']
  if (version !== 1) {
    const actual = version === undefined ? '未声明' : describeValue(version)
    return { ok: false, reason: `档位服务协议版本不匹配（需要 1，实际 ${actual}）` }
  }
  const required = ['listProfiles', 'assign', 'release', 'currentProfileOf', 'assignmentOf'] as const
  if (required.some(name => typeof record[name] !== 'function')) {
    return { ok: false, reason: '档位服务不可用（缺少必需方法）' }
  }
  return { ok: true, service: raw as SessionContextProfilesService }
}

/** 归一化档位摘要；坏值返回 undefined。 */
function readProfileSummary(raw: unknown): ProfileSummary | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const idText = record['id']
  if (typeof idText !== 'string' || idText.trim() === '') return undefined
  const id = idText.trim()
  const nameText = record['name']
  const name = typeof nameText === 'string' && nameText.trim() !== '' ? nameText.trim() : id
  return { id, name, workspaceInstructionsOff: record['workspaceInstructionsOff'] === true }
}

/** 查询某会话的当前档位摘要；服务抛错按「无档位」处理。 */
async function safeCurrentProfile(
  service: SessionContextProfilesService,
  sessionId: string,
): Promise<ProfileSummary | undefined> {
  try {
    return readProfileSummary(await service.currentProfileOf.call(service, sessionId))
  } catch {
    return undefined
  }
}

/**
 * 指派成功后取摘要：先问子代理当前档位，再查列表，最后退回候选自带摘要/候选 id。
 * 摘要读取失败不回滚已成功的指派；读不到时按「关闭工作区指令」保守处理（宁可不注入，
 * 不能让闸门漏注册）。
 */
async function resolveAssignedProfile(
  service: SessionContextProfilesService,
  childId: string,
  candidate: ProfileCandidate,
): Promise<ProfileSummary> {
  const current = await safeCurrentProfile(service, childId)
  if (current !== undefined && current.id === candidate.id) return current
  try {
    const listed = await service.listProfiles.call(service)
    if (Array.isArray(listed)) {
      for (const entry of listed) {
        const summary = readProfileSummary(entry)
        if (summary !== undefined && summary.id === candidate.id) return summary
      }
    }
  } catch {
    // 摘要列表读不到时退回候选自带的信息；指派已经成功，不因此回滚。
  }
  // 指派已成功但摘要读不到时不能假定档位没关工作区指令：保守按「不注入」处理，
  // 否则档位实际关了指令时 AGENTS.md 闸门不会注册（漏拦）。名称只能退回候选 id。
  return candidate.summary ?? { id: candidate.id, name: candidate.id, workspaceInstructionsOff: true }
}

/** 错误对象上的 message（保留宿主原文；空消息退回 String）。 */
function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message === '' ? String(error) : error.message
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message !== '') return message
  }
  return String(error)
}

/** 错误对象上的字符串 code（没有则 undefined）。 */
function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && code !== '' ? code : undefined
}

/** 启动失败摘要：保留宿主 message，能拿到 code 时附在末尾。 */
function startFailureMessage(error: unknown): string {
  const message = errorMessageOf(error)
  const code = errorCodeOf(error)
  return code === undefined || message.includes(code) ? message : `${message}（${code}）`
}

/** 档位指派失败原因：优先 error.message，空消息退回 code，再退回兜底文本。 */
function reasonOf(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    if (error.message.trim() !== '') return error.message
    return errorCodeOf(error) ?? fallback
  }
  const code = errorCodeOf(error)
  if (code !== undefined) return code
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim() !== '') return message
  }
  const text = String(error)
  return text === '' || text === '[object Object]' ? fallback : text
}

/** 档位指派失败记录：合并进 ignored 的 context_profile 条目。 */
interface ProfileFailure {
  readonly provided: string
  readonly reason: string
}

/** 解析后的请求字段（配置 > 工具参数 > 默认）。 */
interface EffectiveRequestFields {
  readonly configName: string | undefined
  readonly configPreset: string | undefined
  readonly configRoute: SubagentRoute | undefined
  readonly configInject: boolean | undefined
  readonly configProfile: string | undefined
  readonly configDescription: SubagentDescription | undefined
  readonly configPrompt: SubagentContextPrompt | undefined
  readonly preset: string | undefined
  readonly route: EffectiveRoute | undefined
  readonly requestedInject: boolean
  readonly explicitProfileId: string | undefined
  readonly identity: EffectiveIdentity
}

/** 字段解析：具名配置字段已设置 → 用配置值并忽略工具参数；未设置 → 工具参数；否则默认。 */
function resolveEffectiveFields(
  configName: string | undefined,
  configItem: NamedSubagent | undefined,
  parsed: ParsedArgs,
  fallback: SubagentsConfig['identityFallback'],
  profileNameOf?: (profileId: string) => string | undefined,
): EffectiveRequestFields {
  const configPreset = configItem?.preset
  const configRoute = configItem?.route
  const configInject = configItem?.injectAgentsMd
  const configProfile = configItem?.contextProfile
  const configDescription = configItem?.description
  const configPrompt = configItem?.contextPrompt
  const preset = configPreset ?? parsed.agentPreset
  const route: EffectiveRoute | undefined = configRoute !== undefined
    ? {
        provider: configRoute.provider,
        model: configRoute.model,
        ...(configRoute.reasoningEffort === undefined ? {} : { reasoningEffort: configRoute.reasoningEffort }),
      }
    : parsed.provider !== undefined && parsed.model !== undefined
      ? {
          provider: parsed.provider,
          model: parsed.model,
          ...(parsed.reasoningEffort === undefined ? {} : { reasoningEffort: parsed.reasoningEffort }),
        }
      : undefined
  const requestedInject = configInject ?? parsed.injectAgentsMd ?? true
  const explicitProfileId = configProfile ?? parsed.contextProfile
  // 工具 auto / 默认回落时按本次生效字段拼标准格式正文（与配置描述无关，注入渲染时统一组装）。
  const autoBody = renderDescriptionBody({
    name: configItem?.name ?? '',
    preset,
    route,
    injectAgentsMd: requestedInject,
    contextProfile: explicitProfileId,
    description: { mode: 'auto' },
  }, fallback, profileNameOf)
  return {
    configName,
    configPreset,
    configRoute,
    configInject,
    configProfile,
    configDescription,
    configPrompt,
    preset,
    route,
    requestedInject,
    explicitProfileId,
    identity: resolveIdentity(configItem, parsed, fallback, profileNameOf, autoBody),
  }
}

/**
 * 汇总被忽略的工具参数（字段顺序固定：agent_preset → 路由 → inject → 档位 → 身份）。
 * 档位失败与配置覆盖合并成单条 context_profile（不再同时出现两条矛盾记录）。
 */
function collectIgnored(
  rawArgs: Record<string, unknown>,
  fields: EffectiveRequestFields,
  parsed: ParsedArgs,
  effectiveInject: boolean,
  assignedProfile: ProfileSummary | undefined,
  profileFailure: ProfileFailure | undefined,
): SubagentCreateReceipt['ignored'] {
  const ignored: SubagentCreateReceipt['ignored'] = []
  if (fields.configPreset !== undefined && parsed.agentPreset !== undefined) {
    ignored.push({
      field: 'agent_preset',
      provided: providedValue(rawArgs, 'agent_preset'),
      effective: fields.configPreset,
    })
  }
  if (fields.configRoute !== undefined) {
    if (parsed.provider !== undefined) {
      ignored.push({ field: 'provider', provided: providedValue(rawArgs, 'provider'), effective: fields.configRoute.provider })
    }
    if (parsed.model !== undefined) {
      ignored.push({ field: 'model', provided: providedValue(rawArgs, 'model'), effective: fields.configRoute.model })
    }
    if (parsed.reasoningEffort !== undefined) {
      ignored.push({
        field: 'reasoning_effort',
        provided: providedValue(rawArgs, 'reasoning_effort'),
        // 配置 route 未设思考等级时按模型默认档；这里用稳定文本「未设置」表示显式清空继承。
        effective: describeValue(fields.configRoute.reasoningEffort),
      })
    }
  }
  const injectOverriddenByConfig = fields.configInject !== undefined && parsed.injectAgentsMd !== undefined
  const injectOffByProfile = fields.requestedInject !== effectiveInject
    && (fields.configInject !== undefined || parsed.injectAgentsMd !== undefined)
  if (injectOverriddenByConfig || injectOffByProfile) {
    ignored.push({
      field: 'inject_agents_md',
      provided: fields.configInject !== undefined && parsed.injectAgentsMd === undefined
        ? String(fields.configInject)
        : providedValue(rawArgs, 'inject_agents_md'),
      effective: String(effectiveInject),
      ...(fields.configInject !== effectiveInject ? { reason: '档位关闭了工作区指令，最终不注入' } : {}),
    })
  }
  const configOverridesProfile = fields.configProfile !== undefined && parsed.contextProfile !== undefined
  if (configOverridesProfile || profileFailure !== undefined) {
    ignored.push({
      field: 'context_profile',
      provided: configOverridesProfile
        ? providedValue(rawArgs, 'context_profile')
        : profileFailure?.provided ?? fields.explicitProfileId ?? '',
      effective: assignedProfile === undefined ? UNASSIGNED_PROFILE : assignedProfile.id,
      ...(profileFailure === undefined ? {} : { reason: profileFailure.reason }),
    })
  }
  if (fields.configDescription !== undefined || fields.configPrompt !== undefined) {
    const effectiveIdentity = describeIdentity(fields.identity)
    if (parsed.identity !== undefined) {
      ignored.push({ field: 'identity', provided: providedValue(rawArgs, 'identity'), effective: effectiveIdentity })
    }
    if (parsed.identityMode !== undefined) {
      ignored.push({ field: 'identity_mode', provided: providedValue(rawArgs, 'identity_mode'), effective: effectiveIdentity })
    }
  }
  return ignored
}

/** 指派档位并读取摘要；assign 抛错不回滚指派，转为 failure 供 ignored 记录。 */
async function assignProfileForChild(
  service: SessionContextProfilesService,
  childId: string,
  candidate: ProfileCandidate,
): Promise<{
  readonly assignedProfile?: ProfileSummary
  readonly assignedProfileService?: SessionContextProfilesService
  readonly failure?: ProfileFailure
}> {
  try {
    await service.assign.call(service, childId, candidate.id)
  } catch (error) {
    return { failure: { provided: candidate.id, reason: reasonOf(error, '档位指派失败') } }
  }
  // 摘要读取失败不回滚已成功的指派：resolveAssignedProfile 内部全部兜底。
  const assignedProfile = await resolveAssignedProfile(service, childId, candidate)
  return { assignedProfile, assignedProfileService: service }
}

/** 先登记再启动；启动失败回滚登记并释放已指派的档位，随后以统一错误码抛出。 */
async function startSubagent(
  host: SubagentCreateHost,
  subagents: SubagentsService,
  childId: string,
  record: SubagentSessionRecord,
  activationSpec: Record<string, unknown>,
  assignedProfileService: SessionContextProfilesService | undefined,
): Promise<SubagentActivationLike> {
  let remembered = false
  try {
    host.rememberSession(childId, record)
    remembered = true
    // 不 await started.result：完成通知由宿主在后台送回父会话。
    return await subagents.startActivation.call(subagents, activationSpec)
  } catch (error) {
    if (remembered) {
      try {
        host.forgetSession(childId)
      } catch {
        // 登记回滚失败不覆盖原始创建错误。
      }
    }
    let releaseNote = ''
    if (assignedProfileService !== undefined) {
      try {
        await assignedProfileService.release.call(assignedProfileService, childId)
      } catch (releaseError) {
        // 释放失败只记在摘要末尾，原创建错误与错误码仍是主因。
        releaseNote = `；档位释放失败：${errorMessageOf(releaseError)}`
      }
    }
    throw fail(`创建子代理失败：${startFailureMessage(error)}${releaseNote}`, 'SESSION_SPAWN_FAILED')
  }
}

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
  const fields = resolveEffectiveFields(configName, configItem, parsed, config.identityFallback, profileNames === undefined ? undefined : id => profileNames.get(id))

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

/** 档位 id → 显示名表（目录段拼档位名用）；服务不可用/版本不匹配/读取失败返回 undefined，调用方按 id 显。 */
function profileNameMap(host: SubagentCreateHost): ReadonlyMap<string, string> | undefined {
  const lookup = profileServiceOf(host)
  if (!lookup.ok) return undefined
  try {
    const listed = lookup.service.listProfiles.call(lookup.service)
    if (!Array.isArray(listed)) return undefined
    const names = new Map<string, string>()
    for (const entry of listed) {
      const summary = readProfileSummary(entry)
      if (summary !== undefined) names.set(summary.id, summary.name)
    }
    return names
  } catch {
    return undefined
  }
}

/**
 * 可用档位目录：档位服务可用时同步读列表（`listProfiles` 是内存操作，不 await）；
 * 服务缺失、版本不匹配或读取失败返回空串，只省略这一段。
 */
function renderProfileCatalog(host: SubagentCreateHost): string {
  const lookup = profileServiceOf(host)
  if (!lookup.ok) return ''
  try {
    const listed = lookup.service.listProfiles.call(lookup.service)
    if (!Array.isArray(listed)) return ''
    const entries: string[] = []
    for (const raw of listed) {
      const summary = readProfileSummary(raw)
      if (summary === undefined || summary.id === 'none') continue
      entries.push(summary.name === summary.id ? summary.id : `${summary.id}（${summary.name}）`)
    }
    return entries.length === 0 ? '' : `可用会话档位：${entries.join('、')}`
  } catch {
    return ''
  }
}

/**
 * 构造 `session_spawn` 工具定义。
 * @param host - 宿主面；服务与配置在执行期现取。
 * @returns 宿主 `tools.register` 接受的工具定义。
 */
export function createSubagentCreateTool(host: SubagentCreateHost): ToolDefinition<SubagentCreateReceipt> {
  const presets: PresetCatalogCache = { text: '', fetchedAt: 0, pending: false }
  return {
    name: TOOL_NAME,
    description: SESSION_SPAWN_DESCRIPTION,
    // guidance 段（默认段名 tool:session_spawn）：宿主只在当前作用域能解析到本工具时才渲染，
    // 正文每次装配求值。三段各自容错：具名配置目录、agent 预设（异步缓存）、会话档位。
    guidance: {
      order: 'TOOL_SUBAGENT',
      text: () => {
        const parts: string[] = []
        try {
          const names = profileNameMap(host)
          const catalog = renderSubagentCatalog(host.subagents(), names === undefined ? undefined : id => names.get(id))
          if (catalog !== '') parts.push(catalog)
        } catch {
          // 具名配置目录读不到：省略这一段。
        }
        try {
          const presetText = presetCatalogText(host, presets)
          if (presetText !== '') parts.push(presetText)
        } catch {
          // 预设目录读不到：省略这一段。
        }
        try {
          const profileText = renderProfileCatalog(host)
          if (profileText !== '') parts.push(profileText)
        } catch {
          // 档位目录读不到：省略这一段。
        }
        return parts.join('\n')
      },
    },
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
