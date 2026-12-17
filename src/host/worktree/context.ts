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
 * 不在检出里但工作区有池时说明那是 worktree 目录、编辑与查询绕开它。切换动作本身只写在
 * 工具说明里，不重复进上下文。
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
  const bases = host.groupDirsOf(sessionId) ?? (fallback === undefined ? [] : [fallback])
  const pool = host.worktreeDirectoryOf()
  const poolPath = bases
    .map(directory => join(directory, pool))
    .find(directory => existsSync(directory))
  if (poolPath === undefined) return ''
  return `worktree 目录：${poolPath}（Git worktree 池，编辑、查询时绕开）`
}
