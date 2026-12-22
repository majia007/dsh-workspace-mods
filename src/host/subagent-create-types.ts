/**
 * `session_spawn` 的宿主面、返回值与内部解析类型。
 * @module host/subagent-create-types
 */
import type {
  NamedSubagent,
  SubagentContextPrompt,
  SubagentDescription,
  SubagentRoute,
  SubagentSessionIdentity,
  SubagentSessionRecord,
  SubagentsConfig,
} from '../subagent-config.ts'
import type { ProfileSummary } from './profile-catalog.ts'
import type { SessionCatalogGuidance } from './session-catalog.ts'

/** 固定使用本地 spawn 后端；外部后端不在本工具范围内。 */
export const SPAWN_PROVIDER = 'spawn'
/** `label` 从 prompt 首行截取的最长字符数。 */
export const LABEL_MAX_LENGTH = 80
/** prompt 首行为空时的兜底 label。 */
export const DEFAULT_LABEL = '子代理任务'
/** 档位未能指派时 ignored.effective 的固定文本。 */
export const UNASSIGNED_PROFILE = '未指派'

/** 工具宿主面：服务一律 `get`，配置与登记由 Lead 的装配提供。 */
export interface SubagentCreateHost {
  get(service: string): unknown
  /**
   * 共享目录 guidance（三创建类工具共用一节，装配处统一建一份注入）；
   * 缺省时本工厂按宿主面自建——行为不变，只是缓存不跨工具共享（单测路径）。
   */
  readonly sessionCatalogGuidance?: SessionCatalogGuidance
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
export interface SubagentsService {
  startActivation(spec: Record<string, unknown>): Promise<SubagentActivationLike> | SubagentActivationLike
  getProvider(name: string): SubagentProviderLike | undefined
  resolveMaxDepth(configured?: number | 'provider-managed'): number | undefined
}

/** `startActivation` 返回值里本工具用到的最小面（`result` 不 await，只做类型占位）。 */
export interface SubagentActivationLike {
  readonly childId?: unknown
  readonly name?: unknown
  readonly result?: unknown
  readonly dispose?: unknown
}

/** 提供方描述里本工具用到的能力位。 */
export interface SubagentCapabilitiesLike {
  readonly agentOptions?: unknown
  readonly agentPreset?: unknown
  readonly depthLimit?: unknown
  readonly outputSchema?: unknown
}

/** 子代理提供方的最小面。 */
export interface SubagentProviderLike {
  readonly capabilities?: SubagentCapabilitiesLike | null
}

/** 档位候选：显式（配置或工具参数）或父会话回退。 */
export interface ProfileCandidate {
  readonly id: string
  readonly source: 'config' | 'tool' | 'parent'
  /** 父会话回退时顺带记下摘要，子级摘要读不到时仍能给出名称与注入开关。 */
  readonly summary?: ProfileSummary
}

/** 生效模型路由：`reasoningEffort` 缺省表示按所选模型默认档（传 `undefined` 清掉继承）。 */
export interface EffectiveRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** 身份说明来源。 */
export type IdentitySource = 'config' | 'tool' | 'default'

/** 解析后的生效身份说明；custom 一定带文本，auto 可带描述正文（使用描述信息时渲染组装），none 不带。 */
export type EffectiveIdentity =
  | { readonly mode: 'custom'; readonly source: IdentitySource; readonly text: string }
  | { readonly mode: 'auto'; readonly source: IdentitySource; readonly text?: string }
  | { readonly mode: 'none'; readonly source: IdentitySource }

/** 具名配置解析结果：没传 `config` 或没命中时均为 undefined。 */
export interface ResolvedConfig {
  readonly configName: string | undefined
  readonly configItem: NamedSubagent | undefined
}

/** 档位指派失败记录：合并进 ignored 的 context_profile 条目。 */
export interface ProfileFailure {
  readonly provided: string
  readonly reason: string
}

/** 解析后的请求字段（配置 > 工具参数 > 默认）。 */
export interface EffectiveRequestFields {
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

export type { ProfileSummary } from './profile-catalog.ts'
export type { SubagentSessionIdentity }
