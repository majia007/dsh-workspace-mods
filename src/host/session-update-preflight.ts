/**
 * `session_update` 的预检阶段：在应用任何写入前完成模型目录/路由、档位服务、
 * 标题能力与模型目标的检查，并把后续应用需要的服务与目标放进 `UpdatePlan`。
 *
 * 预检失败不写标题、模型或档位；冷根会话改模型时最后一步 `resolveAgent` 会恢复加载会话，
 * 这一步的加载不会因后续应用失败而回滚（返回对象据最新状态给出 `agent_available`）。
 * @module host/session-update-preflight
 */
import { fail } from './tool-errors.ts'
import { errorCodeOf, isRecord, liveAgentOf, messageOf, serviceOf } from './session-host.ts'
import {
  buildSessionInfo,
  createSessionInfoContext,
  type SessionAgentLike,
  type SessionAgentsLike,
  type SessionHeaderLike,
  type SessionInfoHost,
  type SessionRecordLike,
  type SessionSessionsLike,
} from './session-info.ts'
import {
  profileServiceOf,
  readProfileSummary,
  ROOT_PROFILE_SERVICE_METHODS,
  type SessionContextProfilesService,
} from './profile-catalog.ts'
import type { ParsedUpdateArgs } from './session-update-args.ts'

/** 宿主 `sessionController` 的最小面（只调用 rename / resolveAgent，不调用 selectModel）。 */
export interface SessionControllerLike {
  resolveAgent?(sessionId: string): Promise<unknown> | unknown
  rename?(request: { sessionId: string; title: string }): Promise<unknown> | unknown
}

/** 宿主 `sessionTitle` 的最小面。 */
export interface SessionTitleLike {
  rename?(session: unknown, title: string): unknown
}

/** 宿主 `llm` 的最小面：模型目录与调用配置校验。 */
export interface LlmLike {
  isModelInCatalog?(provider: string, model: string): Promise<unknown> | unknown
  resolveCallConfig?(
    config: { provider: string; model: string; reasoningEffort?: string },
    signal?: AbortSignal,
  ): Promise<unknown> | unknown
}

/** 宿主 `subagents` 服务的最小面：子代理模型选择（`{ kind: 'user' }` 权威）。 */
export interface SubagentsLike {
  selectModel?(
    childId: string,
    selection: { provider: string; model: string; reasoningEffort?: string },
    authority: { kind: 'user' },
    signal: AbortSignal,
  ): Promise<unknown> | unknown
}

/** 预检解析出的应用计划；未涉及的字段为 undefined。 */
export interface UpdatePlan {
  readonly isSubagent: boolean
  readonly selection?: { provider: string; model: string; reasoningEffort?: string }
  readonly profileService?: SessionContextProfilesService
  readonly controller?: SessionControllerLike
  readonly titleService?: SessionTitleLike
  readonly titleTargetSession?: unknown
  readonly rootAgent?: SessionAgentLike
  readonly subagentsService?: SubagentsLike
}

function isNotFoundError(error: unknown): boolean {
  if (errorCodeOf(error) === 'session/not-found') return true
  const message = messageOf(error)
  return /not\s*found/i.test(message) && /session/i.test(message)
}

/**
 * 一次性完成 `session_update` 的全部预检并返回应用计划。
 * @param host - 宿主服务面。
 * @param records - 本批 `listSessions` 的会话记录（用于初始状态与子会话索引）。
 * @param header - 目标会话头。
 * @param parsed - 已解析的参数。
 * @param signal - 取消信号。
 * @returns 应用阶段需要的目标与服务。
 */
export async function preflightUpdate(
  host: SessionInfoHost,
  records: readonly SessionRecordLike[],
  header: SessionHeaderLike,
  parsed: ParsedUpdateArgs,
  signal: AbortSignal | undefined,
): Promise<UpdatePlan> {
  const isSubagent = header.origin === 'subagent'
  const agentsService = serviceOf<SessionAgentsLike>(host, 'agents')
  const initialContext = createSessionInfoContext(host, records)

  // 1) 模型/思考等级预检：模型目录、当前可读、调用配置可用。
  const modelUpdate = parsed.route !== undefined || parsed.effortGiven
  let selection: { provider: string; model: string; reasoningEffort?: string } | undefined
  if (modelUpdate) {
    let provider: string
    let model: string
    if (parsed.route !== undefined) {
      provider = parsed.route.provider
      model = parsed.route.model
    } else {
      const current = buildSessionInfo(host, header, initialContext).model
      if (current === null) {
        throw fail(
          '只修改 reasoning_effort 时需要能读出当前模型；请同时给出 provider 与 model',
          'SESSION_UPDATE_INVALID_ARGS',
        )
      }
      provider = current.provider
      model = current.model
    }
    const requestedEffort = parsed.effortGiven && parsed.effortValue !== null
      ? parsed.effortValue
      : undefined

    const llm = serviceOf<LlmLike>(host, 'llm')
    if (llm === undefined
      || typeof llm.isModelInCatalog !== 'function'
      || typeof llm.resolveCallConfig !== 'function') {
      throw fail('模型目录不可用（llm 服务缺失）；无法校验模型修改', 'SESSION_UPDATE_MODEL_UNAVAILABLE')
    }
    // 根会话要通过 agents 取 live Agent；子代理只走 subagents.selectModel，不要求 agents。
    if (!isSubagent && typeof agentsService?.get !== 'function') {
      throw fail('这个 Host 不能为会话选择模型（agents 服务缺失）', 'SESSION_UPDATE_MODEL_UNAVAILABLE')
    }
    let listed: unknown
    try {
      listed = await llm.isModelInCatalog.call(llm, provider, model)
    } catch (error) {
      signal?.throwIfAborted()
      throw fail(`模型目录读取失败：${messageOf(error)}`, 'SESSION_UPDATE_MODEL_UNAVAILABLE')
    }
    signal?.throwIfAborted()
    if (listed !== true) {
      throw fail(`模型目录里没有 ${provider}/${model}；请确认 provider 与 model 可用`, 'SESSION_UPDATE_MODEL_UNAVAILABLE')
    }
    const desired = {
      provider,
      model,
      ...(requestedEffort === undefined ? {} : { reasoningEffort: requestedEffort }),
    }
    try {
      await llm.resolveCallConfig.call(llm, desired, signal)
    } catch (error) {
      signal?.throwIfAborted()
      throw fail(`模型路由不可用：${messageOf(error)}`, 'SESSION_UPDATE_MODEL_UNAVAILABLE')
    }
    signal?.throwIfAborted()
    selection = desired
  }

  // 2) 档位预检：协议 v1 + 方法齐全；根类另需 setRootProfile；显式 id 必须在目录中。
  let profileService: SessionContextProfilesService | undefined
  if (parsed.profileGiven) {
    const lookup = profileServiceOf(host, ROOT_PROFILE_SERVICE_METHODS)
    if (!lookup.ok) {
      throw fail(`档位服务不可用（${lookup.reason}）；无法修改 context_profile`, 'SESSION_UPDATE_PROFILE_UNAVAILABLE')
    }
    if (!isSubagent && typeof lookup.service.setRootProfile !== 'function') {
      throw fail(
        '档位服务不支持为根会话设置档位（缺少 setRootProfile）；无法修改 context_profile',
        'SESSION_UPDATE_PROFILE_UNAVAILABLE',
      )
    }
    if (parsed.profileValue !== null) {
      const profileId = parsed.profileValue
      let listed: unknown
      try {
        listed = lookup.service.listProfiles.call(lookup.service)
      } catch (error) {
        throw fail(`读取档位列表失败：${messageOf(error)}`, 'SESSION_UPDATE_PROFILE_UNAVAILABLE')
      }
      if (!Array.isArray(listed)) {
        throw fail('读取档位列表失败（返回值不是列表）', 'SESSION_UPDATE_PROFILE_UNAVAILABLE')
      }
      const exists = listed.some((entry) => {
        const summary = readProfileSummary(entry)
        return summary !== undefined && summary.id === profileId && summary.id !== 'none'
      })
      if (profileId === 'none' || !exists) {
        throw fail(`档位不存在：${profileId}（清除档位请传 null）`, 'SESSION_UPDATE_UNKNOWN_PROFILE')
      }
    }
    profileService = lookup.service
  }

  // 3) 标题预检：根类需 sessionController.rename；子代理需 live Session 且 sessionTitle.rename。
  let controller: SessionControllerLike | undefined
  let titleService: SessionTitleLike | undefined
  let titleTargetSession: unknown
  if (parsed.title !== undefined) {
    if (isSubagent) {
      const sessions = serviceOf<SessionSessionsLike>(host, 'sessions')
      let live: unknown
      if (typeof sessions?.get === 'function') {
        try {
          live = sessions.get(parsed.targetId) ?? undefined
        } catch {
          live = undefined
        }
      }
      if (live === undefined || live === null) {
        const agent = liveAgentOf(agentsService, parsed.targetId)
        if (agent?.session !== undefined && agent.session !== null) live = agent.session
      }
      if (live === undefined || live === null) {
        throw fail(
          `冷子代理会话不支持改名：会话 ${parsed.targetId} 需要先恢复为 live 会话`,
          'SESSION_UPDATE_TITLE_UNSUPPORTED',
        )
      }
      const titles = serviceOf<SessionTitleLike>(host, 'sessionTitle')
      if (typeof titles?.rename !== 'function') {
        throw fail('这个 Host 不支持为子代理会话改名（sessionTitle 服务缺失）', 'SESSION_UPDATE_TITLE_UNSUPPORTED')
      }
      titleService = titles
      titleTargetSession = live
    } else {
      const sessionController = serviceOf<SessionControllerLike>(host, 'sessionController')
      if (typeof sessionController?.rename !== 'function') {
        throw fail('这个 Host 不能重命名会话（sessionController.rename 缺失）', 'SESSION_UPDATE_UNAVAILABLE')
      }
      controller = sessionController
    }
  }

  // 4) 模型目标：根类取 live Agent，冷根经 resolveAgent 恢复；子代理只校验 selectModel 可用。
  let rootAgent: SessionAgentLike | undefined
  let subagentsService: SubagentsLike | undefined
  if (modelUpdate) {
    if (isSubagent) {
      const subagents = serviceOf<SubagentsLike>(host, 'subagents')
      if (typeof subagents?.selectModel !== 'function') {
        throw fail('这个 Host 不能修改子代理模型（subagents.selectModel 缺失）', 'SESSION_UPDATE_MODEL_UNAVAILABLE')
      }
      subagentsService = subagents
    } else {
      const liveAgent = liveAgentOf(agentsService, parsed.targetId)
      if (liveAgent !== undefined) {
        rootAgent = liveAgent
      } else {
        const sessionController = controller ?? serviceOf<SessionControllerLike>(host, 'sessionController')
        if (typeof sessionController?.resolveAgent !== 'function') {
          throw fail(
            '这个 Host 不能恢复冷会话以修改模型（sessionController.resolveAgent 缺失）',
            'SESSION_UPDATE_MODEL_UNAVAILABLE',
          )
        }
        let resolved: unknown
        try {
          resolved = await sessionController.resolveAgent.call(sessionController, parsed.targetId)
        } catch (error) {
          signal?.throwIfAborted()
          if (isNotFoundError(error)) {
            throw fail(`会话 ${parsed.targetId} 不存在`, 'SESSION_UPDATE_SESSION_NOT_FOUND')
          }
          throw fail(`恢复会话 ${parsed.targetId} 失败：${messageOf(error)}`, 'SESSION_UPDATE_MODEL_FAILED')
        }
        signal?.throwIfAborted()
        if (isRecord(resolved) && resolved['error'] !== undefined && resolved['error'] !== null) {
          const error = resolved['error']
          if (isNotFoundError(error)) {
            throw fail(`会话 ${parsed.targetId} 不存在`, 'SESSION_UPDATE_SESSION_NOT_FOUND')
          }
          throw fail(`恢复会话 ${parsed.targetId} 失败：${messageOf(error)}`, 'SESSION_UPDATE_MODEL_FAILED')
        }
        const agent = isRecord(resolved) ? resolved['agent'] as SessionAgentLike | undefined : undefined
        if (agent === undefined || agent === null || typeof agent !== 'object') {
          throw fail(`恢复会话 ${parsed.targetId} 失败：resolveAgent 未返回 Agent`, 'SESSION_UPDATE_MODEL_FAILED')
        }
        rootAgent = agent
      }
    }
  }

  return {
    isSubagent,
    selection,
    profileService,
    controller,
    titleService,
    titleTargetSession,
    rootAgent,
    subagentsService,
  }
}
