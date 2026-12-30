/**
 * 把工作组其余目录与配置的 `@` 匹配目录并进宿主的 `@` 补全（Host 侧）。
 *
 * 宿主的 `fileReferences` 是「一个 agent 一棵 cwd 索引」的服务：协作面
 * （`docs/subsystems/session-reference.md` 的 `ctx.fileReferences`）只有 `list`，
 * 没有「加根」的入口；同名服务也不能由第二个插件重新 provide（cordis 对已注册的
 * 服务直接抛 `service "…" has been registered at …`）。所以这里**包装**现有服务实例的
 * `list`：先跑宿主自己的结果，再并上工作组目录与匹配目录的候选，任一侧失败只丢那一侧。
 *
 * 服务实例经 `ctx.get` 拿到的是 cordis 的 traceable proxy（每次访问新建一个，`ctx`
 * 与拦截元数据由它转发），所以方法必须落到 proxy 背后的真实实例上，否则下一次
 * `ctx.get` 读不到——真实实例用 `Symbol.for('cordis.original')` 取（cordis 自己的
 * `symbols.original`，见 checkout `vendor/cordis/src/utils.ts`）。还原时只在我们的包装
 * 仍然在位时写回，避免把别人（或宿主的下一版）盖上去的方法抹掉。
 *
 * 失败隔离不是防御性洁癖：`@` 补全是每敲一个字符跑一次的路径，工作组的目录被删、权限不足、
 * 盘符掉线都可能发生，不能让工作目录内的补全跟着一起消失。
 *
 * 索引按补全范围缓存（cwd、工作组目录与匹配目录都算范围；绑定同一工作组的多个会话共享一棵），作废只标记：旧值继续应答、
 * 重建放后台，与宿主 `WorkspaceFileSearch` 同一取舍——把整棵重扫挡在光标前，是每个
 * `tool/result` 之后都要付一次的代价。调用方取消只放弃自己的等待，不打断扫描。
 * @module host/reference-completion
 */
import {
  candidateKey, isAbsoluteQuery, listAbsoluteDirectory, listRootTopLevel, matchesPathSegments,
  matchesReference, rankPathSegments, rankReferences, REFERENCE_MAX_RESULTS, scanRoots,
  type ReferenceCandidate, type ScanRoot, type ScannedCandidate,
} from './reference-index.ts'
import { DEFAULT_REFERENCE } from '../reference-config.ts'
import type { NoteFn } from './state-store.ts'

/** 会话的最小面（与 `runtime.ts` 的 `SessionLike` 同形，独立声明避免模块互相依赖）。 */
export interface ReferenceSessionLike {
  readonly id?: unknown
  readonly header?: { readonly cwd?: unknown } | null
}

/** Agent 的最小面。 */
export interface ReferenceAgentLike {
  readonly session?: ReferenceSessionLike | null
}

/** 该会话的补全范围：工作目录（宿主自己负责）、组里其余目录与配置的匹配目录（本模块负责）。 */
export interface ReferenceScope {
  readonly cwd?: string
  /** 绝对路径，顺序即配置顺序；已排除落在工作目录里的目录。 */
  readonly roots: readonly string[]
  /**
   * 配置的 `@` 匹配目录（`reference-config.ts` 的 `directories` 解析到 cwd 与各条工作组目录
   * 之后的绝对路径）：可以落在工作目录里，根路径自身以 `.` 开头的段不算隐藏。
   */
  readonly matchRoots?: readonly string[]
  /** 每个搜索根最多收录的条目数；省略时用配置默认值。 */
  readonly maxEntries?: number
  /** 按当前索引搜不到结果时忽略每目录预算继续搜索；省略时用配置默认值。 */
  readonly unlimitedOnEmpty?: boolean
  /** 把含 `/` 的相对查询按路径段拆开模糊匹配；省略时用配置默认值。 */
  readonly slashAsSeparator?: boolean
}

/** 包装所需的宿主能力。 */
export interface ReferenceCompletionOptions {
  /** 解析某个会话的补全范围；未归属工作组时返回空 `roots`（`matchRoots` 仍按 cwd 解析）。 */
  scopeFor(session: ReferenceSessionLike): ReferenceScope
  note: NoteFn
}

/** 包装面：装到宿主服务上，以及按会话标记索引陈旧。 */
export interface ReferenceCompletion {
  /**
   * 包装一个 `fileReferences` 服务实例并返回还原函数。
   * @param service - `ctx.get('fileReferences')` 的返回值（proxy 或真实实例均可）。
   * @returns 还原函数；服务形状不认识时是空函数。
   */
  install(service: unknown): () => void
  /** 标记该会话所属补全范围的索引陈旧（工具结果落盘、会话创建/恢复、会话结束）；旧值继续应答。 */
  invalidate(session: ReferenceSessionLike | null | undefined): void
}

/** 索引缓存的条目上限：按补全范围缓存，数量只随工作组变化，与打开过的会话数无关。 */
const MAX_CACHED_SCOPES = 64

/** 一棵已结算的索引；作废后继续应答，直到后台重建完成。 */
interface SettledIndex {
  /** 候选（带默认隐藏标记）。 */
  readonly entries: readonly ScannedCandidate[]
  /** 扫描开始时观察到的作废代数；低于当前代数说明扫描期间被标记过。 */
  readonly startedAt: number
  /** 本次扫描是否有根触及单目录条目预算（被截断）；空结果兜底只在这时才需要重扫。 */
  readonly truncated: boolean
}

/**
 * 一个补全范围的索引缓存：已结算条目 + 一次共享重建。
 *
 * 与宿主 `WorkspaceFileSearch` 同一取舍：作废只加计数、不丢旧值，下一次查询先用旧值
 * 应答、重建放后台。没有 TTL：工作组里由外部程序改动的目录要等同一补全范围内任一会话的
 * `tool/result`，或会话创建/恢复的标记才可见，与宿主对非本会话改动的处理一致。
 */
interface ScopeIndex {
  /** 已结算条目；作废不清理它。 */
  settled: SettledIndex | undefined
  /** 进行中的共享重建；调用方取消只放弃自己的等待。 */
  building: Promise<SettledIndex> | undefined
  /** 重建的取消边界（淘汰时中止；卸载不打断在途扫描，它结算后随缓存一起被丢弃）。 */
  controller: AbortController | undefined
  /** 作废代数（宿主 `WorkspaceFileSearch` 的 `invalidations`）。 */
  invalidations: number
}

/** cordis 暴露真实服务实例的符号（`symbols.original`）。 */
const CORDIS_ORIGINAL = Symbol.for('cordis.original')

type ReferenceService = Record<string, unknown> & {
  list?: (agent: never, query: string, signal: AbortSignal) => Promise<readonly unknown[]>
}

/**
 * 创建 `fileReferences.list` 的包装器。
 * @param options - 范围解析与诊断。
 * @returns 包装面。
 */
export function createReferenceCompletion(options: ReferenceCompletionOptions): ReferenceCompletion {
  const cache = new Map<string, ScopeIndex>()

  /** 丢掉一个补全范围的索引（淘汰时中止它正在跑的扫描）。 */
  const drop = (key: string, reason: string): void => {
    const record = cache.get(key)
    if (record === undefined) return
    record.controller?.abort(new Error(reason))
    cache.delete(key)
  }

  /** 取或建一条范围索引；超出上限时按插入序淘汰最旧一条。 */
  const recordFor = (key: string): ScopeIndex => {
    const existing = cache.get(key)
    if (existing !== undefined) return existing
    if (cache.size >= MAX_CACHED_SCOPES) {
      const oldest = cache.keys().next()
      if (!oldest.done) drop(oldest.value, 'reference index evicted')
    }
    const created: ScopeIndex = { settled: undefined, building: undefined, controller: undefined, invalidations: 0 }
    cache.set(key, created)
    return created
  }

  /**
   * 开始（或复用）一次共享重建；结算时记下开始那一刻的作废代数。
   * @param record - 该范围的索引缓存。
   * @param scope - 本次的补全范围。
   * @returns 这次扫描的 promise，所有调用方共享。
   */
  const rebuild = (record: ScopeIndex, scope: ReferenceScope): Promise<SettledIndex> => {
    if (record.building !== undefined) return record.building
    // 代数只增不减：扫描期间被再次标记时，结算出的 `startedAt` 仍低于当前代数，
    // 下一次查询会自然再建一次，不需要在这里丢结果（宿主同一处理）。
    const startedAt = record.invalidations
    const controller = new AbortController()
    record.controller = controller
    const includeCwd = scope.slashAsSeparator ?? DEFAULT_REFERENCE.slashAsSeparator
    let truncated = false
    const building = scanRoots(scanRootsOf(scope, includeCwd), {
      cwd: scope.cwd,
      signal: controller.signal,
      maxEntries: scope.maxEntries ?? DEFAULT_REFERENCE.maxEntries,
      onLimit: () => { truncated = true },
    }).then((entries) => {
      const settled: SettledIndex = { entries, startedAt, truncated }
      record.settled = settled
      return settled
    })
    record.building = building
    const clear = (): void => {
      if (record.building === building) {
        record.building = undefined
        record.controller = undefined
      }
    }
    void building.then(clear, clear)
    return building
  }

  /**
   * 取一棵范围的索引：首次查询等共享重建；之后永远先用旧值应答，陈旧时把重建放后台。
   * @param scope - 本次的补全范围。
   * @param signal - 调用方取消只放弃自己的等待，不打断共享扫描。
   * @returns 已结算的索引（候选 + 作废代数 + 是否被单目录预算截断）。
   */
  const indexFor = (scope: ReferenceScope, signal: AbortSignal): Promise<SettledIndex> => {
    // 键只看范围：同范围的查询本来就是同一棵树，有没有会话身份都一样。
    const record = recordFor(scopeKeyOf(scope))
    const settled = record.settled
    if (settled === undefined) return waitForIndex(rebuild(record, scope), signal)
    // 被标记陈旧时旧值先答、重建放后台：整棵重扫不挡光标。
    if (settled.startedAt < record.invalidations) {
      void rebuild(record, scope).catch(() => {})
    }
    return Promise.resolve(settled)
  }

  /**
   * 空结果兜底搜索：忽略每个搜索根的条目预算继续按广度优先扫，收满一屏匹配或真的穷尽即停。
   * 调用方只在受限索引零结果、该索引确实触及过预算且开关打开时走到这里；取消跟随本次查询的 signal。
   */
  const searchBeyondBudget = async (
    scope: ReferenceScope,
    query: string,
    slash: boolean,
    signal: AbortSignal,
  ): Promise<readonly ReferenceCandidate[]> => {
    const includeCwd = scope.slashAsSeparator ?? DEFAULT_REFERENCE.slashAsSeparator
    const roots = scanRootsOf(scope, includeCwd)
    if (roots.length === 0) return []
    let found = 0
    const matches = slash ? matchesPathSegments : matchesReference
    const entries = await scanRoots(roots, {
      cwd: scope.cwd,
      signal,
      maxEntries: Number.POSITIVE_INFINITY,
      stopWhen: (candidate) => {
        if (!matches(candidate, query)) return false
        found += 1
        return found >= REFERENCE_MAX_RESULTS
      },
    })
    return slash
      ? rankPathSegments(entries, query, REFERENCE_MAX_RESULTS)
      : rankReferences(entries, query, REFERENCE_MAX_RESULTS)
  }

  /**
   * 工作组的目录这一侧：空查询列第一层，绝对路径查询列该目录；相对查询带 `/` 且
   * `slashAsSeparator` 打开时按路径段拆开模糊匹配（含 cwd 索引），否则带 `/` 交宿主；
   * 其余裸片段模糊搜。受限索引零结果且 `unlimitedOnEmpty` 打开时走无预算兜底搜索。
   */
  const extraCandidates = async (
    agent: ReferenceAgentLike | undefined,
    query: string,
    signal: AbortSignal,
  ): Promise<readonly ReferenceCandidate[]> => {
    signal.throwIfAborted()
    const session = agent?.session
    if (session === undefined || session === null) return []
    const scope = options.scopeFor(session)
    const configuredRoots = scanRootsOf(scope)
    const normalized = query.replaceAll('\\', '/')
    if (normalized === '') {
      if (configuredRoots.length === 0) return []
      return listRootTopLevel(configuredRoots, signal, scope.cwd)
    }
    if (isAbsoluteQuery(normalized)) {
      if (configuredRoots.length === 0) return []
      return listAbsoluteDirectory(normalized, configuredRoots, signal, { cwd: scope.cwd })
    }
    const slashAsSeparator = scope.slashAsSeparator ?? DEFAULT_REFERENCE.slashAsSeparator
    const slashQuery = normalized.includes('/')
    // 相对路径的目录钻取属于会话工作目录，宿主自己会列；关掉开关时保持只交宿主。
    if (slashQuery && !slashAsSeparator) return []
    if (!slashQuery && configuredRoots.length === 0) return []
    const unlimitedOnEmpty = scope.unlimitedOnEmpty ?? DEFAULT_REFERENCE.unlimitedOnEmpty
    const index = await indexFor(scope, signal)
    const ranked = slashQuery
      ? rankPathSegments(index.entries, normalized, REFERENCE_MAX_RESULTS)
      : rankReferences(index.entries, normalized, REFERENCE_MAX_RESULTS)
    if (ranked.length > 0 || !unlimitedOnEmpty || !index.truncated) return ranked
    return searchBeyondBudget(scope, normalized, slashQuery, signal)
  }

  return {
    install(service) {
      const raw = rawInstance(service)
      if (raw === undefined) return () => {}
      const original = raw['list']
      if (typeof original !== 'function') return () => {}
      const wrapper = async (
        agent: never,
        query: string,
        signal: AbortSignal,
      ): Promise<readonly ReferenceCandidate[]> => {
        const [official, extra] = await Promise.all([
          settle(() => (original as (agent: never, query: string, signal: AbortSignal) => unknown).call(raw, agent, query, signal)),
          settle(() => extraCandidates(agent as ReferenceAgentLike | undefined, query, signal)),
        ])
        // 取消不记诊断：每敲一个字符就会作废上一次查询，刷屏的只有噪声。
        if (official.error !== undefined && !signal.aborted) options.note('fileReferences.list', official.error)
        if (extra.error !== undefined && !signal.aborted) options.note('fileReferences.list 工作组', extra.error)
        return mergeCandidates(asCandidates(official.value), asCandidates(extra.value))
      }
      raw['list'] = wrapper
      return () => {
        if (raw['list'] === wrapper) raw['list'] = original
      }
    },
    invalidate(session) {
      if (session === null || session === undefined) return
      let key: string
      try {
        key = scopeKeyOf(options.scopeFor(session))
      } catch (error: unknown) {
        options.note('fileReferences.list 工作组', error)
        return
      }
      const record = cache.get(key)
      if (record === undefined) return
      // 只标记，不丢旧值：下一次查询先用旧值应答、后台重建（宿主同一取舍）。
      record.invalidations += 1
    },
  }
}

/**
 * 把一个补全范围摊成搜索根：普通根跳过工作目录子树（宿主那份索引已覆盖），匹配目录
 * 不跳且以 cwd 为展示基准（落在 cwd 下的候选显示成相对路径，与宿主结果同形、可去重）。
 * `includeCwd` 打开时把 cwd 也作为一棵相对展示的搜索根加进来（`/` 分段匹配要搜 cwd）。
 * @param scope - 一次补全的范围。
 * @param includeCwd - 是否把 cwd 本身也纳入索引（默认不纳入）。
 * @returns 搜索根列表。
 */
function scanRootsOf(scope: ReferenceScope, includeCwd = false): ScanRoot[] {
  const roots: ScanRoot[] = scope.roots.map(path => ({ path, skipInsideCwd: true }))
  for (const path of scope.matchRoots ?? []) {
    roots.push({
      path,
      ...(scope.cwd === undefined ? {} : { relativeTo: scope.cwd }),
    })
  }
  if (includeCwd && scope.cwd !== undefined) {
    roots.push({ path: scope.cwd, relativeTo: scope.cwd })
  }
  return roots
}

/**
 * 补全范围的缓存键：工作目录 + 工作组的目录集合 + 配置的匹配目录，按平台归一大小写与分隔符。
 *
 * 键只看范围、不看会话：绑定同一个工作组的多个会话共享同一棵索引——工作组的目录通常很大，
 * 每个会话各扫一遍纯属浪费。Windows 下同一目录的两种写法不该算两棵树；匹配目录配置一变
 * 键随之变化，新配置自动落到新缓存项上。
 * @param scope - 一次补全的范围。
 * @returns 稳定键。
 */
function scopeKeyOf(scope: ReferenceScope): string {
  const normalize = (value: string): string => {
    const slashed = value.replaceAll('\\', '/')
    return process.platform === 'win32' ? slashed.toLowerCase() : slashed
  }
  const matchRoots = scope.matchRoots ?? []
  const maxEntries = scope.maxEntries ?? DEFAULT_REFERENCE.maxEntries
  const unlimitedOnEmpty = scope.unlimitedOnEmpty ?? DEFAULT_REFERENCE.unlimitedOnEmpty
  const slashAsSeparator = scope.slashAsSeparator ?? DEFAULT_REFERENCE.slashAsSeparator
  return `${normalize(scope.cwd ?? '')}\u0000${scope.roots.map(normalize).join('\u0000')}\u0000match\u0000${matchRoots.map(normalize).join('\u0000')}\u0000max\u0000${maxEntries}\u0000flags\u0000${unlimitedOnEmpty ? 1 : 0}${slashAsSeparator ? 1 : 0}`
}

/**
 * 取 proxy 背后的真实服务实例；拿不到符号时退回对象本身。
 * @param service - `ctx.get` 的返回值。
 * @returns 真实实例（写入目标），形状不认识时为 `undefined`。
 */
function rawInstance(service: unknown): ReferenceService | undefined {
  if (typeof service !== 'object' || service === null) return undefined
  const original = (service as Record<symbol, unknown>)[CORDIS_ORIGINAL]
  const target = typeof original === 'object' && original !== null ? original : service
  return target as ReferenceService
}

/** 跑一次查询，把同步抛出与拒绝统一成结果值。 */
async function settle(run: () => unknown): Promise<{ readonly value?: unknown; readonly error?: unknown }> {
  try {
    return { value: await run() }
  } catch (error) {
    return { error }
  }
}

/** 等一次共享重建；调用方取消只放弃自己的等待，不打断扫描。 */
function waitForIndex(
  building: Promise<SettledIndex>,
  signal: AbortSignal,
): Promise<SettledIndex> {
  if (signal.aborted) return Promise.reject(reasonOf(signal))
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(reasonOf(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    building.then(
      (entries) => {
        signal.removeEventListener('abort', onAbort)
        resolve(entries)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/** 取消原因统一成 Error（`AbortSignal.reason` 不保证是 Error）。 */
function reasonOf(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('reference completion aborted')
}

/** 丢弃形状不对的条目：宿主返回的是 JSON 过网的值，不必让一条坏数据打断整份菜单。 */
function asCandidates(value: unknown): readonly ReferenceCandidate[] {
  if (!Array.isArray(value)) return []
  const candidates: ReferenceCandidate[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const path = record['path']
    const kind = record['kind']
    if (typeof path !== 'string' || path === '') continue
    if (kind !== 'file' && kind !== 'directory') continue
    candidates.push({ path, kind })
  }
  return candidates
}

/**
 * 合并两批候选：宿主自己的在前（相对路径最好用），工作组的目录候选在后，按路径去重后统一截取。
 *
 * 两批各自有配额，合并后不截会出一份 40 条的菜单；没有并入工作组的目录候选时原样返回
 * 宿主结果——未归属工作组的会话（以及纯工作目录查询）与安装前完全一致，宿主配置的
 * `maxResults` 也照旧生效。
 */
function mergeCandidates(
  official: readonly ReferenceCandidate[],
  extra: readonly ReferenceCandidate[],
): readonly ReferenceCandidate[] {
  if (extra.length === 0) return official
  const seen = new Set<string>(official.map(candidate => candidateKey(candidate.path)))
  const merged = [...official]
  for (const candidate of extra) {
    const key = candidateKey(candidate.path)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(candidate)
  }
  return merged.slice(0, REFERENCE_MAX_RESULTS)
}
