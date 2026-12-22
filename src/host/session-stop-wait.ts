/**
 * `session_stop` 的等待静默实现：`whenIdle()` 与超时/取消竞争，缺方法时轮询退路。
 * @module host/session-stop-wait
 */
import { fail } from './tool-errors.ts'
import { liveAgentOf, messageOf, queuedCount, serviceOf } from './session-host.ts'
import type { SessionAgentsLike, SessionInfoHost } from './session-info.ts'

/** 宿主缺 `whenIdle` 时的轮询间隔（毫秒）。 */
const IDLE_POLL_INTERVAL_MS = 25

/**
 * 等 `whenIdle()` 或超时（超时静默 resolve）；`signal` 中止时清理并 reject。
 */
export function raceIdle(
  idle: Promise<void>,
  sessionId: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        signal?.throwIfAborted()
      } catch (error) {
        reject(error)
        return
      }
      reject(fail('等待会话停止被取消', 'SESSION_STOP_FAILED'))
    }
    const cleanup = (): void => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    if (signal?.aborted === true) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => finish(), timeoutMs)
    Promise.resolve(idle).then(() => finish(), (error: unknown) => {
      if (settled) return
      settled = true
      cleanup()
      if (signal?.aborted === true) {
        try {
          signal.throwIfAborted()
        } catch (abortError) {
          reject(abortError)
          return
        }
      }
      reject(fail(`等待会话 ${sessionId} 停止失败：${messageOf(error)}`, 'SESSION_STOP_FAILED'))
    })
  })
}

/** 宿主缺 `whenIdle` 时的退路：轮询 Agent 状态与排队，直到静默、超时或取消。 */
export function pollIdle(
  host: SessionInfoHost,
  sessionId: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let poll: ReturnType<typeof setInterval> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const cleanup = (): void => {
      if (poll !== undefined) {
        clearInterval(poll)
        poll = undefined
      }
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        signal?.throwIfAborted()
      } catch (error) {
        reject(error)
        return
      }
      reject(fail('等待会话停止被取消', 'SESSION_STOP_FAILED'))
    }
    const settledNow = (): boolean => {
      const agents = serviceOf<SessionAgentsLike>(host, 'agents')
      const current = liveAgentOf(agents, sessionId)
      if (current === undefined) return true
      return current.status !== 'running' && queuedCount(current) === 0
    }
    if (signal?.aborted === true) {
      onAbort()
      return
    }
    if (settledNow()) {
      finish()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    poll = setInterval(() => {
      if (settled) return
      try {
        if (settledNow()) finish()
      } catch {
        // 轮询读取失败继续等或到超时；不把瞬时读取失败当停止完成。
      }
    }, IDLE_POLL_INTERVAL_MS)
    timer = setTimeout(() => finish(), timeoutMs)
  })
}
