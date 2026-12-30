/**
 * 子代理运行时上下文、AGENTS.md 闸门与它们的 Host 接线。
 *
 * 两个独立运行时上下文（`systemPrompt.context`）：
 * - `workspace-mods:subagent-identity`：创建时登记的注入身份（custom 原文；auto 带描述正文时
 *   组装 `你是{name}：{正文}`，无正文的存量 auto 走确定性模板；none 不注入）。宿主
 *   `subagent:identity`、`subagent:delegation` 原样保留，本上下文只做补充；
 * - `workspace-mods:subagent-profile`：使用说明，列出具名配置、实际生效预设/模型/思考等级、
 *   AGENTS.md 是否注入与当前档位。
 * 两者都按 `context.agent.session.id` 查会话登记，非登记会话返回空串；注册为 `required: true`
 * 以便在 `includeRuntimeContext:false` 与压缩后仍保留（空文本会被宿主的上下文渲染过滤）。
 * 接线收在本模块，`index.ts` 只在 `agent/created` / `agent/disposed` 转发事件并负责断连。
 *
 * AGENTS.md 闸门按消息来源 kind 整体剔除：宿主 `agent-instructions` 与本插件附加目录的
 * `workspace-sidebar-instructions` 都算工作区指令（设计里「不注入 AGENTS.md」的口径包含两者）。
 * @module host/subagent-context
 */
import {
  renderAutoIdentity,
  type SubagentSessionRecord,
} from '../subagent-config.ts'

/** 身份说明运行时上下文名。 */
export const SUBAGENT_IDENTITY_CONTEXT = 'workspace-mods:subagent-identity'
/** 使用说明运行时上下文名。 */
export const SUBAGENT_PROFILE_CONTEXT = 'workspace-mods:subagent-profile'
/**
 * 宿主 `SUBAGENT_DELEGATION` 顺序读不到时的兜底值（宿主默认该上下文排在 120 附近）；
 * 两个补充上下文分别 +1 / +2 紧随其后，业务上不依赖这个绝对数值。
 */
export const SUBAGENT_DELEGATION_ORDER_FALLBACK = 120

/** 被 AGENTS.md 闸门剔除的来源 kind；两个来源一起关。 */
export const AGENTS_MD_SOURCE_KINDS: readonly string[] = [
  'agent-instructions',
  'workspace-sidebar-instructions',
]

/** 一条消息的来源 kind（允许消息形状不完整）。 */
export interface SourceLike {
  readonly source?: { readonly kind?: unknown } | null
}

/**
 * 过滤掉工作区指令来源的消息；其它消息原样保留。
 * @param messages - 本轮准入消息（pre-step decision 的 messages）。
 * @returns 过滤后的新数组。
 */
export function filterAgentsMdMessages<T extends SourceLike>(messages: readonly T[]): T[] {
  return messages.filter((message) => {
    const kind = message?.source?.kind
    return typeof kind !== 'string' || !AGENTS_MD_SOURCE_KINDS.includes(kind)
  })
}

/**
 * 渲染一条登记的初始身份说明文本。
 * @param record - 子代理会话登记。
 * @param name - 当前子代理名（优先宿主 namesOf，其次登记名，再退会话 id）。
 * @returns `none` 返回空串；`custom` 返回创建时复制的文本（上下文提示自定义/工具 identity 原文直注）；
 *   `auto` 带正文（使用描述信息）时组装 `你是{name}：{正文}`（正文为空只留名字）、无正文的存量登记走确定性模板。
 */
export function identityContextText(record: SubagentSessionRecord, name: string): string {
  const identity = record.identity
  if (identity.mode === 'none') return ''
  if (identity.mode === 'custom') return (identity.text ?? '').trim()
  if (identity.text !== undefined) {
    const body = identity.text.trim()
    return body === '' ? `你是${name}` : `你是${name}：${body}`
  }
  return renderAutoIdentity(name, record.configName)
}

/** 使用说明的输入。 */
export interface SubagentProfileContextInput {
  readonly record: SubagentSessionRecord
  readonly sessionId: string
  readonly name: string
  /** 实际生效的 preset（会话头 `agentPreset`）；拿不到用 null 表示继承父会话。 */
  readonly preset: string | null
  /** 当前 step 生效的模型选择；拿不到用 null 表示继承父会话。 */
  readonly route: { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string } | null
  /** 档位服务是否可用（协议匹配）。 */
  readonly profileServiceAvailable: boolean
  /** 当前指派的档位名；未指派为 null。 */
  readonly profileName: string | null
}

/**
 * 渲染子代理使用说明文本（运行时上下文快照）。
 * @param input - 当前生效值。
 * @returns 给模型看的多行说明。
 */
export function renderSubagentProfileContext(input: SubagentProfileContextInput): string {
  const { record, name, sessionId, preset, route } = input
  const provider = route?.provider
  const model = route?.model
  const routeText = typeof provider === 'string' && provider !== '' && typeof model === 'string' && model !== ''
    ? `${provider}/${model}（思考等级：${typeof route?.reasoningEffort === 'string' && route.reasoningEffort !== '' ? route.reasoningEffort : '模型默认'}）`
    : '继承父会话'
  const profileText = !input.profileServiceAvailable
    ? '档位服务不可用'
    : input.profileName !== null && input.profileName !== ''
      ? input.profileName
      : '未指派'
  return [
    '子代理运行信息（由 workspace-mods 在创建时登记）：',
    `- 子代理名称：${name || record.name || sessionId}`,
    `- 具名配置：${record.configName ?? '未使用'}`,
    `- 生效预设：${preset !== null && preset !== '' ? preset : '继承父会话'}`,
    `- 生效模型：${routeText}`,
    `- AGENTS.md 注入：${record.injectAgentsMd ? '注入' : '不注入'}`,
    `- 档位：${profileText}`,
  ].join('\n')
}

/** `installSubagentRuntime` 需要的最小宿主面。 */
export interface SubagentWiringContext {
  readonly systemPrompt: {
    context(definition: Record<string, unknown>): unknown
  }
  get(service: string): unknown
  effect?(execute: () => () => void, label?: string): unknown
}

/** 读取会话登记的最小运行时面。 */
export interface SubagentWiringRuntime {
  subagentSessionOf(sessionId: string): SubagentSessionRecord | undefined
}

/** 接线面：由 `index.ts` 在 agent 生命周期事件里转发。 */
export interface SubagentRuntimeWiring {
  /** 新创建或 resume 的 agent：登记为不注入 AGENTS.md 时挂闸门。 */
  onAgentCreated(agent: AgentLikeForWiring): void
  /** agent 销毁：撤掉该会话的闸门。 */
  onAgentDisposed(agent: AgentLikeForWiring | undefined): void
}

/** 接线用到的最小 Agent 形状（session.id 与 agent.ctx.on）。 */
export interface AgentLikeForWiring {
  readonly session?: { readonly id?: unknown } | null
  readonly ctx?: {
    readonly on?: (name: string, listener: (...args: never[]) => unknown, options?: { prepend?: boolean }) => unknown
    readonly systemPrompt?: {
      section?: (definition: Record<string, unknown>) => unknown
      getSectionOrder?: (name: string) => unknown
    }
  } | null
  readonly options?: Record<string, unknown> | null
}

/**
 * 注册两个子代理运行时上下文并管理 AGENTS.md 闸门。
 *
 * 注册为 `required: true` 以便 `includeRuntimeContext:false` 与压缩后仍保留；两个上下文
 * 按会话登记求值、非登记返回空串。闸门只在登记且 `injectAgentsMd === false` 时在 agent
 * 作用域 `agent/pre-step` 以 `prepend: true` 挂上，resume 由 `agent/created` 重新挂。
 * @param ctx - Host 上下文（systemPrompt.context 注册点）。
 * @param runtime - 读取会话登记。
 * @param note - 诊断记录。
 * @returns 生命周期转发面。
 */
export function installSubagentRuntime(
  ctx: SubagentWiringContext,
  runtime: SubagentWiringRuntime,
  note: (source: string, error: unknown) => void,
): SubagentRuntimeWiring {
  const readOrder = (): number => {
    try {
      const getContextOrder = (ctx.systemPrompt as { getContextOrder?: (name: string) => unknown }).getContextOrder
      if (typeof getContextOrder === 'function') {
        const order = getContextOrder.call(ctx.systemPrompt, 'SUBAGENT_DELEGATION')
        if (typeof order === 'number' && Number.isFinite(order)) return order
      }
    } catch (error) {
      note('subagent context order', error)
    }
    return SUBAGENT_DELEGATION_ORDER_FALLBACK
  }
  const subagentContextBase = readOrder()

  function subagentNameOf(agent: unknown, sessionId: string, recordName: string | undefined): string {
    try {
      const service = ctx.get('subagents') as { namesOf?: (target: unknown) => { self?: unknown } | null | undefined } | undefined
      const names = service?.namesOf?.(agent)
      if (typeof names?.self === 'string' && names.self !== '') return names.self
    } catch (error) {
      // 离线/独立打开历史子代理时宿主 rootOf 必抛 UNAUTHORIZED,属预期状态,静默回退到登记名。
      const code = (error as { code?: unknown } | null)?.code
      if (code !== 'UNAUTHORIZED') note('subagent names', error)
    }
    return typeof recordName === 'string' && recordName !== '' ? recordName : sessionId
  }

  ctx.systemPrompt.context({
    name: SUBAGENT_IDENTITY_CONTEXT,
    order: subagentContextBase + 1,
    interpolate: false,
    required: true,
    text: (context: { agent?: AgentLikeForWiring }) => {
      const agent = context.agent
      const sessionId = typeof agent?.session?.id === 'string' ? agent.session.id : ''
      if (sessionId === '') return ''
      const record = runtime.subagentSessionOf(sessionId)
      if (record === undefined) return ''
      return identityContextText(record, subagentNameOf(agent, sessionId, record.name))
    },
  })

  ctx.systemPrompt.context({
    name: SUBAGENT_PROFILE_CONTEXT,
    order: subagentContextBase + 2,
    interpolate: false,
    required: true,
    text: (context: {
      agent?: AgentLikeForWiring & { readonly session?: { readonly id?: unknown; readonly header?: { readonly agentPreset?: unknown } | null } | null }
      modelSelection?: { readonly provider?: unknown; readonly model?: unknown; readonly reasoningEffort?: unknown } | null
    }) => {
      const agent = context.agent
      const session = agent?.session
      const sessionId = typeof session?.id === 'string' ? session.id : ''
      if (sessionId === '') return ''
      const record = runtime.subagentSessionOf(sessionId)
      if (record === undefined) return ''
      const header = session?.header
      const preset = typeof header?.agentPreset === 'string' && header.agentPreset !== '' ? header.agentPreset : null
      const selection = context.modelSelection
      const options = agent?.options
      const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)
      const provider = textOf(selection?.provider) ?? textOf(options?.['provider'])
      const model = textOf(selection?.model) ?? textOf(options?.['model'])
      const effort = textOf(selection?.reasoningEffort) ?? textOf(options?.['reasoningEffort'])
      const route = provider !== undefined && model !== undefined
        ? { provider, model, ...(effort === undefined ? {} : { reasoningEffort: effort }) }
        : null
      let profileServiceAvailable = false
      let profileName: string | null = null
      try {
        const profiles = ctx.get('sessionContextProfiles') as {
          protocolVersion?: unknown
          currentProfileOf?: (id: string) => { name?: unknown } | null | undefined
        } | undefined
        if (profiles?.protocolVersion === 1 && typeof profiles.currentProfileOf === 'function') {
          const current = profiles.currentProfileOf(sessionId)
          // 查询抛错时保持 available=false，避免把「服务坏了」显示成「未指派」。
          profileServiceAvailable = true
          if (current !== null && current !== undefined && typeof current.name === 'string' && current.name !== '') {
            profileName = current.name
          }
        }
      } catch (error) {
        note('subagent profile context', error)
      }
      return renderSubagentProfileContext({
        record,
        sessionId,
        name: subagentNameOf(agent, sessionId, record.name),
        preset,
        route,
        profileServiceAvailable,
        profileName,
      })
    },
  })

  const subagentGates = new Map<string, { agent: AgentLikeForWiring; dispose: () => void }>()

  function releaseSubagentGate(agent?: AgentLikeForWiring | null, knownSessionId?: string): void {
    const sessionId = knownSessionId ?? (typeof agent?.session?.id === 'string' ? agent.session.id : '')
    if (sessionId === '') return
    const existing = subagentGates.get(sessionId)
    if (existing === undefined) return
    if (agent !== undefined && agent !== null && existing.agent !== agent) return
    subagentGates.delete(sessionId)
    try {
      existing.dispose()
    } catch (error) {
      note('subagent gate dispose', error)
    }
  }

  function ensureSubagentGate(agent: AgentLikeForWiring, sessionId: string): void {
    const existing = subagentGates.get(sessionId)
    if (existing !== undefined && existing.agent === agent) return
    if (existing !== undefined) releaseSubagentGate(existing.agent, sessionId)
    const agentCtx = agent.ctx
    if (typeof agentCtx?.on !== 'function') {
      note('subagent gate', new Error('agent.ctx.on 不可用'))
      return
    }
    try {
      const dispose = agentCtx.on('agent/pre-step', (async (...args: never[]) => {
        const payload = args[0] as { signal?: AbortSignal } | undefined
        const next = args[1] as () => Promise<{ kind?: unknown; messages?: unknown }>
        const decision = await next()
        if (payload?.signal?.aborted || decision?.kind === 'reject' || !Array.isArray(decision?.messages)) return decision
        const messages = decision.messages as SourceLike[]
        const filtered = filterAgentsMdMessages(messages)
        return filtered.length === messages.length ? decision : { ...decision, messages: filtered }
      }) as never, { prepend: true })
      if (typeof dispose === 'function') {
        subagentGates.set(sessionId, { agent, dispose: dispose as () => void })
      }
    } catch (error) {
      note('subagent gate', error)
    }
  }

  ctx.effect?.(() => () => {
    for (const sessionId of [...subagentGates.keys()]) releaseSubagentGate(undefined, sessionId)
  }, 'workspace-mods: subagent gates')

  return {
    onAgentCreated(agent) {
      const sessionId = typeof agent.session?.id === 'string' ? agent.session.id : ''
      if (sessionId === '') return
      const record = runtime.subagentSessionOf(sessionId)
      if (record !== undefined && record.injectAgentsMd === false) ensureSubagentGate(agent, sessionId)
    },
    onAgentDisposed(agent) {
      const sessionId = agent?.session?.id
      if (typeof sessionId === 'string') releaseSubagentGate(agent, sessionId)
    },
  }
}
