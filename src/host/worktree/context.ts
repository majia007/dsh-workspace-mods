/**
 * 会话的 worktree 上下文说明：最多一行（没有记录、也探测不到池时为空串）。
 * @module host/worktree/context
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionLike } from '../recall/types.ts'
import type { WorktreeHost } from './types.ts'

/**
 * 会话的 worktree 上下文说明：最多一行（没有记录、也探测不到池时为空串）。
 *
 * 这里只补最少的事实：在检出里给分支与源仓库（路径已经在 `working-directory:current` 里）；
 * 不在检出里但有池时只提醒编辑、查询绕开检出池——绑定工作组时只说通则（各目录的池都在
 * 各自目录的配置池名下，单列某一条的绝对路径会误导成只有那条目录有池），未绑定时只有一个
 * 目录，仍给出那条池的绝对路径。池不存在就不提。切换动作本身只写在工具说明里，不重复进上下文。
 * @param host - 宿主面（记录、工作组的目录、池目录）。
 * @param session - 当前会话。
 * @returns 一行注入文本；在检出里时不再追加池说明。
 */
export function renderWorktreeContext(host: WorktreeHost, session: SessionLike): string {
  const sessionId = typeof session.id === 'string' ? session.id : ''
  const record = sessionId === '' ? undefined : host.worktreeOf(sessionId)
  if (record !== undefined) {
    if (record.primary !== null) {
      const extras = record.extras.length === 0 ? '' : `；另有 ${record.extras.length} 个仓库检出`
      return `worktree：分支 ${record.primary.branch}（共享 .git${extras}）`
    }
    // 只登记了附加检出：会话工作目录没动，检出按别名或绝对路径访问。
    const branches = [...new Set(record.extras.map(extra => extra.branch))]
    return `worktree：已登记 ${record.extras.length} 个检出（分支 ${branches.join('、')}；会话工作目录未动，按别名或绝对路径访问）`
  }
  // 找池的目录与建检出同一份口径：工作组的目录，未绑定时是会话主目录（工作区）。
  const fallback = sessionId === '' ? undefined : host.primaryDirOf(sessionId, session)
  const groupDirs = host.groupDirsOf(sessionId)
  const bases = groupDirs ?? (fallback === undefined ? [] : [fallback])
  const pool = host.worktreeDirectoryOf()
  const poolPath = bases
    .map(directory => join(directory, pool))
    .find(directory => existsSync(directory))
  if (poolPath === undefined) return ''
  // 工作组里每个目录都有自己的池：只说通则（池名取配置），不单列某一条的绝对路径——
  // 那会被读成池只在那条目录下，其余目录的池反而没交代。未绑定只有一个目录，绝对路径无歧义。
  if (groupDirs !== undefined) return `worktree：检出池在每个目录各自的 ${pool} 下（编辑、查询时绕开）`
  return `worktree 目录：${poolPath}（Git worktree 池，编辑、查询时绕开）`
}
