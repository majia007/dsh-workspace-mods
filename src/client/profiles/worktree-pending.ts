/**
 * 待创建的检出意图（页面级客户端缓存）。
 *
 * hero 上的对话框还不算会话开始：选择只记在当前页面的内存里，发送第一条消息前由
 * {@link installPendingPromptTrigger} 调一次 Host 创建路由（先把 cwd 切过去），再放行
 * 消息。不落盘、也不进 Host 内存：页面关闭/刷新即丢，空会话被复用也不会污染下一次
 * 新对话。要再进就重新打开对话框或调 `session_worktree`。
 * @module client/profiles/worktree-pending
 */
import { realService } from './fork-inherit.ts'

/** 一条待创建意图（页面内存态）。 */
export interface PendingWorktree {
  readonly sources: readonly string[]
  readonly name?: string
  readonly from?: string
  readonly createdAt: string
}

const pendings = new Map<string, PendingWorktree>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* 单个订阅者出错不影响其它人 */
    }
  }
}

/**
 * 读某会话的待创建意图。
 * @param sessionId - 会话 id；空值返回 undefined。
 * @returns 意图或 undefined。
 */
export function getPendingWorktree(sessionId: string | null | undefined): PendingWorktree | undefined {
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  return pendings.get(sessionId)
}

/**
 * 记一条待创建意图（覆盖同会话的旧值）。
 * @param sessionId - 会话 id。
 * @param intent - 源目录与分支/基准。
 */
export function setPendingWorktree(
  sessionId: string,
  intent: { readonly sources: readonly string[]; readonly name?: string; readonly from?: string },
): void {
  if (sessionId === '' || intent.sources.length === 0) return
  pendings.set(sessionId, {
    sources: [...intent.sources],
    ...intent.name === undefined || intent.name === '' ? {} : { name: intent.name },
    ...intent.from === undefined || intent.from === '' ? {} : { from: intent.from },
    createdAt: new Date().toISOString(),
  })
  emit()
}

/**
 * 丢掉一条待创建意图。
 * @param sessionId - 会话 id。
 */
export function clearPendingWorktree(sessionId: string): void {
  if (!pendings.delete(sessionId)) return
  emit()
}

/** 清空全部意图（插件卸载时）。 */
export function clearAllPendingWorktrees(): void {
  if (pendings.size === 0) return
  pendings.clear()
  emit()
}

/**
 * 订阅待创建意图的变更（React 之外的订阅入口；hook 在 `worktree-pending-hook.ts`）。
 * @param listener - 变更回调。
 * @returns 取消订阅。
 */
export function subscribePendingWorktree(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 触发钩子的外部动作（纯接口，测试用假实现直驱）。 */
export interface PendingTriggerDeps {
  /** 调 Host 创建检出并迁移会话；返回失败原文（成功为 null）。 */
  readonly create: (sessionId: string, pending: PendingWorktree) => Promise<string | null>
  /** 诊断记录。 */
  readonly note: (message: string, error?: unknown) => void
}

/** 已经包过 `prompt` 的会话面（同一个面只包一次，避免重复链）。 */
const patchedFaces = new WeakSet<object>()

/**
 * 把「发第一条消息前创建检出」装到 `sessions.retain` 上。
 *
 * 宿主的发送入口是 `binding.session.prompt`（composer 直接调它），没有全局 send 方法；
 * `retain` 是拿到绑定的唯一公共入口，所以在返回引用时给共享的 session face 包一层。
 * 包装只在有意图时动作：先摘掉意图（防并发重复创建），创建成功后放行原 prompt；失败把
 * 意图放回去、记诊断，消息照常发（下一次发送会重试）。
 * @param service - 客户端 `sessions` 服务（可能带 tracker proxy）。
 * @param deps - 创建动作与诊断。
 * @returns 还原函数。
 */
export function installPendingPromptTrigger(service: unknown, deps: PendingTriggerDeps): () => void {
  const instance = realService(service) as { retain?: unknown } | undefined
  if (typeof instance?.retain !== 'function') return () => {}
  const original = instance.retain as (target: unknown, options?: unknown) => unknown
  const patched = function patchedRetain(this: unknown, target: unknown, options?: unknown): unknown {
    const reference = original.call(this, target, options)
    try {
      arm(reference, deps)
    } catch (error) {
      deps.note('worktree pending arm', error)
    }
    return reference
  }
  instance.retain = patched
  return () => {
    if (instance.retain !== patched) return
    instance.retain = original
    clearAllPendingWorktrees()
  }
}

/** 给一个 SessionReference 的共享 face 包 prompt（每个 face 一次）。 */
function arm(reference: unknown, deps: PendingTriggerDeps): void {
  const holder = typeof reference === 'object' && reference !== null ? reference as {
    sessionId?: unknown
    binding?: { session?: Record<string, unknown> } | undefined
  } : undefined
  const sessionId = typeof holder?.sessionId === 'string' ? holder.sessionId : ''
  const face = holder?.binding?.session
  if (sessionId === '' || face === undefined || typeof face['prompt'] !== 'function') return
  if (patchedFaces.has(face)) return
  patchedFaces.add(face)
  const originalPrompt = face['prompt'] as (this: unknown, ...args: unknown[]) => unknown
  face['prompt'] = function patchedPrompt(this: unknown, ...args: unknown[]): unknown {
    const pending = getPendingWorktree(sessionId)
    if (pending === undefined) return originalPrompt.apply(this, args)
    // 先摘掉意图：两个并发 prompt 只有一个负责创建；失败再放回去。
    clearPendingWorktree(sessionId)
    return deps.create(sessionId, pending).then(
      (error) => {
        if (error !== null) {
          setPendingWorktree(sessionId, pending)
          deps.note(`worktree pending create ${sessionId}`, new Error(error))
        }
        return originalPrompt.apply(this, args)
      },
      (error: unknown) => {
        setPendingWorktree(sessionId, pending)
        deps.note(`worktree pending create ${sessionId}`, error)
        return originalPrompt.apply(this, args)
      },
    )
  }
}
