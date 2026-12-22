/**
 * 会话创建工具（`session_create`）的 Host 半边。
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
 * - 参数读取/目标解析在 `session-create-args.ts`，预检与创建后写入在
 *   `session-create-preflight.ts`，模型可见 schema 在 `session-create-schema.ts`。
 * @module host/session-create
 */
import { randomUUID } from 'node:crypto'
import { fail } from './tool-errors.ts'
import { messageOf } from './session-host.ts'
import { createSessionCatalogGuidance } from './session-catalog.ts'
import {
  assertDirectory,
  readContextProfile,
  readRoute,
  readText,
  readWorktreeRequest,
  resolveTarget,
} from './session-create-args.ts'
import {
  applyContextProfile,
  applyRoute,
  preflightContextProfile,
  preflightRoute,
} from './session-create-preflight.ts'
import {
  CREATE_PROPERTIES,
  SESSION_CREATE_DESCRIPTION,
  SESSION_CREATE_OUTPUT_SCHEMA,
} from './session-create-schema.ts'
import type {
  AgentsLike,
  SessionControllerLike,
  SessionCreateHost,
  SessionCreateResult,
  SessionTitleLike,
  WorkspaceRegistryLike,
} from './session-create-types.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'

// 预设目录缓存与渲染已迁入 session-catalog.ts（三工具共用一份缓存与一份 guidance）；
// 从本模块 re-export 保持既有导入面不变。
export { presetCatalogText, renderPresetCatalog, type PresetCatalogCache } from './session-catalog.ts'
export type {
  SessionCreateHost,
  SessionCreateResult,
  WorkgroupAccess,
  WorkgroupView,
} from './session-create-types.ts'

/**
 * 执行一次会话创建。
 * @param host - 工具宿主面（sessionController / workspaceRegistry / 工作组运行时）。
 * @param args - 工具参数：workgroup（可指定 main_directory）或 workspace 二选一；prompt 必填；
 *   可同时指定 provider + model（及随行的 reasoning_effort）与 context_profile。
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

  const target = resolveTarget(host, args)
  const prompt = readText(args?.['prompt'], 'prompt')
  if (prompt === undefined) {
    throw fail('必须附带首条提示词（prompt）：空白会话在侧栏打开前不可见', 'SESSION_CREATE_INVALID_ARGS')
  }
  const agentPreset = readText(args?.['agent_preset'], 'agent_preset')
  const title = readText(args?.['title'], 'title')
  const worktreeRequest = readWorktreeRequest(args?.['worktree'])
  const route = readRoute(args ?? {})
  const contextProfile = readContextProfile(args?.['context_profile'])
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
  const profileService = preflightContextProfile(host, contextProfile)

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
  if (contextProfile !== undefined) await applyContextProfile(profileService!, sessionId, contextProfile)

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
  let worktree: Awaited<ReturnType<NonNullable<SessionCreateHost['worktree']>>> | undefined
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
    ...(contextProfile === undefined ? [] : [`已指定档位 ${contextProfile}。`]),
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

/**
 * 构造 session_create 工具定义。
 * @param host - 宿主面；执行期才取各服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionCreateTool(host: SessionCreateHost): ToolDefinition<SessionCreateResult> {
  return {
    name: 'session_create',
    description: SESSION_CREATE_DESCRIPTION,
    // 共享目录 guidance（workspace-mods:session-catalog，与 session_spawn/session_update
    // 同一节）：宿主只在当前作用域能解析到本节任一工具时渲染、只渲一节；正文按在场工具
    // 分支拼（本工具在场出预设 + 档位两行），每次装配求值、每行各自容错省略。
    guidance: host.sessionCatalogGuidance ?? createSessionCatalogGuidance(host),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: CREATE_PROPERTIES,
      required: ['prompt'],
    },
    output: {
      schema: SESSION_CREATE_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    // 创建会话是写操作，不能与其他调用并行。
    isConcurrencySafe: () => false,
    execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined) {
      return executeSessionCreate(host, args, exec)
    },
  }
}
