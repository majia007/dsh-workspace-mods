/**
 * 对话框数据面：逐目录的仓库探测、工作树状态与子仓库展开。
 * @module host/worktree/info
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { insideDirectory, type WorkspaceWorktreeRecord } from '../profiles.ts'
import {
  mapLimited, normalizeKey, PROBE_CONCURRENCY, probeRepo, samePath,
} from './git.ts'
import { descendantRepos, type DescendantRepo } from './repo-tree.ts'
import type {
  AgentsLike, WorktreeDirCheckout, WorktreeDirInfo, WorktreeHost, WorktreeInfo, WorkspaceWorktreeCheckout,
} from './types.ts'

/**
 * 这条目录是否是会话当前的工作面：记录里有它的检出，或会话当前工作目录就在这条目录下。
 * 主目录不算「当前」——会话的工作区是附加目录时，把主目录标成「当前」会与事实不符。
 */
function dirIsCurrent(
  cwd: string | undefined,
  path: string,
  record: WorkspaceWorktreeRecord | null,
): boolean {
  if (record !== null) {
    const checkouts = [...record.primary === null ? [] : [record.primary], ...record.extras]
    if (checkouts.some(entry => samePath(entry.source, path) || samePath(entry.path, path))) return true
  }
  return cwd !== undefined && insideDirectory(cwd, path)
}

/** 记录里与这条目录匹配的检出（源目录或检出路）；没有为 undefined。 */
function checkoutEntryOf(
  record: WorkspaceWorktreeRecord | null,
  path: string,
): WorkspaceWorktreeCheckout | undefined {
  if (record === null) return undefined
  const all = [...record.primary === null ? [] : [record.primary], ...record.extras]
  return all.find(entry => samePath(entry.source, path) || samePath(entry.path, path))
}

/** 这条目录在本会话的工作树状态（主检出 / 附加检出）；没有检出为 null。 */
function worktreeStateOf(record: WorkspaceWorktreeRecord | null, path: string): WorktreeDirCheckout | null {
  if (record === null) return null
  const primary = record.primary
  if (primary !== null && (samePath(primary.source, path) || samePath(primary.path, path))) {
    return { branch: primary.branch, role: 'primary' }
  }
  const extra = record.extras.find(entry => samePath(entry.source, path) || samePath(entry.path, path))
  return extra === undefined ? null : { branch: extra.branch, role: 'extra' }
}

/**
 * 读对话框要展示的状态。未绑定工作组的会话退回它所属工作区（再退会话头 cwd）一条，
 * 这样「工作区」与「工作组」两种形态共用同一个对话框。
 *
 * 每条目录给出它在本会话记录里的工作树状态（主检出 / 附加检出；子仓库随父检出且检出
 * 目录确实存在），对话框逐行显示「当前分支 + 工作树分支」；会话主目录另随 `mainDir`
 * 返回，供对话框判断勾选是否会切换会话工作目录。
 *
 * 工作组的目录本身是仓库时，还会递归列出它下面的独立仓库（多仓库项目：`dsh-plugins` 下每个
 * 插件各是一个 git，层数取插件配置）。它们只作展示、不单独勾选——建检出时会随父检出一并
 * 建出，列出来是为了让用户看清哪些仓库会跟着一起检出。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @returns 当前 worktree、工作组名、会话主目录与每条源目录的状态。
 */
export async function worktreeInfo(host: WorktreeHost, sessionId: string): Promise<WorktreeInfo> {
  const agents = host.get('agents') as AgentsLike | undefined
  const live = agents?.get?.(sessionId)
  const session = live?.session ?? undefined
  const cwd = session !== undefined ? host.cwdOf(session) : undefined
  const record = host.worktreeOf(sessionId) ?? null
  const profileName = host.groupNameOf(sessionId) ?? null
  const depth = host.worktreeDepthOf()
  const mainDir = host.primaryDirOf(sessionId, session) ?? null
  const dirs: WorktreeDirInfo[] = []
  const entries = host.groupEntriesOf(sessionId)
  if (entries !== undefined && entries.length > 0) {
    const probes = await mapLimited(entries, PROBE_CONCURRENCY, async entry => await probeRepo(entry.path))
    for (const [index, entry] of entries.entries()) {
      const probe = probes[index]!
      dirs.push({
        alias: entry.alias,
        path: entry.path,
        repo: probe.repositoryRoot !== undefined,
        repositoryRoot: probe.repositoryRoot ?? null,
        branch: probe.branch ?? null,
        current: dirIsCurrent(cwd, entry.path, record),
        worktree: worktreeStateOf(record, entry.path),
        kind: 'group',
        parent: null,
      })
    }
  } else {
    // 候选与进入侧同一份口径（`candidateDirs` 也只认主目录）：对话框列得出的目录，进入时一定认。
    const fallback = mainDir ?? undefined
    if (fallback !== undefined) {
      const probe = await probeRepo(fallback)
      dirs.push({
        alias: null,
        path: fallback,
        repo: probe.repositoryRoot !== undefined,
        repositoryRoot: probe.repositoryRoot ?? null,
        branch: probe.branch ?? null,
        current: dirIsCurrent(cwd, fallback, record),
        worktree: worktreeStateOf(record, fallback),
        kind: 'group',
        parent: null,
      })
    }
  }
  // 工作组的目录下递归找独立仓库（深度取插件配置）：父检出里那些位置本来就是空的，只有
  // 把它们列出来才能一起建。
  const seen = new Set(dirs.map(dir => normalizeKey(dir.path)))
  const children: Array<{ readonly owner: WorktreeDirInfo; readonly child: DescendantRepo }> = []
  for (const group of dirs) {
    if (!group.repo) continue
    for (const child of descendantRepos(group.path, seen, depth)) {
      seen.add(normalizeKey(child.path))
      children.push({ owner: group, child })
    }
  }
  const childProbes = await mapLimited(children, PROBE_CONCURRENCY, async item => await probeRepo(item.child.path))
  for (const [index, item] of children.entries()) {
    const probe = childProbes[index]!
    if (probe.repositoryRoot === undefined) continue
    const { owner, child } = item
    // 子仓库不单独登记记录：父目录在本会话有检出、且子仓库确实已随父检出建出时才算跟随。
    const ownerCheckout = checkoutEntryOf(record, owner.path)
    const followedCheckout = ownerCheckout !== undefined && existsSync(join(ownerCheckout.path, ...child.relative))
      ? ownerCheckout
      : undefined
    dirs.push({
      alias: child.relative.join('/'),
      path: child.path,
      repo: true,
      repositoryRoot: probe.repositoryRoot,
      branch: probe.branch ?? null,
      current: dirIsCurrent(cwd, child.path, record),
      worktree: followedCheckout === undefined ? null : { branch: followedCheckout.branch, role: 'follows' },
      kind: 'child',
      parent: child.parentPath,
    })
  }
  return {
    sessionId,
    profileName,
    mainDir,
    directory: host.worktreeDirectoryOf(),
    depth,
    worktree: record,
    dirs,
  }
}
