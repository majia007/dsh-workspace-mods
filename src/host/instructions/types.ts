/**
 * 附加目录工作区指令补充的共享类型与公共契约常量。
 * @module host/instructions/types
 */

/** 会话的最小面（与 `runtime.ts` 同形，只取本模块用到的字段）。 */
export interface InstructionSessionLike {
  readonly id?: unknown
  readonly header?: { readonly cwd?: unknown } | null
  /** 当前模型可见的事件序列；与 `eventAt` 配套，缺任一项都退回纯记账。 */
  readonly surface?: { readonly nodes?: readonly number[] } | null
  /** 按 seq 取会话事件；不在 `surface.nodes` 里的事件模型看不到。 */
  eventAt?(seq: number): { readonly type?: unknown; readonly data?: unknown; readonly sourceEventSeqs?: unknown } | undefined
}

/** Agent 的最小面。 */
export interface InstructionAgentLike {
  readonly session?: InstructionSessionLike | null
}

/** 注入消息的来源 kind；与宿主的 `agent-instructions` 分开，宿主的对账不会接管它。 */
export const INSTRUCTION_SOURCE_KIND = 'workspace-sidebar-instructions'

/** 一条已注入/待注入的指令变更。 */
export interface SupplementChange {
  readonly action: 'set' | 'replace' | 'remove'
  readonly scope: string
  readonly path: string
  /** 去掉首尾空白后的内容指纹：变化判定与可见性对账都用它，不是下发正文的完整摘要。 */
  readonly digest: string
}

/** 一条注入消息（结构对齐宿主的 user/message，不引宿主类型）。 */
export interface SupplementMessage {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly source: {
    readonly kind: typeof INSTRUCTION_SOURCE_KIND
    readonly form: 'instructions'
    readonly changes: readonly SupplementChange[]
  }
}

/** 预算来源；字段缺失表示对应项不限制。 */
export interface InstructionBudget {
  readonly maxBytes?: number
  readonly maxSourceBytes?: number
}

/** 组装选项。 */
export interface InstructionSupplementOptions {
  /** 该会话绑定工作组的目录集合（主目录在前）；未绑定时为空。 */
  directoriesFor(session: InstructionSessionLike): readonly string[]
  /** 会话当前工作目录（`workingDirectory` 投影优先、退回会话头）。 */
  cwdOf(session: InstructionSessionLike): string | undefined
  /** 诊断出口。 */
  note(source: string, error: unknown): void
  /** 每次注入前读取预算；缺省或抛错都视为不限制。 */
  budget?(): InstructionBudget
}

/** 一次触碰：附加目录（用户授权的范围）与被触碰文件所在目录。 */
export interface PendingTouch {
  readonly root: string
  readonly dir: string
}

/** 已读数的一个指令文件。 */
export interface LoadedFile {
  readonly path: string
  readonly scope: string
  readonly content: string
  /** 去掉首尾空白后的内容指纹：变化判定只看它，纯排版改动不重发。 */
  readonly fingerprint: string
}

/** 已注入文件的记账，用于发现变化与消失；读不到会话面时它是唯一判据。 */
export interface SeenFile {
  /** 与 `SupplementChange.digest` 同口径的比较指纹。 */
  readonly digest: string
  readonly scope: string
}

/** 一个会话的补充状态。 */
export interface SessionState {
  pending: PendingTouch[]
  /** 已发现过的目录，按附加目录（规范化键）分组。 */
  dirs: Map<string, Set<string>>
  /** 已下发（进过模型上下文）文件的绝对路径 → 内容摘要；被预算省略的不在这里。 */
  seen: Map<string, SeenFile>
  /** 每个附加目录（规范化键）最近一次下发的预算标记；没有需要告知的裁剪时没有条目。 */
  markers: Map<string, string>
}

/** 一次 compose 的结果：`message` 为空表示扫过但内容没变。 */
export interface ComposedSupplement {
  readonly message?: SupplementMessage
  /** 提交结果（清 pending、记目录、更新记账）；不调用则下一次重扫。 */
  commit(): void
}

/** 对外面。 */
export interface InstructionSupplement {
  /** 记录一次文件触碰；不在任何附加目录里、或与工作目录有包含关系时忽略。 */
  touch(agent: InstructionAgentLike, rawPath: string): void
  /** 结算该会话的待处理触碰；没有待处理时返回 `undefined`。 */
  compose(agent: InstructionAgentLike, signal?: AbortSignal): Promise<ComposedSupplement | undefined>
}
