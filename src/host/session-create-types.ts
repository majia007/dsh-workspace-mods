/**
 * `session_create` 的宿主面、参数与结果类型。
 * @module host/session-create-types
 */
import type { WorkspaceProfile } from './profiles.ts'
import type { SessionCatalogGuidance } from './session-catalog.ts'
import type { WorktreeIntoRequest, WorktreeManyResult } from './worktree.ts'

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
  /**
   * 共享目录 guidance（三创建类工具共用一节，装配处统一建一份注入）；
   * 缺省时本工厂按宿主面自建——行为不变，只是缓存不跨工具共享（单测路径）。
   */
  readonly sessionCatalogGuidance?: SessionCatalogGuidance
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
export interface SessionControllerLike {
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
export interface LlmLike {
  isModelInCatalog?(provider: string, model: string): Promise<unknown>
  resolveCallConfig?(config: { provider: string; model: string; reasoningEffort?: string }, signal?: AbortSignal): Promise<unknown>
}

/** Agent 自带的模型选择面：只追加本会话的 `model/selection`，不改全局默认。 */
export interface AgentModelLike {
  select(selection: { provider: string; model: string; reasoningEffort?: string }): unknown
}

/** 宿主 `workspaceRegistry` 的最小面；只用于把已注册工作区换成 workspaceId。 */
export interface WorkspaceRegistryLike {
  resolveByPath?(path: string): Promise<{ id: string } | undefined>
}

export interface AgentsLike {
  get?(id: string): { session?: unknown; model?: AgentModelLike } | undefined
}

export interface SessionTitleLike {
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
export interface Target {
  readonly path: string
  readonly profile?: WorkgroupView
  readonly requireWorkspace: boolean
}

/** 参数里显式给出的模型路由；省略 `reasoningEffort` 表示用所选模型的默认档。 */
export interface RequestedRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}
