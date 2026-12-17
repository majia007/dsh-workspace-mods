/**
 * 检出创建与单源进入：建/切回池内检出、补齐子仓库、并进会话记录、按主目录切 cwd。
 * @module host/worktree/checkout
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fail } from '../tool-errors.ts'
import type { WorkspaceWorktreeRecord } from '../profiles.ts'
import {
  assertIdle, filterOverrides, gitChange, gitLine, localBranchExists, messageOf, repositoryRootOf, samePath,
} from './git.ts'
import { dependencyHints, descendantRepos } from './repo-tree.ts'
import { candidateDirs, matchSource } from './sources.ts'
import type {
  CreatedWorktree, WorkingDirectoryLike, WorktreeEnterOutcome, WorktreeHost, WorktreeIntoResult, WorktreePlan, WorktreeTarget,
} from './types.ts'

/**
 * 源仓库的检出池目录：按插件配置的相对路径取，不存在就建，并写一条自忽略。
 * @param host - 宿主面（读池目录配置）。
 * @param repositoryRoot - 源仓库根。
 * @returns 池目录绝对路径。
 */
function poolFor(host: WorktreeHost, repositoryRoot: string): string {
  const pool = join(repositoryRoot, host.worktreeDirectoryOf())
  mkdirSync(pool, { recursive: true })
  // 池自忽略：worktree 目录不污染源仓库的 git status。
  const ignore = join(pool, '.gitignore')
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n', 'utf8')
  return pool
}

/**
 * 在指定目录检出一条已存在的分支（工具不建分支、不选基准）。
 *
 * 目标目录由调用方定：主检出落进池、子仓库落进父检出的同一相对路径。hooks 与 filter
 * 一律禁用（检出时不跑 clean/smudge/process）。
 * @param source - 源仓库里的任意目录。
 * @param target - 检出目录（必须不存在）。
 * @param branch - 分支名（须事先存在）。
 * @returns 检出的路径、分支、基准与仓库根。
 */
async function checkoutAt(source: string, target: string, branch: string): Promise<CreatedWorktree> {
  const repositoryRoot = await repositoryRootOf(source)
  if (repositoryRoot === undefined) throw new Error(`源目录不是 Git 仓库：${source}`)
  // 目标位于父检出里时父目录已在（父检出就是它）；git 只要求目标本身不存在或为空目录。
  mkdirSync(dirname(target), { recursive: true })
  if (existsSync(target)) throw new Error(`检出目录已存在：${target}`)
  const baseCommit = await gitLine(source, ['rev-parse', `refs/heads/${branch}^{commit}`])
  if (baseCommit === undefined) throw new Error(`读不到分支 ${branch} 的提交`)
  const env = await filterOverrides(repositoryRoot)
  const addArgs = ['--work-tree', repositoryRoot, 'worktree', 'add', '--no-checkout', '--', target, branch]
  try {
    await gitChange(repositoryRoot, addArgs, env)
  } catch (first) {
    // 检出目录被外部删掉后，git 里可能还留着悬空登记；prune 一次再重试，仍失败报最初那条。
    await gitChange(repositoryRoot, ['worktree', 'prune'], env).catch(() => undefined)
    try {
      await gitChange(repositoryRoot, addArgs, env)
    } catch {
      throw first
    }
  }
  try {
    await gitChange(target, ['--work-tree', target, 'reset', '--hard', '--no-recurse-submodules', baseCommit], env)
  } catch (error) {
    // 检出一半（worktree 已登记、文件不全）是最坏的状态：下一次 enter 会把它当成
    // 「已有检出」直接切回，模型在一个缺文件的目录里工作。尝试移除这次的检出，
    // 回滚失败时保留原始错误并提示手工清理路径。
    let rolledBack = true
    await gitChange(repositoryRoot, ['worktree', 'remove', '--force', '--', target], env)
      .catch(() => { rolledBack = false })
    await gitChange(repositoryRoot, ['worktree', 'prune'], env).catch(() => undefined)
    if (!rolledBack) {
      throw new Error(`${messageOf(error)}；且回滚失败，请手动删除 ${target} 后重试`)
    }
    throw error
  }
  return { path: target, branch, baseCommit, repositoryRoot }
}

/**
 * 按计划建/切回一条检出。`existing` 为真时检出已在池内，只取提交；
 * 为假时在池内新建（建池目录与自忽略一并在此完成）。
 * @param host - 宿主面（池目录口径）。
 * @param plan - 预检计划。
 * @param branch - 分支名。
 */
async function buildFromPlan(
  host: WorktreeHost,
  plan: WorktreePlan,
  branch: string,
): Promise<CreatedWorktree> {
  if (plan.existing) {
    const baseCommit = await gitLine(plan.path, ['rev-parse', 'HEAD']) ?? ''
    return { path: plan.path, branch, baseCommit, repositoryRoot: plan.repositoryRoot }
  }
  poolFor(host, plan.repositoryRoot)
  return await checkoutAt(plan.source, plan.path, branch)
}

/**
 * 子仓库跟随失败的定位句：说清哪个仓、哪个父源、哪个分支、哪个阶段。
 * @param childPath - 子仓库绝对目录。
 * @param parentSource - 父源目录。
 * @param branch - 父检出的分支名。
 * @param stage - 失败阶段（分支不存在 / 检出失败等）。
 * @param detail - git 原文或附加说明。
 */
function childFailureMessage(childPath: string, parentSource: string, branch: string, stage: string, detail: string): string {
  return `子仓库未建：${childPath}（父 ${parentSource}，分支 ${branch}）——${stage}；${detail}`
}

/**
 * 给一条已建检出补齐它下面的独立仓库：检出直接落在父检出里的同一相对路径
 * （目录名与层级都和源树一致），分支名跟着父检出——子仓须事先有同名分支，
 * 工具不建分支；缺分支或检出失败只记带定位的 `failures`，父检出不回滚。
 * 递归层数取插件配置。
 * @param source - 工作组的目录（源树）。
 * @param checkoutPath - 父仓库的检出目录。
 * @param branch - 父检出的分支名。
 * @param skip - 已经单独建过检出的源目录（不重复建，同一个分支不能检出两次）。
 * @param depth - 向下查找的层数。
 * @param failures - 失败明细收集（父检出已建成，子仓库失败不整体回滚）。
 */
async function checkoutChildren(
  source: string,
  checkoutPath: string,
  branch: string,
  skip: ReadonlySet<string>,
  depth: number,
  failures: Array<{ source: string; message: string }>,
): Promise<void> {
  for (const child of descendantRepos(source, skip, depth)) {
    const targetPath = join(checkoutPath, ...child.relative)
    if (!(await localBranchExists(child.path, branch))) {
      failures.push({
        source: child.path,
        message: childFailureMessage(
          child.path, source, branch, '该仓没有同名分支',
          '请先在该目录建好同名分支后重试单源进入，或忽略其跟随检出',
        ),
      })
      continue
    }
    try {
      await checkoutAt(child.path, targetPath, branch)
    } catch (error) {
      failures.push({
        source: child.path,
        message: childFailureMessage(
          child.path, source, branch, '检出失败',
          `（${messageOf(error)}）请检查该目录与分支 ${branch} 的检出状态后重试`,
        ),
      })
    }
  }
}

/**
 * 同一个源目录已有别的分支的检出时拒绝：同一目录换分支须先 exit。
 *
 * 不同源目录允许各自的分支名（多仓库项目里 server 用 `dev/…`、admin 用 `feature/…`
 * 是常态），它们的检出分开登记，互不覆盖；只有主目录那条决定会话 cwd。
 *
 * 必须在任何 git 写动作之前调用——建完再拒会留下一个没人认领的池内检出。
 * @param prior - 该会话已有的 worktree 记录。
 * @param source - 本次要进入的源目录。
 * @param branch - 本次要进入的分支。
 */
export function assertBranchMatches(prior: WorkspaceWorktreeRecord | undefined, source: string, branch: string): void {
  if (prior === undefined) return
  const existing = [
    ...prior.primary === null ? [] : [prior.primary],
    ...prior.extras,
  ].find(entry => samePath(entry.source, source))
  if (existing === undefined || existing.branch === branch) return
  throw fail(
    `源目录 ${source} 已有分支 ${existing.branch} 的检出 ${existing.path}；同一目录换分支须先 exit 切回源目录再 enter`,
    'WORKTREE_ALREADY_IN',
  )
}

/**
 * 把一条已建/已切回的检出并进会话记录：主目录的检出成为主检出（决定会话 cwd），
 * 其余源目录的检出进附加项（进可写根与 `@` 补全，不动 cwd）。
 * 主目录换了之后再进入，新主检出接管 cwd，旧主检出降为附加项（它的检出目录还在）。
 *
 * 分支一致性由 {@link assertBranchMatches} 在写动作前保证，这里不再重复判定。
 * @param host - 宿主面（记录读写）。
 * @param target - 迁移目标。
 * @param entry - 本次进入的检出（源目录 + 检出路径 + 分支）。
 * @param primary - 本次进入的是否主目录（决定它成为主检出还是附加项）。
 */
export function recordEnter(
  host: WorktreeHost,
  target: WorktreeTarget,
  entry: { readonly source: string; readonly path: string; readonly branch: string },
  primary: boolean,
): void {
  const existing = host.worktreeOf(target.sessionId)
  const checkout = { path: entry.path, branch: entry.branch, source: entry.source }
  if (existing === undefined) {
    host.recordWorktree(target.sessionId, {
      primary: primary ? checkout : null,
      createdAt: new Date().toISOString(),
      extras: primary ? [] : [checkout],
    })
    return
  }
  const others = existing.extras.filter(extra => !samePath(extra.source, entry.source))
  if (!primary) {
    // 同源同检出已在记录里：幂等，不重写。
    const all = [...existing.primary === null ? [] : [existing.primary], ...existing.extras]
    if (all.some(item => samePath(item.source, entry.source) && samePath(item.path, entry.path))) return
    host.recordWorktree(target.sessionId, { ...existing, extras: [...others, checkout] })
    return
  }
  // 同源同检出已是主检出、也没有要并进来的同源附加项：幂等，不重写。
  if (existing.primary !== null && samePath(existing.primary.source, entry.source)
    && samePath(existing.primary.path, entry.path) && others.length === existing.extras.length) return
  // 新主检出顶替旧主检出。旧主检出只会和本次的源目录不同（主目录被改过、或改绑了工作组），
  // 它的检出目录还在：降为附加项——丢了记录它就既不进可写根、归档时也没人清。
  const demoted = existing.primary === null || samePath(existing.primary.source, entry.source)
    ? []
    : [existing.primary]
  host.recordWorktree(target.sessionId, { ...existing, primary: checkout, extras: [...demoted, ...others] })
}

/**
 * 进入一条已预检的源目录（单源与批量共用）：按计划建/切回检出、补子仓库、
 * 并进记录；只有主目录的检出会切 cwd，其余源目录只登记附加项、不动 cwd。
 * @param host - 宿主面。
 * @param target - 迁移目标。
 * @param plan - 预检计划。
 * @param branch - 原始分支名。
 * @param skipChildren - 已单独建过检出的源目录键集合（子仓库跟随跳过）。
 * @param signal - 取消。
 */
export async function enterOne(
  host: WorktreeHost,
  target: WorktreeTarget,
  plan: WorktreePlan,
  branch: string,
  skipChildren: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<WorktreeEnterOutcome> {
  signal?.throwIfAborted()
  const failures: Array<{ source: string; message: string }> = []
  const warnings: string[] = []
  // 同一源目录已有别的分支时先拒（建检出前判，避免留下一个没人认领的池内检出）。
  const prior = host.worktreeOf(target.sessionId)
  assertBranchMatches(prior, plan.source, branch)
  const created = await buildFromPlan(host, plan, branch)
  const entry: WorktreeIntoResult = { ...created, source: plan.source }
  // 共享同一份检出时提示而不是硬拒绝（恢复旧会话、临时接手都是合理用法）。
  const owners = host.worktreeOwnersOf(created.path).filter(owner => owner !== target.sessionId)
  if (owners.length > 0) {
    warnings.push(`检出 ${created.path} 同时被会话 ${owners.join('、')} 使用（共享同一份工作区文件）`)
  }
  // 子仓库与依赖提示只在这次新建检出时处理：既有检出首次创建时已补过子仓库
  // （否则会报「目录已存在」），依赖状态也不是每次进入都值得再说一遍。
  if (!plan.existing) {
    await checkoutChildren(plan.source, created.path, branch, skipChildren, host.worktreeDepthOf(), failures)
    warnings.push(...dependencyHints(created.path))
  }
  // 等 git 时可能改绑或删掉目录。切 cwd 前按最新归属复查，不能用预检时的主目录
  // 把会话带进已移除或降为附加项的仓库；拒绝时保留磁盘检出，不改会话记录。
  matchSource(candidateDirs(host, target.sessionId, target.session), plan.source)
  const primaryDir = host.primaryDirOf(target.sessionId, target.session)
  const becomesPrimary = primaryDir !== undefined && samePath(primaryDir, plan.source)
  // 空闲复查与 cwd 切换都排在写记录之前：中途抛错时记录与 cwd 保持一致（不会出现
  // 「记录说在检出里、cwd 还在源目录」）。建检出要花时间，解析目标时还空闲不代表现在
  // 还空闲；调用方自己除外（它本来就处在自己的轮次里）。已建出的检出不回滚——同名再进
  // 会直接切回它。附加检出不需要工作目录服务。
  if (becomesPrimary) {
    const workingDirectory = host.get('workingDirectory') as WorkingDirectoryLike | undefined
    if (typeof workingDirectory?.set !== 'function') {
      throw fail('这个 Host 不能移动会话工作目录（workingDirectory 缺失）', 'WORKTREE_UNAVAILABLE')
    }
    if (!target.self) assertIdle((target.agent as { status?: string } | null)?.status)
    await workingDirectory.set(target.agent, created.path, signal)
  }
  recordEnter(host, target, entry, becomesPrimary)
  host.refresh(target.session)
  return { entered: entry, becamePrimary: becomesPrimary, failures, warnings }
}
