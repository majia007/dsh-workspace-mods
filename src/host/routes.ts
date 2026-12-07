/**
 * 多根工作区配置的 HTTP 路由（Host 侧）。
 *
 * 宿主 webServer 对直接 `register` 的路由不做任何认证，所以每个 handler 先过
 * `ctx.connection` 的 `requestRejection`（宿主缺该服务时回退回环 Host 校验）；
 * POST 另要求 `application/json`，掐掉 text/plain 简单请求的跨站提交。
 * 配置面板与侧栏入口走这两条路由，不新增远程方法或投影。
 * @module host/routes
 */
import type { Context } from '@deepseek-ai/cordis'
import { archiveSessions } from './archive.ts'
import { fenceRequest } from './connection-fence.ts'
import { DEFAULT_DISPLAY } from '../display.ts'
import { DEFAULT_MESSAGING } from '../messaging.ts'
import type { ProfileRuntime } from './runtime.ts'
import type { NoteFn } from './state-store.ts'

/** 路由路径；客户端只认这一条。 */
export const PROFILE_ROUTE = '/workspace-sidebar/api/profiles'

/** HTTP 请求面的最小结构（handler 用到的部分；readBody 走事件式读取）。 */
export interface HttpRequest {
  method?: string
  headers: Record<string, unknown>
  on(event: 'data', listener: (chunk: Buffer) => void): unknown
  on(event: 'end', listener: () => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  destroy(): unknown
}

/** HTTP 响应面的最小结构。 */
export interface HttpResponse {
  writeHead(status: number, headers?: Record<string, unknown>): unknown
  end(body?: string): unknown
}

/** 一只路由 handler。 */
export type RouteHandler = (request: HttpRequest, response: HttpResponse) => Promise<void> | void

/** 路由面：装配层按路径注册。 */
export interface ProfileRoutes {
  handleProfiles: RouteHandler
}

function readBody(request: HttpRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new Error('body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function sendJson(response: HttpResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

/** 快照：配置 + 会话绑定 + 存活会话的解析结果。 */
function snapshot(runtime: ProfileRuntime): Record<string, unknown> {
  const state = runtime.state()
  return {
    ok: true,
    profiles: state.profiles,
    sessions: state.sessions,
    display: state.display ?? DEFAULT_DISPLAY,
    messaging: state.messaging ?? DEFAULT_MESSAGING,
    resolved: runtime.resolvedSessions(),
  }
}

/**
 * 创建路由。
 * @param ctx - Host 上下文（可选服务 `connection` 由它取）。
 * @param runtime - 配置运行时。
 * @param note - 诊断记录。
 * @returns 路由 handler 面。
 */
export function createRoutes(ctx: Context, runtime: ProfileRuntime, note: NoteFn): ProfileRoutes {
  /**
   * 信任栅栏：宿主 webServer 不鉴权，每个 handler 先过这层（connection 服务的
   * Host/Origin/浏览器会话检查；拿不到该服务才回退回环 Host）。
   * 判定实现在 `src/host/connection-fence.ts`（生成文件，全仓一份规范源）。
   * @returns true = 放行（`fenceRequest` 的返回值是「已拒绝」，这里取反）。
   */
  function guard(request: HttpRequest, response: HttpResponse): boolean {
    return !fenceRequest(ctx, request, response, note)
  }

  const handleProfiles: RouteHandler = async (request, response) => {
    if (!guard(request, response)) return
    if (request.method === 'GET') {
      sendJson(response, 200, snapshot(runtime))
      return
    }
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method not allowed' })
      return
    }
    const contentType = String(request.headers['content-type'] ?? '')
    if (!contentType.toLowerCase().includes('application/json')) {
      sendJson(response, 415, { ok: false, error: 'application/json required' })
      return
    }
    let payload: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(await readBody(request))
      if (typeof parsed !== 'object' || parsed === null) throw new Error('body must be an object')
      payload = parsed as Record<string, unknown>
    } catch (error) {
      sendJson(response, 400, { ok: false, error: (error as Error).message || 'bad body' })
      return
    }
    const action = payload['action']
    try {
      switch (action) {
        case 'save': {
          const result = runtime.save(payload['profile'], {
            acknowledgeUnbind: payload['acknowledgeUnbind'] === true,
          })
          if (!result.ok) {
            // 冲突不是请求错误：409 让客户端把「会被解绑的会话」拿去做二次确认。
            const status = result.conflicts === undefined ? 400 : 409
            sendJson(response, status, {
              ok: false,
              error: result.error,
              ...(result.conflicts === undefined ? {} : { conflicts: result.conflicts }),
            })
            return
          }
          break
        }
        case 'delete': {
          const id = typeof payload['id'] === 'string' ? payload['id'] : ''
          const result = runtime.remove(id)
          if (!result.ok) {
            sendJson(response, 400, { ok: false, error: result.error })
            return
          }
          break
        }
        case 'bind': {
          const sessionId = typeof payload['sessionId'] === 'string' ? payload['sessionId'] : ''
          const profileId = payload['profileId']
          if (profileId !== null && typeof profileId !== 'string') {
            sendJson(response, 400, { ok: false, error: 'profileId 必须是字符串或 null' })
            return
          }
          const result = runtime.bind(sessionId, profileId)
          if (!result.ok) {
            sendJson(response, 400, { ok: false, error: result.error })
            return
          }
          break
        }
        case 'display': {
          // 自动折叠/默认条数是显示规则，不改变绑定与可写根；归一化后写入同一份快照，
          // 客户端用响应里的 display 立即重算（见 WorkspaceBrowser 的 display 水位）。
          runtime.saveDisplay(payload)
          break
        }
        case 'messaging': {
          // 会话间消息的限流口径：与显示规则同一条写路径，归一化后写入同一份快照。
          // 工具执行期每次现取，保存后下一次 session_send 立即按新值判定。
          runtime.saveMessaging(payload)
          break
        }
        case 'archive': {
          // 归档的会话 id 由客户端按「最后活动时间」挑出来（与行上显示的时间同一口径），
          // Host 只执行；逐条失败随 200 一起回，不让一个会话挡住其余会话。
          const sessionIds = Array.isArray(payload['sessionIds'])
            ? payload['sessionIds'].filter((id): id is string => typeof id === 'string' && id !== '')
            : []
          if (sessionIds.length === 0) {
            sendJson(response, 400, { ok: false, error: '没有要归档的会话' })
            return
          }
          const outcome = await archiveSessions(ctx, sessionIds, note)
          sendJson(response, 200, { ok: true, ...outcome })
          return
        }
        default:
          sendJson(response, 400, { ok: false, error: `未知操作：${String(action)}` })
          return
      }
    } catch (error) {
      note(`action ${String(action)}`, error)
      sendJson(response, 500, { ok: false, error: (error as Error).message || 'internal error' })
      return
    }
    sendJson(response, 200, snapshot(runtime))
  }

  return { handleProfiles }
}
