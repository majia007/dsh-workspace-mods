/**
 * 会话创建工具（session_create）的 Host 半边。
 *
 * 客户端「新建会话」走 `uiWorkspace.openWorkspace` → 宿主 `sessionController.create`；
 * 模型侧原本没有同一条入口。这里把它交给模型：`sessionController.create` 建会话，
 * 目标目录是已注册工作区时由会话控制器顺带 attach，工作组目标再用本插件自己的
 * 运行时写绑定（绑定规则只有 `runtime.bind` 一份）。
 *
 * 取舍：
 * - 只接已注册工作区或已有工作组，不接任意目录：`create` 会 `mkdir -p`，放任路径
 *   等于让模型随手造目录/工作区。
 * - 选哪个目标由任务形态决定，规则写在两个目标参数的说明里（描述不重复参数，见
 *   `docs/session-tools.md`「工具定义描述规范」）：跨多个目录的任务应落在工作组（各目录
 *   作为可写根、`@` 补全与别名提示都由绑定决定，落到单份工作区就丢掉其余目录）。
 *   会话归属只认显式绑定、不按目录自动归属（同一主目录可以有多份工作组），所以 Host
 *   不在创建时替模型改判目标，而是把选择写清楚。
 * - prompt 必填：空白会话在侧栏打开前不可见，留一个看不见的空壳对调用方没有意义，
 *   所以缺 prompt 直接报参数错误。
 * - prompt 由 `sessionController.prompt` 作为 user 消息投递，是「代用户派活」；
 *   参数说明里保留「只转发用户让你发的内容」这一条约束。
 * - 子代理也能调用：本工具是「开一条独立会话」，不是委派通道；正常委派仍走
 *   subagent / workflow，Host 不按 origin 拦截。
 * - worktree 可选，排在绑定之后、首轮投递之前：源目录要按「该会话绑定的工作组」解析，
 *   首轮请求也得在新检出里装配。失败不撤销会话（会话与已建的检出都回滚不了），只把
 *   原文放进回执的 `warning`。
 * @module host/session-create
 */
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolutePath, profileDirectoryOf, type WorkspaceProfile } from './profiles.ts'
import { fail } from './tool-errors.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import type { WorktreeIntoRequest, WorktreeManyResult } from './worktree.ts'

/** 显式模型路由字段的长度上限，与子代理路由同一口径。 */
const ROUTE_FIELD_MAX = 200

/** 主目录匹配需要完整目录集合，直接复用工作组的只读类型。 */
export type WorkgroupView = WorkspaceProfile

/** 创建工具需要的运行时面：工作组解析与绑定。 */
export interface WorkgroupAccess {
  state(): { readonly profiles: readonly WorkgroupView[] }
  /** 创建时必须按落地目录绑定，不能把已失效的选择改成组默认主目录。 */
  bind(sessionId: string, profileId: string, mainDir: string): { ok: true } | { ok: false; error: string }
}

/** 工具宿主面：服务一律 `get`，缺失返回 undefined。 */
export interface SessionCreateHost {
  get(service: string): unknown
  readonly workgroups: WorkgroupAccess
  /**
   * 可选的 worktree 迁移入口（装配注入，与 `session_worktree` 同一例程）；只在传入
   * worktree 参数时调用。
   */
  readonly worktree?: (
    sessionId: string,
    request: WorktreeIntoRequest,
    signal?: AbortSignal,
  ) => Promise<WorktreeManyResult>
}

/** 宿主 `sessionController` 的最小面（与客户端「新建会话」同一方法）。 */
interface SessionControllerLike {
  create?(request: {
    workspaceId?: string
    cwd?: string
    agentPreset?: string
  }): Promise<{ sessionId: string }>
  prompt?(request: {
    requestId: string
    sessionId: string
    mode: 'queue'
    content: Array<{ type: 'text'; text: string }>
  }, signal: AbortSignal): Promise<{ accepted: true }>
}

/** 宿主 `llm` 服务的最小面：目录校验与调用配置校验。 */
interface LlmLike {
  isModelInCatalog?(provider: string, model: string): Promise<unknown>
  resolveCallConfig?(config: { provider: string; model: string; reasoningEffort?: string }, signal?: AbortSignal): Promise<unknown>
}

/** Agent 自带的模型选择面：只追加本会话的 `model/selection`，不改全局默认。 */
interface AgentModelLike {
  select(selection: { provider: string; model: string; reasoningEffort?: string }): unknown
}

/** 宿主 `workspaceRegistry` 的最小面；只用于把已注册工作区换成 workspaceId。 */
interface WorkspaceRegistryLike {
  resolveByPath?(path: string): Promise<{ id: string } | undefined>
}

interface AgentsLike {
  get?(id: string): { session?: unknown; model?: AgentModelLike } | undefined
}

interface SessionTitleLike {
  rename?(session: unknown, title: string): unknown
}

/** 工具返回：id / 落点 / 是否投递首轮 / worktree（指定时）/ 模型路由（指定时）/ 给模型看的一句话。 */
export interface SessionCreateResult {
  session_id: string
  workspace: string
  workgroup?: string
  prompted: boolean
  worktree?: { path: string; branch: string }
  /** 显式指定的模型路由；`reasoning_effort` 为 null 表示用所选模型的默认档。 */
  model?: { provider: string; model: string; reasoning_effort: string | null }
  warning?: string
  message: string
}

/** 目标解析结果：`requireWorkspace` 为 true 时必须是已注册工作区。 */
interface Target {
  readonly path: string
  readonly profile?: WorkgroupView
  readonly requireWorkspace: boolean
}

/** 参数里显式给出的模型路由；省略 `reasoningEffort` 表示用所选模型的默认档。 */
interface RequestedRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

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

/** 读取可选文本参数：空白串视为省略（避免模型传空占位）。 */
function readText(value: unknown, field: string, max?: number): string | undefined {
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
function readRoute(args: Record<string, unknown>): RequestedRoute | undefined {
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
function checkFields(args: Record<string, unknown>, properties: object, prefix = ''): void {
  const unknown = Object.keys(args).find(key => !Object.hasOwn(properties, key))
  if (unknown !== undefined) throw fail(`session_create 未知参数：${prefix}${unknown}`, 'SESSION_CREATE_INVALID_ARGS')
}

/** 读取 worktree 参数：`{ name }`（原始分支名，必填；分支须事先存在）。 */
function readWorktreeRequest(value: unknown): WorktreeIntoRequest | undefined {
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

async function resolveTarget(host: SessionCreateHost, args: Record<string, unknown> | undefined): Promise<Target> {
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
async function assertDirectory(path: string): Promise<void> {
  let info
  try {
    info = await stat(path)
  } catch (error) {
    throw fail(`目标目录不存在或不可读：${path}（${messageOf(error)}）`, 'SESSION_CREATE_BAD_TARGET')
  }
  if (!info.isDirectory()) throw fail(`目标不是目录：${path}`, 'SESSION_CREATE_BAD_TARGET')
}

/**
 * 显式路由预检：模型目录可读、当前列出该模型、provider/model/思考等级组合可用。
 * 与宿主 `sessionController.selectModel` 同一套校验；全部在创建会话之前完成，失败零副作用。
 */
async function preflightRoute(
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
async function applyRoute(host: SessionCreateHost, sessionId: string, route: RequestedRoute): Promise<void> {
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

/**
 * 执行一次会话创建。
 * @param host - 工具宿主面（sessionController / workspaceRegistry / 工作组运行时）。
 * @param args - 工具参数：workgroup（可指定 main_directory）或 workspace 二选一；prompt 必填；
 *   可同时指定 provider + model（及随行的 reasoning_effort）。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 新会话 id、落点与投递结果。
 */
export async function executeSessionCreate(
  host: SessionCreateHost,
  args: Record<string, unknown> | undefined,
  exec: ToolExecution | undefined,
): Promise<SessionCreateResult> {
  exec?.signal?.throwIfAborted()
  const caller = exec?.agent?.session
  if (!caller || typeof caller.id !== 'string') {
    throw fail('session_create 需要一个调用会话（exec.agent）', 'SESSION_CREATE_MISSING_AGENT')
  }

  const target = await resolveTarget(host, args)
  const prompt = readText(args?.['prompt'], 'prompt')
  if (prompt === undefined) {
    throw fail('必须附带首条提示词（prompt）：空白会话在侧栏打开前不可见', 'SESSION_CREATE_INVALID_ARGS')
  }
  const agentPreset = readText(args?.['agent_preset'], 'agent_preset')
  const title = readText(args?.['title'], 'title')
  const worktreeRequest = readWorktreeRequest(args?.['worktree'])
  const route = readRoute(args ?? {})
  await assertDirectory(target.path)

  const controller = host.get('sessionController') as SessionControllerLike | undefined
  if (controller === undefined || typeof controller.create !== 'function') {
    throw fail('这个 Host 不能创建会话（sessionController 缺失）；请改用客户端的新建会话入口', 'SESSION_CREATE_UNAVAILABLE')
  }

  let workspaceId: string | undefined
  const registry = host.get('workspaceRegistry') as WorkspaceRegistryLike | undefined
  if (typeof registry?.resolveByPath === 'function') {
    try {
      workspaceId = (await registry.resolveByPath(target.path))?.id
    } catch {
      // 目录已在前面 stat 过；这里失败说明注册表故障，退回 cwd 建会话即可。
      workspaceId = undefined
    }
  }
  if (target.requireWorkspace && workspaceId === undefined) {
    throw fail(
      `目录不是已注册的工作区：${target.path}；先在侧栏「添加工作区」里登记它`,
      'SESSION_CREATE_UNKNOWN_WORKSPACE',
    )
  }

  await preflightRoute(host, route, exec?.signal)

  let sessionId: string
  try {
    const created = await controller.create.call(controller, {
      ...(workspaceId === undefined ? { cwd: target.path } : { workspaceId }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
    })
    sessionId = created.sessionId
  } catch (error) {
    throw fail(`创建会话失败：${messageOf(error)}`, 'SESSION_CREATE_FAILED')
  }

  if (route !== undefined) await applyRoute(host, sessionId, route)

  if (target.profile !== undefined) {
    try {
      const bound = host.workgroups.bind(sessionId, target.profile.id, target.path)
      if (!bound.ok) throw new Error(bound.error)
    } catch (error) {
      throw fail(
        `会话 ${sessionId} 已创建，但绑定工作组「${target.profile.name}」失败，首轮提示未投递：${messageOf(error)}`,
        'SESSION_CREATE_BIND_FAILED',
      )
    }
  }

  // 会话已建成：之后的每一步失败都只记提示，几条提示按发生顺序拼进 warning，不互相覆盖。
  const notes: string[] = []

  // worktree 放在 bind 之后：源目录解析要读「该会话绑定的工作组」，绑定先落才能命中。
  let worktree: WorktreeManyResult | undefined
  if (worktreeRequest !== undefined) {
    if (host.worktree === undefined) {
      notes.push('会话已创建，但这个 Host 没有 worktree 入口（工作目录服务缺失），未创建 worktree')
    } else {
      try {
        worktree = await host.worktree(sessionId, worktreeRequest, exec?.signal)
        if (worktree.failures.length > 0) {
          notes.push(`部分目录没建成：${worktree.failures.map(failure => `${failure.source}（${failure.message}）`).join('；')}`)
        }
      } catch (error) {
        notes.push(`会话已创建，但 worktree 创建失败：${messageOf(error)}（会话留在源目录）`)
      }
    }
  }
  // 主目录的检出才会切 cwd；只选了附加目录时新会话仍落在目标目录，检出只登记为附加项。
  const primary = worktree?.primary ?? null

  let prompted = false
  const promptFn = controller.prompt
  if (typeof promptFn !== 'function') {
    notes.push('会话已创建，但这个 Host 没有 prompt 接口，首轮提示未投递')
  } else {
    try {
      await promptFn.call(controller, {
        requestId: randomUUID(),
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      }, exec?.signal ?? new AbortController().signal)
      prompted = true
    } catch (error) {
      notes.push(`会话已创建，但首轮提示投递失败：${messageOf(error)}`)
    }
  }

  if (title !== undefined) {
    try {
      const agent = (host.get('agents') as AgentsLike | undefined)?.get?.(sessionId)
      const titles = host.get('sessionTitle') as SessionTitleLike | undefined
      if (agent !== undefined && typeof titles?.rename === 'function') titles.rename(agent.session, title)
    } catch {
      // 标题只是附加信息；失败不影响会话，留给下一次显式重命名。
    }
  }

  const where = target.profile === undefined
    ? `工作区 ${target.path}`
    : `工作组「${target.profile.name}」，会话主目录 ${target.path}`
  const warning = notes.length === 0 ? undefined : notes.join('')
  const message = [
    `已创建会话 ${sessionId}（${where}）。`,
    ...(route === undefined
      ? []
      : [`已指定模型 ${route.provider}/${route.model}${route.reasoningEffort === undefined ? '（思考等级用模型默认档）' : `（思考等级 ${route.reasoningEffort}）`}。`]),
    prompted ? '首轮提示已作为用户消息投递。' : '首轮提示未投递。',
    ...(primary !== null
      ? [`已在 worktree ${primary.path}（分支 ${primary.branch}）。`]
      : worktree !== undefined && worktree.extras.length > 0
        ? [`已登记 ${worktree.extras.length} 个附加检出（会话工作目录仍在 ${target.path}）。`]
        : []),
    ...(worktree?.warnings ?? []),
    ...(warning === undefined ? [] : [warning]),
  ].join('')
  return {
    session_id: sessionId,
    workspace: target.path,
    ...(target.profile === undefined ? {} : { workgroup: target.profile.name }),
    prompted,
    ...(primary === null ? {} : { worktree: { path: primary.path, branch: primary.branch } }),
    ...(route === undefined ? {} : {
      model: { provider: route.provider, model: route.model, reasoning_effort: route.reasoningEffort ?? null },
    }),
    ...(warning === undefined ? {} : { warning }),
    message,
  }
}

// 描述只留 schema 表达不了的东西（规范见 docs/session-tools.md「工具定义描述规范」）：
// 目标选择规则归 workgroup / workspace 两个参数，必填与可选由 required 表达，工作组名的纠错从报错里就能读到。
const SESSION_CREATE_DESCRIPTION = [
  '创建一条新的独立会话。不是委派通道：正常工作流与父子代理用 subagent / workflow。',
  '没有可用的 workgroup、或工作组名不存在时，请用户建工作组或给出正确的工作组名，不要改用 workspace 猜。',
].join('')

const CREATE_PROPERTIES = {
  workgroup: {
    type: 'string',
    description: '工作组名（运行时上下文里「工作组」后面的名字），与 workspace 二选一。任务跨多个工作区、或用户指定了工作组时用。',
  },
  workspace: {
    type: 'string',
    description: '已注册工作区的绝对路径（别填工作组名），与 workgroup 二选一。任务只涉及一份工作区时用。',
  },
  main_directory: {
    type: 'string',
    description: '仅 workgroup：组内某一目录的绝对路径。新会话建在该目录并以它为主目录；省略用组默认主目录。',
  },
  worktree: {
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', description: '原始分支名（不要预先 URL 编码）；分支须事先在目标仓库存在，工具不建分支。检出在源仓库池目录中，池外已有检出或分支不存在时失败（只记 warning、新会话不迁移）。' },
    },
    required: ['name'],
    description: '建好会话后立刻在目标工作组/工作区的仓库里进入已存在分支的 worktree（每个仓库各一条，子仓库随父检出跟随）；主目录的检出切换会话工作目录，其余只登记为附加检出。',
  },
  prompt: {
    type: 'string',
    description: '首轮提示，作为用户消息投递给新会话；只转发用户让你发的内容。',
  },
  agent_preset: {
    type: 'string',
    description: 'agent 预设名；省略用默认预设。',
  },
  provider: {
    type: 'string',
    description: '新会话使用的 LLM 提供方 id；与 model 成对，省略时用新会话默认模型。',
  },
  model: {
    type: 'string',
    description: '新会话使用的模型 id；要求同时给出 provider。',
  },
  reasoning_effort: {
    type: 'string',
    description: '新会话的思考等级 id；只能随 provider、model 一起用，省略时用所选模型的默认档。',
  },
  title: {
    type: 'string',
    description: '会话标题。',
  },
}

/**
 * 构造 session_create 工具定义。
 * @param host - 宿主面；执行期才取各服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionCreateTool(host: SessionCreateHost): ToolDefinition<SessionCreateResult> {
  const presets: PresetCatalogCache = { text: '', fetchedAt: 0, pending: false }
  return {
    name: 'session_create',
    description: SESSION_CREATE_DESCRIPTION,
    // guidance 段（默认段名 tool:session_create）：宿主只在当前作用域能解析到本工具时渲染，
    // 正文每次装配求值；预设目录异步预取进缓存，配置变化后最迟一个 TTL 周期生效。
    guidance: {
      order: 'TOOL_SESSION_QUERY',
      text: () => {
        try {
          return presetCatalogText(host, presets)
        } catch {
          return ''
        }
      },
    },
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: CREATE_PROPERTIES,
      required: ['prompt'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          session_id: { type: 'string' },
          workspace: { type: 'string' },
          workgroup: { type: 'string' },
          prompted: { type: 'boolean' },
          worktree: {
            type: 'object',
            additionalProperties: false,
            properties: {
              path: { type: 'string' },
              branch: { type: 'string' },
            },
            required: ['path', 'branch'],
          },
          warning: { type: 'string' },
          model: {
            type: 'object',
            additionalProperties: false,
            properties: {
              provider: { type: 'string' },
              model: { type: 'string' },
              reasoning_effort: { oneOf: [{ type: 'string' }, { type: 'null' }] },
            },
            required: ['provider', 'model', 'reasoning_effort'],
          },
          message: { type: 'string' },
        },
        required: ['session_id', 'workspace', 'prompted', 'message'],
      },
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    // 创建会话是写操作，不能与其他调用并行。
    isConcurrencySafe: () => false,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSessionCreate(host, args, exec)
    },
  }
}
