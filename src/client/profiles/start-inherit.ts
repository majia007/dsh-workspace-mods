/**
 * 新会话继承工作组归属。
 *
 * 宿主的「新会话」入口（左上角按钮、侧栏头部按钮、`session.new` 快捷键）都在同一个
 * 客户端方法 `uiWorkspace.startSession` 上会合。它无显式工作区时的落点是
 * `workspaceId ?? 当前主视图会话的工作区 ?? 最近工作区`（checkout
 * `ui-workspace/src/client/navigation.ts` 的 startSession）——当前会话的工作区是工作组
 * 附加目录时，新会话就落在那个目录的工作区下、与工作组无关（归属、可写根、提示全
 * 接不上）。所以像分叉继承包 `sessions.fork` 一样只包这一个方法：无显式工作区、无
 * 草稿初始化需求、当前会话有归属时，重定向到「从工作组新建会话」同款路径——主目录
 * 解析工作区（没有就补建），`openWorkspace` 在会话成为主视图**之前**认领并写绑定。
 *
 * 边界：显式选了工作区的调用（侧栏工作区行）一律透传；带 `prompt` 或草稿替换
 * 策略的调用透传——宿主的草稿准备在 startSession 内部，重定向到 openWorkspace 会把
 * 那段丢掉。主目录建不出工作区时回退原调用（按钮不能没有响应）；`openWorkspace`
 * 失败不回退（宿主已弹「新建会话失败」toast，再建一次是重复动作），只记诊断。
 * @module client/profiles/start-inherit
 */
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import { claimAndBind, type ProfileBindingActions } from './claims.ts'
import { realService } from './fork-inherit.ts'
import { isInstallationDirectoryDeclined } from '../installation-directory.ts'

/** 宿主主视图选择的持久化键（checkout `ui-workspace` navigation 的 selection store）。 */
const MAIN_SELECTION_KEY = 'dsh.sessions.current'

/** 包装 `uiWorkspace.startSession` 需要的外部动作（纯接口，测试用假实现直驱）。 */
export interface StartInheritanceDeps extends ProfileBindingActions {
  /** 当前页面主视图持有的会话 id。 */
  readonly currentSessionId: () => string | undefined
  /** 会话当前归属的工作组 id（读本地快照；未归属或快照未到时 undefined）。 */
  readonly profileOf: (sessionId: string) => string | undefined
  /** 当前会话的有效主目录（读本地快照；含 Host 回落的默认主目录）。 */
  readonly mainDirOf: (sessionId: string) => string | undefined
  /** 工作组的默认主目录（读本地快照；会话主目录缺失时的兜底）。 */
  readonly profileRootOf: (profileId: string) => string | undefined
  /** 主目录对应的宿主工作区 id；没有时 undefined（调用方决定要不要补建）。 */
  readonly findWorkspaceId: (path: string) => string | undefined
  /** 补建一个工作区（主目录的注册表记录不存在时）。 */
  readonly createWorkspace: (path: string) => Promise<string>
  /** 补建期间让用户的后续导航能取消本次跳转。 */
  readonly beginNavigation?: () => AbortSignal | undefined
  /** 宿主的创建入口（会话成为主视图前交出 id；与浏览区「从工作组新建会话」同一方法）。 */
  readonly openWorkspace: (
    workspaceId: string,
    beforeOpen: (sessionId: string) => void,
    options?: { readonly agentPreset?: string },
  ) => Promise<void>
}

/** startSession 参数里宿主会做草稿初始化的字段形状（未消费的成员不写）。 */
export interface StartSessionOptionsLike {
  readonly prompt?: unknown
  readonly whenDraftExists?: unknown
  readonly clearPreviousDraft?: unknown
}

/**
 * 宿主 startSession 的草稿初始化判定（checkout navigation.ts 的 `initializeDraft`，
 * 同一逻辑）：为真时那次调用带着草稿准备，重定向到 `openWorkspace` 会丢掉它。
 * @param options - 调用参数。
 * @returns 是否带草稿初始化需求。
 */
export function hasDraftInitialization(options: StartSessionOptionsLike | undefined): boolean {
  if (options === undefined) return false
  return options.prompt !== undefined
    || (options.whenDraftExists ?? (options.clearPreviousDraft === true ? 'replace' : 'keep')) === 'replace'
}

/** 与宿主 ui-workspace/shortcuts.ts 一致，用本页引用，不能拿跨标签共享的存档决定归属。 */
export function mainViewSessionId(list: SessionListState): string | undefined {
  return Object.values(list.byId).find(row => (row.retainedBy?.mainView ?? 0) > 0)?.id
}

/** 仅给旧版会话头的工作树标记兜底。持久化选择可能来自别的标签页，不用于绑定。 */
export function readMainSelectionSessionId(): string | undefined {
  try {
    const raw = localStorage.getItem(MAIN_SELECTION_KEY)
    if (raw === null) return undefined
    const parsed = JSON.parse(raw) as { sessionId?: unknown } | null
    const sessionId = parsed?.sessionId
    return typeof sessionId === 'string' && sessionId !== '' ? sessionId : undefined
  } catch {
    return undefined
  }
}

/** 介入结论：`handled` = 已接管（异步执行中），`passthrough` = 走宿主原实现。 */
export type StartSessionVerdict = 'handled' | 'passthrough'

/**
 * 造「新会话继承归属」的判定动作。
 *
 * 同步只做判定与发起（无网络等待）；异步段失败时按注释里的口径回退或记诊断。
 * @param deps - 归属查询与创建动作。
 * @param fallback - 介入失败时的回退：以原调用参数再跑一次宿主的 startSession。
 * @param live - 包装是否仍然在场。
 * @returns `(workspaceId, options) => 'handled' | 'passthrough'`。
 */
export function createStartInheritance(
  deps: StartInheritanceDeps,
  fallback: (options: unknown) => void,
  live: () => boolean = () => true,
): (workspaceId: unknown, options: unknown) => StartSessionVerdict {
  return (workspaceId, options) => {
    if (workspaceId !== undefined) return 'passthrough'
    if (hasDraftInitialization(options as StartSessionOptionsLike | undefined)) return 'passthrough'
    const sessionId = deps.currentSessionId()
    if (sessionId === undefined) return 'passthrough'
    const profileId = deps.profileOf(sessionId)
    if (profileId === undefined) return 'passthrough'
    // 新会话落在当前会话的主目录里（缺省回落工作组默认主目录）：绑定之后它的主目录
    // 就是同一个目录，归属链路自洽。
    const root = deps.mainDirOf(sessionId) ?? deps.profileRootOf(profileId)
    if (root === undefined) return 'passthrough'
    const preset = readPreset(options)
    const active = () => live() && deps.profileOf(sessionId) === profileId
    void launchStartInheritance(deps, profileId, root, preset, fallback, options, active)
      .catch((error: unknown) => { deps.note('start inherit', error) })
    return 'handled'
  }
}

/** 从调用参数里取 agentPreset（草稿字段已判定不介入；非字符串视同未带）。 */
function readPreset(options: unknown): { readonly agentPreset?: string } {
  const value = (options as { agentPreset?: unknown } | undefined)?.agentPreset
  return typeof value === 'string' && value !== '' ? { agentPreset: value } : {}
}

/**
 * 介入的异步段：解析/补建主工作区，按「从工作组新建会话」同款顺序认领并写绑定。
 *
 * 回退口径见模块注释；绑定失败只撤认领记诊断——会话本身已经建好，不把它整个回退。
 */
async function launchStartInheritance(
  deps: StartInheritanceDeps,
  profileId: string,
  root: string,
  preset: { readonly agentPreset?: string },
  fallback: (options: unknown) => void,
  options: unknown,
  active: () => boolean,
): Promise<void> {
  let workspaceId: string | undefined
  let navigation: AbortSignal | undefined
  try {
    workspaceId = deps.findWorkspaceId(root)
    if (workspaceId === undefined) {
      navigation = deps.beginNavigation?.()
      workspaceId = await deps.createWorkspace(root)
    }
  } catch (error) {
    if (navigation?.aborted || !active()) return
    // 用户明确拒绝安装目录确认时直接取消，不回退原调用以免在其它目录建出无归属会话。
    if (isInstallationDirectoryDeclined(error)) return
    deps.note(`start inherit create workspace ${root}`, error)
    fallback(options)
    return
  }
  // openWorkspace 自己会 beginNavigation，交接之后不能再用补建阶段的 signal。
  if (navigation?.aborted || !active()) return
  try {
    await deps.openWorkspace(workspaceId, (sessionId) => {
      if (active()) claimAndBind(deps, sessionId, profileId, 'start inherit bind')
    }, preset)
  } catch (error) {
    // openWorkspace 自己会弹「新建会话失败」的 toast（checkout openWorkspaceSession 的
    // createFailed 分支），回退再建一次是重复动作，这里只记诊断。
    deps.note('start inherit openWorkspace', error)
  }
}

/**
 * 把继承动作装到 `uiWorkspace.startSession` 上。
 *
 * 介入判定自身抛错按透传处理（新会话不能被继承的失败连坐）；`live` 保证卸载后残留
 * 在包装链上的旧包装只透传、不再产生副作用。
 * @param service - 客户端 `uiWorkspace` 服务（可能带 tracker proxy）。
 * @param deps - 归属查询与创建动作。
 * @returns 还原函数；现装的已不是我们的包装时不动（不覆盖别人换上去的实现）。
 */
export function installStartInheritance(service: unknown, deps: StartInheritanceDeps): () => void {
  const instance = realService(service) as { startSession?: unknown } | undefined
  if (typeof instance?.startSession !== 'function') return () => {}
  const original = instance.startSession as (workspaceId?: unknown, options?: unknown) => void
  const own = Object.hasOwn(instance, 'startSession')
  let live = true
  const patched = function patchedStartSession(this: unknown, ...args: Parameters<typeof original>): unknown {
    const receiver = this ?? instance
    const fallback = () => original.apply(receiver, args)
    if (!live) return fallback()
    let verdict: StartSessionVerdict
    try {
      const inherit = createStartInheritance(deps, fallback, () => live)
      verdict = inherit(args[0], args[1])
    } catch (error) {
      console.warn('[workspace-sidebar] start inherit:', error)
      verdict = 'passthrough'
    }
    // 透传时连返回值一起透传：宿主契约是 void，但透传不应改变调用方可见的任何行为。
    if (verdict === 'passthrough') return fallback()
    return undefined
  }
  instance.startSession = patched
  return () => {
    live = false
    if (instance.startSession !== patched) return
    if (own) instance.startSession = original
    else delete instance.startSession
  }
}
