/**
 * 待引导的 worktree 意图（页面级客户端缓存）。
 *
 * 三个入口（会话行菜单、新会话 hero、会话顶部 chip）选定后只记意图、不预建：
 * 发送下一条消息前由 {@link installPendingPromptTrigger} 在该轮追加一行指引，
 * 由模型先建好分支再调 `session_worktree` 进入。意图只消费一次（首条 prompt
 * 拦截后即清）；不落盘、不进 Host 内存：页面关闭/刷新即丢。
 * @module client/profiles/worktree-pending
 */
import { realService } from './fork-inherit.ts'

/** 一条待引导意图（页面内存态）。 */
export interface PendingWorktree {
  readonly sources: readonly string[]
  readonly name?: string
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
 * 读某会话的待引导意图。
 * @param sessionId - 会话 id；空值返回 undefined。
 * @returns 意图或 undefined。
 */
export function getPendingWorktree(sessionId: string | null | undefined): PendingWorktree | undefined {
  if (typeof sessionId !== 'string' || sessionId === '') return undefined
  return pendings.get(sessionId)
}

/**
 * 记一条待引导意图（覆盖同会话的旧值）。
 * @param sessionId - 会话 id。
 * @param intent - 源目录与分支名（分支名可留空，开始后由会话向用户确认）。
 */
export function setPendingWorktree(
  sessionId: string,
  intent: { readonly sources: readonly string[]; readonly name?: string },
): void {
  if (sessionId === '' || intent.sources.length === 0) return
  pendings.set(sessionId, {
    sources: [...intent.sources],
    ...intent.name === undefined || intent.name === '' ? {} : { name: intent.name },
    createdAt: new Date().toISOString(),
  })
  emit()
}

/**
 * 丢掉一条待引导意图。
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
 * 订阅待引导意图的变更（React 之外的订阅入口；hook 在 `worktree-pending-hook.ts`）。
 * @param listener - 变更回调。
 * @returns 取消订阅。
 */
export function subscribePendingWorktree(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 一条意图的指引文本：落到首条 prompt 末尾，让模型先建分支再调工具进入；
 * 分支名留空时改为先向用户确认分支名。
 * @param pending - 待引导意图。
 * @returns 指引句。
 */
export function guideTextFor(pending: PendingWorktree): string {
  const dirs = pending.sources.join('、')
  if (pending.name !== undefined && pending.name !== '') {
    return `期望：在源目录 ${dirs} 的分支 ${pending.name} 的 worktree 下开发——先在该目录建好该分支（若不存在），再对每条源目录分别调用 session_worktree 进入（一次一个目录，分支名传 ${pending.name}）。`
  }
  return `期望：在源目录 ${dirs} 的 worktree 下开发——分支名未定，先向用户确认分支名，再在该目录建好同名分支并调用 session_worktree 进入（一次一个目录）。`
}

/** 触发钩子的外部动作（纯接口，测试用假实现直驱）。 */
export interface PendingTriggerDeps {
  /** 把一条意图拼成指引文本。 */
  readonly guideText: (pending: PendingWorktree) => string
  /** 诊断记录。 */
  readonly note: (message: string, error?: unknown) => void
}

/** 已经包过 `prompt` 的会话面（同一个面只包一次，避免重复链）。 */
const patchedFaces = new WeakSet<object>()

/**
 * 把「下一条消息前追加 worktree 指引」装到 `sessions.retain` 上。
 *
 * 宿主的发送入口是 `binding.session.prompt`（composer 直接调它），签名为
 * `prompt(content, mode, signal?, requestId?)`，content 是文本块数组。
 * 包装只在有意图时动作：先摘掉意图（防并发重复注入），把指引作为独立文本块
 * 追加到本轮 content 末尾再放行原 prompt；意图只消费一次。
 * @param service - 客户端 `sessions` 服务（可能带 tracker proxy）。
 * @param deps - 指引拼装与诊断。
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
    // 先摘掉意图：两个并发 prompt 只有一个负责注入，且只消费一次。
    clearPendingWorktree(sessionId)
    try {
      const guide = deps.guideText(pending)
      const content = Array.isArray(args[0]) ? [...args[0] as unknown[]] : []
      content.push({ type: 'text', text: guide })
      args[0] = content
    } catch (error) {
      deps.note(`worktree pending guide ${sessionId}`, error)
    }
    return originalPrompt.apply(this, args)
  }
}
