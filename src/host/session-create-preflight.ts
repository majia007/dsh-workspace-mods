/**
 * `session_create` 的创建前预检与创建后写入（模型路由、根会话档位）。
 * 预检全部在 `sessionController.create` 之前完成，失败不建会话。
 * @module host/session-create-preflight
 */
import { fail } from './tool-errors.ts'
import { messageOf } from './session-host.ts'
import {
  profileServiceOf,
  readProfileSummary,
  ROOT_PROFILE_SERVICE_METHODS,
  type SessionContextProfilesService,
} from './profile-catalog.ts'
import type {
  AgentsLike,
  LlmLike,
  RequestedRoute,
  SessionCreateHost,
} from './session-create-types.ts'

/**
 * 显式路由预检：模型目录可读、当前列出该模型、provider/model/思考等级组合可用。
 * 与宿主 `sessionController.selectModel` 同一套校验；全部在创建会话之前完成。
 */
export async function preflightRoute(
  host: SessionCreateHost,
  route: RequestedRoute | undefined,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (route === undefined) return
  const llm = host.get('llm') as LlmLike | undefined
  if (llm === undefined || llm === null
    || typeof llm.isModelInCatalog !== 'function'
    || typeof llm.resolveCallConfig !== 'function') {
    throw fail('模型目录不可用（llm 服务缺失）；无法校验显式模型路由', 'SESSION_CREATE_MODEL_UNAVAILABLE')
  }
  const agents = host.get('agents') as AgentsLike | undefined
  if (typeof agents?.get !== 'function') {
    throw fail('这个 Host 不能为会话选择模型（agents 服务缺失）', 'SESSION_CREATE_MODEL_UNAVAILABLE')
  }
  let listed: unknown
  try {
    listed = await llm.isModelInCatalog(route.provider, route.model)
  } catch (error) {
    throw fail(`模型目录读取失败：${messageOf(error)}`, 'SESSION_CREATE_MODEL_UNAVAILABLE')
  }
  if (listed !== true) {
    throw fail(`模型目录里没有 ${route.provider}/${route.model}；请确认 provider 与 model 可用`, 'SESSION_CREATE_MODEL_UNAVAILABLE')
  }
  try {
    await llm.resolveCallConfig({
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
    }, signal)
  } catch (error) {
    signal?.throwIfAborted()
    throw fail(`模型路由不可用：${messageOf(error)}`, 'SESSION_CREATE_MODEL_UNAVAILABLE')
  }
}

/** 把显式路由记到新会话的模型选择上；只追加本会话的 `model/selection`，不改全局默认。 */
export async function applyRoute(host: SessionCreateHost, sessionId: string, route: RequestedRoute): Promise<void> {
  try {
    const agent = (host.get('agents') as AgentsLike | undefined)?.get?.(sessionId)
    const model = agent?.model
    const select = model?.select
    if (agent === undefined || agent === null || model === undefined || typeof select !== 'function') {
      throw new Error('这个 Host 不能为会话选择模型（agent.model.select 不可用）')
    }
    await select.call(model, {
      provider: route.provider,
      model: route.model,
      ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
    })
  } catch (error) {
    throw fail(
      `会话 ${sessionId} 已创建，但模型选择失败，首轮提示未投递：${messageOf(error)}`,
      'SESSION_CREATE_MODEL_FAILED',
    )
  }
}

/** 显式档位预检：服务协议 v1、根方法 setRootProfile 可用、档位 id 在目录中（`none` 不算显式档位）。 */
export function preflightContextProfile(
  host: SessionCreateHost,
  profileId: string | undefined,
): SessionContextProfilesService | undefined {
  if (profileId === undefined) return undefined
  const lookup = profileServiceOf(host, ROOT_PROFILE_SERVICE_METHODS)
  if (!lookup.ok) {
    throw fail(`会话档位服务不可用（${lookup.reason}）；无法设置 context_profile`, 'SESSION_CREATE_PROFILE_UNAVAILABLE')
  }
  if (typeof lookup.service.setRootProfile !== 'function') {
    throw fail(
      '会话档位服务不支持为根会话设置档位（缺少 setRootProfile）；无法设置 context_profile',
      'SESSION_CREATE_PROFILE_UNAVAILABLE',
    )
  }
  let listed: unknown
  try {
    listed = lookup.service.listProfiles.call(lookup.service)
  } catch (error) {
    throw fail(`读取会话档位列表失败：${messageOf(error)}`, 'SESSION_CREATE_PROFILE_UNAVAILABLE')
  }
  if (!Array.isArray(listed)) {
    throw fail('读取会话档位列表失败（返回值不是列表）', 'SESSION_CREATE_PROFILE_UNAVAILABLE')
  }
  const exists = listed.some((entry) => {
    const summary = readProfileSummary(entry)
    return summary !== undefined && summary.id === profileId && summary.id !== 'none'
  })
  if (profileId === 'none' || !exists) {
    throw fail(`档位不存在：${profileId}`, 'SESSION_CREATE_UNKNOWN_PROFILE')
  }
  return lookup.service
}

/** 创建后写入显式档位；失败带已建会话 id，停止后续绑定/检出/首轮投递（会话不删除）。 */
export async function applyContextProfile(
  service: SessionContextProfilesService,
  sessionId: string,
  profileId: string,
): Promise<void> {
  try {
    const setRootProfile = service.setRootProfile
    if (typeof setRootProfile !== 'function') throw new Error('档位服务缺少 setRootProfile')
    await setRootProfile.call(service, sessionId, profileId)
  } catch (error) {
    throw fail(
      `会话 ${sessionId} 已创建，但设置档位失败，未绑定工作组、未创建 worktree、首轮提示未投递：${messageOf(error)}`,
      'SESSION_CREATE_PROFILE_FAILED',
    )
  }
}
