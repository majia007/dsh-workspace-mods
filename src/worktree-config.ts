/**
 * Git 工作树的配置：检出池目录与子仓库递归深度。
 *
 * 与 `display.ts` / `messaging.ts` 同一套做法：Host 侧归一化后写进
 * `$DSH_HOME/workspace-mods.json`，配置页客户端表单先校验并拒绝非法值、Host 再归一化兜底。
 * 目录是相对源仓库根的路径，默认 `.worktrees`（复数：它是一个池，里面每条分支一个检出）；
 * 深度是向下查找独立仓库的层数，
 * 默认 3 层（父仓库下 `pkg-a` 是第 1 层，`pkg-a/vendor/lib-b` 是第 3 层）。
 * @module worktree-config
 */

/** 工作树配置。 */
export interface WorktreeConfig {
  /** 检出池目录（相对源仓库根，正斜杠分隔）。 */
  readonly directory: string
  /** 子仓库递归层数；0 表示不自动检出子仓库。 */
  readonly depth: number
}

/** 默认配置。 */
export const DEFAULT_WORKTREE: WorktreeConfig = { directory: '.worktrees', depth: 3 }

/** 深度下限（0 = 只建选中仓库本身）。 */
export const WORKTREE_DEPTH_MIN = 0

/** 深度上限：再深就该把那层目录单独登记进工作组了。 */
export const WORKTREE_DEPTH_MAX = 6

/**
 * 池目录是否合法：相对路径、没有空段/`.`/`..`、不是绝对路径。
 * @param raw - 原始输入。
 * @returns 是否可以作为池目录。
 */
export function isValidWorktreeDirectory(raw: string): boolean {
  const value = raw.trim().replace(/\\/g, '/')
  if (value === '' || value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return false
  return !value.split('/').some(segment => segment === '' || segment === '.' || segment === '..')
}

/**
 * 归一化池目录：必须是相对路径、不能有 `..` 段。
 * @param raw - 原始输入。
 * @returns 归一化后的目录；非法时退回默认值。
 */
export function normalizeWorktreeDirectory(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_WORKTREE.directory
  let value = raw.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  while (value.startsWith('./')) value = value.slice(2)
  if (value === '' || value.startsWith('/') || /^[a-zA-Z]:/.test(value)) return DEFAULT_WORKTREE.directory
  if (value.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) {
    return DEFAULT_WORKTREE.directory
  }
  return value
}

/**
 * 归一化整份配置（坏值逐项退回默认）。
 * @param raw - 原始输入（对象或任意值）。
 * @returns 合法配置。
 */
export function normalizeWorktree(raw: unknown): WorktreeConfig {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const depth = typeof record['depth'] === 'number' && Number.isInteger(record['depth'])
    ? Math.min(WORKTREE_DEPTH_MAX, Math.max(WORKTREE_DEPTH_MIN, record['depth']))
    : DEFAULT_WORKTREE.depth
  return { directory: normalizeWorktreeDirectory(record['directory']), depth }
}

/**
 * 表单草稿与当前配置是否有差异（客户端按钮启用判据）。
 * @param draft - 表单里的目录与深度文本。
 * @param current - 当前配置。
 * @returns 是否不同。
 */
export function worktreeDraftDiffers(
  draft: { readonly directory: string; readonly depth: string },
  current: WorktreeConfig,
): boolean {
  return draft.directory.trim() !== current.directory || draft.depth.trim() !== String(current.depth)
}
