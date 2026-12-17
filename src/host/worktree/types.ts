/**
 * 会话级 Git worktree 的共享类型面。
 *
 * 宿主注入面、请求/结果、记录与对话框数据都在这里，供 `host/worktree/` 下的
 * 各子模块与装配层共用；实现细节不在此模块。
 * @module host/worktree/types
 */
import type { WorkspaceWorktreeCheckout, WorkspaceWorktreeRecord } from '../profiles.ts'
import type { SessionLike } from '../recall/types.ts'

/** 一条已建检出的最小记录：路径、分支、基准提交与源仓库根。 */
export interface CreatedWorktree {
  readonly path: string
  readonly branch: string
  readonly baseCommit: string
  readonly repositoryRoot: string
}

/** `agents` 服务的最小面（只查活着的 Agent 与状态）。 */
export interface AgentsLike {
  get?(id: string): { session?: SessionLike | null; status?: string } | undefined
  list?(): Array<{ session?: SessionLike | null }>
}

/** `sessionController` 的最小面（冷会话恢复）。 */
export interface SessionControllerLike {
  resolveAgent?(sessionId: string): Promise<unknown>
}

/** `workingDirectory` 服务的最小面。 */
export interface WorkingDirectoryLike {
  get?(session: unknown): string
  set?(agent: unknown, path: string, signal?: AbortSignal): Promise<string>
}

/**
 * 装配处注入的宿主面：服务一律现取（可选服务缺失时给明确错误），会话视图与刷新动作
 * 由本插件运行时提供——worktree 模块不自己抄一份绑定解析规则。
 */
export interface WorktreeHost {
  /** 宿主服务现取；缺失返回 undefined。 */
  get(service: string): unknown
  /** 该会话绑定工作组的目录集合；未绑定为 undefined。 */
  groupDirsOf(sessionId: string): readonly string[] | undefined
  /** 该会话绑定工作组的目录（别名 + 路径）；未绑定为 undefined。 */
  groupEntriesOf(sessionId: string): readonly { readonly alias: string; readonly path: string }[] | undefined
  /** 该会话绑定工作组的名称；未绑定为 undefined。 */
  groupNameOf(sessionId: string): string | undefined
  /** 会话当前工作目录（`workingDirectory` 投影优先、退回会话头）。 */
  cwdOf(session: SessionLike): string | undefined
  /** 迁移后按新 cwd 刷新可写根与提示（幂等）。 */
  refresh(session: SessionLike): void
  /** 该会话的 worktree 记录（本插件写入；别处建的检出不在内）。 */
  worktreeOf(sessionId: string): WorkspaceWorktreeRecord | undefined
  /** 记录里指向该检出路径的会话（含其它会话），用于「共享检出」提示。 */
  worktreeOwnersOf(path: string): readonly string[]
  /**
   * 该会话的主目录：绑定工作组时是绑定记录里的会话主目录（缺失/失效回落组默认主目录），
   * 未绑定时是会话所属工作区（再退会话头 cwd）。只有主目录的检出会把会话 cwd 切进
   * 检出；其余目录的检出只登记为附加项。
   */
  primaryDirOf(sessionId: string, session?: SessionLike): string | undefined
  /** 写入该会话的 worktree 记录（供状态标记与回源）。 */
  recordWorktree(sessionId: string, record: WorkspaceWorktreeRecord): void
  /** 清除该会话的 worktree 记录（回源后）。 */
  forgetWorktree(sessionId: string): void
  /** 插件配置的检出池目录（相对源仓库根）。 */
  worktreeDirectoryOf(): string
  /** 插件配置的子仓库递归层数（0 = 不自动检出子仓库）。 */
  worktreeDepthOf(): number
}

/** 一次迁移请求：源目录与原始分支名（分支须事先存在，工具不建分支、不选基准）。 */
export interface WorktreeIntoRequest {
  /** 可用目录的绝对路径（绑定工作组时取工作组的目录，未绑定时取工作区目录）；省略时取会话主目录。 */
  readonly source?: string
  /** 原始分支名（工具内统一编码成检出目录名，不要预编码）。 */
  readonly name: string
}

/** 批量迁移请求（HTTP 创建动作与 `session_create` 共用，`session_worktree` 只用单源）。 */
export interface WorktreeManyRequest {
  /** 选中的源目录，空数组表示按工作组取各仓库；顺序不影响主检出。 */
  readonly sources: readonly string[]
  /** 原始分支名；分支须事先在每个目标仓库中存在。 */
  readonly name: string
}

/** 迁移结果。 */
export interface WorktreeIntoResult {
  /** worktree 检出目录。 */
  readonly path: string
  /** 已存在的分支名。 */
  readonly branch: string
  /** 基准提交。 */
  readonly baseCommit: string
  /** 源仓库根（worktree 的父检出）。 */
  readonly repositoryRoot: string
  /** 实际使用的源目录（工作组的目录里与 repositoryRoot 对应的那一条）。 */
  readonly source: string
}

/** 多选迁移结果。 */
export interface WorktreeManyResult {
  /** 主检出：没有主检出时为 null；只追加附加检出不会清掉已有主检出。 */
  readonly primary: WorktreeIntoResult | null
  /** 本次进入的那条检出（批量时是第一条成功的）；回执用它说清进了哪里。 */
  readonly entered: WorktreeIntoResult
  /** 记录里的附加检出（本次进入的是附加检出时含它）。 */
  readonly extras: readonly WorktreeDirBuilt[]
  /** 建失败的仓库（部分成功时随结果带回，不抛出）。 */
  readonly failures: readonly { readonly source: string; readonly message: string }[]
  /** 非失败但需要提示的情况（如检出席位被其它会话共享）。 */
  readonly warnings: readonly string[]
  /**
   * 本次进入是否动了会话 cwd（源目录是主目录）：回执据此区分「已迁移」与「已登记为附加检出」。
   */
  readonly becamePrimary?: boolean
}

/** 一条已建成的附加检出（多选时除主检出之外的仓库在池里各自一条）。 */
export interface WorktreeDirBuilt {
  readonly path: string
  readonly branch: string
  readonly source: string
}

/** 解析好的迁移目标：会话 id、活着的 Agent、会话对象。 */
export interface WorktreeTarget {
  readonly sessionId: string
  readonly agent: unknown
  readonly session: SessionLike
  /** 目标就是调用方自己：它本来就处在自己的轮次里，不算「正在运行」。 */
  readonly self: boolean
}

/** 预检通过的一条迁移计划（只读探查产物；执行阶段不再探查）。 */
export interface WorktreePlan {
  /** 工作组里被选中的那条源目录。 */
  readonly source: string
  /** 源仓库根。 */
  readonly repositoryRoot: string
  /** 检出将落入的目录（池内预期路径）；已有池内检出时不用它。 */
  readonly targetPath: string
  /** 实际使用的检出路径：已有池内检出时是它的实际路径（可能是历史命名规则的目录名）。 */
  readonly path: string
  /** 池内是否已有该分支的检出（有则直接切回，不再建）。 */
  readonly existing: boolean
}

/** 一条进入结果（单源 enter 与批量内部循环共用）。 */
export interface WorktreeEnterOutcome {
  /** 本次进入的那条检出（主检出或附加检出）。 */
  readonly entered: WorktreeIntoResult
  /** 本次是否把会话 cwd 切进了检出（只有源目录是主目录时才为 true）。 */
  readonly becamePrimary: boolean
  readonly failures: Array<{ readonly source: string; readonly message: string }>
  readonly warnings: readonly string[]
}

/** 归档清理结果。 */
export interface WorktreeReclaimResult {
  readonly status: 'removed' | 'retained' | 'skipped' | 'failed'
  readonly reason?: string
}

/** 退出工作树模式的结果：源目录、离开的分支与仓库根。 */
export interface WorktreeExitResult {
  /** 会话切回后的目录；只登记过附加检出（cwd 未动）时为 undefined。 */
  readonly path?: string
  /** 主检出的分支（没有主检出时取第一条附加检出）。 */
  readonly branch: string
  /** 离开的全部去重分支名（主检出分支在前；多源不同分支时完整保留）。 */
  readonly branches: readonly string[]
  /** 离开时检出所在的提交。 */
  readonly baseCommit: string
  readonly repositoryRoot: string
  readonly source: string
  /** 离开时所有去重检出里的未提交文件总数（含未跟踪）；0 表示全部干净。 */
  readonly dirty: number
  /** 本次是否把会话 cwd 切回了源目录。 */
  readonly moved: boolean
  /** 一并清掉的附加检出条数（检出目录与分支都保留）。 */
  readonly attached: number
}

/** 一条目录在本会话的工作树状态：主检出 / 附加检出 / 子仓库随父检出。 */
export interface WorktreeDirCheckout {
  /** 工作树所在的分支名；`follows` 用父目录检出的分支。 */
  readonly branch: string
  /** `primary` = 会话工作目录所在的主检出；`extra` = 附加检出；`follows` = 子仓库随父检出。 */
  readonly role: 'primary' | 'extra' | 'follows'
}

/** 对话框里一条源目录的状态。 */
export interface WorktreeDirInfo {
  /** 这条目录在工作组里的别名；未绑定工作组、退回会话工作区时为 null。 */
  readonly alias: string | null
  readonly path: string
  /** 该目录在 Git 仓库里（子目录里有独立仓库不算，那种目录不能作为父检出）。 */
  readonly repo: boolean
  /** 实际仓库根（子目录时是祖先目录）；不是仓库为 null。 */
  readonly repositoryRoot: string | null
  /** 当前分支（游离 HEAD 时是短提交）；不是仓库为 null。 */
  readonly branch: string | null
  /** 会话当前的工作面：记录里有它的检出，或会话当前工作目录就在这条目录下。 */
  readonly current: boolean
  /** 该目录在本会话的工作树状态；没有检出（或子仓库的父目录没检出）为 null。 */
  readonly worktree: WorktreeDirCheckout | null
  /** `group` = 工作组/工作区里登记的目录；`child` = 工作组的目录下发现的独立仓库。 */
  readonly kind: 'group' | 'child'
  /** 子仓库所属的上级目录（工作组的目录之一）；`group` 行为 null。 */
  readonly parent: string | null
}

/** 对话框的数据面：当前会话的 worktree、绑定工作组与每条目录的工作树状态。 */
export interface WorktreeInfo {
  readonly sessionId: string
  /** 绑定工作组名；未绑定为 null。 */
  readonly profileName: string | null
  /** 会话主目录（绑定记录的 mainDir，缺失/失效回落组默认主目录，未绑定取所属工作区）；判定不到为 null。 */
  readonly mainDir: string | null
  /** 插件配置的检出池目录（相对源仓库根）。 */
  readonly directory: string
  /** 插件配置的子仓库递归层数。 */
  readonly depth: number
  readonly worktree: WorkspaceWorktreeRecord | null
  readonly dirs: readonly WorktreeDirInfo[]
}

/** 导出给子模块的检出记录类型别名（避免每处再 import profiles）。 */
export type { WorkspaceWorktreeCheckout, WorkspaceWorktreeRecord }
