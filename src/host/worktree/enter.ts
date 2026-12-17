/**
 * 迁移进入编排：单源进入、批量进入、主检出结果补全。
 * @module host/worktree/enter
 */
import { fail } from '../tool-errors.ts'
import type { ToolExecution } from '../recall/types.ts'
import { enterOne } from './checkout.ts'
import {
  gitLine, messageOf, normalizeKey, repositoryRootOf, samePath,
} from './git.ts'
import { assertValidBranchName, planCheckout } from './plan.ts'
import { prepareWorktree, resolveSingleSource, resolveWorktreeTarget } from './sources.ts'
import type {
  WorktreeDirBuilt, WorktreeEnterOutcome, WorktreeHost, WorktreeIntoRequest, WorktreeIntoResult, WorktreeManyRequest,
  WorktreeManyResult, WorktreePlan, WorktreeTarget,
} from './types.ts'
import type { WorkspaceWorktreeCheckout } from '../profiles.ts'

/**
 * 主检出的完整结果：本次进入的那条直接用它的结果，否则补读一次 HEAD 与仓库根
 * （记录里只有路径/分支/源目录）。
 * @param primary - 记录里的主检出。
 * @param entered - 本次进入的检出。
 * @returns 主检出结果；没有主检出时为 null。
 */
async function resolvePrimary(
  primary: WorkspaceWorktreeCheckout | null,
  entered: WorktreeIntoResult,
): Promise<WorktreeIntoResult | null> {
  if (primary === null) return null
  if (samePath(primary.path, entered.path)) return entered
  const baseCommit = await gitLine(primary.path, ['rev-parse', 'HEAD']) ?? ''
  const repositoryRoot = await repositoryRootOf(primary.source) ?? primary.source
  return { path: primary.path, branch: primary.branch, baseCommit, repositoryRoot, source: primary.source }
}

/**
 * 按会话 id 进入一条源目录的已存在分支（单源）：名字校验 → 源解析 → 预检 →
 * 建/切回池内检出 → 并进记录（主目录定主检出并切 cwd，其余登记附加项）。子仓库失败
 * 只随结果带回 `failures`，不整体失败。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param request - 源目录（省略取会话主目录）与原始分支名。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 */
export async function worktreeInto(
  host: WorktreeHost,
  sessionId: string,
  request: WorktreeIntoRequest,
  exec?: ToolExecution,
): Promise<WorktreeManyResult> {
  exec?.signal?.throwIfAborted()
  const target = await resolveWorktreeTarget(host, sessionId, exec)
  await assertValidBranchName(request.name)
  const source = resolveSingleSource(host, target.sessionId, target.session, request.source)
  const plan = await planCheckout(host, source, request.name)
  const outcome = await enterOne(host, target, plan, request.name, new Set<string>(), exec?.signal)
  const record = host.worktreeOf(target.sessionId)
  return {
    primary: await resolvePrimary(record?.primary ?? null, outcome.entered),
    entered: outcome.entered,
    extras: record === undefined ? [] : record.extras,
    failures: outcome.failures,
    warnings: outcome.warnings,
    becamePrimary: outcome.becamePrimary,
  }
}

/**
 * 为校验好的源目录各建一个同分支检出，并把会话迁进主检出（内部批量：
 * HTTP 创建动作与 `session_create`）。全部预检先行（见 prepareWorktree），
 * 任一预检失败整体抛错、不建一半；执行阶段失败走 `failures`。
 * @param host - 宿主面。
 * @param target - 已解析的目标。
 * @param plans - 逐源预检计划。
 * @param branch - 原始分支名。
 * @param signal - 取消。
 */
async function buildMany(
  host: WorktreeHost,
  target: WorktreeTarget,
  plans: readonly WorktreePlan[],
  branch: string,
  signal?: AbortSignal,
): Promise<WorktreeManyResult> {
  signal?.throwIfAborted()
  const failures: Array<{ source: string; message: string }> = []
  const warnings: string[] = []
  const skipChildren = new Set(plans.map(plan => normalizeKey(plan.source)))
  let entered: WorktreeIntoResult | undefined
  let becamePrimary = false
  const extras: WorktreeDirBuilt[] = []
  for (const plan of plans) {
    signal?.throwIfAborted()
    let outcome: WorktreeEnterOutcome
    try {
      outcome = await enterOne(host, target, plan, branch, skipChildren, signal)
    } catch (error) {
      // 会话/宿主级故障整批上抛（没有工作目录服务、目标在跑）；其余（磁盘、git 拒绝等）
      // 是单仓库失败，记明细后继续下一个仓库。
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code === 'WORKTREE_UNAVAILABLE' || code === 'WORKTREE_TARGET_BUSY') throw error
      failures.push({ source: plan.source, message: messageOf(error) })
      continue
    }
    failures.push(...outcome.failures)
    warnings.push(...outcome.warnings)
    if (entered === undefined) entered = outcome.entered
    if (outcome.becamePrimary) becamePrimary = true
    else extras.push({ path: outcome.entered.path, branch: outcome.entered.branch, source: outcome.entered.source })
  }
  if (entered === undefined) {
    const detail = failures.map(failure => `${failure.source}：${failure.message}`).join('；')
    throw fail(`没有建成任何 worktree：${detail}`, 'WORKTREE_FAILED')
  }
  const record = host.worktreeOf(target.sessionId)
  return {
    primary: await resolvePrimary(record?.primary ?? null, entered),
    entered,
    extras: record === undefined ? extras : record.extras,
    failures,
    warnings,
    becamePrimary,
  }
}

/**
 * 内部批量进入：HTTP 创建动作与 `session_create` 走这一条（`session_worktree` 只用
 * {@link worktreeInto} 单源）。先解析目标（必要时恢复冷会话），全部预检，
 * 再逐条进入（只有主目录那条定为主检出并切 cwd，其余登记附加项）。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param request - 选中的源目录与原始分支名（`sources` 为空表示取默认）。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 主检出、附加检出、失败明细与提示。
 */
export async function worktreeIntoMany(
  host: WorktreeHost,
  sessionId: string,
  request: WorktreeManyRequest,
  exec?: ToolExecution,
): Promise<WorktreeManyResult> {
  exec?.signal?.throwIfAborted()
  const target = await resolveWorktreeTarget(host, sessionId, exec)
  return await worktreeIntoManyTarget(host, target, request, exec?.signal)
}

/**
 * 在已解析的目标上批量进入（不再解析/恢复会话）。
 * @param host - 宿主面。
 * @param target - 会话与它的 Agent。
 * @param request - 选中的源目录与原始分支名。
 * @param signal - 取消。
 * @returns 主检出、附加检出、失败明细与提示。
 */
export async function worktreeIntoManyTarget(
  host: WorktreeHost,
  target: WorktreeTarget,
  request: WorktreeManyRequest,
  signal?: AbortSignal,
): Promise<WorktreeManyResult> {
  const prepared = await prepareWorktree(host, target, request)
  return await buildMany(host, target, prepared.plans, request.name, signal)
}
