/**
 * `session_update` 的参数校验与解析。
 *
 * 所有未知字段、类型错误、非法组合与空改动都在触达宿主前拒绝，返回结构化字段：
 * `effortGiven` / `profileGiven` 区分「省略」与「null（清除）」。
 * @module host/session-update-args
 */
import { fail } from './tool-errors.ts'

/** 允许的参数名；其余一律按未知字段拒绝。 */
const ALLOWED_ARGS = new Set([
  'session_id',
  'title',
  'provider',
  'model',
  'reasoning_effort',
  'context_profile',
])
/** 路由 / 档位字段的长度上限（与 session_create 的显式路由同一口径）。 */
const FIELD_MAX = 200

/** 解析后的参数：`effortGiven` / `profileGiven` 用 given 区分「省略」与「null（清除）」。 */
export interface ParsedUpdateArgs {
  targetId: string
  title?: string
  route?: { provider: string; model: string }
  effortGiven: boolean
  effortValue: string | null
  profileGiven: boolean
  profileValue: string | null
}

/** 手写参数校验：未知字段、类型错误、非法组合与空改动都在触达宿主前拒绝。 */
export function parseUpdateArgs(args: Record<string, unknown> | undefined): ParsedUpdateArgs {
  if (args !== undefined && args !== null) {
    if (typeof args !== 'object' || Array.isArray(args)) {
      throw fail('参数必须是一个对象', 'SESSION_UPDATE_INVALID_ARGS')
    }
    for (const key of Object.keys(args)) {
      if (!ALLOWED_ARGS.has(key)) {
        throw fail(
          `未知参数 ${key}；session_update 只接受 session_id、title、provider、model、reasoning_effort、context_profile`,
          'SESSION_UPDATE_INVALID_ARGS',
        )
      }
    }
  }
  const rawId = args?.['session_id']
  if (typeof rawId !== 'string' || rawId.trim().length === 0) {
    throw fail('session_id 必须是非空字符串', 'SESSION_UPDATE_INVALID_ARGS')
  }
  const targetId = rawId.trim()

  let title: string | undefined
  if (args?.['title'] !== undefined) {
    const rawTitle = args['title']
    if (typeof rawTitle !== 'string') {
      throw fail('title 必须是字符串', 'SESSION_UPDATE_INVALID_ARGS')
    }
    const trimmed = rawTitle.trim()
    if (trimmed === '') {
      throw fail('title 不能为空或纯空白（不支持清空标题）', 'SESSION_UPDATE_INVALID_ARGS')
    }
    title = trimmed
  }

  const readRouteField = (field: 'provider' | 'model'): string | undefined => {
    const raw = args?.[field]
    if (raw === undefined) return undefined
    if (typeof raw !== 'string') throw fail(`${field} 必须是字符串`, 'SESSION_UPDATE_INVALID_ARGS')
    const trimmed = raw.trim()
    if (trimmed === '') return undefined
    if (trimmed.length > FIELD_MAX) {
      throw fail(`${field} 不能超过 ${FIELD_MAX} 个字符`, 'SESSION_UPDATE_INVALID_ARGS')
    }
    return trimmed
  }
  const provider = readRouteField('provider')
  const model = readRouteField('model')
  if ((provider === undefined) !== (model === undefined)) {
    throw fail('provider 与 model 必须成对给出（或同时省略）', 'SESSION_UPDATE_INVALID_ARGS')
  }
  const route = provider !== undefined && model !== undefined ? { provider, model } : undefined

  let effortGiven = false
  let effortValue: string | null = null
  if (args?.['reasoning_effort'] !== undefined) {
    const raw = args['reasoning_effort']
    if (raw === null) {
      effortGiven = true
      effortValue = null
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed === '') {
        throw fail('reasoning_effort 不能为空串或纯空白；清回模型默认档请传 null', 'SESSION_UPDATE_INVALID_ARGS')
      }
      if (trimmed.length > FIELD_MAX) {
        throw fail(`reasoning_effort 不能超过 ${FIELD_MAX} 个字符`, 'SESSION_UPDATE_INVALID_ARGS')
      }
      effortGiven = true
      effortValue = trimmed
    } else {
      throw fail('reasoning_effort 必须是字符串或 null', 'SESSION_UPDATE_INVALID_ARGS')
    }
  }

  let profileGiven = false
  let profileValue: string | null = null
  if (args?.['context_profile'] !== undefined) {
    const raw = args['context_profile']
    if (raw === null) {
      profileGiven = true
      profileValue = null
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed === '') {
        throw fail('context_profile 不能为空串或纯空白；清除档位请传 null', 'SESSION_UPDATE_INVALID_ARGS')
      }
      if (trimmed.length > FIELD_MAX) {
        throw fail(`context_profile 不能超过 ${FIELD_MAX} 个字符`, 'SESSION_UPDATE_INVALID_ARGS')
      }
      profileGiven = true
      profileValue = trimmed
    } else {
      throw fail('context_profile 必须是字符串或 null', 'SESSION_UPDATE_INVALID_ARGS')
    }
  }

  if (title === undefined && route === undefined && !effortGiven && !profileGiven) {
    throw fail(
      '没有要修改的字段：至少给出 title、provider + model、reasoning_effort 或 context_profile 之一',
      'SESSION_UPDATE_INVALID_ARGS',
    )
  }
  return { targetId, title, route, effortGiven, effortValue, profileGiven, profileValue }
}
