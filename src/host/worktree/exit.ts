/**
 * 退出工作树模式：清记录、按主检出切回源目录，并汇总离开的分支与脏文件。
 * @module host/worktree/exit
 */
import { fail } from '../tool-errors.ts'
import type { ToolExecution } from '../recall/types.ts'
import { gitLine, messageOf, normalizeKey, repositoryRootOf } from './git.ts'
import { resolveWorktreeTarget } from './sources.ts'
import { dirtyCount } from './status.ts'
import type { WorkingDirectoryLike, WorktreeExitResult, WorktreeHost } from './types.ts'

/**
 * 退出工作树模式：只清记录（以及主检出存在时把 cwd 切回源目录），不删检出、不动分支。
 *
 * 只登记了附加检出（`primary === null`）时 cwd 本来就没动过，这里不碰工作目录。
 * 宿主 Stable 版没有 `exit_worktree`，这一半由本插件用 `workingDirectory.set` 完成。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 会话 id、回源后的目录（cwd 未动时为 undefined）、是否动了 cwd 与清掉几条附加检出。
 */
export async function worktreeRestore(
  host: WorktreeHost,
  sessionId: string,
  exec?: ToolExecution,
): Promise<{ readonly sessionId: string; readonly path?: string; readonly moved: boolean; readonly attached: number }> {
  const record = host.worktreeOf(sessionId)
  if (record === undefined) {
    throw fail('该会话没有 worktree 记录（可能已经从源目录重新开始）', 'WORKTREE_NOT_IN')
  }
  const target = await resolveWorktreeTarget(host, sessionId, exec)
  const attached = record.extras.length
  let path: string | undefined
  if (record.primary !== null) {
    const workingDirectory = host.get('workingDirectory') as WorkingDirectoryLike | undefined
    if (typeof workingDirectory?.set !== 'function') {
      throw fail('这个 Host 不能移动会话工作目录（workingDirectory 缺失）', 'WORKTREE_UNAVAILABLE')
    }
    try {
      await workingDirectory.set(target.agent, record.primary.source, exec?.signal)
    } catch (error) {
      throw fail(`退出工作树失败：${messageOf(error)}`, 'WORKTREE_RESTORE_FAILED')
    }
    path = record.primary.source
  }
  host.forgetWorktree(sessionId)
  host.refresh(target.session)
  return { sessionId, ...path === undefined ? {} : { path }, moved: record.primary !== null, attached }
}

/**
 * 切回源目录（工作树会话的出口）：只改会话工作目录并清记录，检出与分支保留。
 *
 * 退出后会话在源仓库上跑 git——切分支、merge、push 都是普通仓库操作；同名分支仍被那个
 * 检出占着，所以「再进入」走 `worktreeIntoMany`，它会切回既有检出而不是新建。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 源目录、离开的分支与仓库根。
 */
export async function worktreeExit(
  host: WorktreeHost,
  sessionId: string,
  exec?: ToolExecution,
): Promise<WorktreeExitResult> {
  const record = host.worktreeOf(sessionId)
  if (record === undefined) throw fail('该会话不在 worktree 里（没有可迁回的检出）', 'WORKTREE_NOT_IN')
  const current = record.primary ?? record.extras[0]
  if (current === undefined) throw fail('该会话没有可迁回的检出', 'WORKTREE_NOT_IN')
  const all = record.primary === null ? record.extras : [record.primary, ...record.extras]
  const branches = [...new Set(all.map(entry => entry.branch))]
  const uniquePaths: string[] = []
  const seenPaths = new Set<string>()
  for (const entry of all) {
    const key = normalizeKey(entry.path)
    if (seenPaths.has(key)) continue
    seenPaths.add(key)
    uniquePaths.push(entry.path)
  }
  const repositoryRoot = await repositoryRootOf(current.source) ?? current.source
  const baseCommit = await gitLine(current.path, ['rev-parse', 'HEAD']) ?? ''
  // 退出前数一下未提交文件：检出留着，脏改动会留在那儿，提示一句免得忘。
  const dirtyCounts = await Promise.all(uniquePaths.map(path => dirtyCount(path)))
  const dirty = dirtyCounts.reduce((sum, count) => sum + count, 0)
  const restored = await worktreeRestore(host, sessionId, exec)
  return {
    ...restored.path === undefined ? {} : { path: restored.path },
    branch: current.branch,
    branches,
    baseCommit,
    repositoryRoot,
    source: current.source,
    dirty,
    moved: restored.moved,
    attached: restored.attached,
  }
}
