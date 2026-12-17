/**
 * 子代理页签的选项目录（由 Host 快照统一返回，客户端不自行猜）。
 *
 * 三类数据各自独立容错：某一类缺失或读失败只让那一类 `available:false` 并带原因，
 * 不拖垮其余两类，也不影响配置读取/保存：
 * - agent 预设：`agentPresets.list()`；
 * - 模型与思考等级：`llm.listProviders()` / `llm.listModels()` / `llm.resolveModelInfo()`；
 *   不强制宿主 `subagentModelSelection` 白名单（那只约束官方委派工具的参数，本插件的
 *   具名配置是用户显式配置；创建时由子代理 manager 校验路由）。
 * - 档位：可选服务 `sessionContextProfiles`（协议版本 1）。
 * @module host/subagent-options
 */
import type {
  SubagentModelEntry,
  SubagentOptionSet,
  SubagentOptions,
  SubagentPresetOption,
  SubagentProfileOption,
  SubagentProviderModels,
} from '../subagent-config.ts'

/** 只读服务取用面。 */
export interface SubagentOptionsHost {
  get(service: string): unknown
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text
}

interface PresetRegistryLike {
  list?: () => Promise<unknown>
}

async function collectPresets(host: SubagentOptionsHost): Promise<SubagentOptionSet<SubagentPresetOption>> {
  let raw: unknown
  try {
    raw = host.get('agentPresets')
  } catch (error) {
    return { available: false, reason: `agent 预设服务不可用：${messageOf(error)}`, items: [] }
  }
  const service = raw as PresetRegistryLike | undefined
  if (service === undefined || service === null || typeof service.list !== 'function') {
    return { available: false, reason: 'agent 预设服务不可用', items: [] }
  }
  try {
    const rows = await service.list()
    const entries: Array<{ item: SubagentPresetOption; order: number; index: number }> = []
    for (const [index, raw] of (Array.isArray(rows) ? rows : []).entries()) {
      if (!isRecord(raw)) continue
      if (raw['broken'] !== undefined && raw['broken'] !== null) continue
      const id = readText(raw['id'])
      if (id === undefined) continue
      const name = readText(raw['name'])
      const description = readText(raw['description'])
      const order = typeof raw['order'] === 'number' && Number.isFinite(raw['order']) ? raw['order'] : Number.MAX_SAFE_INTEGER
      entries.push({
        item: {
          id,
          ...(name === undefined ? {} : { name }),
          ...(description === undefined ? {} : { description }),
        },
        order,
        index,
      })
    }
    entries.sort((left, right) => left.order - right.order || left.index - right.index)
    return { available: true, items: entries.map(entry => entry.item) }
  } catch (error) {
    return { available: false, reason: `agent 预设目录读取失败：${messageOf(error)}`, items: [] }
  }
}

interface LlmLike {
  listProviders?: () => unknown
  listModels?: (provider: string) => Promise<unknown>
  resolveModelInfo?: (provider: string, model: string) => Promise<unknown>
}

function effortsOf(info: unknown): SubagentModelEntry['efforts'] {
  if (!isRecord(info)) return []
  const reasoning = info['reasoning']
  if (!isRecord(reasoning)) return []
  const defaultEffort = typeof reasoning['defaultEffort'] === 'string' ? reasoning['defaultEffort'] : undefined
  const efforts: Array<{ id: string; name?: string; description?: string; default?: boolean }> = []
  for (const raw of Array.isArray(reasoning['efforts']) ? reasoning['efforts'] : []) {
    if (!isRecord(raw)) continue
    const id = readText(raw['id'])
    if (id === undefined) continue
    const name = readText(raw['name'])
    const description = readText(raw['description'])
    efforts.push({
      id,
      ...(name === undefined ? {} : { name }),
      ...(description === undefined ? {} : { description }),
      ...(defaultEffort !== undefined && id === defaultEffort ? { default: true } : {}),
    })
  }
  return efforts
}

/**
 * 解析一个提供方下的模型目录：同 provider 内并发解析 efforts、Promise.all 保序；
 * 单条 resolveModelInfo 失败只让该模型 efforts 为空（= 模型默认档），不丢模型行。
 */
async function collectProviderModels(llm: LlmLike, providerId: string, modelRows: unknown): Promise<SubagentModelEntry[]> {
  return (await Promise.all(
    (Array.isArray(modelRows) ? modelRows : []).map(async (rawModel): Promise<SubagentModelEntry | null> => {
      if (!isRecord(rawModel)) return null
      const id = readText(rawModel['id'])
      if (id === undefined) return null
      const name = readText(rawModel['name'])
      const description = readText(rawModel['description'])
      let efforts: SubagentModelEntry['efforts'] = []
      if (typeof llm.resolveModelInfo === 'function') {
        try {
          efforts = effortsOf(await llm.resolveModelInfo(providerId, id))
        } catch {
          efforts = []
        }
      }
      return {
        id,
        ...(name === undefined ? {} : { name }),
        ...(description === undefined ? {} : { description }),
        efforts,
      }
    }),
  )).filter((entry): entry is SubagentModelEntry => entry !== null)
}

async function collectModels(host: SubagentOptionsHost): Promise<SubagentOptionSet<SubagentProviderModels>> {
  let raw: unknown
  try {
    raw = host.get('llm')
  } catch (error) {
    return { available: false, reason: `模型目录读取失败：${messageOf(error)}`, items: [] }
  }
  const llm = raw as LlmLike | undefined
  if (
    llm === undefined || llm === null
    || typeof llm.listProviders !== 'function'
    || typeof llm.listModels !== 'function'
  ) {
    return { available: false, reason: 'LLM 模型目录服务不可用', items: [] }
  }
  let providers: unknown
  try {
    providers = llm.listProviders()
  } catch (error) {
    return { available: false, reason: `模型目录读取失败：${messageOf(error)}`, items: [] }
  }
  const providerRows = (Array.isArray(providers) ? providers : []).filter(isRecord)
  if (providerRows.length === 0) return { available: true, items: [] }
  const items: SubagentProviderModels[] = []
  let lastError: unknown
  let succeeded = 0
  for (const provider of providerRows) {
    const providerId = readText(provider['id'])
    if (providerId === undefined) continue
    const providerName = readText(provider['name'])
    let modelRows: unknown
    try {
      modelRows = await llm.listModels(providerId)
      succeeded += 1
    } catch (error) {
      lastError = error
      continue
    }
    // 模型可能很多，逐条 resolveModelInfo 串行会把快照延迟乘上模型数；同 provider 内并发解析。
    const models = await collectProviderModels(llm, providerId, modelRows)
    items.push({ provider: providerId, ...(providerName === undefined ? {} : { providerName }), models })
  }
  if (succeeded === 0 && lastError !== undefined) {
    return { available: false, reason: `模型目录读取失败：${messageOf(lastError)}`, items: [] }
  }
  return { available: true, items }
}

interface ProfilesServiceLike {
  readonly protocolVersion?: unknown
  listProfiles?: () => unknown
}

function collectProfiles(host: SubagentOptionsHost): SubagentOptionSet<SubagentProfileOption> & { protocolVersion?: number } {
  let raw: unknown
  try {
    raw = host.get('sessionContextProfiles')
  } catch (error) {
    return { available: false, reason: `档位列表读取失败：${messageOf(error)}`, items: [] }
  }
  const service = raw as ProfilesServiceLike | undefined
  if (service === undefined || service === null) {
    return { available: false, reason: '档位服务不可用', items: [] }
  }
  const version = service.protocolVersion
  if (version !== 1) {
    return {
      available: false,
      reason: `档位服务协议版本不匹配（需要 1，实际 ${String(version)}）`,
      ...(typeof version === 'number' && Number.isFinite(version) ? { protocolVersion: version } : {}),
      items: [],
    }
  }
  if (typeof service.listProfiles !== 'function') {
    return { available: false, reason: '档位服务缺少 listProfiles', protocolVersion: version, items: [] }
  }
  try {
    const rows = service.listProfiles()
    const items: SubagentProfileOption[] = []
    for (const raw of (Array.isArray(rows) ? rows : [])) {
      if (!isRecord(raw)) continue
      const id = readText(raw['id'])
      const name = readText(raw['name'])
      if (id === undefined || id === 'none' || name === undefined) continue
      const description = readText(raw['description'])
      items.push({ id, name, ...(description === undefined ? {} : { description }) })
    }
    return { available: true, protocolVersion: version, items }
  } catch (error) {
    return { available: false, reason: `档位列表读取失败：${messageOf(error)}`, protocolVersion: version, items: [] }
  }
}

/**
 * 汇总一次快照所需的子代理选项；三类互不阻塞。
 * @param host - Host ctx 的服务取用面（`ctx.get`）。
 * @returns 结构完整的 `subagentOptions`。
 */
export async function collectSubagentOptions(host: SubagentOptionsHost): Promise<SubagentOptions> {
  const [presets, models] = await Promise.all([collectPresets(host), collectModels(host)])
  const profiles = collectProfiles(host)
  return { presets, models, profiles }
}
