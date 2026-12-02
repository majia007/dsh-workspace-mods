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
 * - 首轮 prompt 可选；空白会话在侧栏打开前不可见，所以不传 prompt 时结果文案要
 *   明确告诉模型这一点。
 * - prompt 由 `sessionController.prompt` 作为 user 消息投递，是「代用户派活」；
 *   工具描述必须讲清楚，调用方也要在需要时先问用户。
 * - 子代理一律拒绝：它应该走 subagent / workflow，不绕过 delegation 预算。
 * @module host/session-create
 */
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { fail } from './tool-errors.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'

/** 目标工作组的只读视图（`runtime.state().profiles` 的结构子集）。 */
export interface WorkgroupView {
  readonly id: string
  readonly name: string
  readonly root: string
}

/** 创建工具需要的运行时面：工作组解析与绑定。 */
export interface WorkgroupAccess {
  state(): { readonly profiles: readonly WorkgroupView[] }
  bind(sessionId: string, profileId: string): { ok: true } | { ok: false; error: string }
}

/** 工具宿主面：服务一律 `get`，缺失返回 undefined。 */
export interface SessionCreateHost {
  get(service: string): unknown
  readonly workgroups: WorkgroupAccess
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

/** 宿主 `workspaceRegistry` 的最小面；只用于把已注册工作区换成 workspaceId。 */
interface WorkspaceRegistryLike {
  resolveByPath?(path: string): Promise<{ id: string } | undefined>
}

interface AgentsLike {
  get?(id: string): { session?: unknown } | undefined
}

interface SessionTitleLike {
  rename?(session: unknown, title: string): unknown
}

/** 工具返回：id / 落点 / 是否投递首轮 / 给模型看的一句话。 */
export interface SessionCreateResult {
  session_id: string
  workspace: string
  workgroup?: string
  prompted: boolean
  warning?: string
  message: string
}

/** 目标解析结果：`requireWorkspace` 为 true 时必须是已注册工作区。 */
interface Target {
  readonly path: string
  readonly profile?: WorkgroupView
  readonly requireWorkspace: boolean
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 读取可选文本参数：空白串视为省略（避免模型传空占位）。 */
function readText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw fail(`${field} 必须是字符串`, 'SESSION_CREATE_INVALID_ARGS')
  const text = value.trim()
  return text.length === 0 ? undefined : text
}

async function resolveTarget(host: SessionCreateHost, args: Record<string, unknown> | undefined): Promise<Target> {
  const workgroup = readText(args?.['workgroup'], 'workgroup')
  const workspace = readText(args?.['workspace'], 'workspace')
  if ((workgroup === undefined) === (workspace === undefined)) {
    throw fail('workgroup 与 workspace 必须且只能给一个', 'SESSION_CREATE_INVALID_ARGS')
  }
  if (workgroup !== undefined) {
    const profiles = host.workgroups.state().profiles
    const matches = profiles.filter(profile => profile.name === workgroup)
    if (matches.length === 0) {
      const names = [...new Set(profiles.map(profile => profile.name))]
      throw fail(
        names.length === 0
          ? '当前没有工作组；先用侧栏「配置工作组」建一个，或改用 workspace 路径'
          : `工作组「${workgroup}」不存在；现有工作组：${names.join('、')}`,
        'SESSION_CREATE_UNKNOWN_WORKGROUP',
      )
    }
    if (matches.length > 1) {
      throw fail(`有 ${matches.length} 个同名工作组「${workgroup}」；改用 workspace 路径指定`, 'SESSION_CREATE_AMBIGUOUS_WORKGROUP')
    }
    const profile = matches[0]!
    return { path: profile.root, profile, requireWorkspace: false }
  }
  const path = workspace!
  if (!isAbsolute(path)) {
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
 * 执行一次会话创建。
 * @param host - 工具宿主面（sessionController / workspaceRegistry / 工作组运行时）。
 * @param args - 工具参数：workgroup 或 workspace，二选一；prompt / agent_preset / title 可选。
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
  if (caller.header?.['origin'] === 'subagent') {
    throw fail('子代理不能创建新的根会话；请用 subagent / workflow 工具委派，或让根会话自己创建', 'SESSION_CREATE_SUBAGENT')
  }

  const target = await resolveTarget(host, args)
  const prompt = readText(args?.['prompt'], 'prompt')
  const agentPreset = readText(args?.['agent_preset'], 'agent_preset')
  const title = readText(args?.['title'], 'title')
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

  if (target.profile !== undefined) {
    const bound = host.workgroups.bind(sessionId, target.profile.id)
    if (!bound.ok) {
      throw fail(
        `会话 ${sessionId} 已创建，但绑定工作组「${target.profile.name}」失败：${bound.error}`,
        'SESSION_CREATE_BIND_FAILED',
      )
    }
  }

  let prompted = false
  let warning: string | undefined
  if (prompt !== undefined) {
    const promptFn = controller.prompt
    if (typeof promptFn !== 'function') {
      warning = '会话已创建，但这个 Host 没有 prompt 接口，首轮提示未投递'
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
        warning = `会话已创建，但首轮提示投递失败：${messageOf(error)}`
      }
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
    : `工作组「${target.profile.name}」（${target.path}）`
  const message = [
    `已创建会话 ${sessionId}（${where}）。`,
    prompted
      ? '首轮提示已作为用户消息投递。'
      : '未投递首轮提示：空白会话在侧栏里被打开前不可见。',
    ...(warning === undefined ? [] : [warning]),
  ].join('')
  return {
    session_id: sessionId,
    workspace: target.path,
    ...(target.profile === undefined ? {} : { workgroup: target.profile.name }),
    prompted,
    ...(warning === undefined ? {} : { warning }),
    message,
  }
}

const SESSION_CREATE_DESCRIPTION = [
  'Create a new independent conversation (Session) in a registered workspace or an existing workgroup, optionally delivering a first prompt.',
  'Exactly one target is required: workgroup (a workgroup name) or workspace (the absolute directory of a registered Workspace).',
  'The new session does not inherit this session\'s sandbox or parent lineage; it runs in the target workspace. Cross-workspace creation is allowed.',
  'Without a prompt the new Session stays blank, and the sidebar hides blank Sessions until they are opened; pass prompt when the user asks you to hand work off.',
  'A prompt is delivered as a normal user message on the user\'s behalf, so only send what the user asked you to forward.',
  'Subagent callers are refused: delegate with the subagent or workflow tools instead.',
].join(' ')

/**
 * 构造 session_create 工具定义。
 * @param host - 宿主面；执行期才取各服务。
 * @returns 宿主 tools.register 接受的工具定义。
 */
export function createSessionCreateTool(host: SessionCreateHost): ToolDefinition<SessionCreateResult> {
  return {
    name: 'session_create',
    description: SESSION_CREATE_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        workgroup: {
          type: 'string',
          description: '工作组名称；与 workspace 二选一。不存在时错误会列出可用的工作组名。',
        },
        workspace: {
          type: 'string',
          description: '已注册工作区的绝对路径；与 workgroup 二选一。不接受任意目录。',
        },
        prompt: {
          type: 'string',
          description: '可选首轮提示，作为用户消息投递给新会话；省略则留下一个空白会话。',
        },
        agent_preset: {
          type: 'string',
          description: '可选 agent 预设名；省略用宿主的默认预设。',
        },
        title: {
          type: 'string',
          description: '可选会话标题。',
        },
      },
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
          warning: { type: 'string' },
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
