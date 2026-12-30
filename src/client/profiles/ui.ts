/**
 * 工作组配置的界面状态（模块级单例）。
 *
 * 只有一处状态：对话框开没开、为哪个会话/哪份配置打开、最近一次快照与错误。写入
 * 全部经 `api.ts` 走 Host 路由，快照以 Host 的响应为准——本地不乐观更新，避免面板
 * 与真源分叉。会话行菜单项、标题栏按钮与工作区行的编辑按钮都经 `openProfiles()`
 * 打开同一个对话框；工作区行还要显示配置名，所以快照不等对话框打开就先按需读一份。
 * @module client/profiles/ui
 */
import { useSyncExternalStore } from 'react'
import {
  fetchProfiles,
  mutateProfiles,
  ProfilesRequestError,
  type ProfilesSnapshot,
  type WorkspaceProfileView,
} from './api.ts'
import { releaseProfileSession, retireSettledProfileClaims } from './claims.ts'
import { markUnbinding } from './unbinding.ts'

/** 对话框状态。 */
export interface ProfilesUiState {
  /** 是否可见。 */
  readonly open: boolean
  /** 从哪一行打开的（会话 id）；从标题栏打开时为 null。 */
  readonly sessionId: string | null
  /** 该会话打开时的行标题；只用于对话框顶部的「此会话」，空串代表没有标题。 */
  readonly sessionTitle: string | null
  /** 打开时要直接进入编辑的配置 id（工作区行按钮）；null 表示只看列表。 */
  readonly editProfileId: string | null
  /** 最近一次快照；首次加载前为 null。 */
  readonly snapshot: ProfilesSnapshot | null
  /** 读取/写入在途。 */
  readonly loading: boolean
  /** 最近一次失败原文。 */
  readonly error: string | null
}

let state: ProfilesUiState = {
  open: false,
  sessionId: null,
  sessionTitle: null,
  editProfileId: null,
  snapshot: null,
  loading: false,
  error: null,
}
const listeners = new Set<() => void>()
/** 已落盘的写操作次数：读回来的快照不能覆盖在此期间写入的结果。 */
let appliedMutations = 0

function setState(patch: Partial<ProfilesUiState>): void {
  state = { ...state, ...patch }
  // 侧栏可能未挂载，不能只靠浏览区的 effect 回收认领。
  if (patch.snapshot) retireSettledProfileClaims(patch.snapshot.sessions)
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* 单个订阅者出错不影响其它人 */
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 订阅整份状态。
 * @returns 当前状态（对象身份只在变更时更换）。
 */
export function useProfilesUi(): ProfilesUiState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

/** 在途的后台读取（见 {@link refreshProfilesQuietly}）；没有时为 null。 */
let quietRefresh: Promise<void> | null = null

/**
 * 重新读一次快照（保留对话框开关状态）。
 * @returns 本次读取的结果：成功带新快照；失败带错误原文（同时写进面板的 error 席位）。
 *   「重新读取」按钮据此决定是丢弃草稿还是保留草稿并提示。
 */
export async function reloadProfiles(): Promise<{
  readonly snapshot: ProfilesSnapshot | null
  readonly error: string | null
}> {
  const appliedAtStart = appliedMutations
  setState({ loading: true, error: null })
  try {
    // 后台读取在途时先等它落地：两份读取并发的话，先发的响应后到就会盖掉较新的快照。
    if (quietRefresh !== null) await quietRefresh
    const snapshot = await fetchProfiles()
    // 读在途时有写落盘：Host 按请求到达顺序处理，这份快照可能早于那次写。丢掉它——
    // 否则刚写下的绑定会被旧快照冲掉（行先进入工作组、又被挪回工作区）。
    if (appliedAtStart !== appliedMutations) {
      setState({ loading: false })
      // 读在途时有写落盘：这份快照可能早于那次写；用刚写回的快照回给调用方（不是失败）。
      return { snapshot: state.snapshot, error: null }
    }
    setState({ snapshot, loading: false })
    return { snapshot, error: null }
  } catch (error) {
    const message = (error as Error).message || String(error)
    setState({ loading: false, error: message })
    return { snapshot: null, error: message }
  }
}

/**
 * 打开配置对话框并刷新快照。
 * @param options - `sessionId`：从会话行打开时传该行会话 id；`sessionTitle`：该行的
 *   标题（对话框顶部显示「此会话」）；`profileId`：从工作组行打开时传要直接编辑的配置
 *   id。都不传即标题栏打开（只看列表）。
 */
export function openProfiles(options: {
  sessionId?: string
  sessionTitle?: string
  profileId?: string
} = {}): void {
  setState({
    open: true,
    sessionId: options.sessionId ?? null,
    sessionTitle: options.sessionTitle ?? null,
    editProfileId: options.profileId ?? null,
    error: null,
  })
  void reloadProfiles()
}

/**
 * 后台重读一次快照，不占面板的 loading/error 席位。
 *
 * 给「用户没点面板、页面也要跟上 Host」的路径用（浏览区的跨页面绑定自愈）。面板可能正
 * 开着、甚至正显示一条错误：后台刷新不该把错误清掉，也不该闪一下加载态。
 * - 面板自己的读取在途时直接返回：那次读取会带回同样新的快照，再发一份只会让两个响应
 *   的到达顺序决定留下哪一份；
 * - 同一时刻只跑一份后台读取；
 * - 读在途时有写落盘就丢弃这份快照（口径同 {@link reloadProfiles}）；失败静默，下一次
 *   触发点（会话/工作区变化、打开面板）会再读。
 * @returns 本次后台读取；被跳过时立即完成。
 */
export function refreshProfilesQuietly(): Promise<void> {
  if (state.loading) return Promise.resolve()
  if (quietRefresh !== null) return quietRefresh
  const run = (async () => {
    const appliedAtStart = appliedMutations
    try {
      const snapshot = await fetchProfiles()
      if (appliedAtStart === appliedMutations) setState({ snapshot })
    } catch {
      /* 后台读取失败不打扰：下一次会话/工作区变化或打开面板时会再读 */
    }
  })()
  quietRefresh = run.finally(() => { quietRefresh = null })
  return quietRefresh
}

/** 关闭对话框（保留快照，下次打开立即有内容）。 */
export function closeProfiles(): void {
  setState({ open: false, sessionId: null, sessionTitle: null, editProfileId: null })
}

/** 编辑器已经接手这次「直接编辑」请求，清掉它，避免之后每次快照变化重开编辑器。 */
export function clearEditRequest(): void {
  if (state.editProfileId === null) return
  setState({ editProfileId: null })
}

/**
 * 按需加载快照：侧栏工作区行要用配置名，必须在对话框打开之前就有一份。
 * @param force - 工作区集合变化时强制重读（真正在途的请求不重入）。
 */
export function ensureProfilesLoaded(force = false): void {
  if (state.loading) return
  if (!force && state.snapshot !== null) return
  void reloadProfiles()
}

/**
 * 某会话当前绑定的工作组 id（读本地快照；未归属或快照未到时 undefined）。
 * 分叉继承靠它找父会话的归属，行位置不读这里（行位置另有本机认领）。
 * @param sessionId - 会话 id。
 * @returns 工作组 id。
 */
export function sessionProfileOf(sessionId: string): string | undefined {
  return state.snapshot?.sessions?.[sessionId]
}

/**
 * 某会话的有效主目录（读本地快照；未归属、绑定失效或快照未到时 undefined）。
 *
 * Host 已经按配置目录集合校验过、并在缺失时回落工作组默认主目录，所以这里拿到的是
 * 「现在就该显示/该用的那个目录」，调用方不要再按配置自己推一遍。
 * @param sessionId - 会话 id。
 * @returns 主目录绝对路径。
 */
export function sessionMainDirOf(sessionId: string): string | undefined {
  return state.snapshot?.mainDirs?.[sessionId]
}

/**
 * 按配置 id 取配置（读本地快照；配置已删或快照未到时 undefined）。
 * @param profileId - 配置 id。
 * @returns 配置视图。
 */
export function profileById(profileId: string): WorkspaceProfileView | undefined {
  return state.snapshot?.profiles.find(profile => profile.id === profileId)
}

/**
 * 组的默认主目录（缺少会话主目录时回落）。
 * @param profileId - 配置 id。
 * @returns 主目录绝对路径。
 */
export function profileRootOf(profileId: string): string | undefined {
  return profileById(profileId)?.root
}

/** 最近一次面板写入的失败原文（诊断与测试读取；面板本身经 hook 读同一份状态）。 */
export function profilesError(): string | null {
  return state.error
}

/** 面板写入是否在途（诊断与测试读取；用来断言后台写入不占这个席位）。 */
export function profilesLoading(): boolean {
  return state.loading
}

/** 并发写各自返回整张表。只合入本次绑定，防止旧回包复活别的会话刚解除的归属。 */
function mergeBinding(current: ProfilesSnapshot, incoming: ProfilesSnapshot, id: string): ProfilesSnapshot {
  const merge = (key: 'sessions' | 'mainDirs') => {
    const values = { ...current[key] }
    if (Object.hasOwn(incoming[key], id)) values[id] = incoming[key][id]!
    else delete values[id]
    return values
  }
  return {
    ...current,
    sessions: merge('sessions'),
    mainDirs: merge('mainDirs'),
    resolved: [...current.resolved.filter(item => item.sessionId !== id), ...incoming.resolved.filter(item => item.sessionId === id)],
  }
}

/**
 * 配置页写回包晚于另一次写落地时，只合入本次动作对应的配置段。
 *
 * 五个配置动作各写各的段；若整份用旧回包覆盖，会把先前已落在 state.snapshot 的
 * 另一页签新值回滚。只取本次段（且以返回快照为准），其余字段保留当前快照。
 */
function mergeConfigAction(current: ProfilesSnapshot, incoming: ProfilesSnapshot, action: string): ProfilesSnapshot {
  switch (action) {
    case 'display': return { ...current, display: incoming.display }
    case 'messaging': return { ...current, messaging: incoming.messaging }
    case 'worktree-config': return { ...current, worktree: incoming.worktree }
    case 'subagents': return { ...current, subagents: incoming.subagents }
    case 'reference': return { ...current, reference: incoming.reference }
    default: return incoming
  }
}

/**
 * 跑一次写操作，成功则用 Host 返回的快照覆盖本地。
 * @param body - 透传给 Host 的动作。
 * @param options - `quiet`：不占面板的 loading/error 席位（绑定这类后台写入自己处理错误
 *   原文，面板只显示它自己的请求结果）。
 * @returns 失败原文（成功为 null）与需要二次确认的冲突会话 id。
 */
export async function runProfileMutation(
  body: Record<string, unknown>,
  options: { readonly quiet?: boolean } = {},
): Promise<{
  readonly error: string | null
  readonly conflicts: readonly string[]
  /** 成功时 Host 返回的最新快照（写完即刻的整份快照）；失败为 null。 */
  readonly snapshot: ProfilesSnapshot | null
}> {
  if (options.quiet !== true) setState({ loading: true, error: null })
  const appliedAtStart = appliedMutations
  try {
    const incoming = await mutateProfiles(body)
    const current = state.snapshot
    const stale = appliedAtStart !== appliedMutations && current !== null
    const action = typeof body.action === 'string' ? body.action : ''
    const snapshot = stale && action === 'bind' && typeof body.sessionId === 'string'
      ? mergeBinding(current, incoming, body.sessionId)
      : stale && (action === 'display' || action === 'messaging' || action === 'worktree-config' || action === 'subagents' || action === 'reference')
        ? mergeConfigAction(current, incoming, action)
        : incoming
    appliedMutations += 1
    setState(options.quiet === true ? { snapshot } : { snapshot, loading: false })
    return { error: null, conflicts: [], snapshot }
  } catch (error) {
    const message = (error as Error).message || String(error)
    const conflicts = error instanceof ProfilesRequestError ? error.conflicts : []
    // 冲突不是失败：对话框要用它弹二次确认，顶部不再同时显示一条红色错误。
    if (options.quiet !== true) setState({ loading: false, error: conflicts.length > 0 ? null : message })
    return { error: message, conflicts, snapshot: null }
  }
}

/**
 * 同一会话依次发出，失败也放行下一项；不同会话不相互等待。
 */
const bindChains = new Map<string, Promise<undefined>>()

/**
 * 把会话绑定到一份配置（或解除）。
 *
 * 错误由各入口就地展示，不占全局面板的 loading/error 席位。解绑在排队时即生效，
 * 否则创建绑定还没落地时点 ×，换工作区仍会继承用户刚刚撤销的组。
 * @param sessionId - 会话 id。
 * @param profileId - 配置 id；null 表示解除。
 * @param mainDir - 会话主目录；省略时 Host 按会话工作区落地（拿不到才回落到组默认主目录）。
 * @param signal - 宿主同步准备失败时撤销尚未发出的换区绑定。
 * @returns 失败原文；成功为 null。
 */
export function bindProfileSession(
  sessionId: string,
  profileId: string | null,
  mainDir?: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const previous = bindChains.get(sessionId)
  const run = (async () => {
    // 即使队首也等一个微任务：先排队，宿主 beforeOpen 同步抛错时还能撤销，不误写复用的空白会话。
    await previous
    if (signal?.aborted) return null
    const result = await runProfileMutation({
      action: 'bind',
      sessionId,
      profileId,
      ...(profileId === null || mainDir === undefined ? {} : { mainDir }),
    }, { quiet: true })
    return result.error
  })().catch((error: unknown) => (error as Error)?.message || String(error))
  const tail = run.then(() => undefined, () => undefined)
  bindChains.set(sessionId, tail)
  const finish = profileId === null ? markUnbinding(sessionId) : undefined
  if (profileId === null) releaseProfileSession(sessionId)
  return run.finally(() => {
    finish?.()
    if (bindChains.get(sessionId) === tail) bindChains.delete(sessionId)
  })
}
