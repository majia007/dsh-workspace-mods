/**
 * 迁移目标与源目录解析：可用目录集合、主目录默认源、多源去重与重叠校验、批量预检。
 * @module host/worktree/sources
 */
import { fail } from '../tool-errors.ts'
import { insideDirectory, isAbsolutePath } from '../profiles.ts'
import type { SessionLike, ToolExecution } from '../recall/types.ts'
import {
  assertIdle, mapLimited, PROBE_CONCURRENCY, repositoryRootOf, samePath, normalizeKey,
} from './git.ts'
import { assertValidBranchName, planCheckout } from './plan.ts'
import type {
  AgentsLike, SessionControllerLike, WorktreeHost, WorktreeManyRequest, WorktreePlan, WorktreeTarget,
} from './types.ts'

/**
 * 解析迁移目标。调用方会话直接用 `exec.agent`；其他会话先看宿主内存里的 Agent，
 * 冷会话再经 `sessionController.resolveAgent` 恢复（与 `session_send` 同一路径）。
 * @param host - 装配注入的宿主面。
 * @param sessionId - 目标会话。
 * @param exec - 工具执行上下文（可能是调用方自己）。
 * @returns 会话、Agent 与会话对象。
 */
export async function resolveWorktreeTarget(
  host: WorktreeHost,
  sessionId: string,
  exec?: ToolExecution,
): Promise<WorktreeTarget> {
  const caller = exec?.agent
  if (caller?.session !== undefined && caller?.session !== null && caller.session.id === sessionId) {
    return { sessionId, agent: caller, session: caller.session, self: true }
  }
  const agents = host.get('agents') as AgentsLike | undefined
  const live = agents?.get?.(sessionId)
  if (live?.session !== undefined && live?.session !== null) {
    assertIdle(live.status)
    return { sessionId, agent: live, session: live.session, self: false }
  }
  const controller = host.get('sessionController') as SessionControllerLike | undefined
  const resolved = await controller?.resolveAgent?.(sessionId) as
    | { agent?: { session?: SessionLike | null; status?: string } | null; error?: { message?: string } }
    | undefined
  const agent = resolved?.agent
  if (agent?.session === undefined || agent?.session === null) {
    const reason = resolved?.error?.message
    throw fail(
      `会话不存在或无法恢复：${sessionId}${reason === undefined ? '' : `（${reason}）`}`,
      'WORKTREE_SESSION_NOT_FOUND',
    )
  }
  assertIdle(agent.status)
  return { sessionId, agent, session: agent.session, self: false }
}

/**
 * 该会话可用的源目录：绑定工作组时是工作组的目录；未绑定时是会话所属工作区（主目录）。
 *
 * 候选集合与「会话当前工作目录」无关：这个工具按目录工作，cwd 只是工具读写相对路径的
 * 基准，不参与「这次要动哪个仓库」的判定。未绑定、读不到工作区且会话头没有 cwd
 * 时返回空表，不允许用任意路径补入候选。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param session - 会话对象（读会话头 cwd 兜底）。
 * @returns 可选的源目录（未绑定且判定不到时为空）。
 */
export function candidateDirs(host: WorktreeHost, sessionId: string, session: SessionLike | undefined): readonly string[] {
  const dirs = host.groupDirsOf(sessionId)
  if (dirs !== undefined && dirs.length > 0) return dirs
  const primary = host.primaryDirOf(sessionId, session)
  return primary === undefined ? [] : [primary]
}

/** 单源与批量都只接收候选中的绝对目录，不能让 samePath 把相对输入按 Host 进程的 cwd 补全。 */
export function matchSource(dirs: readonly string[], requested: string): string {
  const match = isAbsolutePath(requested) ? dirs.find(dir => samePath(dir, requested)) : undefined
  if (match === undefined) {
    throw fail(
      `源目录不在该会话可用的目录里：${requested}；可用目录：${dirs.join('、')}`,
      'WORKTREE_SOURCE_NOT_IN_GROUP',
    )
  }
  return match
}

/**
 * 单源工具的源目录解析（一次负责一个目录）：
 * 显式 `source` 必须落在候选目录集合里；省略时取**主目录**（绑定工作组时是绑定记录里
 * 的会话主目录，未绑定时是会话工作区）。
 *
 * 省略时不再按「cwd 落在哪条目录下」推断：那样会让同一个调用随会话当前目录漂移，
 * 而这个工具的目标只由目录集合与主目录决定。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param session - 会话对象（主目录兜底）。
 * @param requested - 调用方给的源目录绝对路径；省略为 undefined。
 * @returns 选中的源目录（候选集合里的一条原样路径）。
 */
export function resolveSingleSource(
  host: WorktreeHost,
  sessionId: string,
  session: SessionLike | undefined,
  requested: string | undefined,
): string {
  const dirs = candidateDirs(host, sessionId, session)
  const source = requested ?? host.primaryDirOf(sessionId, session)
  if (source === undefined) {
    throw fail('判定不到会话主目录，请检查工作组绑定、所属工作区与会话头目录', 'WORKTREE_INVALID_ARGS')
  }
  return matchSource(dirs, source)
}

/**
 * 省略 `source` 时的默认源目录。
 *
 * 绑定工作组：**组里每个 Git 仓库目录都建一条**（同一个分支），子仓库随各自父检出自动
 * 跟随，非 Git 目录跳过；未绑定：会话主目录（所属工作区，再退会话头 cwd）。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param session - 会话对象（读会话头 cwd 兜底）。
 * @param dirs - 该会话可用的目录集合。
 * @returns 默认源目录（未绑定且判定不到时为空）。
 */
export async function defaultSources(
  host: WorktreeHost,
  sessionId: string,
  session: SessionLike | undefined,
  dirs: readonly string[],
): Promise<readonly string[]> {
  const entries = host.groupEntriesOf(sessionId)
  if (entries === undefined || entries.length === 0) {
    const primary = host.primaryDirOf(sessionId, session)
    return primary === undefined ? [] : [primary]
  }
  const isRepo = await mapLimited(dirs, PROBE_CONCURRENCY, async dir => await repositoryRootOf(dir) !== undefined)
  const repos = dirs.filter((_, index) => isRepo[index] === true)
  if (repos.length === 0) {
    throw fail(`工作组里没有 Git 仓库目录：${dirs.join('、')}`, 'WORKTREE_NO_REPO')
  }
  return repos
}

/**
 * 校验一次建检出请求的源目录（还没有任何 git 写动作）：必须落在候选目录里，同一仓库只留
 * 一条，不同仓库的父子目录不能同时选，主目录优先排前。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param session - 会话对象（主目录兜底）。
 * @param requested - 请求里的源目录（空数组表示取默认源目录）。
 * @returns 排好序、去重后的源目录。
 */
export async function pickSources(
  host: WorktreeHost,
  sessionId: string,
  session: SessionLike | undefined,
  requested: readonly string[],
): Promise<string[]> {
  const dirs = candidateDirs(host, sessionId, session)
  const rootPath = host.primaryDirOf(sessionId, session)
  const wanted = requested.length === 0 ? await defaultSources(host, sessionId, session, dirs) : [...requested]
  const sources: string[] = []
  for (const source of wanted) {
    const match = matchSource(dirs, source)
    if (!sources.some(existing => samePath(existing, match))) sources.push(match)
  }
  // 配置首项只是默认值；会话主目录可能排在后面，同仓去重也必须优先留它。
  sources.sort((left, right) => {
    const leftRoot = rootPath !== undefined && samePath(left, rootPath) ? 0 : 1
    const rightRoot = rootPath !== undefined && samePath(right, rootPath) ? 0 : 1
    return leftRoot - rightRoot
  })
  // 同一仓库的多条目录（主目录与它的子目录各登记了别名）只建一条：一个分支只能被一个
  // 工作树检出。留主目录那条（它的检出才会切 cwd），否则留排序后的第一条。
  // 必须排在重叠检查之前：同一仓库的「父目录 + 子目录」不是两个仓库，不该报重叠。
  const keeper = new Map<string, string>()
  for (const source of sources) {
    const root = await repositoryRootOf(source)
    const key = root === undefined ? `dir:${normalizeKey(source)}` : normalizeKey(root)
    const current = keeper.get(key)
    const sourceIsRoot = rootPath !== undefined && samePath(source, rootPath)
    if (current === undefined || (sourceIsRoot && !(rootPath !== undefined && samePath(current, rootPath)))) {
      keeper.set(key, source)
    }
  }
  const unique = sources.filter(source => [...keeper.values()].some(one => samePath(one, source)))

  // 不同仓库的父子目录同时选中：子仓库会随父检出一并建出，两条重叠检出会争同一个相对路径。
  for (const outer of unique) {
    for (const inner of unique) {
      if (samePath(inner, outer) || !insideDirectory(inner, outer)) continue
      throw fail(
        `${inner} 位于 ${outer} 之下：子仓库会随父检出一并检出，只选父目录即可`,
        'WORKTREE_OVERLAP',
      )
    }
  }
  return unique
}

/**
 * 解析并预检一次批量请求（HTTP 创建动作与 `session_create` 的内部批量）：先把所选源
 * 目录全部预检完（名字、分支存在、池内位置），任一不过整体抛错、不建一半。
 * @param host - 宿主面。
 * @param target - 会话与它的 Agent。
 * @param request - 选中的源目录与原始分支名（`sources` 为空表示组内全部 Git 仓库）。
 * @returns 准备好的参数（含逐源计划）。
 */
export async function prepareWorktree(
  host: WorktreeHost,
  target: WorktreeTarget,
  request: WorktreeManyRequest,
): Promise<{ readonly sources: readonly string[]; readonly plans: readonly WorktreePlan[] }> {
  await assertValidBranchName(request.name)
  const sources = await pickSources(host, target.sessionId, target.session, request.sources)
  if (sources.length === 0) {
    throw fail('判定不到可用源目录，请检查工作组绑定、所属工作区与会话头目录', 'WORKTREE_INVALID_ARGS')
  }
  const plans: WorktreePlan[] = []
  for (const source of sources) {
    plans.push(await planCheckout(host, source, request.name))
  }
  return { sources, plans }
}
