/**
 * `session_spawn` 的服务/能力预检、档位指派与启动（含失败回滚）。
 * 能力预检全部在生成 childId、写登记与指派档位之前完成。
 * @module host/subagent-create-preflight
 */
import {
  readProfileSummary,
  type ProfileSummary,
  type SessionContextProfilesService,
} from './profile-catalog.ts'
import { fail } from './tool-errors.ts'
import type { SubagentSessionRecord } from '../subagent-config.ts'
import {
  SPAWN_PROVIDER,
  type EffectiveRoute,
  type ProfileCandidate,
  type ProfileFailure,
  type SubagentActivationLike,
  type SubagentCapabilitiesLike,
  type SubagentCreateHost,
  type SubagentProviderLike,
  type SubagentsService,
} from './subagent-create-types.ts'

/** 读取 `subagents` 服务；缺失或接口不完整报 SESSION_SPAWN_UNAVAILABLE。 */
export function subagentsServiceOf(host: SubagentCreateHost): SubagentsService {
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
export function spawnProviderOf(service: SubagentsService): SubagentProviderLike {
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
export function capabilitiesOf(provider: SubagentProviderLike): SubagentCapabilitiesLike {
  const capabilities = provider.capabilities
  return typeof capabilities === 'object' && capabilities !== null ? capabilities : {}
}

/** 显式预设预检：后端要支持独立预设，且预设服务必须在位。 */
export function assertPresetSupported(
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
export function assertRouteSupported(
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
export function depthLimitOf(service: SubagentsService, capabilities: SubagentCapabilitiesLike): number | undefined {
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

/** 查询某会话的当前档位摘要；服务抛错按「无档位」处理。 */
export async function safeCurrentProfile(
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

/** 指派档位并读取摘要；assign 抛错不回滚指派，转为 failure 供 ignored 记录。 */
export async function assignProfileForChild(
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
export async function startSubagent(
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
