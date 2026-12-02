/**
 * 分叉继承工作组归属。
 *
 * 归属按会话 id 记，分叉出的子会话拿不到父会话那一条——不补这一步，子会话就落在它从父
 * 会话继承来的工作区行下面（现象：分叉后新会话「跑回」工作组的主目录工作区）。分叉入口
 * 不止一个（会话行菜单、聊天里按切点分叉、`session.fork` 快捷键），它们都在同一个客户端
 * 服务方法 `sessions.fork` 上会合，所以只包这一个方法，而不是逐个调用点补绑定。
 *
 * 顺序：先本机认领（子会话行首帧就在组下），再写 Host 绑定；绑定失败撤回认领、子会话留在
 * 它本来该在的工作区——归属是可选配置，不为它弹错误打断分叉。
 * @module client/profiles/fork-inherit
 */

/** cordis 暴露真实服务实例的符号（`symbols.original`，见 checkout `vendor/cordis/src/utils.ts`）。 */
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

/** 包装 `sessions.fork` 需要的外部动作（纯接口，测试用假实现直驱）。 */
export interface ForkInheritanceDeps {
  /** 会话当前归属的工作组 id（读本地快照；未归属或快照未到时 undefined）。 */
  readonly profileOf: (sessionId: string) => string | undefined
  /** 本机认领：绑定未到之前行先画进工作组。 */
  readonly claim: (sessionId: string, profileId: string) => void
  /** 撤回认领。 */
  readonly release: (sessionId: string) => void
  /** 写 Host 绑定，返回失败原文（成功为 null）。 */
  readonly bind: (sessionId: string, profileId: string) => Promise<string | null>
  /** 诊断记录。 */
  readonly note: (message: string, error?: unknown) => void
}

/**
 * 造一个「分叉后继承归属」动作。
 *
 * 同步部分只认领（不等网络），绑定在后台写；任何一步出错都只撤回认领并记诊断，不抛。
 * @param deps - 归属查询与写入动作。
 * @returns `(父会话 id, 子会话 id) => void`。
 */
export function createForkInheritance(deps: ForkInheritanceDeps): (parentSessionId: unknown, childSessionId: unknown) => void {
  return (parentSessionId, childSessionId) => {
    if (typeof parentSessionId !== 'string' || typeof childSessionId !== 'string') return
    // 子会话已经有归属（重复包装、Host 侧先写）：不要再写一次。
    if (deps.profileOf(childSessionId) !== undefined) return
    const profileId = deps.profileOf(parentSessionId)
    if (profileId === undefined) return
    deps.claim(childSessionId, profileId)
    const failed = (error: unknown): void => {
      deps.release(childSessionId)
      deps.note(`fork inherit ${childSessionId}`, error)
    }
    void deps.bind(childSessionId, profileId).then((error) => {
      if (error !== null) failed(error)
    }, failed)
  }
}

/**
 * 取服务的真实实例：兼容宿主把服务换成带 tracker 的 proxy 的情况
 * （`Symbol.for('cordis.original')`）。当前 `sessions` 是普通对象、没有 tracker，这一步是
 * 空操作；留着它是为了别人换实现时不落到 proxy 的 `set` 语义上（那不是契约）。
 * @param service - 服务对象或它的 proxy。
 * @returns 真实实例；取不到时原样返回。
 */
export function realService<T>(service: T): T {
  if (typeof service !== 'object' || service === null) return service
  const original = (service as Record<symbol, unknown>)[CORDIS_ORIGINAL]
  return (typeof original === 'object' && original !== null ? original : service) as T
}

/**
 * 把继承动作装到 `sessions.fork` 上。
 *
 * 分叉本身的行为一概不动：原方法先跑，拿到子会话 id 后才做继承，异常不外溢（否则分叉
 * 成功却被继承的失败连坐）。
 * @param service - 客户端 `sessions` 服务（可能带 tracker proxy）。
 * @param inherit - 分叉成功后的继承动作。
 * @returns 还原函数；现装的已不是我们的包装时不动（不覆盖别人换上去的实现）。
 */
export function installForkInheritance(
  service: unknown,
  inherit: (parentSessionId: unknown, childSessionId: unknown) => void,
): () => void {
  const instance = realService(service) as { fork?: unknown } | undefined
  if (typeof instance?.fork !== 'function') return () => {}
  const original = instance.fork as (request: { sessionId?: unknown } | undefined) => Promise<unknown>
  /** 包装是否仍有效：卸载后若还被别人的包装链带着调用，只透传、不再产生副作用。 */
  let live = true
  const patched = async function patchedFork(
    this: unknown,
    request: { sessionId?: unknown } | undefined,
  ): Promise<unknown> {
    const childId = await original.call(this ?? instance, request)
    if (!live) return childId
    try {
      inherit(request?.sessionId, childId)
    } catch (error) {
      console.warn('[workspace-sidebar] fork inherit:', error)
    }
    return childId
  }
  instance.fork = patched
  return () => {
    live = false
    if (instance.fork !== patched) return
    instance.fork = original
  }
}
