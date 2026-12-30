/**
 * 工作组配置的 HTTP 路由（Host 侧）。
 *
 * 宿主 webServer 对直接 `register` 的路由不做任何认证，所以每个 handler 先过
 * `ctx.connection` 的 `requestRejection`（宿主缺该服务时回退回环 Host 校验）；
 * POST 另要求 `application/json`，掐掉 text/plain 简单请求的跨站提交。
 * 配置面板与侧栏入口走这两条路由，不新增远程方法或投影。
 * @module host/routes
 */
import type { Context } from '@deepseek-ai/cordis'
import { archiveSessions } from './archive.ts'
import { fenceRequest, prepareFence } from './connection-fence.ts'
import { DEFAULT_DISPLAY } from '../display.ts'
import { DEFAULT_MESSAGING } from '../messaging.ts'
import { DEFAULT_WORKTREE } from '../worktree-config.ts'
import { DEFAULT_REFERENCE } from '../reference-config.ts'
import { DEFAULT_SUBAGENTS_CONFIG } from '../subagent-config.ts'
import { collectSubagentOptions } from './subagent-options.ts'
import type { ProfileRuntime } from './runtime.ts'
import type { NoteFn } from './state-store.ts'
import type { WorktreeInfo, WorktreeManyRequest, WorktreeManyResult } from './worktree.ts'

/** 路由路径；客户端只认这一条。 */
export const PROFILE_ROUTE = '/workspace-mods/api/profiles'
/** 改名前的旧路径：保留一个过渡周期，客户端热更与旧 Host 交错的窗口与外部旧脚本仍可用。 */
export const LEGACY_PROFILE_ROUTE = '/workspace-sidebar/api/profiles'

/** worktree 动作的宿主面（由装配层注入，路由不直接依赖 worktree 模块的宿主细节）。 */
export interface WorktreeRouteActions {
  /** 读对话框状态：当前 worktree、工作组、会话主目录与每条目录的工作树状态（要跑 git，异步）。 */
  info(sessionId: string): Promise<WorktreeInfo>
  /** 为选中的仓库建检出并迁移会话；部分失败随结果带回，全部失败抛带错误码的 Error。 */
  create(sessionId: string, request: WorktreeManyRequest): Promise<WorktreeManyResult>
  /** 退出工作树模式：清记录；主检出存在时把 cwd 切回源目录（只登记附加检出时 cwd 不动）。 */
  restore(sessionId: string): Promise<{ readonly path?: string; readonly moved: boolean; readonly attached: number }>
}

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

/**
 * 快照：配置 + 会话绑定 + 会话主目录 + worktree 记录 + 显示/消息/工作树/@ 匹配目录配置 + 存活会话解析结果。
 *
 * 绑定以 `会话 id → profileId` 表给客户端（侧栏行位置只认归属）；主目录另给一份解析结果
 * （`mainDirs`，已按配置目录集合校验、缺失回落默认主目录），顶部 chip 与工作树默认源共用。
 */
async function snapshot(
  ctx: Context,
  runtime: ProfileRuntime,
  worktree: WorktreeRouteActions,
): Promise<Record<string, unknown>> {
  const state = runtime.state()
  // 两张表都只认这次解析出的有效绑定；否则主目录缺失会被客户端误当作旧记录而继承已失效的组。
  const mainDirs = runtime.mainDirsForSnapshot(state)
  return {
    ok: true,
    version: state.version,
    profiles: state.profiles,
    sessions: Object.fromEntries(
      Object.entries(state.sessions)
        .filter(([sessionId]) => Object.hasOwn(mainDirs, sessionId))
        .map(([sessionId, binding]) => [sessionId, binding.profileId]),
    ),
    mainDirs,
    worktrees: runtime.worktreesForSnapshot(state),
    display: state.display ?? DEFAULT_DISPLAY,
    messaging: state.messaging ?? DEFAULT_MESSAGING,
    worktree: state.worktree ?? DEFAULT_WORKTREE,
    reference: state.reference ?? DEFAULT_REFERENCE,
    subagents: state.subagents ?? DEFAULT_SUBAGENTS_CONFIG,
    subagentOptions: await collectSubagentOptions(ctx),
    resolved: runtime.resolvedSessions(state, mainDirs),
  }
}

/**
 * 创建路由。
 * @param ctx - Host 上下文（可选服务 `connection` 由它取）。
 * @param runtime - 配置运行时。
 * @param note - 诊断记录。
 * @returns 路由 handler 面。
 */
export function createRoutes(
  ctx: Context,
  runtime: ProfileRuntime,
  note: NoteFn,
  worktree: WorktreeRouteActions,
): ProfileRoutes {
  // 预热准入子作用域:0.3.0 的 admit() 读 connection.authentication,首跳前就绪才不回落。
  prepareFence(ctx)
  /**
   * 信任栅栏：宿主 webServer 不鉴权，每个 handler 先过这层（connection 服务的
   * Host/Origin/浏览器会话检查；拿不到该服务才回退回环 Host）。
   * 判定实现在 `src/host/connection-fence.ts`（生成文件，全仓一份规范源）。
   * @returns true = 放行（`fenceRequest` 的返回值是「已拒绝」，这里取反）。
   */
  function guard(request: HttpRequest, response: HttpResponse): boolean {
    return !fenceRequest(ctx, request, response, note)
  }

  /** 快照组装失败时回 500 JSON（GET 与写动作回包共用，不让异常冒泡到 web 框架）。 */
  async function sendSnapshot(response: HttpResponse): Promise<void> {
    try {
      sendJson(response, 200, await snapshot(ctx, runtime, worktree))
    } catch (error) {
      note('snapshot', error)
      sendJson(response, 500, { ok: false, error: (error as Error).message || 'internal error' })
    }
  }

  const handleProfiles: RouteHandler = async (request, response) => {
    if (!guard(request, response)) return
    if (request.method === 'GET') {
      await sendSnapshot(response)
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
          const rawMainDir = payload['mainDir']
          if (rawMainDir !== undefined && typeof rawMainDir !== 'string') {
            sendJson(response, 400, { ok: false, error: 'mainDir 必须是字符串' })
            return
          }
          const mainDir = typeof rawMainDir === 'string' && rawMainDir.trim() !== '' ? rawMainDir.trim() : undefined
          const result = runtime.bind(sessionId, profileId, mainDir)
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
        case 'worktree-config': {
          // 检出池目录与子仓库递归深度：同一份写路径；下一次创建/清理/对话框立即按新值。
          runtime.saveWorktree(payload)
          break
        }
        case 'subagents': {
          // 子代理配置整段保存：客户端已校验一次，这里严格校验后再落盘；
          // 非法值不写状态（返回 400 原文），其余配置段不受影响。
          const result = runtime.saveSubagents(payload['subagents'])
          if (!result.ok) {
            sendJson(response, 400, { ok: false, error: result.error })
            return
          }
          break
        }
        case 'reference': {
          // `@` 补全配置（匹配目录、每目录条目预算与搜索行为开关）：客户端已校验一次，这里严格校验后再落盘；
          // 非法值不写状态（返回 400 原文），其余配置段不受影响。
          const result = runtime.saveReference({
            directories: payload['directories'],
            maxEntries: payload['maxEntries'],
            unlimitedOnEmpty: payload['unlimitedOnEmpty'],
            slashAsSeparator: payload['slashAsSeparator'],
          })
          if (!result.ok) {
            sendJson(response, 400, { ok: false, error: result.error })
            return
          }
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
        case 'worktree-info': {
          // 对话框打开时读一次：工作组的每条目录是否 Git 仓库、会话当前在哪。独立动作而不是
          // 塞进快照——它只为一个会话算，探测要 stat 目录树。
          const sessionId = typeof payload['sessionId'] === 'string' ? payload['sessionId'] : ''
          if (sessionId === '') {
            sendJson(response, 400, { ok: false, error: '缺少 sessionId' })
            return
          }
          sendJson(response, 200, { ok: true, info: await worktree.info(sessionId) })
          return
        }
        case 'worktree': {
          const sessionId = typeof payload['sessionId'] === 'string' ? payload['sessionId'] : ''
          if (sessionId === '') {
            sendJson(response, 400, { ok: false, error: '缺少 sessionId' })
            return
          }
          const op = payload['op']
          try {
            if (op === 'create') {
              const listed = Array.isArray(payload['sources'])
                ? payload['sources'].filter((item): item is string => typeof item === 'string' && item.trim() !== '')
                : []
              const single = typeof payload['source'] === 'string' && payload['source'].trim() !== ''
                ? payload['source'].trim()
                : undefined
              const sources = listed.length > 0 ? listed : single === undefined ? [] : [single]
              const name = typeof payload['name'] === 'string' ? payload['name'].trim() : ''
              if (name === '') {
                const error = new Error('分支名不能为空：分支须事先在目标仓库存在，工具不建分支') as Error & { code?: string }
                error.code = 'WORKTREE_INVALID_BRANCH'
                throw error
              }
              const request: WorktreeManyRequest = { sources, name }
              const result = await worktree.create(sessionId, request)
              // 部分成功也回 200：失败明细随快照一起带回，客户端提示「N 个仓库没建成」。
              sendJson(response, 200, {
                ...await snapshot(ctx, runtime, worktree),
                worktreeResult: { extras: result.extras, failures: result.failures },
              })
              return
            } else if (op === 'restore') {
              await worktree.restore(sessionId)
            } else {
              sendJson(response, 400, { ok: false, error: `未知的 worktree 操作：${String(op)}` })
              return
            }
          } catch (error) {
            // 业务失败（工作目录服务缺失、会话在跑、源目录不在组里…）带错误码回 400，
            // 客户端直接显示原文；这里不把它记成 500 诊断。
            const code = (error as { code?: unknown }).code
            sendJson(response, 400, {
              ok: false,
              error: (error as Error).message || 'worktree 操作失败',
              ...(typeof code === 'string' ? { code } : {}),
            })
            return
          }
          break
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
    await sendSnapshot(response)
  }

  return { handleProfiles }
}
