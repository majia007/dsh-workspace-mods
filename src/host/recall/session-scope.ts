import { fail } from '../tool-errors.ts'
import type {
  CallerSession,
  SessionLike,
  SessionObservationLike,
  SessionQueryService,
  SessionsService,
} from './types.ts'

/** 目标会话的只读作用域:是否存活只影响展示,不改变读取方式。 */
export interface TargetScope {
  source: 'live' | 'persisted'
  cwd?: string
}

export function callerOf(exec: { agent?: { session?: SessionLike | null } | null } | undefined): CallerSession {
  const session = exec?.agent?.session
  if (!session || typeof session.id !== 'string') {
    throw fail('session_recall 需要一个调用会话（exec.agent）', 'SESSION_TOOL_MISSING_AGENT')
  }
  return { id: session.id, header: session.header ?? {} }
}

/**
 * Disposable 的运行时符号:tsconfig 的 es2024 lib 不含 esnext.disposable,
 * 直接写 `Symbol.dispose` 过不了类型检查;运行时从 Symbol 上取。
 */
const DISPOSE = (Symbol as unknown as { readonly dispose?: symbol }).dispose

function disposeObservation(observation: SessionObservationLike | undefined): void {
  if (DISPOSE === undefined || observation === null || observation === undefined) return
  const dispose = (observation as unknown as Record<symbol, unknown>)[DISPOSE]
  if (typeof dispose === 'function') (dispose as () => void).call(observation)
}

function cwdOf(header: Record<string, unknown> | null | undefined): string | undefined {
  const cwd = header?.cwd
  return typeof cwd === 'string' && cwd.length > 0 ? cwd : undefined
}

function codeOf(error: unknown): unknown {
  return (error as { readonly code?: unknown } | null | undefined)?.code
}

/**
 * 放行目标会话:不限制工作区,存活或已持久化都可读。
 *
 * 为什么分两级:`sessions` 是内存 store,冷会话不在其中;拿它当唯一依据
 * 会把所有已结束会话误判成「不存在」。冷会话走 `sessionQuery.observeSession`,
 * 那是只读的 prepare(不入 store、不建 Agent、不发模型请求),租约用完立即释放。
 *
 * 未知 id 一律报错,不返回空结果——空结果会让模型误以为「没有相关内容」。
 */
export async function authorizeTarget(
  ctx: { get(service: string): unknown },
  caller: CallerSession,
  targetId: string,
  signal?: AbortSignal,
): Promise<TargetScope> {
  // 读自己是天然放行,不要求会话还在 store 里。
  if (String(targetId) === String(caller.id)) {
    const cwd = cwdOf(caller.header)
    return { source: 'live', ...(cwd === undefined ? {} : { cwd }) }
  }

  const sessions = ctx.get('sessions') as SessionsService | undefined
  if (sessions && typeof sessions.get === 'function') {
    const live = sessions.get(targetId)
    if (live) {
      const cwd = cwdOf(live.header)
      return { source: 'live', ...(cwd === undefined ? {} : { cwd }) }
    }
  }

  const sessionQuery = ctx.get('sessionQuery') as SessionQueryService | undefined
  if (!sessionQuery || typeof sessionQuery.observeSession !== 'function') {
    throw fail(
      `会话 ${targetId} 不在本进程内，且 sessionQuery 不可用，无法读取已持久化的会话`,
      'SESSION_TOOL_SESSION_QUERY_UNAVAILABLE',
    )
  }

  let observation: SessionObservationLike | undefined
  try {
    observation = await sessionQuery.observeSession(targetId, signal === undefined ? {} : { signal })
  } catch (error) {
    if (codeOf(error) === 'SESSION_QUERY_SESSION_NOT_FOUND') {
      throw fail(`会话 ${targetId} 不存在`, 'SESSION_TOOL_SESSION_NOT_FOUND')
    }
    throw error
  }

  try {
    const header = observation?.header
    if (!header || String(header.id) !== String(targetId)) {
      throw fail(
        `会话 ${targetId} 的读取结果与目标不一致，已拒绝返回`,
        'SESSION_TOOL_UNAUTHORIZED_SESSION',
      )
    }
    const cwd = cwdOf(header)
    return { source: 'persisted', ...(cwd === undefined ? {} : { cwd }) }
  } finally {
    disposeObservation(observation)
  }
}

/** 防御性复核:查询服务返回的 header 必须仍指向同一会话,防止后端串会话。 */
export function assertObservedSession(observedHeader: { id?: unknown } | null | undefined, expectedId: string): void {
  if (!observedHeader || String(observedHeader.id) !== String(expectedId)) {
    throw fail(
      `会话 ${expectedId} 的读取结果与目标不一致，已拒绝返回`,
      'SESSION_TOOL_UNAUTHORIZED_SESSION',
    )
  }
}
