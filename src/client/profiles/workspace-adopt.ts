/**
 * 换工作区时保留工作组归属（包宿主 `uiWorkspace.openWorkspace`）。
 *
 * 宿主 hero 的工作区 chip 选到别的工作区时会走 `openWorkspace`：它在目标工作区里新建
 * 或复用一个空白会话（新会话 id），所以按会话 id 记的绑定接不上、工作组标签消失。这里
 * 在它把新 id 交出来之前补上认领与绑定：目标工作区属于当前会话的工作组时沿用归属，
 * 主目录由 Host 按新会话的工作区落地（就是用户选中的那个目录）。
 *
 * 侧栏行、草稿初始化和嵌入视图也会调用这个方法；空白且已绑定还不足以判定来源。
 * 只有主视图的选择器才认领并排队写绑定，宿主搬草稿失败则同步撤销。
 * @module client/profiles/workspace-adopt
 */
import { shouldAdoptWorkspaceChange } from './adopt.ts'
import { claimAndBind, type ProfileBindingActions } from './claims.ts'
import { realService } from './fork-inherit.ts'

const CORDIS_CALLER = Symbol.for('cordis.caller')

/**
 * Cordis 把使用方 Context 放在调用的 receiver 上，真实实例上没有（vendor/cordis 的
 * createTraceable）。主视图与嵌入视图都传 moveDraft，必须区分 ui-conversation 和
 * ui-subagent；与 ui-renderer 的 entryName 一样认 Loader 包名及其 /client 别名。
 */
export function skipNonHeroCaller(receiver: unknown): boolean {
  const caller = (receiver as { [CORDIS_CALLER]?: { fiber?: { entry?: { options?: { name?: string } } } } })?.[CORDIS_CALLER]
  const name = caller?.fiber?.entry?.options?.name
  return name !== '@deepseek-ai/dsh-client-ui-conversation' && name !== '@deepseek-ai/dsh-client-ui-conversation/client'
}

/** 包装 `uiWorkspace.openWorkspace` 需要的外部动作（纯接口，测试用假实现直驱）。 */
export interface WorkspaceAdoptionDeps extends ProfileBindingActions {
  /** 当前页面的主视图会话 id。 */
  readonly currentSessionId: () => string | undefined
  /** 该会话是不是空白会话。 */
  readonly isBlank: (sessionId: string) => boolean
  /** 该会话绑定的工作组 id（快照或本机认领）。 */
  readonly profileIdOf: (sessionId: string) => string | undefined
  /** 按 id 取工作组配置（目录集合）。 */
  readonly profileOf: (profileId: string) => { readonly root: string; readonly extras: readonly { readonly path: string }[] } | undefined
  /** 目标工作区 id 对应的目录。 */
  readonly workspacePathOf: (workspaceId: unknown) => string | undefined
  /** 该会话是否正在移出工作组（本机意图）。 */
  readonly isUnbinding: (sessionId: string) => boolean
  /** 排除本插件自己的创建、宿主侧栏与嵌入视图等入口。 */
  readonly shouldSkip: (receiver: unknown) => boolean
}

/** 宿主的开工作区入口签名（只写用到的部分）。 */
type OpenWorkspaceFace = (
  workspaceId: unknown,
  beforeOpen?: (sessionId: string) => void,
  options?: unknown,
) => Promise<void>

/**
 * 把「换工作区保留归属」装到 `uiWorkspace.openWorkspace` 上。
 * @param service - 客户端 `uiWorkspace` 服务（可能带 tracker proxy）。
 * @param deps - 判定与写入动作。
 * @returns 还原函数；现装的已不是我们的包装时不动（不覆盖别人换上去的实现）。
 */
export function installWorkspaceAdoption(service: unknown, deps: WorkspaceAdoptionDeps): () => void {
  const instance = realService(service) as { openWorkspace?: unknown } | undefined
  if (typeof instance?.openWorkspace !== 'function') return () => {}
  const original = instance.openWorkspace as OpenWorkspaceFace
  const own = Object.hasOwn(instance, 'openWorkspace')
  /** 包装是否仍有效：卸载后若还被别人的包装链带着调用，只透传、不再产生副作用。 */
  let live = true
  const eligible = (source: string, workspaceId: unknown): string | undefined => {
    const profileId = deps.profileIdOf(source)
    if (profileId === undefined) return undefined
    return shouldAdoptWorkspaceChange({
      currentSessionId: source,
      blank: deps.isBlank(source),
      profileId,
      profile: deps.profileOf(profileId),
      targetPath: deps.workspacePathOf(workspaceId),
      unbinding: deps.isUnbinding(source),
    }) ? profileId : undefined
  }
  const patched = function patchedOpenWorkspace(this: unknown, ...args: Parameters<OpenWorkspaceFace>): Promise<void> {
    const receiver = this ?? instance
    const [workspaceId, beforeOpen, options] = args
    // navigation.ts 的 startSession 即便透传也会回调 this.openWorkspace，并总是传第三参。
    if (!live || typeof beforeOpen !== 'function' || options !== undefined) return original.apply(receiver, args)
    let source: string | undefined
    let profileId: string | undefined
    try {
      if (!deps.shouldSkip(receiver)) source = deps.currentSessionId()
      if (source !== undefined) profileId = eligible(source, workspaceId)
    } catch (error) {
      deps.note('workspace adopt decision', error)
    }
    if (source === undefined || profileId === undefined) return original.apply(receiver, args)
    const sourceId = source
    const adoptId = profileId
    args[1] = (sessionId: string): void => {
      // connectBlank 等待期间可能已经卸载、换组、点 × 或发出首条消息。此时新旧会话
      // 同时被 mainView 持有，不能重新猜当前会话，必须复查最初那个 id。
      const preparation = new AbortController()
      let undo: (() => void) | undefined
      try {
        if (live && sessionId !== sourceId && !deps.isUnbinding(sessionId) && eligible(sourceId, workspaceId) === adoptId) {
          undo = claimAndBind(deps, sessionId, adoptId, 'workspace adopt bind', undefined, preparation.signal)
        }
      } catch (error) {
        deps.note('workspace adopt decision', error)
      }
      try {
        beforeOpen(sessionId)
      } catch (error) {
        // replaceMain 依靠异常释放目标引用并中止导航；不得吞掉或替换宿主错误。
        preparation.abort()
        undo?.()
        throw error
      }
    }
    return original.apply(receiver, args)
  }
  instance.openWorkspace = patched
  return () => {
    live = false
    if (instance.openWorkspace !== patched) return
    if (own) instance.openWorkspace = original
    else delete instance.openWorkspace
  }
}
