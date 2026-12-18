/**
 * 子代理配置与子代理会话登记的纯函数（Host 与 Client 共用）。
 *
 * 配置模型：具名子代理列表（描述信息给调用方看、上下文提示注入给子代理）+
 * `identityFallback`（未配置描述信息时的默认行为，也决定「使用描述信息」时的渲染方式）。
 * 模型路由沿用宿主语义：`provider` 与 `model` 成对（可整体缺省），`reasoningEffort`
 * 可选（省略即该模型默认档）。档位字段叫 `contextProfile`，与工作组配置里的
 * `profile` 区分。
 *
 * 两道归一化：
 * - `normalizeSubagentsConfig`：读盘/旧快照用，坏字段静默丢弃，不抛错；
 * - `validateSubagentsForSave`：保存用，严格校验并拒绝非法值，返回可直接落盘的配置。
 * 客户端提交前与 Host 落盘前各调一次，规则只有这一份。
 * @module subagent-config
 */

/** 具名配置名上限（去空白后）。 */
export const SUBAGENT_NAME_MAX = 64
/** agent 预设 id 上限。 */
export const SUBAGENT_PRESET_MAX = 120
/** 模型路由字段上限。 */
export const SUBAGENT_ROUTE_FIELD_MAX = 200
/** 描述信息、上下文提示与工具身份文本的上限（去空白后）。 */
export const SUBAGENT_IDENTITY_TEXT_MAX = 2000
/** 具名配置条数上限。 */
export const SUBAGENT_CONFIG_LIMIT = 100
/** 会话登记有界保留条数。 */
export const SUBAGENT_SESSION_LIMIT = 500

/** 具名子代理的模型路由。 */
export interface SubagentRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** 给调用方（父代理目录）看的描述信息配置。 */
export type SubagentDescription =
  | { readonly mode: 'custom'; readonly text: string }
  | { readonly mode: 'auto' }
  | { readonly mode: 'none' }

/** 实际注入给子代理的上下文提示配置：不注入 / 使用描述信息 / 自定义文本。 */
export type SubagentContextPrompt =
  | { readonly mode: 'none' | 'description' }
  | { readonly mode: 'custom'; readonly text: string }

/** 一条具名子代理配置。字段缺省表示「未配置」，由工具参数或默认值补。 */
export interface NamedSubagent {
  readonly name: string
  readonly preset?: string
  readonly route?: SubagentRoute
  readonly injectAgentsMd?: boolean
  readonly contextProfile?: string
  /** 描述信息（给调用方看）：缺省 = 跟随 identityFallback 决定是否生成。 */
  readonly description?: SubagentDescription
  /** 上下文提示（注入给子代理）：缺省 = 使用描述信息。 */
  readonly contextPrompt?: SubagentContextPrompt
}

/** 子代理配置段。 */
export interface SubagentsConfig {
  /** 未配置描述信息时的默认（描述跟随默认用）：`auto` = 默认生成描述；`none` = 不生成描述。 */
  readonly identityFallback: 'auto' | 'none'
  readonly items: readonly NamedSubagent[]
}

/** 创建时生效并登记的注入身份（custom 原文 / auto 可带描述正文 / none 不注入）。 */
export interface SubagentSessionIdentity {
  readonly mode: 'custom' | 'auto' | 'none'
  readonly source: 'config' | 'tool' | 'default'
  /** custom 必带创建时复制的文本；auto 可带描述正文（空串 = 只注名字，与无正文的存量模板登记区分）；none 无。 */
  readonly text?: string
}

/** 一条子代理会话登记（用于恢复后仍能执行闸门与生成上下文）。 */
export interface SubagentSessionRecord {
  readonly configName?: string
  /** 创建时算定的生效开关：false = 闸门剔除工作区指令。 */
  readonly injectAgentsMd: boolean
  readonly identity: SubagentSessionIdentity
  /** 激活返回的实际子代理名；启动失败前可为空。 */
  readonly name?: string
  readonly createdAt: string
}

/** 会话 id → 登记；有界映射。 */
export type SubagentSessionRegistry = Readonly<Record<string, SubagentSessionRecord>>

/** 空配置。 */
export const DEFAULT_SUBAGENTS_CONFIG: SubagentsConfig = {
  identityFallback: 'auto',
  items: [],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readTrimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  return Object.keys(record).find(key => !allowed.includes(key))
}

const ROUTE_KEYS = ['provider', 'model', 'reasoningEffort'] as const
const IDENTITY_KEYS = ['mode', 'text'] as const
const ITEM_KEYS = ['name', 'preset', 'route', 'injectAgentsMd', 'contextProfile', 'description', 'contextPrompt'] as const
const CONFIG_KEYS = ['identityFallback', 'items'] as const

/** 归一化一条路由；非法返回 undefined。lenient 时丢坏字段，否则由调用方报错。 */
function readRoute(raw: unknown): SubagentRoute | undefined {
  if (!isRecord(raw)) return undefined
  const provider = readTrimmed(raw['provider'])
  const model = readTrimmed(raw['model'])
  if (provider === undefined || model === undefined) return undefined
  if (provider.length > SUBAGENT_ROUTE_FIELD_MAX || model.length > SUBAGENT_ROUTE_FIELD_MAX) return undefined
  const effort = readTrimmed(raw['reasoningEffort'])
  if (effort !== undefined && effort.length > SUBAGENT_ROUTE_FIELD_MAX) return undefined
  return effort === undefined ? { provider, model } : { provider, model, reasoningEffort: effort }
}

/** 归一化描述信息；非法返回 undefined（读入时等同未配置）。 */
function readDescription(raw: unknown): SubagentDescription | undefined {
  if (!isRecord(raw)) return undefined
  const mode = raw['mode']
  if (mode === 'auto') return { mode: 'auto' }
  if (mode === 'none') return { mode: 'none' }
  if (mode === 'custom') {
    const text = readTrimmed(raw['text'])
    if (text === undefined || text.length > SUBAGENT_IDENTITY_TEXT_MAX) return undefined
    return { mode: 'custom', text }
  }
  return undefined
}

/** 归一化上下文提示；非法返回 undefined（读入时等同未配置 = 使用描述信息）。 */
function readContextPrompt(raw: unknown): SubagentContextPrompt | undefined {
  if (!isRecord(raw)) return undefined
  const mode = raw['mode']
  if (mode === 'none') return { mode: 'none' }
  if (mode === 'description') return { mode: 'description' }
  if (mode === 'custom') {
    const text = readTrimmed(raw['text'])
    if (text === undefined || text.length > SUBAGENT_IDENTITY_TEXT_MAX) return undefined
    return { mode: 'custom', text }
  }
  return undefined
}

function readItem(raw: unknown): NamedSubagent | undefined {
  if (!isRecord(raw)) return undefined
  const name = readTrimmed(raw['name'])
  if (name === undefined || name.length > SUBAGENT_NAME_MAX) return undefined
  const item: {
    name: string
    preset?: string
    route?: SubagentRoute
    injectAgentsMd?: boolean
    contextProfile?: string
    description?: SubagentDescription
    contextPrompt?: SubagentContextPrompt
  } = { name }
  const preset = readTrimmed(raw['preset'])
  if (preset !== undefined && preset.length <= SUBAGENT_PRESET_MAX) item.preset = preset
  const route = readRoute(raw['route'])
  if (route !== undefined) item.route = route
  if (typeof raw['injectAgentsMd'] === 'boolean') item.injectAgentsMd = raw['injectAgentsMd']
  const contextProfile = readTrimmed(raw['contextProfile'])
  if (contextProfile !== undefined && contextProfile.length <= SUBAGENT_ROUTE_FIELD_MAX) item.contextProfile = contextProfile
  // 存量文件里描述信息还叫 identity：读入时兼容旧键（description 优先）。
  const description = readDescription(raw['description']) ?? readDescription(raw['identity'])
  if (description !== undefined) item.description = description
  const contextPrompt = readContextPrompt(raw['contextPrompt'])
  if (contextPrompt !== undefined) item.contextPrompt = contextPrompt
  return item
}

/**
 * 读入/旧快照用归一化：坏字段静默丢弃，未知字段忽略，重名保留第一条。
 * @param input - 任意输入。
 * @returns 结构完整的子代理配置。
 */
export function normalizeSubagentsConfig(input: unknown): SubagentsConfig {
  if (!isRecord(input)) return DEFAULT_SUBAGENTS_CONFIG
  const fallback = input['identityFallback'] === 'none' ? 'none' : 'auto'
  const items: NamedSubagent[] = []
  const seen = new Set<string>()
  for (const raw of Array.isArray(input['items']) ? input['items'] : []) {
    if (items.length >= SUBAGENT_CONFIG_LIMIT) break
    const item = readItem(raw)
    if (item === undefined || seen.has(item.name)) continue
    seen.add(item.name)
    items.push(item)
  }
  return { identityFallback: fallback, items }
}

/** 保存校验的结果。 */
export type SubagentsSaveResult =
  | { readonly ok: true; readonly value: SubagentsConfig }
  | { readonly ok: false; readonly error: string }

/** 严格校验一条 route（保存用）；未提供/提供但非法分别由 ok/error 区分。 */
function validateRouteForSave(raw: unknown, prefix: string): { readonly ok: true; readonly value: SubagentRoute | undefined } | { readonly ok: false; readonly error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (!isRecord(raw)) return { ok: false, error: `${prefix}：模型路由必须是对象` }
  const unknownKey = hasOnlyKeys(raw, ROUTE_KEYS)
  if (unknownKey !== undefined) return { ok: false, error: `${prefix}：模型路由未知字段：${unknownKey}` }
  const provider = readTrimmed(raw['provider'])
  const model = readTrimmed(raw['model'])
  if (provider === undefined || model === undefined) {
    return { ok: false, error: `${prefix}：模型路由必须同时给出提供方与模型` }
  }
  if (provider.length > SUBAGENT_ROUTE_FIELD_MAX || model.length > SUBAGENT_ROUTE_FIELD_MAX) {
    return { ok: false, error: `${prefix}：提供方或模型名过长` }
  }
  const effort = raw['reasoningEffort']
  let normalizedEffort: string | undefined
  if (effort !== undefined && effort !== null) {
    normalizedEffort = readTrimmed(effort)
    if (normalizedEffort === undefined) return { ok: false, error: `${prefix}：思考等级不能是空白字符串` }
    if (normalizedEffort.length > SUBAGENT_ROUTE_FIELD_MAX) return { ok: false, error: `${prefix}：思考等级过长` }
  }
  return { ok: true, value: normalizedEffort === undefined ? { provider, model } : { provider, model, reasoningEffort: normalizedEffort } }
}

/** 严格校验一条描述信息（保存用）。 */
function validateDescriptionForSave(raw: unknown, prefix: string): { readonly ok: true; readonly value: SubagentDescription | undefined } | { readonly ok: false; readonly error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (!isRecord(raw)) return { ok: false, error: `${prefix}：描述信息必须是对象` }
  const unknownKey = hasOnlyKeys(raw, IDENTITY_KEYS)
  if (unknownKey !== undefined) return { ok: false, error: `${prefix}：描述信息未知字段：${unknownKey}` }
  const mode = raw['mode']
  if (mode === 'auto' || mode === 'none') return { ok: true, value: { mode } }
  if (mode !== 'custom') return { ok: false, error: `${prefix}：描述信息 mode 只能是 custom / auto / none` }
  const text = readTrimmed(raw['text'])
  if (text === undefined) return { ok: false, error: `${prefix}：自定义描述信息不能为空` }
  if (text.length > SUBAGENT_IDENTITY_TEXT_MAX) {
    return { ok: false, error: `${prefix}：描述信息不能超过 ${SUBAGENT_IDENTITY_TEXT_MAX} 个字符` }
  }
  return { ok: true, value: { mode: 'custom', text } }
}

/** 严格校验一条上下文提示（保存用）。 */
function validateContextPromptForSave(raw: unknown, prefix: string): { readonly ok: true; readonly value: SubagentContextPrompt | undefined } | { readonly ok: false; readonly error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (!isRecord(raw)) return { ok: false, error: `${prefix}：上下文提示必须是对象` }
  const unknownKey = hasOnlyKeys(raw, IDENTITY_KEYS)
  if (unknownKey !== undefined) return { ok: false, error: `${prefix}：上下文提示未知字段：${unknownKey}` }
  const mode = raw['mode']
  if (mode === 'none' || mode === 'description') return { ok: true, value: { mode } }
  if (mode !== 'custom') return { ok: false, error: `${prefix}：上下文提示 mode 只能是 none / description / custom` }
  const text = readTrimmed(raw['text'])
  if (text === undefined) return { ok: false, error: `${prefix}：自定义上下文提示不能为空` }
  if (text.length > SUBAGENT_IDENTITY_TEXT_MAX) {
    return { ok: false, error: `${prefix}：上下文提示不能超过 ${SUBAGENT_IDENTITY_TEXT_MAX} 个字符` }
  }
  return { ok: true, value: { mode: 'custom', text } }
}

/** 严格校验一条具名子代理（保存用）；name 重复由调用方维护 seen。 */
function validateItemForSave(raw: unknown, index: number, seen: Set<string>): { readonly ok: true; readonly value: NamedSubagent } | { readonly ok: false; readonly error: string } {
  const prefix = `第 ${index + 1} 项`
  if (!isRecord(raw)) return { ok: false, error: `${prefix}必须是对象` }
  const unknownKey = hasOnlyKeys(raw, ITEM_KEYS)
  if (unknownKey !== undefined) return { ok: false, error: `${prefix}包含未知字段：${unknownKey}` }
  const name = readTrimmed(raw['name'])
  if (name === undefined) return { ok: false, error: `${prefix}：名称不能为空` }
  if (name.length > SUBAGENT_NAME_MAX) return { ok: false, error: `${prefix}：名称不能超过 ${SUBAGENT_NAME_MAX} 个字符` }
  if (seen.has(name)) return { ok: false, error: `${prefix}：名称「${name}」重复` }
  const item: {
    name: string
    preset?: string
    route?: SubagentRoute
    injectAgentsMd?: boolean
    contextProfile?: string
    description?: SubagentDescription
    contextPrompt?: SubagentContextPrompt
  } = { name }
  if (raw['preset'] !== undefined && raw['preset'] !== null) {
    const preset = readTrimmed(raw['preset'])
    if (preset === undefined) return { ok: false, error: `${prefix}：预设不能是空白字符串` }
    if (preset.length > SUBAGENT_PRESET_MAX) return { ok: false, error: `${prefix}：预设名不能超过 ${SUBAGENT_PRESET_MAX} 个字符` }
    item.preset = preset
  }
  const route = validateRouteForSave(raw['route'], prefix)
  if (!route.ok) return route
  if (route.value !== undefined) item.route = route.value
  if (raw['injectAgentsMd'] !== undefined && raw['injectAgentsMd'] !== null && typeof raw['injectAgentsMd'] !== 'boolean') {
    return { ok: false, error: `${prefix}：注入 AGENTS.md 必须是布尔值` }
  }
  if (typeof raw['injectAgentsMd'] === 'boolean') item.injectAgentsMd = raw['injectAgentsMd']
  if (raw['contextProfile'] !== undefined && raw['contextProfile'] !== null) {
    const contextProfile = readTrimmed(raw['contextProfile'])
    if (contextProfile === undefined) return { ok: false, error: `${prefix}：档位不能是空白字符串` }
    if (contextProfile.length > SUBAGENT_ROUTE_FIELD_MAX) return { ok: false, error: `${prefix}：档位 id 过长` }
    item.contextProfile = contextProfile
  }
  const description = validateDescriptionForSave(raw['description'], prefix)
  if (!description.ok) return description
  if (description.value !== undefined) item.description = description.value
  const contextPrompt = validateContextPromptForSave(raw['contextPrompt'], prefix)
  if (!contextPrompt.ok) return contextPrompt
  if (contextPrompt.value !== undefined) item.contextPrompt = contextPrompt.value
  seen.add(name)
  return { ok: true, value: item }
}

/**
 * 保存用严格校验：拒绝未知键、非法类型、越界、重名与不合法的身份/路由组合。
 * @param input - 客户端提交的配置对象。
 * @returns 校验后的配置或中文错误。
 */
export function validateSubagentsForSave(input: unknown): SubagentsSaveResult {
  if (!isRecord(input)) return { ok: false, error: '子代理配置必须是对象' }
  const unknownConfigKey = hasOnlyKeys(input, CONFIG_KEYS)
  if (unknownConfigKey !== undefined) return { ok: false, error: `未知配置字段：${unknownConfigKey}` }
  const fallback = input['identityFallback']
  if (fallback !== undefined && fallback !== 'auto' && fallback !== 'none') {
    return { ok: false, error: 'identityFallback 只能是 auto 或 none' }
  }
  const rawItems = input['items']
  if (rawItems !== undefined && !Array.isArray(rawItems)) return { ok: false, error: 'items 必须是数组' }
  const items: NamedSubagent[] = []
  const seen = new Set<string>()
  for (const [index, raw] of (Array.isArray(rawItems) ? rawItems : []).entries()) {
    if (items.length >= SUBAGENT_CONFIG_LIMIT) return { ok: false, error: `最多保存 ${SUBAGENT_CONFIG_LIMIT} 个具名子代理` }
    const item = validateItemForSave(raw, index, seen)
    if (!item.ok) return item
    items.push(item.value)
  }
  return { ok: true, value: { identityFallback: fallback ?? 'auto', items } }
}

/** 存量 auto 登记（无描述正文）的身份文本模板：确定性生成、不调用模型。 */
export function renderAutoIdentity(name: string, configName: string | undefined): string {
  const display = name.trim() === '' ? '未命名子代理' : name.trim()
  if (configName !== undefined && configName.trim() !== '') {
    return `你的身份说明：你是子代理「${display}」，担任具名配置「${configName.trim()}」。`
      + '请以该身份完成父代理委派的任务；任务内容见父代理发来的消息。'
  }
  return `你的身份说明：你是父代理委派的子代理「${display}」，请专注完成本轮委派任务。`
}

/**
 * 把身份设置渲染成给模型的文本。
 * @param identity - 生效身份设置（缺省=未配置，不产出文本）。
 * @param name - 实际子代理名。
 * @param configName - 具名配置名（可选）。
 * @returns 身份说明文本；`none`/缺省返回空串。
 */
export function renderSubagentIdentity(
  identity: SubagentDescription | undefined,
  name: string,
  configName: string | undefined,
): string {
  if (identity === undefined || identity.mode === 'none') return ''
  if (identity.mode === 'custom') return identity.text.trim()
  return renderAutoIdentity(name, configName)
}

/**
 * 描述信息正文：给调用方看的那段文本（目录行与「使用描述信息」注入共用同一份构造）。
 *
 * custom 原文；auto 按标准格式拼已设置字段（未设置写继承/默认口径），路由写 id 而非展示名；
 * none（或跟随默认解析为 none）返回空串。档位名解析不到时显 id 本身。
 * @param item - 具名配置条目（auto 拼装只读 preset/route/injectAgentsMd/contextProfile）。
 * @param fallback - 描述跟随默认时的回退。
 * @param profileNameOf - 档位 id → 显示名。
 */
export function renderDescriptionBody(
  item: NamedSubagent,
  fallback: SubagentsConfig['identityFallback'],
  profileNameOf?: (profileId: string) => string | undefined,
): string {
  if (item.description?.mode === 'custom') return item.description.text
  const mode = item.description?.mode ?? (fallback === 'none' ? 'none' : 'auto')
  if (mode === 'none') return ''
  const parts: string[] = []
  parts.push(item.preset === undefined ? '继承父会话预设' : `预设 ${item.preset}`)
  if (item.route === undefined) {
    parts.push('模型路由继承父会话')
  } else {
    const effort = item.route.reasoningEffort === undefined ? '模型默认' : item.route.reasoningEffort
    parts.push(`模型路由 ${item.route.provider}/${item.route.model}（思考等级 ${effort}）`)
  }
  parts.push(item.injectAgentsMd === undefined
    ? '注入 AGENTS.md（默认）'
    : item.injectAgentsMd ? '注入 AGENTS.md' : '不注入 AGENTS.md')
  if (item.contextProfile === undefined) {
    parts.push('不指派档位')
  } else {
    const resolved = profileNameOf?.(item.contextProfile)
    parts.push(`档位 ${resolved === undefined || resolved === '' ? item.contextProfile : resolved}`)
  }
  return parts.join('；')
}

/**
 * 具名子代理目录：给调用方看的「可用配置」名单（`session_spawn` 的 guidance 段正文）。
 * 每行是「- 名称：描述正文」；正文为空（描述不携带）时只剩名称。
 * @param config - 当前子代理配置（调用方在装配时现取，配置保存后下一次请求即更新）。
 * @param profileNameOf - 档位 id → 显示名；解析不到返回 undefined 时显 id 本身。
 * @returns 名单文本；无具名配置返回空串（整段不注入）。
 */
export function renderSubagentCatalog(
  config: SubagentsConfig,
  profileNameOf?: (profileId: string) => string | undefined,
): string {
  if (config.items.length === 0) return ''
  const lines = [
    '可用的具名子代理（用 session_spawn 的 config 参数按名称引用；配置里已设置的字段优先于工具参数，未设置的用工具参数或默认值）：',
  ]
  for (const item of config.items) {
    const body = renderDescriptionBody(item, config.identityFallback, profileNameOf)
    lines.push(body === '' ? `- ${item.name}` : `- ${item.name}：${body}`)
  }
  return lines.join('\n')
}

const SESSION_IDENTITY_MODES = new Set(['custom', 'auto', 'none'])
const SESSION_IDENTITY_SOURCES = new Set(['config', 'tool', 'default'])

/** 归一化单条会话登记；非法返回 undefined。 */
function readSessionRecord(raw: unknown): SubagentSessionRecord | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw['injectAgentsMd'] !== 'boolean') return undefined
  const createdAt = typeof raw['createdAt'] === 'string' && raw['createdAt'] !== '' ? raw['createdAt'] : undefined
  if (createdAt === undefined) return undefined
  const identityRaw = raw['identity']
  if (!isRecord(identityRaw)) return undefined
  const mode = identityRaw['mode']
  const source = identityRaw['source']
  if (typeof mode !== 'string' || !SESSION_IDENTITY_MODES.has(mode)) return undefined
  if (typeof source !== 'string' || !SESSION_IDENTITY_SOURCES.has(source)) return undefined
  const text = readTrimmed(identityRaw['text'])
  if (mode === 'custom') {
    if (text === undefined || text.length > SUBAGENT_IDENTITY_TEXT_MAX) return undefined
  }
  // auto 可带描述正文：空串同样要保住——它与「无 text 的存量登记」语义不同（前者渲染只注
  // 名字，后者回退确定性模板），而 readTrimmed 会把空串吞成 undefined，所以 auto 单独按
  // 原始字符串判定；超长按坏字段丢弃正文、保住登记本身（注入开关不能随正文一起丢）。
  const rawText = identityRaw['text']
  const autoText = mode === 'auto' && typeof rawText === 'string' && rawText.trim().length <= SUBAGENT_IDENTITY_TEXT_MAX
    ? rawText.trim()
    : undefined
  const identity: SubagentSessionIdentity = mode === 'custom'
    ? { mode: 'custom', source: source as SubagentSessionIdentity['source'], text: text as string }
    : mode === 'auto' && autoText !== undefined
      ? { mode: 'auto', source: source as SubagentSessionIdentity['source'], text: autoText }
      : { mode: mode as 'auto' | 'none', source: source as SubagentSessionIdentity['source'] }
  const configName = readTrimmed(raw['configName'])
  const name = readTrimmed(raw['name'])
  return {
    ...(configName === undefined ? {} : { configName }),
    injectAgentsMd: raw['injectAgentsMd'],
    identity,
    ...(name === undefined ? {} : { name }),
    createdAt,
  }
}

/**
 * 归一化会话登记表：丢弃坏条目，并按 `createdAt` 淘汰最旧，最多保留 500 条。
 * @param input - 状态文件上的任意输入。
 * @returns 归一化后的登记表。
 */
export function normalizeSubagentSessions(input: unknown): Readonly<Record<string, SubagentSessionRecord>> {
  if (!isRecord(input)) return {}
  const entries: Array<{ id: string; record: SubagentSessionRecord }> = []
  for (const [sessionId, raw] of Object.entries(input)) {
    if (sessionId.trim() === '') continue
    const record = readSessionRecord(raw)
    if (record !== undefined) entries.push({ id: sessionId, record })
  }
  // 最旧淘汰：先按 createdAt 升序（时间相同保留原顺序），超限丢前面。
  const ordered = entries
    .map((entry, index) => ({ ...entry, index }))
    .sort((left, right) => left.record.createdAt.localeCompare(right.record.createdAt) || left.index - right.index)
  const kept = ordered.slice(Math.max(0, ordered.length - SUBAGENT_SESSION_LIMIT))
  const result: Record<string, SubagentSessionRecord> = {}
  for (const entry of kept) result[entry.id] = entry.record
  return result
}

/**
 * 写入/更新一条会话登记并维持有界上限（最旧淘汰）；返回新对象，不改原表。
 * @param registry - 现有登记表。
 * @param sessionId - 会话 id。
 * @param record - 完整登记。
 * @returns 新登记表。
 */
export function upsertSubagentSession(
  registry: SubagentSessionRegistry,
  sessionId: string,
  record: SubagentSessionRecord,
): Readonly<Record<string, SubagentSessionRecord>> {
  if (sessionId.trim() === '') return registry
  const next: Record<string, SubagentSessionRecord> = { ...registry, [sessionId]: record }
  const ids = Object.keys(next)
  if (ids.length > SUBAGENT_SESSION_LIMIT) {
    const ordered = ids
      .map((id, index) => ({ id, createdAt: next[id]?.createdAt ?? '', index }))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.index - right.index)
    for (const entry of ordered.slice(0, ordered.length - SUBAGENT_SESSION_LIMIT)) delete next[entry.id]
  }
  return next
}

/** 删除一条会话登记；返回新对象。 */
export function removeSubagentSession(
  registry: SubagentSessionRegistry,
  sessionId: string,
): Readonly<Record<string, SubagentSessionRecord>> {
  if (!Object.hasOwn(registry, sessionId)) return registry
  const next = { ...registry } as Record<string, SubagentSessionRecord>
  delete next[sessionId]
  return next
}

/** 子代理选项：agent 预设。 */
export interface SubagentPresetOption {
  readonly id: string
  readonly name?: string
  readonly description?: string
}

/** 子代理选项：模型与思考等级。 */
export interface SubagentModelEntry {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly efforts: readonly { readonly id: string; readonly name?: string; readonly description?: string; readonly default?: boolean }[]
}

/** 一个 LLM 提供方下的可用模型。 */
export interface SubagentProviderModels {
  readonly provider: string
  readonly providerName?: string
  readonly models: readonly SubagentModelEntry[]
}

/** 子代理选项：档位。 */
export interface SubagentProfileOption {
  readonly id: string
  readonly name: string
  readonly description?: string
}

/** 一类选项的可用性包装。 */
export interface SubagentOptionSet<T> {
  readonly available: boolean
  readonly reason?: string
  readonly items: readonly T[]
}

/** 子代理页签所需的目录数据（由 Host 快照统一返回）。 */
export interface SubagentOptions {
  readonly presets: SubagentOptionSet<SubagentPresetOption>
  readonly models: SubagentOptionSet<SubagentProviderModels>
  readonly profiles: SubagentOptionSet<SubagentProfileOption> & { readonly protocolVersion?: number }
}

function normalizeOptionItems<T>(raw: unknown, map: (item: Record<string, unknown>) => T | undefined): T[] {
  if (!Array.isArray(raw)) return []
  const items: T[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const mapped = map(item)
    if (mapped !== undefined) items.push(mapped)
  }
  return items
}

function readOptionSet<T>(raw: unknown, map: (item: Record<string, unknown>) => T | undefined): SubagentOptionSet<T> {
  const record = isRecord(raw) ? raw : {}
  const available = record['available'] === true
  const reason = typeof record['reason'] === 'string' && record['reason'] !== '' ? record['reason'] : undefined
  return {
    available,
    ...(reason === undefined ? {} : { reason }),
    items: available ? normalizeOptionItems(record['items'], map) : [],
  }
}

/** 归一化快照里一个提供方的模型行；provider 缺失返回 undefined。 */
function normalizeProviderModelsRow(item: Record<string, unknown>): SubagentProviderModels | undefined {
  const provider = readTrimmed(item['provider'])
  if (provider === undefined) return undefined
  const providerName = readTrimmed(item['providerName'])
  const modelItems: SubagentModelEntry[] = []
  for (const modelRaw of Array.isArray(item['models']) ? item['models'] : []) {
    if (!isRecord(modelRaw)) continue
    const id = readTrimmed(modelRaw['id'])
    if (id === undefined) continue
    const name = readTrimmed(modelRaw['name'])
    const description = readTrimmed(modelRaw['description'])
    const efforts: { id: string; name?: string; description?: string; default?: boolean }[] = []
    for (const effortRaw of Array.isArray(modelRaw['efforts']) ? modelRaw['efforts'] : []) {
      if (!isRecord(effortRaw)) continue
      const effortId = readTrimmed(effortRaw['id'])
      if (effortId === undefined) continue
      const effortName = readTrimmed(effortRaw['name'])
      const effortDescription = readTrimmed(effortRaw['description'])
      efforts.push({
        id: effortId,
        ...(effortName === undefined ? {} : { name: effortName }),
        ...(effortDescription === undefined ? {} : { description: effortDescription }),
        ...(effortRaw['default'] === true ? { default: true } : {}),
      })
    }
    modelItems.push({
      id,
      ...(name === undefined ? {} : { name }),
      ...(description === undefined ? {} : { description }),
      efforts,
    })
  }
  return { provider, ...(providerName === undefined ? {} : { providerName }), models: modelItems }
}

/** 归一化快照里的档位选项与协议版本。 */
function normalizeProfilesOptionSet(raw: unknown): SubagentOptions['profiles'] {
  const rawProfiles = isRecord(raw) ? raw : {}
  const profilesBase = readOptionSet<SubagentProfileOption>(rawProfiles, (item) => {
    const id = readTrimmed(item['id'])
    const name = readTrimmed(item['name'])
    if (id === undefined || name === undefined) return undefined
    const description = readTrimmed(item['description'])
    return { id, name, ...(description === undefined ? {} : { description }) }
  })
  const protocolVersion = typeof rawProfiles['protocolVersion'] === 'number' && Number.isFinite(rawProfiles['protocolVersion'])
    ? rawProfiles['protocolVersion']
    : undefined
  return { ...profilesBase, ...(protocolVersion === undefined ? {} : { protocolVersion }) }
}

/**
 * 归一化 Host 快照里的 `subagentOptions`；旧 Host 缺字段或坏值回落「不可用」。
 * @param raw - 快照字段。
 * @returns 结构完整的选项；缺失项 `available:false`。
 */
export function normalizeSubagentOptions(raw: unknown): SubagentOptions {
  const record = isRecord(raw) ? raw : {}
  const presets = readOptionSet<SubagentPresetOption>(record['presets'], (item) => {
    const id = readTrimmed(item['id'])
    if (id === undefined) return undefined
    const name = readTrimmed(item['name'])
    const description = readTrimmed(item['description'])
    return {
      id,
      ...(name === undefined ? {} : { name }),
      ...(description === undefined ? {} : { description }),
    }
  })
  const models = readOptionSet<SubagentProviderModels>(record['models'], normalizeProviderModelsRow)
  return {
    presets,
    models,
    profiles: normalizeProfilesOptionSet(record['profiles']),
  }
}

/** 选项缺失时的降级值（旧 Host / 页面尚未读到数据）。 */
export const EMPTY_SUBAGENT_OPTIONS: SubagentOptions = {
  presets: { available: false, reason: '选项尚未读取', items: [] },
  models: { available: false, reason: '选项尚未读取', items: [] },
  profiles: { available: false, reason: '档位服务未就绪', items: [] },
}
