/**
 * 工作组配置的 Host 运行时：把配置解析成「本会话该用哪份」、把配置里的目录
 * 注册成会话级可写根，并在配置变化或工作目录变化后刷新两者。
 *
 * **目录集合对称**：绑定时只要求工作组的目录集合包含会话所属工作区（`profiles.ts`
 * 的 `profileContainsDirectory`），所以会话的工作区可以是默认主目录，也可以是任意附加
 * 目录。可写根因此登记「除会话当前工作目录之外的每一条目录」，不再只登记 extras
 * ——否则命中的是附加目录时，默认主目录既不是工作目录、也没登记，`workspace-write`
 * 会拒绝写它。提示文本同理，按实际工作目录渲染（见 `prompt.ts`）。
 *
 * 可写根走 `sandboxPolicy.registerWritableRoot(session, dir)`：它按会话登记、
 * 运行时有效（会话恢复/分叉后必须重登记），所以刷新入口统一在本模块，注册
 * 结果按会话缓存，配置没变、工作目录没变时不重复登记、也不撤销后重登记。
 *
 * 会话归属只走显式绑定，新建、继承与面板改绑都走同一写入口。从工作组新建会话时，
 * 客户端在会话成为主视图**之前**就补上绑定（`beforeOpen`）——`sessions.create` 会复用
 * 已有的空白会话，这条路径不产生 `agent/created`，因此绑定不能依赖创建事件。
 * @module host/runtime
 */
import type { Context } from '@deepseek-ai/cordis'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  bindSession, insideDirectory, normalizeProfileInput, newProfileId, profileContainsDirectory,
  profileDirectories, profileDirectoryOf, removeProfile, resolveProfile, upsertProfile, type WorkspaceProfile,
  type WorkspaceProfileState, type WorkspaceWorktreeRecord,
} from './profiles.ts'
import { renderProfileContext } from './prompt.ts'
import { normalizeDisplay } from '../display.ts'
import { normalizeMessaging } from '../messaging.ts'
import { normalizeWorktree } from '../worktree-config.ts'
import { DEFAULT_REFERENCE, validateReferenceInput } from '../reference-config.ts'
import {
  removeSubagentSession,
  upsertSubagentSession,
  validateSubagentsForSave,
  type SubagentSessionRecord,
} from '../subagent-config.ts'
import type { NoteFn, ProfileStore } from './state-store.ts'

/** 会话的最小面：id 与 recorded cwd。 */
export interface SessionLike {
  readonly id?: unknown
  readonly header?: { readonly cwd?: unknown } | null
}

/** Agent 的最小面。 */
export interface AgentLike {
  readonly session?: SessionLike | null
}

/** 一次会话级可写根登记；配置、工作目录与目录集合都一样就不重登记。 */
interface SessionRegistration {
  readonly profileId: string
  readonly cwd: string | undefined
  readonly dirs: readonly string[]
  readonly dispose: () => void
}

/** 保存结果：冲突时带出会被解绑的会话（客户端据此二次确认）。 */
export type SaveResult =
  | { ok: true; state: WorkspaceProfileState }
  | { ok: false; error: string; conflicts?: readonly string[] }

/** 保存选填项：`acknowledgeUnbind` 表示用户已确认「保存并解除这些会话的绑定」。 */
export interface SaveOptions {
  readonly acknowledgeUnbind?: boolean
}

/** 一份工作组在对外服务面上的只读视图。 */
export interface WorkspaceGroupView {
  /** 配置 id（与会话绑定表里的值一致）。 */
  readonly profileId: string
  /** 展示名。 */
  readonly name: string
  /**
   * 首个有效目录（默认主目录，被检出覆盖时是其检出路径），不是会话主目录或创建落点。
   */
  readonly root: string
  /** 全部有效目录，默认主目录在前，顺序即编辑器里的顺序。 */
  readonly dirs: readonly string[]
}

/**
 * 对外只读服务面（`ctx.provide('workspaceGroups', …)`）。
 *
 * 消费方是「按会话目录集合工作」的插件（例如把工作组其余目录并进自己的
 * command/skill 收集面）：它们拿不到本插件的持久化结构，也不该复制绑定解析
 * 规则（`resolveProfile` + `bindingHolds`）。所以这里只交**解析结果**与
 * **变更通知**，不暴露存取，也不承诺跨插件的同步写入。
 */
export interface WorkspaceGroupsApi {
  /** 该会话绑定的工作组；未绑定或绑定已失效时返回 undefined。 */
  directoriesFor(sessionId: string): WorkspaceGroupView | undefined
  /** 保存/删除配置、绑定/解绑后通知；返回取消订阅函数。 */
  onChange(listener: () => void): () => void
}

/** 配置运行时的公开面（路由与装配共用）。 */
export interface ProfileRuntime {
  /** 当前状态快照（只读语义，写入必须走下面几个方法）。 */
  state(): WorkspaceProfileState
  /** 解析该会话绑定的配置（绑定与工作区不一致时视为未归属）；没有绑定就没有。 */
  resolveFor(session: SessionLike): WorkspaceProfile | undefined
  /** 该会话当前工作目录（`workingDirectory` 投影优先、退回会话头）；判定不到时为 undefined。 */
  workdirOf(session: SessionLike): string | undefined
  /** 该会话所属工作区的目录（宿主注册表的成员关系，稳定锚，不随 cwd 变化）。 */
  workspaceOf(sessionId: string): string | undefined
  /**
   * 该会话的主目录（工作组绑定里的 `mainDir`，校验仍在配置目录集合内）。
   *
   * 未绑定或绑定失效时返回 undefined；绑定有效但主目录缺失或已从组内移除时回落默认主目录。
   */
  mainDirOf(sessionId: string): string | undefined
  /** 快照用：会话 id → 有效主目录（只含仍成立、且配置仍在的绑定）。 */
  mainDirsForSnapshot(state?: WorkspaceProfileState): Readonly<Record<string, string>>
  /** 该会话的运行时上下文文本（与可写根同一口径）。 */
  contextFor(session: SessionLike): string
  /**
   * 该会话的 `@` 补全范围：实际工作目录（宿主自己的补全根）、目录集合里其余目录，
   * 以及 `reference.directories` 解析到工作目录 / 各条工作组目录下得到的匹配目录。
   *
   * 与提示、可写根同一口径：落在工作目录里的普通目录不返回（宿主那份索引本来就覆盖它），
   * 未归属工作组时 `roots` 为空；匹配目录不受此限——宿主默认会把隐藏目录从空/裸查询里
   * 滤掉，配置过的点目录要能默认命中。没有配置匹配目录时不带 `matchRoots`。
   * `maxEntries` 是每个搜索根各自的条目预算（配置缺失时用默认值）；两个布尔值是搜索行为开关。
   */
  completionRoots(session: SessionLike): {
    readonly cwd?: string
    readonly roots: readonly string[]
    readonly matchRoots?: readonly string[]
    readonly maxEntries: number
    readonly unlimitedOnEmpty: boolean
    readonly slashAsSeparator: boolean
  }
  /** 刷新一个会话的可写根（幂等）。 */
  refresh(session: SessionLike): void
  /** 新会话：刷新可写根（绑定已由面板/客户端写入）。 */
  attach(agent: AgentLike): void
  /** 会话销毁：撤销本插件登记的根。 */
  release(agent: AgentLike): void
  /**
   * 保存一份配置（upsert）。
   * @param input - 面板/路由收到的配置对象。
   * @param options - `acknowledgeUnbind` 为 true 时，会把不再包含其工作区的绑定一并解除。
   */
  save(input: unknown, options?: SaveOptions): SaveResult
  /** 删除一份配置并清掉指向它的绑定。 */
  remove(id: string): { ok: true; state: WorkspaceProfileState } | { ok: false; error: string }
  /**
   * 写入/解除会话绑定（显式选择）；已归属的会话可直接改绑到其它包含其工作区的工作组。
   * @param mainDir - 会话主目录；省略时按会话工作区落地（拿不到则不写，读取方回落默认主目录）。
   * @param options - 创建工具的落地目录必须仍然有效；普通绑定与分叉允许失效的提示值回退。
   */
  bind(
    sessionId: string,
    profileId: string | null,
    mainDir?: string,
    options?: { readonly strictMainDir?: boolean },
  ): { ok: true; state: WorkspaceProfileState } | { ok: false; error: string }
  /** 保存侧栏显示配置（条数与自动折叠小时）；Host 只做区间归一化，不信任客户端值。 */
  saveDisplay(input: unknown): { ok: true; state: WorkspaceProfileState }
  /** 保存会话间消息的限流配置（窗口秒数与条数）；同样只做区间归一化。 */
  saveMessaging(input: unknown): { ok: true; state: WorkspaceProfileState }
  /** 保存 Git 工作树配置（池目录 / 子仓库递归深度）。 */
  saveWorktree(input: unknown): { ok: true; state: WorkspaceProfileState }
  /** 保存 `@` 补全匹配目录配置；严格校验，非法不落盘。 */
  saveReference(input: unknown): { ok: true; state: WorkspaceProfileState } | { ok: false; error: string }
  /** 保存子代理配置（具名子代理列表、描述信息/上下文提示与默认描述信息）；严格校验，非法不落盘。 */
  saveSubagents(input: unknown): { ok: true; state: WorkspaceProfileState } | { ok: false; error: string }
  /** 登记一条子代理会话快照（创建前写盘；落盘失败抛出，调用方据此不启动）。 */
  rememberSubagentSession(sessionId: string, record: SubagentSessionRecord): void
  /** 启动失败回滚一条子代理会话登记（尽力而为，失败只记诊断）。 */
  forgetSubagentSession(sessionId: string): void
  /** 回填激活返回的实际子代理名（尽力而为，失败只记诊断）。 */
  setSubagentSessionName(sessionId: string, name: string): void
  /** 读取一条子代理会话登记（无则 undefined）。 */
  subagentSessionOf(sessionId: string): SubagentSessionRecord | undefined
  /** 存活会话当前的解析结果（配置面板据此显示「此会话正在用哪份」）。 */
  resolvedSessions(
    state?: WorkspaceProfileState,
    mainDirs?: Readonly<Record<string, string>>,
  ): Array<{ sessionId: string; profileId?: string; name?: string }>
  /** 该会话的 worktree 记录；没有迁移过时为 undefined。 */
  worktreeOf(sessionId: string): WorkspaceWorktreeRecord | undefined
  /** 写入或清除会话的 worktree 记录（唯一写入口，落盘并通知）。 */
  setWorktree(sessionId: string, record: WorkspaceWorktreeRecord | null): void
  /** 快照用：丢弃检出目录已不存在的记录（手动删了目录不该继续显示）。 */
  worktreesForSnapshot(state?: WorkspaceProfileState): Readonly<Record<string, WorkspaceWorktreeRecord>>
  /** 对外只读服务面（会话目录集合 + 变更通知）。 */
  groups(): WorkspaceGroupsApi
}

/**
 * 创建配置运行时。
 * @param ctx - Host 插件上下文（调用 `sandboxPolicy`、`agents`、`workspaceRegistry`）。
 * @param store - 状态存取器。
 * @param note - 诊断记录。
 * @returns 运行时。
 */
export function createProfileRuntime(ctx: Context, store: ProfileStore, note: NoteFn): ProfileRuntime {
  const registrations = new WeakMap<object, SessionRegistration>()
  const workingDirectory = (): { get(session: unknown): string } | undefined => {
    try {
      return ctx.get('workingDirectory') as { get(session: unknown): string } | undefined
    } catch (error) {
      note('workingDirectory', error)
      return undefined
    }
  }

  const sessionIdOf = (session: SessionLike): string | undefined =>
    typeof session.id === 'string' ? session.id : undefined

  /** 会话当前目录：优先 workingDirectory 投影（用户 cd 过就以它为准），退回会话头。 */
  const cwdOf = (session: SessionLike): string | undefined => {
    const projected = workingDirectory()?.get(session)
    if (typeof projected === 'string' && projected !== '') return projected
    const recorded = session.header?.cwd
    return typeof recorded === 'string' && recorded !== '' ? recorded : undefined
  }

  /**
   * 只取宿主已按工作区登记表记录的成员关系，不从可变的工作目录投影猜归属。
   * 单会话命中即停，快照与编辑冲突检查才遍历整张表。
   * 新宿主（0.4+）的 Workspace 记录不再带 `path`，目录改经 `registry.environments.mainDirectory(defaultEnvironmentId)` 读取。
   */
  function* workspaces(): Generator<{ path: string; ids: readonly unknown[] }> {
    try {
      const registry = ctx.get('workspaceRegistry') as
        | {
            list?: () => Array<{ path?: unknown; defaultEnvironmentId?: unknown; sessionIds?: unknown }>
            environments?: { mainDirectory?: (id: string) => string }
          }
        | undefined
      const environments = typeof registry?.environments?.mainDirectory === 'function'
        ? registry.environments
        : undefined
      for (const entry of registry?.list?.() ?? []) {
        const ids = entry.sessionIds
        if (!Array.isArray(ids)) continue
        let path: string | undefined
        if (typeof entry.path === 'string' && entry.path !== '') {
          path = entry.path
        } else if (
          environments !== undefined
          && typeof entry.defaultEnvironmentId === 'string'
          && entry.defaultEnvironmentId !== ''
        ) {
          try {
            // 必须挂在 environments 上调用：Environments.mainDirectory 内部走 this.require(id)，
            // 解构成裸函数会丢 this 抛 TypeError。
            path = environments.mainDirectory!(entry.defaultEnvironmentId)
          } catch {
            path = undefined
          }
        }
        if (typeof path === 'string' && path !== '') yield { path, ids }
      }
    } catch (error) {
      note('workspaceRegistry', error)
    }
  }

  const workspacePathOf = (sessionId: string): string | undefined => {
    for (const { path, ids } of workspaces()) if (ids.includes(sessionId)) return path
    return undefined
  }

  /** 宿主 Workspace.sessionIds 每次读取都重新过滤成员，批量解析时只取一次，不跨次缓存。 */
  const workspaceIndex = (): Map<string, string> => {
    const paths = new Map<string, string>()
    for (const { path, ids } of workspaces()) {
      for (const id of ids) if (typeof id === 'string' && !paths.has(id)) paths.set(id, path)
    }
    return paths
  }

  /**
   * 绑定是否仍然成立：能解析到会话工作区时要求目录集合包含它；解析不到（会话已不在
   * 任何工作区、注册表缺失）时信任既有绑定，避免删工作区的瞬间把绑定全判失效。
   */
  const bindingHolds = (profile: WorkspaceProfile, workspace: string | undefined): boolean => {
    return workspace === undefined || profileContainsDirectory(profile, workspace)
  }

  const resolveFor = (session: SessionLike): WorkspaceProfile | undefined => {
    const profile = resolveProfile(store.state, sessionIdOf(session))
    if (profile === undefined) return undefined
    const sessionId = sessionIdOf(session)
    if (sessionId === undefined) return profile
    return bindingHolds(profile, workspacePathOf(sessionId)) ? profile : undefined
  }

  /**
   * 会话的有效主目录：绑定里的 `mainDir`，但必须仍在配置的目录集合里；缺失或已失效
   * （组编辑删掉了那条目录）就回落默认主目录，不反写绑定。
   */
  const effectiveMainDir = (profile: WorkspaceProfile, declared?: string): string =>
    declared === undefined ? profile.root : profileDirectoryOf(profile, declared) ?? profile.root

  const mainDirOf = (sessionId: string): string | undefined => {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    const state = store.state
    const profile = resolveProfile(state, sessionId)
    if (profile === undefined || !bindingHolds(profile, workspacePathOf(sessionId))) return undefined
    return effectiveMainDir(profile, state.sessions[sessionId]?.mainDir)
  }

  const mainDirsForSnapshot = (state = store.state): Readonly<Record<string, string>> => {
    const dirs: Record<string, string> = {}
    const bindings = Object.entries(state.sessions)
    if (bindings.length === 0) return dirs
    const paths = workspaceIndex()
    const profiles = new Map(state.profiles.map(profile => [profile.id, profile]))
    for (const [id, binding] of bindings) {
      const profile = profiles.get(binding.profileId)
      if (profile === undefined || !bindingHolds(profile, paths.get(id))) continue
      dirs[id] = effectiveMainDir(profile, binding.mainDir)
    }
    return dirs
  }

  /** 撤销一次登记；单个 disposer 失败不阻断其它。 */
  const disposeRegistration = (registration: SessionRegistration): void => {
    try {
      registration.dispose()
    } catch (error) {
      note('writable root dispose', error)
    }
  }

  /**
   * 登记一组目录：跳过与工作目录重叠的项与重复项，单项失败只记诊断。
   * 重叠项不必登记（workspace-write 的边界就是会话工作目录）。
   */
  const registerRoots = (session: SessionLike, cwd: string | undefined, dirs: readonly string[]): (() => void) => {
    const disposers: Array<() => void> = []
    const seen = new Set<string>()
    for (const dir of dirs) {
      const key = process.platform === 'win32' ? dir.toLowerCase() : dir
      if (seen.has(key)) continue
      seen.add(key)
      if (cwd !== undefined && insideDirectory(dir, cwd)) continue
      try {
        disposers.push(ctx.sandboxPolicy.registerWritableRoot(session as never, dir))
      } catch (error) {
        note(`writable root ${dir}`, error)
      }
    }
    return () => {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch (error) {
          note('writable root dispose', error)
        }
      }
    }
  }

  const keyOf = (path: string): string => {
    const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
  }

  /**
   * 该会话的有效目录映射（源目录 → worktree 检出目录）：主检出（若有）与附加检出各一条。
   * 可写根、`@` 补全、工作组说明与对外服务共用这同一份口径——被检出覆盖的源目录
   * 不再作为操作面出现，按别名展开即落在检出上。
   */
  const effectiveOf = (sessionId: string | undefined): Array<{ source: string; path: string }> => {
    if (sessionId === undefined) return []
    const record = store.state.worktrees?.[sessionId]
    if (record === undefined) return []
    return [
      ...record.primary === null ? [] : [{ source: record.primary.source, path: record.primary.path }],
      ...record.extras.map(extra => ({ source: extra.source, path: extra.path })),
    ]
  }

  /** 一份配置的有效目录集合（顺序同配置）：命中映射的源换成其检出，未命中原样。 */
  const effectiveDirsOf = (profile: WorkspaceProfile, sessionId: string | undefined): string[] => {
    const bySource = new Map(effectiveOf(sessionId).map(entry => [keyOf(entry.source), entry.path]))
    return profileDirectories(profile).map(dir => bySource.get(keyOf(dir)) ?? dir)
  }

  const refresh = (session: SessionLike): void => {
    const cwd = cwdOf(session)
    const profile = resolveFor(session)
    const profileId = profile?.id ?? ''
    const dirs = profile === undefined ? [] : effectiveDirsOf(profile, sessionIdOf(session))
    const current = registrations.get(session)
    if (current !== undefined && current.profileId === profileId && current.cwd === cwd && sameDirs(current.dirs, dirs)) return
    if (current !== undefined) {
      disposeRegistration(current)
      registrations.delete(session)
    }
    if (dirs.length === 0) return
    registrations.set(session, { profileId, cwd, dirs, dispose: registerRoots(session, cwd, dirs) })
  }

  const refreshAll = (): void => {
    for (const candidate of liveAgents()) {
      const session = (candidate as AgentLike | undefined)?.session
      if (session !== undefined && session !== null) refresh(session)
    }
  }

  /** 宿主 Agent 注册表的存活 agent；服务缺失时返回空表（配置面仍可用）。 */
  const liveAgents = (): unknown[] => {
    try {
      const registry = ctx.get('agents') as { list?: () => unknown[] } | undefined
      return registry?.list?.() ?? []
    } catch (error) {
      note('agents', error)
      return []
    }
  }

  /**
   * 新会话进来时只刷新可写根：归属由显式绑定决定，创建事件本身不写绑定。
   * （会话创建走 `sessions.create`，复用一个已有的空白会话时不会有创建事件。）
   */
  const attach = (agent: AgentLike): void => {
    const session = agent.session
    if (session === undefined || session === null) return
    refresh(session)
  }

  const release = (agent: AgentLike): void => {
    const session = agent.session
    if (session === undefined || session === null) return
    const registration = registrations.get(session)
    if (registration === undefined) return
    disposeRegistration(registration)
    registrations.delete(session)
  }

  /**
   * 变更订阅者。`commit` 是唯一写入口（保存/删除/绑定），通知挂在那里，
   * 消费方据此重算自己的目录集合；单个订阅者失败不阻断其它订阅者。
   */
  const groupListeners = new Set<() => void>()

  const notifyGroupsChanged = (): void => {
    for (const listener of [...groupListeners]) {
      try {
        listener()
      } catch (error) {
        note('workspaceGroups listener', error)
      }
    }
  }

  const viewOf = (profile: WorkspaceProfile, sessionId: string | undefined): WorkspaceGroupView => {
    const dirs = effectiveDirsOf(profile, sessionId)
    return {
      profileId: profile.id,
      name: profile.name,
      root: dirs[0] ?? profile.root,
      dirs,
    }
  }

  const groups: WorkspaceGroupsApi = {
    directoriesFor(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return undefined
      // 复用运行时自己的解析（含「工作区已不在该组」的失效判定），不另抄一份规则；
      // 目录已按该会话的 worktree 记录换成有效目录，消费方扫到的就是实际开发面。
      const profile = resolveFor({ id: sessionId })
      return profile === undefined ? undefined : viewOf(profile, sessionId)
    },
    onChange(listener) {
      groupListeners.add(listener)
      return () => { groupListeners.delete(listener) }
    },
  }

  const commit = (
    next: WorkspaceProfileState,
    previous?: WorkspaceProfileState,
    effects: 'groups' | 'none' = 'groups',
  ): { ok: true; state: WorkspaceProfileState } => {
    // 工作组与绑定是用户可重试的整笔修改，落盘失败须保留原归属，不能先更新可写根或
    // 返回成功快照。工作树登记发生在宿主切 cwd 之后，不在此处回退那类运行时记录。
    store.state = next
    try {
      store.persistNow(previous !== undefined)
    } catch (error) {
      if (previous !== undefined) store.state = previous
      throw error
    }
    if (effects === 'groups') {
      refreshAll()
      notifyGroupsChanged()
    }
    return { ok: true, state: next }
  }

  /** 写操作前强制跟盘一次，避免节流窗口内覆盖别的插件实例刚刚落盘的改动。 */
  const currentForWrite = (): WorkspaceProfileState => {
    store.syncFromDisk(true)
    return store.state
  }

  return {
    state: () => store.state,
    resolveFor,
    mainDirOf,
    mainDirsForSnapshot,
    workdirOf: cwdOf,
    workspaceOf: workspacePathOf,
    contextFor(session) {
      const profile = resolveFor(session)
      if (profile === undefined) return ''
      const cwd = cwdOf(session)
      return renderProfileContext(profile, cwd, effectiveOf(sessionIdOf(session)))
    },
    completionRoots(session) {
      const cwd = cwdOf(session)
      const profile = resolveFor(session)
      const base = profile === undefined ? [] : effectiveDirsOf(profile, sessionIdOf(session))
      const roots = base.filter(dir => cwd === undefined || !insideDirectory(dir, cwd))
      const reference = store.state.reference
      const configured = reference?.directories ?? []
      const matchRoots: string[] = []
      if (configured.length > 0) {
        const seen = new Set<string>()
        for (const dir of cwd === undefined ? base : [cwd, ...base]) {
          for (const relative of configured) {
            const resolved = join(dir, relative)
            const key = keyOf(resolved)
            if (seen.has(key)) continue
            seen.add(key)
            matchRoots.push(resolved)
          }
        }
      }
      return {
        ...(cwd === undefined ? {} : { cwd }),
        roots,
        ...(matchRoots.length === 0 ? {} : { matchRoots }),
        maxEntries: reference?.maxEntries ?? DEFAULT_REFERENCE.maxEntries,
        unlimitedOnEmpty: reference?.unlimitedOnEmpty ?? DEFAULT_REFERENCE.unlimitedOnEmpty,
        slashAsSeparator: reference?.slashAsSeparator ?? DEFAULT_REFERENCE.slashAsSeparator,
      }
    },
    refresh,
    attach,
    release,
    groups: () => groups,
    save(input, options = {}) {
      // 编辑已有配置时保留其 id；新配置生成 id。
      const raw = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
      const id = typeof raw['id'] === 'string' && raw['id'].trim() !== '' ? raw['id'] : newProfileId()
      const result = normalizeProfileInput({ ...raw, id })
      if (!result.ok) return { ok: false, error: result.error }
      const profile = result.profile
      const current = currentForWrite()
      // 改目录可能让已绑定的会话不再属于这份配置：先列出会被解绑的会话，让客户端二次确认。
      const paths = workspaceIndex()
      const conflicts = Object.entries(current.sessions)
        .filter(([, binding]) => binding.profileId === profile.id)
        .map(([sessionId]) => sessionId)
        .filter(sessionId => !bindingHolds(profile, paths.get(sessionId)))
      if (conflicts.length > 0 && options.acknowledgeUnbind !== true) {
        return { ok: false, error: `保存会解除 ${conflicts.length} 个会话的绑定`, conflicts }
      }
      let next = upsertProfile(current, profile)
      if (conflicts.length > 0) {
        const drop = new Set(conflicts)
        next = {
          ...next,
          sessions: Object.fromEntries(Object.entries(next.sessions).filter(([sessionId]) => !drop.has(sessionId))),
        }
      }
      return commit(next, current)
    },
    remove(id) {
      const current = currentForWrite()
      if (!current.profiles.some(profile => profile.id === id)) return { ok: false, error: '配置不存在' }
      return commit(removeProfile(current, id), current)
    },
    saveDisplay(input) {
      return commit({ ...currentForWrite(), display: normalizeDisplay(input) })
    },
    saveMessaging(input) {
      return commit({ ...currentForWrite(), messaging: normalizeMessaging(input) })
    },
    saveWorktree(input) {
      return commit({ ...currentForWrite(), worktree: normalizeWorktree(input) })
    },
    saveSubagents(input) {
      const validated = validateSubagentsForSave(input)
      if (!validated.ok) return { ok: false, error: validated.error }
      const current = currentForWrite()
      return commit({ ...current, subagents: validated.value }, current, 'none')
    },
    saveReference(input) {
      const validated = validateReferenceInput(input)
      if (!validated.ok) return { ok: false, error: validated.error }
      const current = currentForWrite()
      return commit({ ...current, reference: validated.value }, current, 'none')
    },
    rememberSubagentSession(sessionId, record) {
      if (typeof sessionId !== 'string' || sessionId.trim() === '') return
      const current = currentForWrite()
      const subagentSessions = upsertSubagentSession(current.subagentSessions ?? {}, sessionId, record)
      commit({ ...current, subagentSessions }, current, 'none')
    },
    forgetSubagentSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.trim() === '') return
      try {
        const current = currentForWrite()
        const existing = current.subagentSessions ?? {}
        const subagentSessions = removeSubagentSession(existing, sessionId)
        if (subagentSessions === existing) return
        commit({ ...current, subagentSessions }, current, 'none')
      } catch (error) {
        note('forget subagent session', error)
      }
    },
    setSubagentSessionName(sessionId, name) {
      if (typeof sessionId !== 'string' || sessionId.trim() === '' || typeof name !== 'string' || name.trim() === '') return
      try {
        const current = currentForWrite()
        const existing = current.subagentSessions?.[sessionId]
        if (existing === undefined) return
        const subagentSessions = {
          ...current.subagentSessions,
          [sessionId]: { ...existing, name: name.trim() },
        }
        commit({ ...current, subagentSessions }, current, 'none')
      } catch (error) {
        note('subagent session name', error)
      }
    },
    subagentSessionOf(sessionId) {
      return typeof sessionId === 'string' ? store.state.subagentSessions?.[sessionId] : undefined
    },
    bind(sessionId, profileId, mainDir, options = {}) {
      if (sessionId.trim() === '') return { ok: false, error: '会话 id 不能为空' }
      const current = currentForWrite()
      if (profileId === null) return commit(bindSession(current, sessionId, null), current)
      const profile = current.profiles.find(candidate => candidate.id === profileId)
      if (profile === undefined) return { ok: false, error: '配置不存在' }
      // 换绑是正常操作（任务中途改归属）：直接覆盖旧绑定，不要求先解绑。
      const workspace = workspacePathOf(sessionId)
      const fallback = workspace === undefined ? undefined : profileDirectoryOf(profile, workspace)
      if (workspace !== undefined && fallback === undefined) {
        return { ok: false, error: `该会话的工作区（${workspace}）不在这份工作组的目录里` }
      }
      const requested = mainDir === undefined ? undefined : profileDirectoryOf(profile, mainDir)
      const missing = mainDir !== undefined && requested === undefined
        ? `主目录 ${mainDir} 不在工作组「${profile.name}」的目录里`
        : undefined
      // session_create 已按这个目录建了会话；写前强制跟盘发现它已被删，不能改投默认主目录。
      if (missing !== undefined && options.strictMainDir) return { ok: false, error: missing }
      // 重试同一个绑定不能改会话主目录，也不能把存量绑定按当前工作区回填。
      if (current.sessions[sessionId]?.profileId === profileId) {
        refreshAll()
        return { ok: true, state: current }
      }
      if (missing !== undefined) note('bind mainDir', new Error(`${missing}，按会话工作区落地`))
      return commit(bindSession(current, sessionId, profileId, requested ?? fallback), current)
    },
    resolvedSessions(state = store.state, mainDirs = mainDirsForSnapshot(state)) {
      const rows: Array<{ sessionId: string; profileId?: string; name?: string }> = []
      for (const candidate of liveAgents()) {
        const session = (candidate as AgentLike | undefined)?.session
        if (session === undefined || session === null) continue
        const sessionId = sessionIdOf(session)
        if (sessionId === undefined) continue
        const profile = Object.hasOwn(mainDirs, sessionId) ? resolveProfile(state, sessionId) : undefined
        rows.push(profile === undefined ? { sessionId } : { sessionId, profileId: profile.id, name: profile.name })
      }
      return rows
    },
    worktreeOf(sessionId) {
      return typeof sessionId === 'string' ? store.state.worktrees?.[sessionId] : undefined
    },
    setWorktree(sessionId, record) {
      if (typeof sessionId !== 'string' || sessionId.trim() === '') return
      const current = currentForWrite()
      const worktrees = { ...(current.worktrees ?? {}) }
      if (record === null) delete worktrees[sessionId]
      else worktrees[sessionId] = record
      commit({ ...current, worktrees })
    },
    worktreesForSnapshot(state = store.state) {
      // 逐条对账：主检出目录没了就退化成「只有附加检出」，附加项没了就摘掉；
      // 两边都空才丢弃整条记录（面板不该展示已经不存在的检出）。
      const live: Record<string, WorkspaceWorktreeRecord> = {}
      for (const [sessionId, record] of Object.entries(state.worktrees ?? {})) {
        const primary = record.primary !== null && existsSync(record.primary.path) ? record.primary : null
        const extras = record.extras.filter(extra => existsSync(extra.path))
        if (primary === null && extras.length === 0) continue
        live[sessionId] = { ...record, primary, extras }
      }
      return live
    },
  }
}

/** 目录列表是否逐项相等（顺序也算，提示顺序即注册顺序）。 */
function sameDirs(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}
