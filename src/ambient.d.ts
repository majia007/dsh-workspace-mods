/**
 * 宿主包的最小类型面(镜像 DSH checkout 里宿主包源码的形状,
 * 未消费的成员不写;逐字形状带 checkout 出处注释)。
 *
 * 这些包不在本仓库 node_modules 里(构建期被 module-table externals 挡在 bundle 外,
 * 运行期经 loader 的平台种子表或宿主进程供给),tsc 无法解析裸名。DSH 升级后按
 * checkout 复核这里的成员面。
 *
 * 声明合并生成物(TypertClientRemote、SessionProjectionMap、SessionActivityKindMap
 * 等)没有静态全量形状可镜像,按本仓库的消费面收窄并就地注明——它们在完整宿主里
 * 由各包 declare-merge 贡献成员。
 */

// ============ 基础类型(多个服务包的公共依赖) ============

declare module '@deepseek-ai/dsh-brand' {
  // util/brand/src/index.ts:15-18
  declare const BRAND: unique symbol
  export type Branded<B extends string> = string & { readonly [BRAND]: B }
}

declare module '@deepseek-ai/dsh-session/types' {
  // core/session/src/types.ts:28
  export type SessionId = import('@deepseek-ai/dsh-brand').Branded<'SessionId'>
}

declare module '@deepseek-ai/dsh-workspace/types' {
  // workspace/workspace/src/types.ts:16,45-50,56-60
  import type { Branded } from '@deepseek-ai/dsh-brand'
  export type WorkspaceId = Branded<'WorkspaceId'>
  export interface SessionActivityItem {
    readonly id: string
    readonly label?: string
  }
  export interface SessionActivity {
    /** 原文 keyof SessionActivityKindMap(declare-merge 生成物);按消费面收窄为 string。 */
    readonly kind: string
    readonly items?: readonly SessionActivityItem[]
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  // typert/protocol/src/types.ts:119-132;RemoteError 原文按 code 泛型映射
  // (RemoteErrorDetailsMap 是 declare-merge 生成物),本仓库消费面是 code/message。
  export interface RemoteError {
    readonly code: string
    readonly message: string
  }
  export type RemoteFailure = RemoteError
  export type RemoteResult<T> =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: RemoteFailure }
}

declare module '@deepseek-ai/dsh-host-directory-picker/types' {
  // host/directory-picker/src/types.ts:11-39
  export interface DirectoryEntry {
    name: string
    path: string
    hidden: boolean
  }
  export interface DirectoryListing {
    path: string
    home: string
    crumbs: DirectoryEntry[]
    entries: DirectoryEntry[]
    truncated: boolean
  }
}

declare module '@deepseek-ai/dsh-api-gateway/client' {
  // api/gateway/src/client/index.ts:103-125
  import type { DirectoryListing } from '@deepseek-ai/dsh-host-directory-picker/types'
  import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
  export interface RemoteHostFacts {
    readonly home: string | undefined
    readonly isLoopback: boolean
  }
  /** TypertClientRemote 是 declare-merge 生成物聚合(无静态全量形状);此处按
   * 目录选择器的消费面(pick/list/createDirectory)镜像,返回值形态为推断未验证。 */
  interface DirectoryPickerRemote {
    pick(): Promise<RemoteResult<string>>
    list(path: string | undefined, signal?: AbortSignal): Promise<RemoteResult<DirectoryListing>>
    createDirectory(path: string, name: string): Promise<RemoteResult<string>>
  }
  export interface ClientRemote {
    readonly directoryPicker: DirectoryPickerRemote
    readonly $host: RemoteHostFacts
  }
}

declare module '@deepseek-ai/dsh-api-remotes/client' {
  // 纯转出包(源:api/remotes 的 client 入口)
  export type { ClientRemote, RemoteHostFacts } from '@deepseek-ai/dsh-api-gateway/client'
  export type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
  export type { DirectoryEntry, DirectoryListing } from '@deepseek-ai/dsh-host-directory-picker/types'
}

declare module '@deepseek-ai/dsh-client-store' {
  // packages/client/store/src/contract.ts:4-13,20,40,47-49,56-60,70-84,93-103,113-136
  export interface ObservableSnapshot<T> {
    getSnapshot(): T
    subscribe(fn: () => void): () => void
  }
  export type SnapshotSelectorHook<T> = <S>(sel: (s: T) => S, eq?: (a: S, b: S) => boolean) => S
  export type ActionsDecl<T> = Record<string, (draft: T, ...params: any[]) => void>
  export type BakedActions<T, A extends ActionsDecl<T>> = {
    [K in keyof A]: A[K] extends (draft: T, ...params: infer P) => void ? (...params: P) => void : never
  }
  export interface StoreSpec<T, A extends ActionsDecl<T>> {
    init: () => T
    persist?: string
    actions: A
  }
  export interface StoreInstance<T, A extends ActionsDecl<T>> {
    readonly actions: BakedActions<T, A>
    getSnapshot(): T
    subscribe(fn: () => void): () => void
    clearPersisted(): void
  }
  export interface StoreHandle<T, A extends ActionsDecl<T>> {
    readonly spec: StoreSpec<T, A>
    create(scopeKey?: string): StoreInstance<T, A>
  }
  export type StoreFactory = () => StoreHandle<any, any>
  export type StoreDecl = StoreHandle<any, any> | StoreFactory
  export type HandleOf<H> = H extends () => infer R ? R : H
  export type PropsStore<H> = H extends StoreHandle<infer T, infer A>
    ? { useStore: SnapshotSelectorHook<T>; actions: BakedActions<T, A> }
    : object
  // packages/client/store/src/index.ts:27-38,103-104,177-199,217-218
  export interface SnapshotStore<T> extends ObservableSnapshot<T> {
    update(mutator: (draft: T) => void): void
    set(next: T): void
  }
  export function createSnapshotStore<T>(
    init: T, opts?: { flush?: 'raf' | 'sync'; persist?: { name: string } }): SnapshotStore<T>
  export interface EngineStoreInstance<T, A extends ActionsDecl<T>> extends StoreInstance<T, A> {
    readonly store: SnapshotStore<T>
  }
  export interface EngineStoreHandle<T, A extends ActionsDecl<T>> extends StoreHandle<T, A> {
    create(scopeKey?: string): EngineStoreInstance<T, A>
  }
  export function defineStore<T, A extends ActionsDecl<T>>(
    decl: StoreSpec<T, A> & { actions: A & ActionsDecl<T> }): EngineStoreHandle<T, A>
}

// ============ cordis(Context 核心面 + 服务成员) ============

declare module '@deepseek-ai/cordis' {
  // vendor/cordis/src/{context,fiber,service}.d.ts 的消费面
  import type { ContextMenuTargetMap, ContextMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
  import type { ILayout } from '@deepseek-ai/dsh-client-ui-layout/client'
  import type { SlotRegistry } from '@deepseek-ai/dsh-client-ui-slots'
  import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
  import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
  import type { ClientRemoteAccess } from '@deepseek-ai/dsh-api-remote-access/client'
  import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
  import type { Shortcuts } from '@deepseek-ai/dsh-client-shortcuts/client'

  export type Disposable<T = any> = () => T

  // packages/session/session-projection/src/index.ts 的消费面:宿主投影注册表。
  // 框架只在播种缓存与发布前后调用两个 schema 的 `parse`(源码 5 处调用点全是 parse),
  // 所以本插件的定义只实现 parse,不引入 zod。
  export interface SessionProjectionSchema<S> { parse(value: unknown): S }
  export interface SessionProjectionDefinition<S> {
    key: string
    stateSchema: SessionProjectionSchema<S>
    init(header: unknown, inheritedEventCount: number): S
    /** 每个已提交事件调用一次;未命中时必须返回同一引用(框架按 Object.is 抑制发布)。 */
    apply(state: S, event: { readonly type: string; readonly time: number; readonly data?: unknown }): S
    wire?: {
      viewSchema: SessionProjectionSchema<S>
      view(state: S): unknown
      summary?: boolean
    }
    stateVersion: number
  }
  export interface SessionProjectionHandle {
    dispose(): Promise<void>
  }

  /** 插件两半用到的 ctx 成员面;服务成员在宿主里由各服务包 declare-merge 注入,
   * 此处内联为必选成员(client apply 经 fiber inject 运行期必在)。 */
  export interface HostAssembleContext {
    agent?: {
      session?: { id?: unknown; header?: Record<string, unknown> | null } | null
      options?: { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | null
    } | null
    modelSelection?: { provider?: unknown; model?: unknown; reasoningEffort?: unknown } | null
  }
  export interface Context {
    root: this
    effect(execute: () => Disposable | Iterable<Disposable> | void, label?: string): Disposable
    /** cordis 反射面：插件对外提供只读服务（随插件 fiber 释放）。 */
    provide(name: string, value: unknown): void
    /** 等待可选服务出现再执行;出现后回调拿到的子 ctx 释放时同步清理。 */
    inject(names: readonly string[], callback: (scoped: this) => void): void
    /** 事件监听;Cordis 的 on 在宿主里是同步返回 disposer。 */
    on(name: string, listener: (...args: never[]) => unknown, options?: { prepend?: boolean; global?: boolean }): Disposable
    get(name: 'conversation'): import('@deepseek-ai/dsh-client-ui-conversation/client').ConversationService | undefined
    get(name: 'remoteAccess'): import('@deepseek-ai/dsh-api-remote-access/client').ClientRemoteAccess | undefined
    get(name: string, strict?: boolean): unknown
    slots: SlotRegistry
    locale: LocaleRuntime
    layout: ILayout
    workspaces: IWorkspaces
    remoteAccess: ClientRemoteAccess
    contextMenus: ContextMenus
    shortcuts: Shortcuts
    sessions: ISessions
    /** Host 半边的会话投影注册表(仅 `src/index.ts` 消费)。 */
    sessionProjections: {
      register<S>(definition: SessionProjectionDefinition<S>): Promise<SessionProjectionHandle>
    }
    /** Host 半边的系统提示装配面(运行时上下文/段注册)。 */
    systemPrompt: {
      context(entry: {
        name: string
        order: number
        text: string | ((context: HostAssembleContext) => string)
        interpolate?: boolean
        required?: boolean
      }): Disposable
      /** 上下文排序组名 → 数值顺序(宿主 `getContextOrder` 消费面)。 */
      getContextOrder?(name: string): number
    }
    /** Host 半边的沙箱策略面:按会话登记额外可写根(workspace-write 生效)。 */
    sandboxPolicy: {
      registerWritableRoot(session: unknown, directory: string): Disposable
    }
  }

  // vendor/cordis/src/service.d.ts:9-54 的消费面
  export declare abstract class Service<out T = never> {
    protected ctx: Context
    name: string
    constructor(ctx: Context, name: string)
  }
}

// ============ 服务包 ============

declare module '@deepseek-ai/dsh-client-ui-layout/client' {
  // packages/client/ui-layout/src/client/service.ts:16-54
  import type { Branded } from '@deepseek-ai/dsh-brand'
  import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
  export type MainPanelId = Branded<'MainPanelId'>
  export interface PanelInfo { readonly activePanelId: MainPanelId | null }
  export interface ILayout {
    readonly panelInfo: HostObservable<PanelInfo>
    selectPanel(panelId: MainPanelId | null): void
    beginNavigation(): AbortSignal
    toggleSidebar(): void
    openRightbar(track: boolean, fullscreen: boolean): void
    closeRightbar(): void
  }
}

declare module '@deepseek-ai/dsh-client-locale/client' {
  // packages/client/locale/src/client/index.ts:390-403,452-459
  // getSnapshot/subscribe:LocaleRuntime 同时是 ObservableSnapshot(context-menus 的 observe 数组里放 ctx.locale)
  export type LocaleDict = Record<string, string>
  export interface LocaleRuntime {
    register(ns: string, dicts: Record<string, LocaleDict>): () => void
    register(ns: string, locale: string, dict: LocaleDict): () => void
    bind(ns: string): (key: string, params?: Record<string, unknown>) => string
    getSnapshot(): unknown
    subscribe(fn: () => void): () => void
  }
}

declare module '@deepseek-ai/dsh-client-shortcuts/client' {
  // packages/client/shortcuts/src/client/{types,binding,configuration}.ts
  import type { Branded } from '@deepseek-ai/dsh-brand'
  import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
  export type ShortcutCommandId = Branded<'ShortcutCommandId'>
  export type ShortcutRegion = 'page' | 'editable' | 'terminal'
  export interface ShortcutContext {
    readonly source?: 'keyboard' | 'menu' | 'iframe' | 'webview'
    readonly region: ShortcutRegion
    readonly modal: string | null
    readonly target: Element | null
  }
  export type ShortcutResolution = { status: 'handled'; run(): void }
    | { status: 'blocked'; reason: string }
    | { status: 'pass' }
  export interface ShortcutCommand {
    readonly id: ShortcutCommandId
    readonly label: () => string
    readonly aliases: readonly string[]
    readonly defaults: Readonly<Partial<Record<ShortcutProfile, ShortcutBinding>>>
    readonly regions: readonly ShortcutRegion[]
    readonly modals: readonly string[]
    resolve(context: ShortcutContext): ShortcutResolution
  }
  export interface ShortcutCatalogEntry {
    readonly id: ShortcutCommandId
    readonly label: string
    readonly aliases: readonly string[]
    readonly keys: readonly string[]
    readonly aria: string | undefined
    readonly binding: NormalizedBinding | null
    readonly modified: boolean
    readonly conflicts: readonly ShortcutCommandId[]
    readonly issue: BindingIssue | null
  }
  export type ShortcutPlatform = 'macos' | 'windows' | 'linux'
  export type ShortcutRuntime = 'desktop' | 'web'
  export type ShortcutProfile = `${ShortcutRuntime}:${ShortcutPlatform}`
  export type ShortcutModifier = 'primary' | 'control' | 'alt' | 'shift' | 'meta'
  export interface ShortcutBinding {
    readonly code: string
    readonly secondCode?: string
    readonly modifiers: readonly ShortcutModifier[]
  }
  export interface NormalizedBinding {
    readonly code: string
    readonly secondCode?: string
    readonly modifiers: readonly ('control' | 'alt' | 'shift' | 'meta')[]
  }
  export type BindingIssue = 'reserved' | 'unsupported-browser' | 'modifier-required' | 'unsupported-key'
  export interface Shortcuts {
    readonly runtime: ShortcutRuntime
    readonly platform: ShortcutPlatform
    readonly catalog: ObservableSnapshot<readonly ShortcutCatalogEntry[]>
    register(command: ShortcutCommand): () => void
  }
}

declare module '@deepseek-ai/dsh-api-remote-access/client' {
  // packages/api/remote-access/src/client/{mount,when-allowed}.ts
  import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
  /** TypertRemoteMap 是 declare-merge 生成物;按消费面收窄为 string(宿主运行时校验)。 */
  export type RemoteEndpoint = string
  /** TypertResourceKind 同上生成物;插件只用 'session'。 */
  export type TypertResourceKind = string
  export type AccessEffect = (() => void) | Iterable<() => void>
  export interface ClientRemoteAccess {
    source(kind: TypertResourceKind, id: string, action: string): HostObservable<boolean>
    whenAccess(action: RemoteEndpoint, callback: () => AccessEffect): () => void
    whenResourceAccess(kind: TypertResourceKind, id: string, action: RemoteEndpoint, callback: () => AccessEffect): () => void
  }
}

declare module '@deepseek-ai/dsh-client-ui-context-menu/client' {
  // packages/client/ui-context-menu/src/client/types.ts:28-128
  import type { SessionId } from '@deepseek-ai/dsh-session/types'
  import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
  import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
  /** ui-dockkit 的 declare-merge 类型,按消费面占位。 */
  type PaneId = string
  type TabRecord = { readonly id: string }
  export interface ContextMenuTargetMap {
    session: { readonly sessionId: SessionId; readonly displayTitle: string }
    file: { readonly sessionId: SessionId; readonly path: string; readonly line?: number; readonly paneId?: PaneId }
    directory: { readonly sessionId: SessionId; readonly path: string }
    url: { readonly sessionId: SessionId; readonly url: string }
    image: {
      readonly sessionId?: SessionId
      readonly url: string
      readonly name?: string
      readonly mediaType?: string
      readonly path?: string
    }
    tab: { readonly sessionId: SessionId; readonly paneId: PaneId; readonly tab: TabRecord }
  }
  export type ContextMenuTarget = {
    [K in keyof ContextMenuTargetMap]: { readonly kind: K; readonly value: ContextMenuTargetMap[K] }
  }[keyof ContextMenuTargetMap]
  export interface MenuContribution<K extends keyof ContextMenuTargetMap> {
    readonly id: string
    readonly target: K
    readonly order: number
    observe?(target: ContextMenuTargetMap[K]): readonly ObservableSnapshot<unknown>[]
    resolve(target: ContextMenuTargetMap[K], signal: AbortSignal): readonly MenuAction[] | Promise<readonly MenuAction[]>
  }
  export interface MenuActionView {
    readonly id: string
    readonly label: string
    readonly commandId?: ShortcutCommandId
    readonly disabled?: boolean
    readonly icon?: ContextMenuIcon
    readonly danger?: boolean
    readonly separatorBefore?: boolean
    readonly afterContent?: boolean
    readonly children?: readonly MenuActionView[]
  }
  export interface MenuAction extends Omit<MenuActionView, 'children'> {
    readonly children?: readonly MenuAction[]
    readonly failureLabel?: string
    readonly run?: () => void | Promise<void>
  }
  export interface ContextMenuIcon { readonly key: string; readonly src?: string }
  export interface MenuPoint { readonly x: number; readonly y: number }
  export type ContextMenuTriggerProps = Pick<import('react').HTMLAttributes<HTMLElement>, 'onContextMenu' | 'onKeyDown' | 'tabIndex'>
  export interface ContextMenuBindings {
    /** `opener`：触发元素自己的实例 id；宿主把它发布成菜单打开态（0.3.0 起，旧版只有目标对象）。 */
    getTriggerProps: (
      target: ContextMenuTarget | (() => ContextMenuTarget) | undefined, handlers?: ContextMenuTriggerProps, opener?: string,
    ) => ContextMenuTriggerProps
  }
  export interface ContextMenuButtonProps {
    readonly target: ContextMenuTarget
    readonly label: string
    /** 控件几何由 ui-context-menu 自己定：`sm` 工具条紧凑件，`row` 列表行动作（24px 命中框 / 16px 布局足迹）。 */
    readonly size?: 'sm' | 'row'
    /** 旧宿主（0.2.2）按钮走 className 定样式；与 size/opener 双传，两版各取所需、没有该入参的版本解构时忽略。 */
    readonly className?: string
    /** 与 owner 的手势触发共用的实例 id，两者点亮同一个 opener；省略则用按钮自己的 id。 */
    readonly opener?: string | undefined
  }
  export interface ContextMenuButtonInjected {
    hooks: {
      opener: ObservableSnapshot<string | null>
      registeredKinds: ObservableSnapshot<readonly (keyof ContextMenuTargetMap)[]>
    }
    toggle: (button: string, target: ContextMenuTarget, point: MenuPoint) => void
  }
  export interface ContextMenus {
    readonly active: ObservableSnapshot<ContextMenuTarget | null>
    /** 打开当前弹出层的元素实例 id；无 opener 打开或关闭后为 null。 */
    readonly opener: ObservableSnapshot<string | null>
    readonly registeredKinds: ObservableSnapshot<readonly (keyof ContextMenuTargetMap)[]>
    register<K extends keyof ContextMenuTargetMap>(contribution: MenuContribution<K>): () => void
    /** open/resolve/close/notify 未消费,参数面占位。 */
    open(target: ContextMenuTarget, point: { x: number; y: number }, options?: { readonly opener: string }): void
    close(): void
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  // packages/api/session-controller/src/{sessions/service.ts, sessions/manager.ts, contract/sessions.ts, index.ts}
  import type { Context } from '@deepseek-ai/cordis'
  import type { Disposable } from '@deepseek-ai/cordis'
  import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
  import type { SessionId } from '@deepseek-ai/dsh-session/types'
  import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
  import type { ClientRemote } from '@deepseek-ai/dsh-api-gateway/client'
  import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
  import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
  /** SessionProjectionMap 是 declare-merge 生成物;按消费面占位(索引面 + fork 消费的 subagentCatalog)。 */
  interface SessionProjectionSummaryValues { [key: string]: unknown }
  interface SessionProjectionViewValues {
    [key: string]: unknown
    /** subagent 包贡献的投影键;形状按 tree.ts 的消费面(id + running 回退)。 */
    subagentCatalog?: readonly { readonly id: SessionId; readonly running?: boolean }[]
  }
  export interface SessionSummary {
    id: SessionId
    title?: string
    displayTitle: string
    cwd?: string
    parentId?: SessionId
    origin?: 'subagent' | 'side'
    formatStatus?: 'current' | 'migration-required'
    running: boolean
    readonly retainedBy: Readonly<Partial<Record<string, number>>>
    blank: boolean
    updatedAt: number
    projectionValues?: Readonly<Partial<SessionProjectionSummaryValues>>
  }
  export interface SessionListState {
    ids: SessionId[]
    byId: Record<SessionId, SessionSummary>
    phase: SessionListPhase
    projectionsBySession: Readonly<Record<SessionId, SessionProjectionSnapshot>>
  }
  export type SessionListPhase = 'pending' | 'ready'
  export interface SessionSearchResultItem { sessionId: SessionId; snippet: string }
  export type SessionSearchArchived = 'exclude' | 'include' | 'only'
  export interface SessionSearchStreamRequest {
    readonly query: string
    readonly archived?: SessionSearchArchived
    readonly expanded?: boolean
    readonly seen?: readonly SessionId[]
    readonly continuation?: boolean
  }
  export type SessionSearchFrame =
    | { readonly type: 'matches'; readonly items: readonly SessionSearchResultItem[] }
    | {
      readonly type: 'done'
      readonly hasMore: boolean
      readonly available: boolean
      readonly complete: boolean
    }
  export interface SessionProjectionSnapshot {
    readonly values: Readonly<Partial<SessionProjectionViewValues>>
    readonly state: 'idle' | 'loading' | 'ready' | 'migration-required' | 'error'
    readonly error: RemoteFailure | null
  }
  export declare class SessionCreateError extends Error {
    override readonly name = 'SessionCreateError'
    constructor(readonly rpcError: RemoteFailure, readonly requestedSessionId: SessionId | undefined)
  }
  export declare class SessionForkError extends Error {
    override readonly name = 'SessionForkError'
    constructor(readonly rpcError: RemoteFailure, readonly sourceSessionId: SessionId)
  }
  /** ISession(166 行)未消费其方法面,SessionFace 按占位空面镜像;消费时按 checkout 补。 */
  export interface SessionFace { }
  export interface SessionEventWindow {
    readonly entries: readonly unknown[]
    readonly hasMore: boolean
    readonly revision: number
  }
  export type SessionEventSource = ObservableSnapshot<SessionEventWindow>
  export type AgentContext = Omit<Context, 'remote'> & {
    readonly remote: ClientRemote
  }
  export interface SessionBinding {
    readonly sessionId: SessionId
    readonly session: SessionFace
    readonly eventSource: SessionEventSource
    readonly ctx: AgentContext
  }
  export type SessionTarget = SessionId | SubagentAddress
  export interface SessionReference extends Disposable {
    readonly sessionId: SessionId
    readonly binding: SessionBinding
    readonly ready: Promise<SessionBinding>
    release(): void
  }
  export interface SessionRetainOptions {
    readonly source: string
    readonly signal?: AbortSignal | undefined
  }
  export interface SessionRetainInfo {
    readonly referenceCount: number
    /** 键集是 declare-merge 的 SessionReferenceSourceMap(本仓库消费 mainView 等运行期键)。 */
    readonly retainedBy: Readonly<Partial<Record<string, number>>>
  }
  export interface ISessions {
    readonly list: ObservableSnapshot<SessionListState>
    retain(target: SessionTarget, options: SessionRetainOptions): SessionReference
    using<T>(target: SessionTarget, options: SessionRetainOptions, operation: (reference: SessionReference) => T | Promise<T>): Promise<T>
    retainInfo(id: SessionId): ObservableSnapshot<SessionRetainInfo>
    readonly searchResultLimit: number
    create(opts?: {
      workspaceId?: WorkspaceId
      cwd?: string
      sessionId?: SessionId
      agentPreset?: string
    }): Promise<SessionId>
    subagentAddress(id: SessionId): SubagentAddress | undefined
    refreshProjections(sessionId: SessionId): Promise<void>
    refresh(): Promise<void>
    searchStream(request: SessionSearchStreamRequest, signal: AbortSignal): AsyncIterable<SessionSearchFrame>
    fork(opts: {
      sessionId: SessionId
      atSeq?: number
      increaseTitle?: boolean
      onCreated?: (childId: SessionId) => void
      allowMigration?: boolean
    }): Promise<SessionId>
    scope(id: SessionId): AgentContext | undefined
    scopeOf(ctx: Context): SessionId | undefined
    sessionOf(ctx: Context): SessionFace | undefined
    binding(id: SessionId): SessionBinding | undefined
  }
}

declare module '@deepseek-ai/dsh-api-workspace-controller/client' {
  // packages/api/workspace-controller/src/client/{index,model,service}.ts
  import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
  import type { SessionId, WorkspaceId, SessionActivity } from '@deepseek-ai/dsh-workspace/types'
  import type { RemoteFailure } from '@deepseek-ai/dsh-typert-protocol'
  export type { WorkspaceId, SessionActivity } from '@deepseek-ai/dsh-workspace/types'
  export interface WorkspaceView {
    readonly workspaceId: WorkspaceId
    readonly path: string
    readonly title: string
    readonly sessionIds: readonly SessionId[]
    readonly createdAt: string
    readonly updatedAt: string
  }
  export interface WorkspaceSnapshot {
    readonly items: readonly WorkspaceView[]
    readonly archivedSessionIds: readonly SessionId[]
    readonly pinnedSessionIds: readonly SessionId[]
    readonly state: 'idle' | 'loading' | 'error'
    readonly phase: WorkspaceListPhase
    readonly error: RemoteFailure | null
  }
  export type WorkspaceListPhase = 'pending' | 'ready'
  export interface WorkspaceSource {
    getSnapshot(): WorkspaceSnapshot
    subscribe(listener: () => void): () => void
  }
  export interface IWorkspaces {
    readonly list: WorkspaceSource
    create(input: { path: string; acceptInstallationDirectory?: boolean }): Promise<WorkspaceView>
    initializeDefault(signal?: AbortSignal): Promise<WorkspaceView | undefined>
    rename(workspaceId: WorkspaceId, title: string): Promise<WorkspaceView>
    delete(workspaceId: WorkspaceId): Promise<void>
    insertBefore(workspaceId: WorkspaceId, beforeWorkspaceId?: WorkspaceId): Promise<void>
    archiveSession(sessionId: SessionId, options?: { readonly stopActivity?: boolean }): Promise<void>
    unarchiveSession(sessionId: SessionId): Promise<void>
    pinSession(sessionId: SessionId): Promise<void>
    unpinSession(sessionId: SessionId): Promise<void>
    insertSessionBefore(workspaceId: WorkspaceId, sessionId: SessionId, beforeSessionId?: SessionId): Promise<WorkspaceView>
  }
}

declare module '@deepseek-ai/dsh-client-ui-session/client' {
  // packages/client/ui-session/src/client/index.ts:41-72
  import type { SessionId } from '@deepseek-ai/dsh-session/types'
  export interface SessionPendingInteractionBase {
    readonly key: string
    readonly kind: string
    readonly sessionId: SessionId
  }
  /** declare-merged map;空表(本仓库)时 SessionPendingInteraction 解析为 Base。 */
  export interface SessionPendingInteractionMap {}
  export type SessionPendingInteraction =
    [keyof SessionPendingInteractionMap] extends [never]
      ? SessionPendingInteractionBase
      : SessionPendingInteractionMap[keyof SessionPendingInteractionMap]
  export interface SessionStatus {
    readonly running: boolean | undefined
    readonly pendingInteraction: SessionPendingInteraction | undefined
    readonly completionUnread: boolean
  }
  export type SessionStatusSnapshot = ReadonlyMap<SessionId, SessionStatus>
}

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  // packages/client/ui-conversation/src/client/contract/input.ts:236-250
  export interface DraftInitializationOptions {
    readonly prompt?: string
    readonly clearPreviousDraft?: boolean
    readonly whenDraftExists?: 'replace' | 'append' | 'keep'
  }
  export type DraftInitializationResult = 'applied' | 'preserved' | 'blocked'
  /** conversation 服务的消费面（会话初稿初始化）。 */
  interface ConversationDraftInput {
    requestDraftInitialization(
      binding: import('@deepseek-ai/dsh-api-session-controller/client').SessionBinding,
      options: DraftInitializationOptions,
    ): DraftInitializationResult
  }
  export interface ConversationService { input: ConversationDraftInput }
}

declare module '@deepseek-ai/dsh-subagent/client' {
  // packages/subagent/subagent/src/control-types.ts:62-71(经 client.ts 转出)
  import type { SessionId } from '@deepseek-ai/dsh-session/types'
  export type SubagentAddress =
    & {
      readonly parentSessionId: SessionId
      readonly childSessionId: SessionId
    }
    & (
      | { readonly mode: 'one-shot' }
      | { readonly mode: 'continuable' }
      | { readonly mode: 'unknown' }
    )
}

// ============ ui-slots(槽位系统类型面) ============

declare module '@deepseek-ai/dsh-client-ui-slots' {
  // packages/client/ui-slots/src/{index,renderer,store}.ts(消费面 + 其闭包)
  import type { ReactNode, RefCallback, RefObject } from 'react'
  import type {
    HandleOf, ObservableSnapshot, PropsStore, SnapshotSelectorHook, StoreDecl,
  } from '@deepseek-ai/dsh-client-store'
  export type { PropsStore, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store'
  import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
  import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session/client'
  import type { SessionId } from '@deepseek-ai/dsh-session/types'
  import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
  import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
  import type { RemoteEndpoint } from '@deepseek-ai/dsh-api-remote-access/client'
  import type { PanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
  import type {
    ContextMenuBindings, ContextMenuButtonInjected, ContextMenuButtonProps, ContextMenuTarget,
  } from '@deepseek-ai/dsh-client-ui-context-menu/client'

  export interface SlotMap {
    /** 宿主声明键的预置(fork 的 contract/slots.ts 消费它们;声明来源注释)。 */
    'shell.overlay': { kind: 'list'; scope: 'root' }
    /** ui-sidebar/src/client/contract/slots.ts:58(SidebarSection* 三件)。 */
    'sidebar.workspaces': {
      kind: 'single'
      scope: 'root'
      owner: { wide: boolean; expandSidebar: () => void }
      inject: { hooks: { sectionScroller: (standard: unknown, hookContext: unknown) => () => { readonly bindScrollerRef: RefCallback<HTMLElement> } } }
    }
    /** ui-conversation/src/client/contract/slots.ts:292(EmptyWorkspaceOwnerProps)。 */
    'conversation.hero.workspace': {
      kind: 'single'
      scope: 'root'
      owner: {
        open: boolean
        anchorRef?: RefObject<HTMLElement> | undefined
        selectedId?: WorkspaceId | undefined
        onPick: (workspaceId: WorkspaceId) => void
        onClose: () => void
      }
    }
    /** ui-context-menu/src/client/index.ts:42(SessionMenu 消费 keyed 席位)。 */
    'contextMenu.content': { kind: 'keyed'; scope: 'root'; owner: { target: ContextMenuTarget; dismiss: () => void } }
  }
  export interface SlotFactoryMap {
    /** ui-context-menu/src/client/index.ts:36(省略号按钮 factory)。 */
    'contextMenu.button': { scope: 'root'; props: ContextMenuButtonProps; inject: ContextMenuButtonInjected }
  }
  export interface LocaleNamespaceMap {
    /** 宿主里是 ui-workspace locale 字典的键集(keyof typeof zh);按消费面宽松化(string)。 */
    'workspace': string
  }
  export interface SlotScopeTargetMap {}
  export type Translate<K extends string = string> = (key: K, params?: Record<string, unknown>) => string
  export type CommonKeyOf = LocaleNamespaceMap extends { common: infer C } ? C & string : never
  export type LocaleKeysOf<N extends keyof LocaleNamespaceMap & string> =
    (LocaleNamespaceMap[N] & string) | CommonKeyOf
  export type TranslateNS<N extends keyof LocaleNamespaceMap & string> = Translate<LocaleKeysOf<N>>
  export type LocaleDictOf<N extends keyof LocaleNamespaceMap & string> =
    Record<LocaleNamespaceMap[N] & string, string>
  export type PropsLocale<N> = N extends keyof LocaleNamespaceMap & string
    ? { t: TranslateNS<N> }
    : object
  export type SlotKind = 'single' | 'list' | 'keyed' | 'chain' | 'hoc'
  export type SlotScope = 'root' | 'session-maybe' | 'session'
  export interface SlotEntryDef {
    kind: SlotKind
    scope: SlotScope
    inline?: true
    owner?: object
    keyProps?: Record<string, object>
    hookContext?: unknown
    inject?: object
  }
  export type SlotSpec<E extends SlotEntryDef> = {
    kind: E['kind']
    scope: E['scope']
    inline?: true
  } & ('inject' extends keyof E
    ? E extends { inject: infer Injected extends object }
      ? { inject: Injected }
      : { inject?: object }
    : { inject?: never })
  export type ChildrenDecl = { [P in keyof SlotMap & string]?: SlotSpec<SlotMap[P]> }
  export type OwnerOf<K extends keyof SlotMap & string> =
    SlotMap[K] extends { owner: infer O extends object } ? O : object
  export type EntryKeyOf<K extends keyof SlotMap & string> =
    SlotMap[K] extends { kind: 'keyed'; keyProps: infer P extends object }
      ? keyof P & string
      : string
  export type KeyPropsOf<K extends keyof SlotMap & string, EntryKey extends EntryKeyOf<K>> =
    SlotMap[K] extends { kind: 'keyed'; keyProps: infer P extends object }
      ? EntryKey extends keyof P
        ? P[EntryKey] extends object ? P[EntryKey] : never
        : never
      : object
  export type HookContextOf<K extends keyof SlotMap & string> =
    SlotMap[K] extends { hookContext: infer Context } ? Context : never
  export type SlotInjectOf<K extends keyof SlotMap & string> =
    SlotMap[K] extends { inject: infer Injected extends object } ? Injected : object
  export type ScopeOf<K extends keyof SlotMap & string> = SlotMap[K]['scope']
  export interface SessionStandardProps { sessionId: SessionId }
  export interface SessionMaybeStandardProps { sessionId?: SessionId | undefined }
  /** 标准 kit:宿主由各服务包 declare-merge 注入(ui-session / ui-layout / ui-workspace 等),
   * 此处按 fork 的消费面预置;useSessionRetainInfo 未消费不写。 */
  export interface GlobalStandardProps {
    /** Session list and current selection.(ui-session) */
    useSessions: SnapshotSelectorHook<SessionListState>
    useSessionStatus: SnapshotSelectorHook<SessionStatusSnapshot>
    /** Whether the current Peer may call `action` on one Session resource.(ui-session) */
    useSessionAccess: (sessionId: SessionId, action: RemoteEndpoint) => boolean
    /** Subscribe to the selected main panel independently of parent renders.(ui-layout) */
    usePanelInfo: SnapshotSelectorHook<PanelInfo>
    /** Selector hook over the pure Workspace Controller snapshot.(ui-workspace) */
    useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>
    /** Whether the current Peer may call `action` on one Workspace resource.(ui-workspace) */
    useWorkspaceAccess: (workspaceId: WorkspaceId, action: RemoteEndpoint) => boolean
    /** merge 来源未在 checkout 定位;形状按消费点(Rows.tsx 的 useRemoteAccess('session/create'))。 */
    useRemoteAccess: (action: RemoteEndpoint) => boolean
    /** Menu bindings for explicit objects, available in every Slot scope.(ui-context-menu) */
    useContextMenu: () => ContextMenuBindings
  }
  export type SessionIdOf = SessionStandardProps extends { sessionId: infer S } ? S : string
  export type ScopeStandardProps<S extends SlotScope> =
    (S extends 'session' ? SessionStandardProps
      : S extends 'session-maybe' ? SessionMaybeStandardProps
        : object) & GlobalStandardProps
  export interface RenderOpts<EntryKey extends string = string> {
    entryKey?: EntryKey
    only?: string
    fallback?: ReactNode
    hookContext?: unknown
  }
  export interface ChainRenderOpts {
    fallback?: ReactNode
    fallbackOnly?: boolean
    overlay?: boolean
  }
  export interface HocRenderOpts { children?: ReactNode }
  export type ChainSelect<O extends object, M> = (owner: O) => M | null
  export type ChainKeysOf<S extends keyof SlotMap & string> =
    S extends unknown ? (SlotMap[S]['kind'] extends 'chain' ? S : never) : never
  export type HocKeysOf<S extends keyof SlotMap & string> =
    S extends unknown ? (SlotMap[S]['kind'] extends 'hoc' ? S : never) : never
  type ContextualKeysOf<S extends keyof SlotMap & string> =
    S extends unknown ? (SlotMap[S] extends { hookContext: unknown } ? S : never) : never
  type OrdinaryKeysOf<S extends keyof SlotMap & string> = Exclude<S, ContextualKeysOf<S> | HocKeysOf<S>>
  type RenderSlotFn<S extends keyof SlotMap & string> =
    ([HocKeysOf<S>] extends [never] ? object : {
      <K extends HocKeysOf<S>>(key: K, owner: OwnerOf<K>, opts?: HocRenderOpts): ReactNode
    }) &
    ([Exclude<ContextualKeysOf<S>, HocKeysOf<S>>] extends [never] ? object : {
      <
        K extends Exclude<ContextualKeysOf<S>, HocKeysOf<S>>,
        EntryKey extends EntryKeyOf<K> = EntryKeyOf<K>,
      >(
        key: K,
        owner: OwnerOf<K> & KeyPropsOf<K, NoInfer<EntryKey>>,
        opts: RenderOpts<EntryKey> & { hookContext: HookContextOf<K> },
      ): ReactNode
    }) &
    ([OrdinaryKeysOf<S>] extends [never] ? object : {
      <
        K extends OrdinaryKeysOf<S>,
        EntryKey extends EntryKeyOf<K> = EntryKeyOf<K>,
      >(
        key: K,
        owner: OwnerOf<K> & KeyPropsOf<K, NoInfer<EntryKey>>,
        opts?: Omit<RenderOpts<EntryKey>, 'hookContext'>,
      ): ReactNode
    })
  export type MatchedShare<E extends SlotEntryDef, M> =
    E['kind'] extends 'chain' ? { matched: M } : object
  export type HocShare<E extends SlotEntryDef> =
    E['kind'] extends 'hoc' ? { children: ReactNode } : object
  export interface SessionAreaProps {
    readonly session?: SlotScopeTargetMap[keyof SlotScopeTargetMap & 'session'] | undefined
    empty?: (() => ReactNode) | undefined
    children: ReactNode
  }
  export type SessionProviderComponent = (props: SessionAreaProps) => ReactNode
  export type PropsRenderSlots<S extends keyof SlotMap & string> = {
    renderSlot: RenderSlotFn<Exclude<S, ChainKeysOf<S>>>
    readonly __renders?: ((key: S) => void) | undefined
  } & ([ChainKeysOf<S>] extends [never] ? object : {
    renderSlotChain: <K extends ChainKeysOf<S>>(key: K, owner: OwnerOf<K>, opts?: ChainRenderOpts) => ReactNode
  }) & ([Extract<ScopeOf<S>, 'session' | 'session-maybe'>] extends [never]
    ? object
    : { SessionProvider: SessionProviderComponent })
  export type SlotComponent<P> = (props: P) => ReactNode
  export type PropsRuntime<
    K extends keyof SlotMap & string,
    EntryKey extends EntryKeyOf<K> = EntryKeyOf<K>,
  > =
    OwnerOf<K> &
    KeyPropsOf<K, EntryKey> &
    SlotInjectFace<SlotInjectOf<K>> &
    ScopeStandardProps<ScopeOf<K>>
  type FactoryDefOf<F extends keyof SlotFactoryMap & string> = SlotFactoryMap[F] & SlotFactoryDef
  type FactoryInputPropsOf<F extends keyof SlotFactoryMap & string> =
    SlotFactoryMap[F] extends { props: infer P extends object } ? P : object
  type FactoryChildrenOf<F extends keyof SlotFactoryMap & string> =
    SlotFactoryMap[F] extends { children: infer D extends Record<string, unknown> } ? D : Record<never, never>
  type FactoryStoreOf<F extends keyof SlotFactoryMap & string> =
    SlotFactoryMap[F] extends { store: infer H extends StoreDecl } ? HandleOf<H> : undefined
  type FactoryInjectOf<F extends keyof SlotFactoryMap & string> =
    SlotFactoryMap[F] extends { inject: infer I extends object } ? I : object
  type FactoryLocaleOf<F extends keyof SlotFactoryMap & string> =
    SlotFactoryMap[F] extends { locale: infer N extends keyof LocaleNamespaceMap & string } ? N : undefined
  type FactoryLocalSlotsOf<F extends keyof SlotFactoryMap & string> =
    SlotFactoryMap[F] extends { slots: infer S extends Record<string, FactoryLocalSlotDef> }
      ? S
      : Record<never, never>
  type FactoryLocalNameOf<F extends keyof SlotFactoryMap & string> = keyof FactoryLocalSlotsOf<F> & string
  type FactoryLocalDefOf<
    F extends keyof SlotFactoryMap & string,
    N extends FactoryLocalNameOf<F>,
  > = FactoryLocalSlotsOf<F>[N] & FactoryLocalSlotDef
  type FactoryLocalInputPropsOf<
    F extends keyof SlotFactoryMap & string,
    N extends FactoryLocalNameOf<F>,
  > = FactoryLocalDefOf<F, N> extends { props: infer P extends object } ? P : object
  type FactoryRenderPropsOf<F extends keyof SlotFactoryMap & string> =
    [keyof FactoryChildrenOf<F> & keyof SlotMap & string] extends [never]
      ? object
      : PropsRenderSlots<keyof FactoryChildrenOf<F> & keyof SlotMap & string>
  export type FactoryRegistrationPropsOf<F extends keyof SlotFactoryMap & string> =
    FactoryRenderPropsOf<F>
    & PropsStore<FactoryStoreOf<F>>
    & InjectFace<FactoryInjectOf<F>>
    & PropsLocale<FactoryLocaleOf<F>>
    & PropsRenderFactories
  export type FactoryComponentPropsOf<F extends keyof SlotFactoryMap & string> =
    FactoryInputPropsOf<F>
    & FactoryRegistrationPropsOf<F>
    & ScopeStandardProps<FactoryDefOf<F>['scope']>
    & { useFactorySlot: UseFactorySlot<F> }
  export type FactoryLocalComponentPropsOf<
    F extends keyof SlotFactoryMap & string,
    N extends FactoryLocalNameOf<F>,
  > = FactoryLocalInputPropsOf<F, N>
    & FactoryRegistrationPropsOf<F>
    & ScopeStandardProps<FactoryLocalDefOf<F, N>['scope']>
  export type FactoryLocalComponent<
    F extends keyof SlotFactoryMap & string,
    N extends FactoryLocalNameOf<F>,
  > = SlotComponent<FactoryLocalComponentPropsOf<F, N>>
  export type UseFactorySlot<F extends keyof SlotFactoryMap & string> =
    <N extends FactoryLocalNameOf<F>>(
      name: N,
      fallback: FactoryLocalComponent<F, N>,
    ) => SlotComponent<FactoryLocalInputPropsOf<F, N>>
  export interface SlotFactoryDef {
    scope: SlotScope
    props?: object
    children?: ChildrenDecl
    store?: StoreDecl
    inject?: object
    locale?: keyof LocaleNamespaceMap & string
    slots?: Record<string, FactoryLocalSlotDef>
  }
  export interface FactoryLocalSlotDef { scope: SlotScope; props?: object }
  export type RenderFactorySlot = <F extends keyof SlotFactoryMap & string>(
    name: F,
    props: FactoryInputPropsOf<F>,
    options?: {
      slots?: Partial<{ [N in FactoryLocalNameOf<F>]: FactoryLocalComponent<F, N> }>
      fallback?: ReactNode
    },
  ) => ReactNode
  export interface PropsRenderFactories { renderFactorySlot: RenderFactorySlot }
  export type HooksSources = Record<string, HostObservable<unknown>>
  export type KeyedHooksSources = Record<string, KeyedStandardSource>
  export type StandardPropsOf<K extends keyof SlotMap & string> =
    (ScopeOf<K> extends 'session' ? SessionStandardProps
      : ScopeOf<K> extends 'session-maybe' ? SessionMaybeStandardProps
        : object) &
    GlobalStandardProps
  export type SlotHookFactory<
    K extends keyof SlotMap & string,
    Hook extends (...args: never[]) => unknown,
  > = (
    standard: StandardPropsOf<K>,
    hookContext: HookContextOf<K>,
  ) => Hook
  export type SlotInjectFace<I extends object> =
    I extends { hooks: infer HS extends object } ? Omit<I, 'hooks'> & PropsSlotHooks<HS> : I
  export type PropsSlotHooks<HS extends object> = {
    [N in keyof HS & string as `use${Capitalize<N>}`]:
    BoundHookOf<HS[N]>
  }
  type BoundHookOf<Definition> =
    Definition extends HostObservable<infer Snapshot>
      ? SnapshotSelectorHook<Snapshot>
      : Definition extends (...args: never[]) => infer Hook
        ? Hook extends (...args: never[]) => unknown ? Hook : never
        : never
  export type PropsHooks<HS extends HooksSources> = {
    [N in keyof HS & string as `use${Capitalize<N>}`]:
    SnapshotSelectorHook<HS[N] extends HostObservable<infer T> ? T : never>
  }
  export type InjectFace<I extends object> =
    I extends { hooks: infer HS extends HooksSources }
      ? I extends { keyedHooks: infer KS extends KeyedHooksSources }
        ? Omit<I, 'hooks' | 'keyedHooks'> & PropsHooks<HS> & PropsKeyedHooks<KS>
        : Omit<I, 'hooks'> & PropsHooks<HS>
      : I extends { keyedHooks: infer KS extends KeyedHooksSources }
        ? Omit<I, 'keyedHooks'> & PropsKeyedHooks<KS>
        : I
  export type PropsKeyedHooks<HS extends KeyedHooksSources> = {
    [N in keyof HS & string as `use${Capitalize<N>}`]: KeyedSnapshotSelectorHook<
      HS[N] extends (key: string) => HostObservable<infer T> | undefined ? T : never
    >
  }
  export type KeyedSnapshotSelectorHook<Snapshot> = {
    (key: string): Snapshot | undefined
    <Selected>(
      key: string,
      selector: (value: Snapshot | undefined) => Selected,
      equal?: (left: Selected, right: Selected) => boolean,
    ): Selected
  }
  export type StoredEntry = {
    component: unknown
    options: { key?: string; id?: string; order?: number; label?: SlotLabel; priority?: number }
    select?: ((owner: never) => unknown) | undefined
    inject?: ((...args: never[]) => Record<string, unknown>) | undefined
    children?: Readonly<Record<string, SlotSpec<SlotEntryDef>>> | undefined
    store?: StoreDecl | undefined
    locale?: string | undefined
    registrant?: string | undefined
  }
  export type SlotLabel = string | (() => string)
  // renderer.ts:35,69
  export type HostObservable<T> = ObservableSnapshot<T>
  export type KeyedStandardSource = (key: string, member?: string) => HostObservable<unknown> | undefined

  /** 槽位注册表(ctx.slots):按本仓库的调用面收敛(register 双重载的完整形状
   * 见 checkout ui-slots index.ts:1195-1239;renderSlot/onEntryError 等未消费)。 */
  export interface SlotRegistry {
    register(options: {
      name: string
      key?: string
      id?: string
      order?: number
      label?: SlotLabel
      priority?: number
      locale?: string
      store?: StoreDecl
      select?: (owner: never) => unknown
      inject?: (...args: never[]) => unknown
      children?: Record<string, unknown>
    }, component: unknown): () => void
    registerFactory(options: { name: string; scope?: SlotScope }, component: unknown): () => void
    inject(key: string, callback: () => (() => void) | Iterable<() => void>): () => void
    entries(key: string): readonly StoredEntry[]
    entriesOfSlot(key: string): readonly StoredEntry[]
    subscribe(key: string, fn: () => void): () => void
  }
}

// ============ ui-primitives(组件面) ============

declare module '@deepseek-ai/dsh-client-ui-primitives' {
  // packages/client/ui-primitives/src/*(被导入成员的 props 面)
  import type {
    ButtonHTMLAttributes, ComponentPropsWithoutRef, ComponentType, FocusEventHandler, ForwardRefExoticComponent,
    InputHTMLAttributes, KeyboardEventHandler, MouseEventHandler, PointerEventHandler, ReactElement,
    ReactNode, Ref, RefAttributes, RefObject,
  } from 'react'

  export type ButtonVariant = 'primary' | 'ghost' | 'outline' | 'toolbar'
  export const Button: ForwardRefExoticComponent<{
    variant?: ButtonVariant
    size?: 'md' | 'sm'
    icon?: ReactNode
    className?: string | undefined
    children?: ReactNode
  } & ButtonHTMLAttributes<HTMLButtonElement> & RefAttributes<HTMLButtonElement>>

  // packages/client/ui-primitives/src/Input.tsx:单行文本输入原子(className 落在包裹层上)。
  export const Input: ForwardRefExoticComponent<{
    icon?: ReactNode
    className?: string | undefined
  } & InputHTMLAttributes<HTMLInputElement> & RefAttributes<HTMLInputElement>>

  export declare function Modal(props: {
    open: boolean; onClose: () => void; title: string
    tone?: 'warning'; description?: string
    children?: ReactNode; footer?: ReactNode
    className?: string; contentClassName?: string; shortcutModal?: string
    onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>
    backdropBlur?: boolean
  } & ({ headless: true; closeLabel?: never } | { headless?: false; closeLabel: string })): any

  export declare function Toast({ text, icon, tone, anchor, holdMs, actions, onDone }: {
    text: string
    icon?: ReactNode
    tone?: 'success'
    anchor?: HTMLElement | null
    holdMs?: number
    actions?: readonly { label: string; prefix?: string; onClick: () => void }[]
    onDone: () => void
  }): any

  export type TooltipSide = 'right' | 'left' | 'bottom' | 'top'
  export declare function Tooltip(props: {
    label: string | (() => string)
    shortcutKeys?: readonly string[] | undefined
    side?: TooltipSide
    align?: 'center' | 'end'
    delayMs?: number
    focusDelayMs?: number
    gap?: number
    disabled?: boolean
    portal?: boolean
    maxWidth?: number
    openOnClick?: boolean
    onlyWhenClipped?: boolean
    children: ReactElement<{
      'aria-describedby'?: string | undefined
      ref?: Ref<HTMLElement> | undefined
      onPointerEnter?: PointerEventHandler | undefined
      onPointerLeave?: PointerEventHandler | undefined
      onPointerDown?: PointerEventHandler | undefined
      onClick?: MouseEventHandler | undefined
      onFocus?: FocusEventHandler | undefined
      onBlur?: FocusEventHandler | undefined
    }>
  }): ReactElement

  export interface MenuItem {
    id: string
    label: ReactNode
    disabled?: boolean
    shortcut?: { keys: readonly string[]; aria?: string | undefined }
    icon?: ReactNode
    danger?: boolean
    submenu?: readonly MenuEntry[]
  }
  export interface MenuSeparator { type: 'separator'; id: string }
  export interface MenuLabel { type: 'label'; id: string; text: string }
  export type MenuEntry = MenuItem | MenuSeparator | MenuLabel
  export declare function Menu(props: {
    open: boolean
    contextual?: boolean
    isExternalTrigger?: (node: Node) => boolean
    returnFocus?: (() => HTMLElement | null) | undefined
    exiting?: 'dismiss' | 'replace' | undefined
    autoFocus?: boolean
    anchor: ReactNode
    items?: readonly MenuEntry[]
    submenuBackLabel?: string | undefined
    children?: ReactNode
    footer?: readonly MenuEntry[]
    selectedId?: string | undefined
    selectedIds?: readonly string[] | undefined
    onSelect?: (id: string) => void
    onClose: () => void
    align?: 'start' | 'end'
    side?: 'bottom' | 'top' | 'right'
    portal?: boolean
    closeOnPointerLeave?: boolean
    dense?: boolean
    compact?: boolean
    maxVisibleRows?: number | undefined
    selection?: 'check' | 'fill'
    anchorRef?: RefObject<HTMLElement | null> | undefined
    anchorPoint?: { readonly x: number; readonly y: number } | undefined
    minWidthFromAnchor?: boolean
    className?: string | undefined
    listClassName?: string | undefined
  }): ReactElement
  // packages/client/ui-primitives/src/MenuSurface.tsx:12-37 —— 菜单材质卡片(半透明底 +
  // 模糊 + macOS backing)。宿主 Menu 用它当卡壳,本插件的「带筛选的下拉」在自己的 portal
  // 里用它当卡片,材质与宿主菜单同源。
  export interface MenuSurfaceProps extends ComponentPropsWithoutRef<'div'> {
    compact?: boolean
    phase?: 'enter' | 'dismiss' | 'replace' | undefined
  }
  export const MenuSurface: ForwardRefExoticComponent<MenuSurfaceProps & RefAttributes<HTMLDivElement>>

  // packages/client/ui-primitives/src/useDismissOnOutsidePointer.ts:17-31
  export declare function useDismissOnOutsidePointer(
    root: RefObject<HTMLElement | null>,
    open: boolean,
    setOpen: (open: boolean) => void,
    portal?: RefObject<HTMLElement | null>,
  ): void

  /** 组件式菜单行：与数据行同一套 markup/样式，参与菜单的键盘巡回。 */
  export interface MenuItemButtonProps {
    children: ReactNode
    shortcut?: MenuItem['shortcut']
    icon?: ReactNode
    current?: boolean
    disabled?: boolean
    disabledReason?: string | undefined
    danger?: boolean
    separatorBefore?: boolean
    onSelect: () => void
  }
  export declare function MenuItemButton(props: MenuItemButtonProps): ReactElement

  export type StateDotState = 'done' | 'warning' | 'ongoing' | 'error' | 'idle'
  export declare function StateDot(props: {
    state: StateDotState
    size?: number | undefined
    className?: string | undefined
    appearance?: 'dot' | 'step'
  }): ReactElement

  export declare function HoverCard(props: {
    anchor: ReactNode
    inline?: boolean
    fitContent?: boolean
    content: ReactNode
    openDelayMs?: number
    disabled?: boolean
    grouped?: boolean
    variant?: 'compact' | 'preview'
    widthAnchorRef?: RefObject<HTMLElement | null>
  } & (
    | { copyText?: string | undefined; copyLabel: string; copiedLabel: string }
    | { copyText?: undefined; copyLabel?: string; copiedLabel?: string }
  )): ReactElement

  export declare function HoverCardGroup(props: {
    children: ReactNode
    className?: string | undefined
    as?: 'div' | 'span'
  }): ReactElement

  export interface AnimatedRowsProps {
    children: ReactNode
    className: string
    role?: string
    label?: string
    rowKeys: readonly string[]
    ready: boolean
    resetKey: string
  }
  export const AnimatedRows: ComponentType<AnimatedRowsProps>

  export type RelativeTimeUnit = 'now' | 'minutes' | 'hours' | 'days' | 'months' | 'years'
  export interface RelativeTime { unit: RelativeTimeUnit; n: number }
  export declare function relativeTime(at: number, now: number): RelativeTime

  export declare function useRowDragPreview(className: string, inheritedProperties?: readonly `--${string}`[]): {
    start: (event: import('react').DragEvent<HTMLElement>, row?: HTMLElement) => void
    clear: () => boolean
  }

  export interface IconProps {
    size?: number | undefined
    className?: string | undefined
  }
  type Icon = ComponentType<IconProps>
  export const IconArchiveCheckOutlineRegular: Icon
  export const IconArchiveOffOutlineRegular: Icon
  export const IconArchiveOutlineRegular: Icon
  export const IconCheckOutlineRegular: Icon
  export const IconChevronsUpDownOutlineRegular: Icon
  export const IconClockOutlineRegular: Icon
  export const IconCloseFillRegular: Icon
  export const IconEditOutlineRegular: Icon
  export const IconEyeOffOutlineRegular: Icon
  export const IconFlatListOutlineRegular: Icon
  export const IconFolderCloseRegular: Icon
  export const IconFolderOpenRegular: Icon
  export const IconNewChatOutlineRegular: Icon
  export const IconPinFillRegular: Icon
  export const IconPinOutlineRegular: Icon
  export const IconPlusOutlineRegular: Icon
  export const IconProjectAddOutlineRegular: Icon
  export const IconQueueOutlineRegular: Icon
  export const IconSearchOutlineRegular: Icon
  export const IconSettingsOutlineRegular: Icon
  export const IconSlidersTwoOutlineRegular: Icon
  export const IconTriangleRightFillRegular: Icon
  export const IconUnarchiveOutlineRegular: Icon
  export const IconWarningOutlineRegular: Icon
  export const IconWorkspaceTreeOutlineRegular: Icon
}

// ============ 空导入模块(import type {},仅为触发 declare-merge) ============

declare module '@deepseek-ai/dsh-agent-preset-registry/types' {}
declare module '@deepseek-ai/dsh-agent/types' {}
declare module '@deepseek-ai/dsh-jobs/view' {}
declare module '@deepseek-ai/dsh-schedule/client' {}
declare module '@deepseek-ai/dsh-client-ui-sidebar/client' {}
