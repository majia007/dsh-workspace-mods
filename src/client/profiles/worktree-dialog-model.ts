/**
 * Git 工作树对话框的纯展示模型：目录分组、展示名、摘要与动态提示文案。
 *
 * 单独成文件便于在 Node 里脱离 React 与 CSS Modules 单测；组件只负责渲染与交互状态。
 * @module client/profiles/worktree-dialog-model
 */
import type { WorktreeCheckoutView, WorktreeDirView, WorktreeInfoView } from './api.ts'
import { insideDirectory, samePath } from './paths.ts'

/** 源目录的展示名：别名优先，没有别名时退回目录尾段。 */
export function dirLabel(dir: WorktreeDirView): string {
  if (dir.alias !== null && dir.alias !== '') return dir.alias
  return lastSegment(dir.path)
}

/** 路径尾段（记录里的源目录已不在当前目录列表时兜底展示）。 */
export function lastSegment(path: string): string {
  const segments = path.split(/[\\/]+/).filter(segment => segment !== '')
  return segments.length === 0 ? path : segments[segments.length - 1]!
}

/** 路径的展示名：在当前目录列表里找得到就用别名，否则退回尾段。 */
export function sourceLabel(info: WorktreeInfoView | null, source: string): string {
  const dir = info?.dirs.find(candidate => samePath(candidate.path, source))
  return dir === undefined ? lastSegment(source) : dirLabel(dir)
}

/** 这条目录在会话记录里的检出路（主检出或附加检出）；没记录为 undefined。 */
export function checkoutPathOf(info: WorktreeInfoView | null, dir: WorktreeDirView): string | undefined {
  const record = info?.worktree ?? null
  if (record === null) return undefined
  const all = [...record.primary === null ? [] : [record.primary], ...record.extras]
  return all.find(entry => samePath(entry.source, dir.path) || samePath(entry.path, dir.path))?.path
}

/** 一组工作目录：工作组的目录与挂在它下面展示的子仓库。 */
export interface DirSection {
  readonly group: WorktreeDirView
  readonly children: readonly WorktreeDirView[]
}

/**
 * 把 Host 返回的扁平目录列表分组：子仓库挂回包含它的最深的组目录。
 * Host 把子仓库追加在组目录之后、不保证紧邻；按路径归属分组后，子仓库紧跟在父目录下面。
 */
export function buildSections(dirs: readonly WorktreeDirView[]): readonly DirSection[] {
  const groups = dirs.filter(dir => dir.kind === 'group')
  const buckets = new Map<string, { group: WorktreeDirView; children: WorktreeDirView[] }>()
  for (const group of groups) buckets.set(group.path, { group, children: [] })
  for (const dir of dirs) {
    if (dir.kind !== 'child') continue
    let owner: WorktreeDirView | undefined
    for (const group of groups) {
      if (!insideDirectory(dir.path, group.path)) continue
      if (owner === undefined || group.path.length > owner.path.length) owner = group
    }
    if (owner !== undefined) buckets.get(owner.path)?.children.push(dir)
  }
  return [...buckets.values()]
}

/** 会话当前实际所在的源目录（未进入工作树时）：最深的「没有检出且在 cwd 下」的组目录。 */
export function currentSourceView(dirs: readonly WorktreeDirView[]): WorktreeDirView | undefined {
  return dirs
    .filter(dir => dir.kind === 'group' && dir.worktree === null && dir.current)
    .sort((left, right) => right.path.length - left.path.length)[0]
}

/** 列表下方动态提示的输入：是否选中会话主目录决定会不会切换工作目录。 */
export interface WorktreeNoteInput {
  /** 已勾选的目录数。 */
  readonly selectedCount: number
  readonly info: WorktreeInfoView | null
  readonly checkoutsCount: number
  readonly primary: WorktreeCheckoutView | null
  readonly mainAlias: string | null
  readonly mainSelected: boolean
  readonly currentSourceAlias: string | null
}

/**
 * 生成列表下方的动态提示与弱化标记。
 * @param input - 当前选中态与工作树摘要。
 * @returns 文案与是否用次要色（未选择任何目录时弱化）。
 */
export function worktreeNote(input: WorktreeNoteInput): { readonly text: string; readonly muted: boolean } {
  if (input.selectedCount === 0) {
    if (input.checkoutsCount === 0) {
      return { muted: true, text: '选择要创建或进入工作树的目录；可以多选。' }
    }
    const hint = input.primary !== null ? '退出工作树' : '清除检出记录'
    return { muted: true, text: `已有工作树的目录不能重复创建；要换分支，请先${hint}。` }
  }
  if (input.mainSelected && input.mainAlias !== null) {
    return {
      muted: false,
      text: `已选中会话主目录 ${input.mainAlias}：将切换会话工作目录到它的工作树；其余所选目录登记为附加检出。`,
    }
  }
  if (input.primary !== null) {
    return {
      muted: false,
      text: `本次只新增附加检出：会话工作目录仍是 ${sourceLabel(input.info, input.primary.source)} 的工作树 ${input.primary.branch}，不会切换。`,
    }
  }
  if (input.mainAlias === null) {
    return { muted: false, text: '只有会话主目录的检出会切换工作目录，其余所选目录登记为附加检出。' }
  }
  if (input.currentSourceAlias === null) {
    return { muted: false, text: `未选中会话主目录 ${input.mainAlias}：只登记附加检出，会话工作目录不变。` }
  }
  return {
    muted: false,
    text: `未选中会话主目录 ${input.mainAlias}：只登记附加检出，会话工作目录保持在 ${input.currentSourceAlias} 源目录。`,
  }
}

/** 主按钮文案：已有待建意图时改写为「更新记录」，多选时带数量。 */
export function worktreeCtaLabel(hasPending: boolean, selectedCount: number): string {
  if (hasPending) return '更新记录（下一条消息生效）'
  return selectedCount > 1 ? `下一条消息时创建 ${selectedCount} 个工作树` : '下一条消息时创建工作树'
}
