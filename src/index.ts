/**
 * Workspace sidebar plugin, Host half.
 *
 * Five jobs:
 *
 * 1. The recency projection: the newest conversation-activity time per Session,
 *    which the Client cannot derive. The Host's own list `updatedAt` is the latest
 *    user prompt (the turn start), so a Session working through a long turn
 *    looks stale. The value rides the existing list summary blocks and the live
 *    control stream, so the sidebar reads it from the list snapshot it already
 *    holds.
 * 2. 工作组：按会话绑定解析带别名的目录集合，在运行时上下文列出目录，补登记会话工作
 *    目录之外的可写根。默认主目录属于组，工作树默认源与主检出由会话主目录决定。
 * 3. `@` completion across those roots: the Host's file-reference service only
 *    indexes one Session cwd, so the other workgroup directories and the
 *    configured match directories are folded into its `list` result through a
 *    wrapper owned by `host/reference-completion.ts`.
 * 4. Session tools: read-only `session_recall` (any Session, live or finished,
 *    any workspace), `session_list` (main Session summaries with recency, four-state
 *    status and pending input), `session_status` (full `SessionInfo` for one
 *    Session), `session_send` (deliver a user message into another existing
 *    Session, queue or steer), `session_create` (a new conversation in a
 *    registered workspace or an existing workgroup, optionally with an explicit
 *    model route or context profile), `session_stop` (cancel the active turn and
 *    clear the inbox), `session_update` (rename, model/effort, or context profile),
 *    and `session_worktree` (move a Session's working directory into a Git
 *    worktree, or back).
 * 5. Session worktrees: creation, exit and archive-time cleanup run Git from
 *    the Host process (`host/worktree.ts`); the records ride the profile
 *    state file, a checkout deleted on disk retires the mode before assembly,
 *    and the runtime context gains one status line.
 *
 * The profile store, prompt text, writable-root runtime and HTTP routes live in
 * `host/`; this module only wires them onto the plugin fiber.
 */
import type { Context } from '@deepseek-ai/cordis'
import { existsSync } from 'node:fs'
import { activityProjectionDefinition } from './host/activity.ts'
import {
  createInstructionSupplement,
  filePathOf,
  isFileTouchTool,
  readHostInstructionBudget,
  type InstructionAgentLike,
} from './host/instructions.ts'
import { PROFILE_CONTEXT_NAME, PROFILE_CONTEXT_ORDER } from './host/prompt.ts'
import { profileDirectories, insideDirectory } from './host/profiles.ts'
import {
  createReferenceCompletion,
  type ReferenceCompletion,
  type ReferenceSessionLike,
} from './host/reference-completion.ts'
import { createRoutes, LEGACY_PROFILE_ROUTE, PROFILE_ROUTE } from './host/routes.ts'
import { createProfileRuntime, type AgentLike, type SessionLike } from './host/runtime.ts'
import { createRecallTool } from './host/recall/tools.ts'
import { createSendLimiter } from './host/send-limiter.ts'
import { createSessionCatalogGuidance } from './host/session-catalog.ts'
import { createSessionCreateTool } from './host/session-create.ts'
import { createSessionListTool } from './host/session-list.ts'
import { createSessionReadTool } from './host/session-read.ts'
import { createSessionSendTool } from './host/session-send.ts'
import { createSessionStatusTool } from './host/session-status.ts'
import { createSessionStopTool } from './host/session-stop.ts'
import { createSessionUpdateTool } from './host/session-update.ts'
import { createSessionWorktreeTool } from './host/session-worktree.ts'
import { createSubagentCreateTool } from './host/subagent-create.ts'
import {
  installSubagentRuntime,
} from './host/subagent-context.ts'
import { createProfileStore } from './host/state-store.ts'
import { renderWorktreeContext, worktreeInfo, worktreeIntoMany, worktreeReclaim, worktreeRestore, type WorktreeHost } from './host/worktree.ts'

/** Services `apply` wires; the optional ones (webServer, agents, workingDirectory, connection) use `ctx.get`. */
export const inject = ['sessionProjections', 'systemPrompt', 'sandboxPolicy']

/**
 * Register the Host half.
 * @param ctx - host plugin context carrying the projection registry, the prompt
 *   assembler and the sandbox policy.
 */
export function apply(ctx: Context): void {
  // Registration is awaitable and may fail after the synchronous call; report
  // instead of leaving a floating rejection. A failure only costs the sidebar
  // its finer timestamps — rows then fall back to the Host `updatedAt`.
  void Promise.resolve(ctx.sessionProjections.register(activityProjectionDefinition))
    .catch((error: unknown) => {
      console.warn('workspace-sidebar: activity projection registration failed:', error)
    })

  /** Diagnostics: console only; a broken config file must never take the sidebar down. */
  const note = (source: string, error: unknown): void => {
    console.warn(`[workspace-sidebar] ${source}:`, error)
  }

  const store = createProfileStore(note)
  store.load()
  const runtime = createProfileRuntime(ctx, store, note)
  // 两个子代理运行时上下文与 AGENTS.md 闸门：注册与生命周期接线收在 subagent-context.ts，
  // 这里只在 agent 生命周期事件里转发。
  const subagentRuntime = installSubagentRuntime(ctx, runtime, note)

  // 附加目录的工作区指令：宿主的项目指令链以会话工作目录为界，工作组里与工作目录无包含
  // 关系的目录不在界内，由这里在首次触碰时补充（规则与预算口径见 host/instructions.ts）。
  const instructions = createInstructionSupplement({
    directoriesFor: session => {
      const profile = runtime.resolveFor(session)
      return profile === undefined ? [] : profileDirectories(profile)
    },
    cwdOf: session => runtime.workdirOf(session),
    note,
    budget: () => readHostInstructionBudget(ctx),
  })

  // 对外只读服务：会话绑定的工作组的目录集合 + 变更通知。消费方（把工作组的目录并进
  // command/skill 收集面的插件）按需 `ctx.inject` 等它出现；服务缺失时各自退化为
  // 只扫会话工作目录。只交解析结果，不暴露存取——绑定规则仍只有本插件一份。
  ctx.provide('workspaceGroups', runtime.groups())

  // worktree 面：git 全部由本插件自己跑（见 host/worktree.ts），这里提供会话视图、记录、
  // 清理与刷新动作，不引入外部 worktree 服务。
  const worktreeHost: WorktreeHost = {
    get: name => ctx.get(name),
    groupDirsOf: (sessionId) => {
      const profile = runtime.resolveFor({ id: sessionId })
      return profile === undefined ? undefined : profileDirectories(profile)
    },
    groupEntriesOf: (sessionId) => {
      const profile = runtime.resolveFor({ id: sessionId })
      if (profile === undefined) return undefined
      return [
        { alias: profile.rootAlias, path: profile.root },
        ...profile.extras.map(extra => ({ alias: extra.alias, path: extra.path })),
      ]
    },
    groupNameOf: sessionId => runtime.resolveFor({ id: sessionId })?.name,
    cwdOf: session => runtime.workdirOf(session as { id?: unknown; header?: { cwd?: unknown } | null }),
    refresh: session => runtime.refresh(session as { id?: unknown; header?: { cwd?: unknown } | null }),
    worktreeOf: sessionId => runtime.worktreeOf(sessionId),
    worktreeOwnersOf: (path) => {
      const records = runtime.state().worktrees ?? {}
      return Object.entries(records)
        .filter(([, record]) => {
          const checkouts = [...record.primary === null ? [] : [record.primary], ...record.extras]
          return checkouts.some(entry => insideDirectory(entry.path, path) && insideDirectory(path, entry.path))
        })
        .map(([sessionId]) => sessionId)
    },
    primaryDirOf: (sessionId, session) => {
      // 绑定记录缺失主目录或值已失效时用组默认主目录；未绑定才退到工作区和会话头。
      const main = runtime.mainDirOf(sessionId)
      if (main !== undefined) return main
      const workspace = runtime.workspaceOf(sessionId)
      if (workspace !== undefined) return workspace
      const recorded = session?.header?.cwd
      return typeof recorded === 'string' && recorded !== '' ? recorded : undefined
    },
    recordWorktree: (sessionId, record) => runtime.setWorktree(sessionId, record),
    forgetWorktree: sessionId => runtime.setWorktree(sessionId, null),
    worktreeDirectoryOf: () => runtime.state().worktree.directory,
    worktreeDepthOf: () => runtime.state().worktree.depth,
  }

  // 每次装配前把会话的 worktree 记录与磁盘对账：主检出被外部删掉就把 cwd 切回源目录
  // 并在上下文留一行提示（要再进就重新调用 session_worktree）；附加检出被删只从记录里
  // 摘掉——它们不影响 cwd，也不需要通知模型。
  const missingNotices = new Map<string, string>()
  const retireMissingWorktree = async (agent: AgentLike | undefined): Promise<void> => {
    const session = agent?.session
    const sessionId = typeof session?.id === 'string' ? session.id : ''
    if (session === undefined || session === null || sessionId === '') return
    const record = runtime.worktreeOf(sessionId)
    if (record === undefined) return
    const extras = record.extras.filter(extra => existsSync(extra.path))
    const livePrimary = record.primary !== null && existsSync(record.primary.path)
    if (livePrimary && extras.length === record.extras.length) return
    if (record.primary !== null && !livePrimary) {
      const workingDirectory = ctx.get('workingDirectory') as {
        set?: (agent: unknown, path: string, signal?: AbortSignal) => Promise<unknown>
      } | undefined
      try {
        await workingDirectory?.set?.(agent, record.primary.source)
      } catch (error) {
        note('worktree 检出消失后切回源目录', error)
      }
      runtime.setWorktree(sessionId, extras.length === 0 ? null : {
        primary: null,
        createdAt: record.createdAt,
        extras,
      })
      runtime.refresh(session)
      missingNotices.set(
        sessionId,
        `worktree 已退出：主检出 ${record.primary.path}（分支 ${record.primary.branch}）不存在了，会话已切回源目录 ${record.primary.source}；需要时重新调用 session_worktree 创建。`,
      )
      note('worktree 检出消失', new Error(record.primary.path))
      return
    }
    runtime.setWorktree(sessionId, extras.length === 0 && !livePrimary ? null : { ...record, extras })
    runtime.refresh(session)
  }

  // 会话工具：跨会话召回（只读）与跨工作区/工作组创建。`tools` 不写进静态 inject（精简组合
  // 与单测假 ctx 可能没有），经子 fiber 等它出现再注册；服务未到时其余功能照常。
  ctx.inject(['tools'], (sctx: Context) => {
    const tools = sctx.get('tools') as { register?: (definition: unknown) => () => void } | undefined
    if (typeof tools?.register === 'function') {
      const host = { get: (name: string) => ctx.get(name) }
      // 创建类三工具共用一节目录 guidance（预设/档位/具名配置只注入一次、预设缓存一份）：
      // 同一对象注入三个工厂，宿主对同名 section 只渲染一节，正文按在场工具分支拼行。
      const sessionCatalogGuidance = createSessionCatalogGuidance({
        get: (name: string) => ctx.get(name),
        subagents: () => runtime.state().subagents,
      })
      // 限流配置每次判定现取：表单保存后下一次发送立即按新值计算，重载清零。
      const limiter = createSendLimiter(() => runtime.state().messaging)
      const disposers = [
        tools.register(createRecallTool(host)),
        tools.register(createSessionListTool(host)),
        tools.register(createSessionStatusTool(host)),
        tools.register(createSessionSendTool({
          ...host,
          checkLimit: (from, to) => limiter.check(from, to),
        })),
        tools.register(createSessionWorktreeTool(worktreeHost)),
        tools.register(createSessionCreateTool({
          ...host,
          sessionCatalogGuidance,
          workgroups: {
            state: () => runtime.state(),
            bind: (sessionId, profileId, mainDir) => runtime.bind(sessionId, profileId, mainDir, { strictMainDir: true }),
          },
          worktree: (sessionId, request, signal) => worktreeIntoMany(worktreeHost, sessionId, {
            sources: request.source === undefined ? [] : [request.source],
            name: request.name,
          }, { signal }),
        })),
        tools.register(createSubagentCreateTool({
          get: (name) => ctx.get(name),
          sessionCatalogGuidance,
          subagents: () => runtime.state().subagents,
          rememberSession: (sessionId, record) => { runtime.rememberSubagentSession(sessionId, record) },
          forgetSession: (sessionId) => { runtime.forgetSubagentSession(sessionId) },
          setSessionName: (sessionId, name) => { runtime.setSubagentSessionName(sessionId, name) },
        })),
        tools.register(createSessionReadTool({
          get: (name) => ctx.get(name),
          onSessionEvent: listener => ctx.on('session/event', ((...args: never[]) => {
            listener(args[0] as { id?: unknown } | null | undefined, args[1] as { type?: unknown; data?: unknown } | null | undefined)
          }) as never) as unknown as () => void,
          onAgentDisposed: listener => ctx.on('agent/disposed', ((...args: never[]) => {
            const agent = (args[0] as { agent?: { session?: { id?: unknown } | null } | null } | undefined)?.agent
            listener(agent ?? null)
          }) as never) as unknown as () => void,
          defaults: () => runtime.state().messaging,
        })),
        tools.register(createSessionStopTool(host)),
        tools.register(createSessionUpdateTool({ ...host, sessionCatalogGuidance })),
      ]
      sctx.effect(() => () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch (error) {
            note('session tools 卸载', error)
          }
        }
      }, 'workspace-mods: session tools')
    } else {
      note('tools', new Error('服务缺失，session_recall / session_list / session_status / session_send / session_worktree / session_create / session_spawn / session_read / session_stop / session_update 不注册'))
    }
  })

  // `@` 补全：宿主的 fileReferences 只索引会话工作目录，组里其余目录由本插件并入它的
  // list 结果。服务由 `file-reference-local` 提供（精简组合里可能没有），等它出现再装；
  // 未归属工作组的会话直接走宿主原逻辑。
  let completion: ReferenceCompletion | undefined
  ctx.inject(['fileReferences'], (sctx: Context) => {
    try {
      const service = sctx.get('fileReferences')
      if (service === undefined) {
        note('fileReferences', new Error('服务为空'))
        return
      }
      completion = createReferenceCompletion({
        scopeFor: session => runtime.completionRoots(session as SessionLike),
        note,
      })
      sctx.effect(() => completion?.install(service), 'workspace-sidebar: @ 补全')
    } catch (error) {
      note('fileReferences', error)
    }
  })

  // 工具结果与会话结束只标记索引陈旧：旧值继续应答、重建放后台（宿主同一取舍）。
  ctx.on('session/event', (...args: never[]) => {
    try {
      const event = args[1] as { type?: unknown } | undefined
      if (event?.type !== 'tool/result') return
      completion?.invalidate(args[0] as ReferenceSessionLike | undefined)
    } catch (error) {
      note('session/event', error)
    }
  })

  // Runtime context, not a system section: it materializes as a durable
  // user-role snapshot, so editing a profile never invalidates the cached
  // system prompt. `working-directory:current` is order 100 and the sandbox
  // policy 110; this sits between them.
  ctx.systemPrompt.context({
    name: PROFILE_CONTEXT_NAME,
    order: PROFILE_CONTEXT_ORDER,
    interpolate: false,
    text: (context) => {
      const session = (context.agent as AgentLike | undefined)?.session
      if (session === undefined || session === null) return ''
      const target = session as SessionLike
      // 工作组别名表之外再补一行 worktree 状态：别名表按工作组的目录渲染，看不出会话其实在各检出里。
      const parts = [runtime.contextFor(target), renderWorktreeContext(worktreeHost, target)]
      const sessionId = typeof target.id === 'string' ? target.id : ''
      const notice = sessionId === '' ? undefined : missingNotices.get(sessionId)
      if (notice !== undefined) {
        // 重新有了主检出后提示自动消失；没再进就一直留这一行——只剩附加检出（记录还在、
        // primary 为 null）同样算没再进：cwd 已经回到源目录，模型得知道。
        const record = runtime.worktreeOf(sessionId)
        if (record === undefined || record.primary === null) parts.push(notice)
        else missingNotices.delete(sessionId)
      }
      return parts.filter(part => part !== '').join('\n\n')
    },
  })

  // A created or resumed Session refreshes its writable roots here; the binding is
  // never derived from the directory (the client writes it explicitly). A resume
  // passes through too, which is why registration is not cached across it.
  ctx.on('agent/created', (...args: never[]) => {
    const payload = args[0] as { agent?: AgentLike } | undefined
    if (payload?.agent === undefined) return
    try {
      runtime.attach(payload.agent)
    } catch (error) {
      note('agent/created', error)
    }
    // 恢复的会话可能带着很久以前结算的索引（Host 进程内缓存）：先标陈旧，下一次查询
    // 旧值先答、后台重建。
    completion?.invalidate(payload.agent.session as ReferenceSessionLike | null | undefined)
    // 登记为「不注入 AGENTS.md」的子代理：在自身作用域注册闸门（resume 时重新注册）。
    subagentRuntime.onAgentCreated(payload.agent)
  })
  ctx.on('agent/disposed', (...args: never[]) => {
    const payload = args[0] as { agent?: AgentLike } | undefined
    if (payload?.agent === undefined) return
    const sessionId = payload.agent.session?.id
    // 会话没了，它的「检出已消失」提示也一并丢掉。
    if (typeof sessionId === 'string') {
      missingNotices.delete(sessionId)
    }
    subagentRuntime.onAgentDisposed(payload.agent)
    runtime.release(payload.agent)
    completion?.invalidate(payload.agent.session as ReferenceSessionLike | null | undefined)
  })

  // A `working_directory` change moves the workspace-write boundary; refresh
  // before assembly so this request's sandbox-policy text and writable roots
  // reflect the new directory. Prepend + global is the only way to intercept a
  // scope-filtered assemble: a listener only receives the scopes it overlaps.
  ctx.on('system-prompt/assemble', async (_assembly: unknown, context: { agent?: AgentLike | null }, next: () => unknown) => {
    const session = context?.agent?.session
    if (session !== undefined && session !== null) {
      // 检出被外部删掉时先退出模式，最后刷可写根。
      try {
        await retireMissingWorktree(context.agent ?? undefined)
      } catch (error) {
        note('worktree 检出检查', error)
      }
      try {
        runtime.refresh(session as SessionLike)
      } catch (error) {
        note('system-prompt/assemble', error)
      }
    }
    return next()
  }, { prepend: true, global: true })

  // 归档清理：只删干净、且没有别的会话在用的检出，分支保留。归档事件在注册表写队列里
  // 派发，监听器只登记工作；真正的 git 操作放到下一拍，不拖慢归档。
  ctx.on('workspace/session-archived', (...args: never[]) => {
    const payload = args[0] as { sessionId?: unknown } | undefined
    const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : ''
    if (sessionId === '') return
    setImmediate(() => {
      worktreeReclaim(worktreeHost, sessionId).then((result) => {
        if (result.status === 'failed') note('worktree 归档清理', new Error(result.reason ?? 'failed'))
      }, (error: unknown) => {
        note('worktree 归档清理', error)
      })
    })
  })

  // webServer attaches late; wait for it through inject rather than reading it
  // at apply time. Without it the config panel is unavailable, but the prompt
  // context and the writable roots keep working from the state file.
  ctx.inject(['webServer'], (sctx: Context) => {
    try {
      const web = sctx.get('webServer') as { register?: (route: { kind: string; path: string; handler: unknown }) => unknown } | undefined
      if (web?.register === undefined) {
        note('webServer', new Error('webServer 没有 register'))
        return
      }
      const routes = createRoutes(ctx, runtime, note, {
        info: sessionId => worktreeInfo(worktreeHost, sessionId),
        create: (sessionId, request) => worktreeIntoMany(worktreeHost, sessionId, request),
        restore: sessionId => worktreeRestore(worktreeHost, sessionId),
      })
      const disposeNew = web.register({ kind: 'exact', path: PROFILE_ROUTE, handler: routes.handleProfiles })
      const disposeLegacy = web.register({ kind: 'exact', path: LEGACY_PROFILE_ROUTE, handler: routes.handleProfiles })
      sctx.effect(() => () => {
        for (const dispose of [disposeNew, disposeLegacy]) {
          try {
            ;(dispose as () => void)()
          } catch (error) {
            note('route dispose', error)
          }
        }
      }, 'workspace-sidebar: profile routes')
    } catch (error) {
      note('webServer', error)
    }
  })

  // 触碰只记账，真正的发现与注入在 pre-step：那时的批次才是本请求的内容，而且
  // 一次步骤内的多个触碰会合并成一条消息（与宿主 agent-instructions 同一时机）。
  ctx.on('tools/result', (...args: never[]) => {
    try {
      const exec = args[0] as {
        name?: unknown
        arguments?: unknown
        agent?: InstructionAgentLike
        signal?: AbortSignal
      } | undefined
      const result = args[1] as { isError?: unknown } | undefined
      if (exec === undefined || exec.agent === undefined) return
      if (result?.isError === true || exec.signal?.aborted === true) return
      if (!isFileTouchTool(exec.name)) return
      const path = filePathOf(exec)
      if (path === undefined) return
      instructions.touch(exec.agent, path)
    } catch (error) {
      note('tools/result 指令补充', error)
    }
  })

  ctx.on('agent/pre-step', async (
    payload: {
      agent?: InstructionAgentLike
      messages: readonly unknown[]
      step: number
      signal: AbortSignal
    },
    next: () => Promise<{ kind: 'reject' } | { kind: 'enter'; messages: readonly unknown[]; startsRequestSeries?: true }>,
  ) => {
    const decision = await next()
    if (payload.agent === undefined) return decision
    let composed
    try {
      composed = await instructions.compose(payload.agent, payload.signal)
    } catch (error) {
      note('agent/pre-step 指令补充', error)
      return decision
    }
    if (composed === undefined) return decision
    // reject 与 no-step turn 不消费待处理项：与宿主一样，留到真正进入步骤时再结算。
    if (decision.kind === 'reject') return decision
    if (payload.step === 1 && decision.messages.length === 0) return decision
    composed.commit()
    if (composed.message === undefined) return decision
    const lastClaimed = decision.messages.findLastIndex(message => payload.messages.includes(message))
    const messages = decision.messages.toSpliced(lastClaimed + 1, 0, composed.message as never)
    return { ...decision, messages }
  })

  ctx.effect(() => () => store.flush(), 'workspace-sidebar: profile store flush')
}
