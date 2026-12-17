/**
 * 归档清理：删掉会话的检出目录（主检出、附加检出与子仓库检出），分支保留。
 * @module host/worktree/reclaim
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { insideDirectory } from '../profiles.ts'
import { messageOf, normalizeKey } from './git.ts'
import { descendantRepos } from './repo-tree.ts'
import { cleanCheckout, removeCheckout } from './status.ts'
import type {
  AgentsLike, WorktreeHost, WorktreeReclaimResult, WorkspaceWorktreeCheckout,
} from './types.ts'

/** 清理目标：一条顶层检出，或嵌在它里面的子仓库检出。 */
interface ReclaimTarget {
  readonly source: string
  readonly path: string
  /** 所属的顶层检出（主检出或某条附加检出）。 */
  readonly top: string
  /** 相对所属顶层检出的路径段；顶层检出自己是空数组。 */
  readonly relative: readonly string[]
  readonly depth: number
}

/**
 * 归档清理：删掉该会话的检出目录（主检出、附加检出，以及它们里面补出的子仓库检出），
 * 分支一律保留。
 *
 * 只在每一处都干净、且没有别的会话引用时删；任何一项不满足就整体保留（不删一半）。
 * 失败只返回状态，不抛给归档流程；调用方负责调度与诊断。
 * @param host - 宿主面。
 * @param sessionId - 已归档的会话。
 * @returns 清理状态与原因。
 */
export async function worktreeReclaim(host: WorktreeHost, sessionId: string): Promise<WorktreeReclaimResult> {
  const record = host.worktreeOf(sessionId)
  if (record === undefined) return { status: 'skipped' }
  // 同一仓库的多条源目录（如主目录与子目录）各自进入同分支时会指向同一个物理检出：
  // 清理按物理检出路径去重，否则第二条对已删检出再跑 `worktree remove` 必然失败。
  const seenTop = new Set<string>()
  const tops: WorkspaceWorktreeCheckout[] = []
  for (const entry of record.primary === null ? record.extras : [record.primary, ...record.extras]) {
    const key = normalizeKey(entry.path)
    if (seenTop.has(key)) continue
    seenTop.add(key)
    tops.push(entry)
  }
  const owners = [...new Set(tops.flatMap(top => host.worktreeOwnersOf(top.path)))].filter(owner => owner !== sessionId)
  if (owners.length > 0) return { status: 'retained', reason: `其它会话（${owners.join('、')}）的记录还指向这个检出` }
  const paths = tops.map(top => top.path)
  const agents = host.get('agents') as AgentsLike | undefined
  for (const agent of agents?.list?.() ?? []) {
    const session = agent.session
    const cwd = session === undefined || session === null ? undefined : host.cwdOf(session)
    if (cwd !== undefined && paths.some(path => insideDirectory(cwd, path))) {
      return { status: 'retained', reason: '还有会话的工作目录在这个检出里' }
    }
  }
  // 每条顶层检出都按源树补过子仓库检出：逐条找出来，先删最深的。
  const children: ReclaimTarget[] = []
  const seenChild = new Set<string>()
  for (const top of tops) {
    for (const child of descendantRepos(top.source, new Set<string>(), host.worktreeDepthOf())) {
      const path = join(top.path, ...child.relative)
      if (!existsSync(join(path, '.git'))) continue
      const key = normalizeKey(path)
      if (seenChild.has(key)) continue
      seenChild.add(key)
      children.push({ source: child.path, path, top: top.path, relative: child.relative, depth: child.depth })
    }
  }
  const targets: ReclaimTarget[] = [
    ...children.sort((left, right) => right.depth - left.depth),
    ...tops.map(top => ({ source: top.source, path: top.path, top: top.path, relative: [], depth: 0 })),
  ].filter(target => existsSync(target.path))
  for (const target of targets) {
    // 嵌在这条检出里面的子仓库检出会被 git 报成未跟踪：它们马上要删，检查时排除。
    // 前缀要剥掉这条检出自己的相对路径——git 报的路径相对它自己的检出根。
    const nested = target.relative
    const ignore = children
      .filter(child => child.top === target.top && child.relative.length > nested.length
        && nested.every((segment, index) => child.relative[index] === segment))
      .map(child => child.relative.slice(nested.length).join('/'))
    if (!(await cleanCheckout(target.path, ignore))) return { status: 'retained', reason: `${target.path} 里有未提交改动` }
  }
  try {
    // 顺序即依赖：先删最深的子仓库检出，再删它们的父检出，最后删主检出与附加检出。
    for (const target of targets) await removeCheckout(target.source, target.path)
  } catch (error) {
    return { status: 'failed', reason: messageOf(error) }
  }
  host.forgetWorktree(sessionId)
  return { status: 'removed' }
}
