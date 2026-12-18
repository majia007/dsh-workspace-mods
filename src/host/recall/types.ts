/**
 * 宿主服务面的最小结构声明。
 *
 * DSH 没有发布类型包:这里只写本插件实际用到的形状(镜像 checkout 源码与真机行为),
 * 未验证的字段不要写;防御性读取的成员一律按 unknown 收,由业务代码在运行时判形。
 */

/** 会话对象的最小面:id 与 header,其余不碰。 */
export interface SessionLike {
  id?: unknown
  header?: Record<string, unknown> | null
}

/** 调用方会话(callerOf 已校验 id 为 string)。 */
export interface CallerSession {
  id: string
  header: Record<string, unknown>
}

/** 工具执行回执的最小面(execute 只用到 agent 与 signal)。 */
export interface ToolExecution {
  agent?: { session?: SessionLike | null } | null
  signal?: AbortSignal | undefined
}

/** sessionQuery.searchEvents 的返回页(字段全按 unknown 收,防御性复核)。 */
export interface SearchPage {
  session?: { id?: unknown; cwd?: unknown } | null
  items?: Array<RecallItem> | null
  nextCursor?: unknown
}

/** 召回片段的两处来源(searchEvents 的 item / filterEvents 的 doc 映射后)共用形状。 */
export interface RecallItem {
  seq?: unknown
  type?: unknown
  snippet?: unknown
}

/** filterEvents 的命中条目。 */
export interface FilterDoc {
  seq?: unknown
  type?: unknown
  time?: unknown
  text?: unknown
}

/** readSurface 的返回面。 */
export interface SurfacePage {
  session?: { id?: unknown; cwd?: unknown } | null
  capturedThroughSeq?: unknown
  events?: Array<Record<string, unknown>> | null
}

/** sessionQuery.observeSession 返回的只读观察租约(只用到 header;用完必须释放)。 */
export interface SessionObservationLike {
  header?: Record<string, unknown> | null
}

/** 检索服务面:searchEvents/filterEvents/readSurface/observeSession 均可选,用前判形。 */
export interface SessionQueryService {
  searchEvents?: (request: { sessionId: string; query: string; limit: number; cursor?: string }, exec?: { signal?: AbortSignal }) => Promise<SearchPage>
  filterEvents?: (sessionId: string, clauses: Array<{ kind: string; text: string }>) => Promise<FilterDoc[]>
  readSurface?: (sessionId: string) => Promise<SurfacePage>
  observeSession?: (sessionId: string, options?: { signal?: AbortSignal }) => Promise<SessionObservationLike>
}

/** sessions 服务面(只做存活探测,冷会话由 sessionQuery 兜底)。 */
export interface SessionsService {
  get?: (id: string) => SessionLike | undefined
}

/** session_recall 的返回形状。 */
export interface RecallResult {
  text: string
  session_id: string
  strategy: string
  truncated: boolean
  next_cursor?: string
}

/** 工具定义的最小面(与宿主 tools.register 收到的形状对齐)。 */
export interface ToolDefinition<T> {
  name: string
  description: string
  /** 宿主 guidance 段声明的镜像（checkout `contracts.ts` 的 ToolGuidance）：段名缺省
   *  `tool:<name>`，只在当前作用域能解析到本工具时渲染；text 可为装配时求值的函数。 */
  guidance?: {
    section?: string
    order: string
    text: string | ((available: readonly string[]) => string)
    retirement?: string
  }
  parameters: Record<string, unknown>
  output: {
    schema: Record<string, unknown>
    render(args: unknown, value: T): Array<{ type: 'text'; text: string }>
  }
  isConcurrencySafe(): boolean
  execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined): Promise<T>
}

/** 工具用到的宿主 ctx 最小面：只读 `get`，缺失服务返回 undefined。 */
export interface RecallHost {
  get(service: string): unknown
}
