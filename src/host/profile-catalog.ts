/**
 * 会话档位服务（`sessionContextProfiles`）的共享读取面：可用性探测、摘要归一化、档位名表
 * 与目录文本。`session_spawn` / `session_create` 的 guidance 与 `session_update` 共用同一份
 * 探测与渲染规则，不在各工具里各写一套。
 *
 * 消费方一律按可选服务接入：服务缺失、协议版本不匹配或方法不齐时返回带原因的失败结果，
 * 由调用方决定降级或报工具错误码。
 * @module host/profile-catalog
 */

/** 档位摘要：`workspaceInstructionsOff` 为 true 时该档位关闭工作区指令通道。 */
export interface ProfileSummary {
  readonly id: string
  readonly name: string
  readonly workspaceInstructionsOff: boolean
}

/** 档位服务 `sessionContextProfiles`（协议 v1）的最小面；必需方法由调用方按用途声明。 */
export interface SessionContextProfilesService {
  readonly protocolVersion?: unknown
  listProfiles(): unknown
  assign(sessionId: string, profileId: string): unknown
  release(sessionId: string): unknown
  assignmentOf(sessionId: string): unknown
  currentProfileOf(sessionId: string): unknown
  setRootProfile?(sessionId: string, profileId: string): unknown
}

/** 可用性探测结果：失败时带原因文本供降级记录/错误消息使用。 */
export type ProfileServiceLookup =
  | { readonly ok: true; readonly service: SessionContextProfilesService }
  | { readonly ok: false; readonly reason: string }

/** 协议 v1 原有五个方法（`session_spawn` 与只读查询口径）。 */
export const PROFILE_SERVICE_METHODS = ['listProfiles', 'assign', 'release', 'currentProfileOf', 'assignmentOf'] as const

/** 根会话档位读写所需的公共方法（根会话另需 `setRootProfile`，由调用方补判）。 */
export const ROOT_PROFILE_SERVICE_METHODS = ['listProfiles', 'assign', 'release', 'currentProfileOf'] as const

/** 把任意值转成诊断文本（与 `describeValue` 同口径的简短版本，避免目录模块依赖参数解析模块）。 */
function describeProfileValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (value === null) return 'null'
  try {
    const text = JSON.stringify(value)
    return text === undefined ? String(value) : text
  } catch {
    return String(value)
  }
}

/**
 * 读取 `sessionContextProfiles` 并校验协议版本与所需方法。
 * @param host - 宿主面（服务现取）。
 * @param required - 调用方实际需要的方法名；缺省为协议 v1 原有五个方法。
 * @returns 可用的服务或带原因的不可用结果。
 */
export function profileServiceOf(
  host: { get(service: string): unknown },
  required: readonly string[] = PROFILE_SERVICE_METHODS,
): ProfileServiceLookup {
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
    const actual = version === undefined ? '未声明' : describeProfileValue(version)
    return { ok: false, reason: `档位服务协议版本不匹配（需要 1，实际 ${actual}）` }
  }
  if (required.some(name => typeof record[name] !== 'function')) {
    return { ok: false, reason: '档位服务不可用（缺少必需方法）' }
  }
  return { ok: true, service: raw as SessionContextProfilesService }
}

/** 归一化档位摘要；坏值返回 undefined。 */
export function readProfileSummary(raw: unknown): ProfileSummary | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const idText = record['id']
  if (typeof idText !== 'string' || idText.trim() === '') return undefined
  const id = idText.trim()
  const nameText = record['name']
  const name = typeof nameText === 'string' && nameText.trim() !== '' ? nameText.trim() : id
  return { id, name, workspaceInstructionsOff: record['workspaceInstructionsOff'] === true }
}

/** 档位 id → 显示名表（目录段拼档位名用）；服务不可用/版本不匹配/读取失败返回 undefined，调用方按 id 显。 */
export function profileNameMap(host: { get(service: string): unknown }): ReadonlyMap<string, string> | undefined {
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
export function renderProfileCatalog(host: { get(service: string): unknown }): string {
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
