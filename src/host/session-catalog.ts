/**
 * 会话创建类工具共享的目录 guidance（`workspace-mods:session-catalog`）。
 *
 * `session_create` / `session_spawn` / `session_update` 三个工具共用同一节 guidance：
 * 宿主对同名 section 只渲染一节，`text(available)` 按当前作用域能解析到的本节工具名单
 * 求值——具名子代理目录只在 `session_spawn` 在场时出，agent 预设目录只在 create/spawn
 * 在场时出（`session_update` 不能设预设，只出档位行），会话档位目录三者任一在场都出。
 * 三个工具各声明一份 guidance 时，预设与档位两行会被重复注入（共享渲染器、只差段名），
 * 共用一节后只出一次；预设目录缓存也只有一份，避免各工厂各拉一遍 `agentPresets.list()`。
 *
 * 本段在 scc（dsh-session-context-config）侧按配套段登记成员
 * （`COMPANION_SECTION_MEMBERS['workspace-mods:session-catalog']`）：成员全关时随工具
 * 一起撤回、`defer` 时保留，与 `tool:*` 段同一口径，不接受档位 `sections` 单独开关。
 * @module host/session-catalog
 */
import { renderSubagentCatalog, type SubagentsConfig } from '../subagent-config.ts'
import { profileNameMap, renderProfileCatalog } from './profile-catalog.ts'

/** 共享 guidance 的段名（三工具同名同声明，宿主据此只渲染一节）。 */
export const SESSION_CATALOG_SECTION = 'workspace-mods:session-catalog'
/** 共享 guidance 的段位置：工具引导区（跟随 `session_spawn` 原位置，合并后只占一处）。 */
export const SESSION_CATALOG_ORDER = 'TOOL_SUBAGENT'

/** agent 预设目录的异步缓存：guidance 渲染是同步的，装配时不能 await 服务，只能读缓存。 */
export interface PresetCatalogCache {
  text: string
  fetchedAt: number
  pending: boolean
}

/** 目录刷新间隔：预设不常变化，过期后下一次装配在后台刷新，不阻塞当前请求。 */
const PRESET_CATALOG_TTL_MS = 60_000

interface AgentPresetRegistryLike {
  list?: () => Promise<unknown>
}

/** 把 agentPresets.list() 的行渲染成一行目录文本；坏行跳过，名称与 id 相同时只写 id，空目录返回空串。 */
export function renderPresetCatalog(rows: unknown): string {
  const entries: Array<{ text: string; order: number; index: number }> = []
  for (const [index, raw] of (Array.isArray(rows) ? rows : []).entries()) {
    if (typeof raw !== 'object' || raw === null) continue
    const record = raw as Record<string, unknown>
    if (record['broken'] !== undefined && record['broken'] !== null) continue
    const id = typeof record['id'] === 'string' ? record['id'].trim() : ''
    if (id === '') continue
    const name = typeof record['name'] === 'string' ? record['name'].trim() : ''
    const order = typeof record['order'] === 'number' && Number.isFinite(record['order'])
      ? record['order']
      : Number.MAX_SAFE_INTEGER
    entries.push({ text: name === '' || name === id ? id : `${id}（${name}）`, order, index })
  }
  entries.sort((left, right) => left.order - right.order || left.index - right.index)
  return entries.length === 0 ? '' : `可用 agent 预设：${entries.map(entry => entry.text).join('、')}`
}

/**
 * 同步读预设目录缓存；过期时在后台发起一次异步刷新。
 * 读取失败与「服务缺失」也记时间，避免每轮装配都探测同一个缺失服务。
 */
export function presetCatalogText(host: { get(service: string): unknown }, cache: PresetCatalogCache, now = Date.now()): string {
  if (cache.pending || now - cache.fetchedAt < PRESET_CATALOG_TTL_MS) return cache.text
  let service: AgentPresetRegistryLike | undefined
  try {
    service = host.get('agentPresets') as AgentPresetRegistryLike | undefined
  } catch {
    service = undefined
  }
  const list = service?.list
  if (typeof list !== 'function') {
    cache.fetchedAt = now
    return cache.text
  }
  cache.pending = true
  void Promise.resolve()
    .then(() => list.call(service))
    .then((rows) => {
      cache.text = renderPresetCatalog(rows)
      cache.fetchedAt = Date.now()
    })
    .catch(() => {
      cache.text = ''
      cache.fetchedAt = Date.now()
    })
    .finally(() => {
      cache.pending = false
    })
  return cache.text
}

/** 共享 guidance 的形状（与宿主 ToolGuidance 对齐的最小面）。 */
export interface SessionCatalogGuidance {
  readonly section: string
  readonly order: string
  /** 按当前作用域能解析到的本节工具名单拼目录行；名单为空返回空串（宿主此时本就不会渲染本节）。 */
  text(available: readonly string[]): string
}

/** 共享 guidance 工厂的依赖面：服务一律 `get`，具名配置按需供给。 */
export interface SessionCatalogGuidanceDeps {
  get(service: string): unknown
  /** 具名子代理配置供给；缺省时不拼具名目录（只有持有该面的装配/工厂提供）。 */
  subagents?: () => SubagentsConfig
  /** 预设目录缓存；装配处建一个、三工具共用一份。缺省自建。 */
  presetCache?: PresetCatalogCache
}

/**
 * 建立三工具共享的目录 guidance。
 * @param deps - 服务取用面与可选的具名配置供给、预设缓存。
 * @returns 三工具声明同一份的对象（同 section、同 order、同 text），宿主据此只渲染一节。
 */
export function createSessionCatalogGuidance(deps: SessionCatalogGuidanceDeps): SessionCatalogGuidance {
  const cache: PresetCatalogCache = deps.presetCache ?? { text: '', fetchedAt: 0, pending: false }
  return {
    section: SESSION_CATALOG_SECTION,
    order: SESSION_CATALOG_ORDER,
    text(available: readonly string[]): string {
      const present = new Set(available)
      if (present.size === 0) return ''
      const parts: string[] = []
      // 具名子代理目录只对 session_spawn 有意义：它在场且供给面可用时才拼。
      if (present.has('session_spawn') && deps.subagents !== undefined) {
        try {
          const names = profileNameMap(deps)
          const catalog = renderSubagentCatalog(deps.subagents(), names === undefined ? undefined : id => names.get(id))
          if (catalog !== '') parts.push(catalog)
        } catch {
          // 具名配置目录读不到：省略这一段。
        }
      }
      // 预设目录：只有 create/spawn 能设预设，update 单独在场时不出这一行。
      if (present.has('session_create') || present.has('session_spawn')) {
        try {
          const presetText = presetCatalogText(deps, cache)
          if (presetText !== '') parts.push(presetText)
        } catch {
          // 预设目录读不到：省略这一段。
        }
      }
      // 档位目录：三者都能设档位（create 的 context_profile、spawn 的指派、update 的修改），任一在场都出。
      try {
        const profileText = renderProfileCatalog(deps)
        if (profileText !== '') parts.push(profileText)
      } catch {
        // 档位目录读不到：省略这一段。
      }
      return parts.join('\n')
    },
  }
}
