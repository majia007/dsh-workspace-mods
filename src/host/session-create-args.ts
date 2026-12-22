/**
 * `session_create` 的参数读取、目标解析与目录检查。
 * @module host/session-create-args
 */
import { stat } from 'node:fs/promises'
import { isAbsolutePath, profileDirectoryOf } from './profiles.ts'
import { fail } from './tool-errors.ts'
import { CREATE_PROPERTIES } from './session-create-schema.ts'
import type { SessionCreateHost, Target, RequestedRoute } from './session-create-types.ts'
import type { WorktreeIntoRequest } from './worktree.ts'

/** 显式模型路由字段的长度上限，与子代理路由同一口径。 */
export const ROUTE_FIELD_MAX = 200

/** 读取可选文本参数：空白串视为省略（避免模型传空占位）。 */
export function readText(value: unknown, field: string, max?: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw fail(`${field} 必须是字符串`, 'SESSION_CREATE_INVALID_ARGS')
  const text = value.trim()
  if (text.length === 0) return undefined
  if (max !== undefined && text.length > max) {
    throw fail(`${field} 不能超过 ${max} 个字符`, 'SESSION_CREATE_INVALID_ARGS')
  }
  return text
}

/** 读取显式模型路由：provider/model 成对；reasoning_effort 只能随二者出现。 */
export function readRoute(args: Record<string, unknown>): RequestedRoute | undefined {
  const provider = readText(args['provider'], 'provider', ROUTE_FIELD_MAX)
  const model = readText(args['model'], 'model', ROUTE_FIELD_MAX)
  const reasoningEffort = readText(args['reasoning_effort'], 'reasoning_effort', ROUTE_FIELD_MAX)
  if ((provider === undefined) !== (model === undefined)) {
    throw fail('provider 与 model 必须成对给出', 'SESSION_CREATE_INVALID_ARGS')
  }
  if (reasoningEffort !== undefined && provider === undefined) {
    throw fail('reasoning_effort 只能与 provider、model 一起使用', 'SESSION_CREATE_INVALID_ARGS')
  }
  if (provider === undefined || model === undefined) return undefined
  return {
    provider,
    model,
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  }
}

/** 裸 tools.register 不替 execute 校验参数；拼错或嵌错 main_directory 不能静默建到默认目录。 */
export function checkFields(args: Record<string, unknown>, properties: object, prefix = ''): void {
  const unknown = Object.keys(args).find(key => !Object.hasOwn(properties, key))
  if (unknown !== undefined) throw fail(`session_create 未知参数：${prefix}${unknown}`, 'SESSION_CREATE_INVALID_ARGS')
}

/** 读取显式根会话档位：省略/空白视为不设置；非字符串或超长在创建前拒绝。 */
export function readContextProfile(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw fail('context_profile 必须是字符串', 'SESSION_CREATE_INVALID_ARGS')
  }
  const text = value.trim()
  if (text.length === 0) return undefined
  if (text.length > ROUTE_FIELD_MAX) {
    throw fail(`context_profile 不能超过 ${ROUTE_FIELD_MAX} 个字符`, 'SESSION_CREATE_INVALID_ARGS')
  }
  return text
}

/** 读取 worktree 参数：`{ name }`（原始分支名，必填；分支须事先存在）。 */
export function readWorktreeRequest(value: unknown): WorktreeIntoRequest | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw fail('worktree 必须是对象：{ name }', 'SESSION_CREATE_INVALID_ARGS')
  }
  const record = value as Record<string, unknown>
  checkFields(record, CREATE_PROPERTIES.worktree.properties, 'worktree.')
  const name = readText(record['name'], 'worktree.name')
  if (name === undefined) {
    throw fail('worktree.name 不能为空：分支须事先在目标仓库存在，工具不建分支', 'SESSION_CREATE_INVALID_ARGS')
  }
  return { name }
}

/** 解析创建目标：workgroup（可指定 main_directory）或已注册 workspace 二选一。 */
export function resolveTarget(host: SessionCreateHost, args: Record<string, unknown> | undefined): Target {
  checkFields(args ?? {}, CREATE_PROPERTIES)
  const workgroup = readText(args?.['workgroup'], 'workgroup')
  const workspace = readText(args?.['workspace'], 'workspace')
  const mainDirectory = args?.['main_directory']
  if ((workgroup === undefined) === (workspace === undefined)) {
    throw fail('workgroup 与 workspace 必须且只能给一个', 'SESSION_CREATE_INVALID_ARGS')
  }
  if (mainDirectory !== undefined && workgroup === undefined) {
    throw fail('main_directory 只能与 workgroup 一起用：单工作区会话的主目录就是该工作区', 'SESSION_CREATE_INVALID_ARGS')
  }
  if (workgroup !== undefined) {
    const profiles = host.workgroups.state().profiles
    const matches = profiles.filter(profile => profile.name === workgroup)
    if (matches.length === 0) {
      const names = [...new Set(profiles.map(profile => profile.name))]
      throw fail(
        names.length === 0
          ? '当前没有工作组；请用户用侧栏「配置工作组」建一个（只有单目录任务才用 workspace）'
          : `工作组「${workgroup}」不存在；现有工作组：${names.join('、')}`,
        'SESSION_CREATE_UNKNOWN_WORKGROUP',
      )
    }
    if (matches.length > 1) {
      throw fail(`有 ${matches.length} 个同名工作组「${workgroup}」；先请用户确认是哪一个，或改用 workspace 路径（仅单目录任务）`, 'SESSION_CREATE_AMBIGUOUS_WORKGROUP')
    }
    const profile = matches[0]!
    if (mainDirectory !== undefined) {
      const requested = readText(mainDirectory, 'main_directory')
      if (requested === undefined || !isAbsolutePath(requested)) {
        throw fail('main_directory 必须是非空的绝对路径', 'SESSION_CREATE_INVALID_ARGS')
      }
      // 归一化只用于匹配。注册表、创建、绑定和回执都用同一条配置原路径。
      const path = profileDirectoryOf(profile, requested)
      if (path === undefined) {
        throw fail(
          `main_directory 不在工作组「${profile.name}」的目录里：${requested}`,
          'SESSION_CREATE_INVALID_ARGS',
        )
      }
      return { path, profile, requireWorkspace: false }
    }
    return { path: profile.root, profile, requireWorkspace: false }
  }
  const path = workspace!
  if (!isAbsolutePath(path)) {
    throw fail(`workspace 必须是绝对路径，收到 ${path}`, 'SESSION_CREATE_INVALID_ARGS')
  }
  return { path, requireWorkspace: true }
}

/** 目标目录必须已经存在且是目录；create 的 `mkdir -p` 在这里不能替模型兜底。 */
export async function assertDirectory(path: string): Promise<void> {
  let info
  try {
    info = await stat(path)
  } catch (error) {
    throw fail(`目标目录不存在或不可读：${path}（${error instanceof Error ? error.message : String(error)}）`, 'SESSION_CREATE_BAD_TARGET')
  }
  if (!info.isDirectory()) throw fail(`目标不是目录：${path}`, 'SESSION_CREATE_BAD_TARGET')
}
