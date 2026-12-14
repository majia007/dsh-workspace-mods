/**
 * worktree 的两枚入口 chip：会话顶部的状态标记、新会话 hero 行的「工作树」按钮。
 *
 * 两者都读本页 profiles 快照的 `worktrees` 段（Host 的 `workspace-sidebar.json`），点击
 * 打开同一个对话框。**只认本插件建的检出**：forge 面板建的不在这里显示（两边记录不
 * 互通，文档里写明）。
 * @module client/profiles/WorktreeChip
 */
import { useEffect } from 'react'
import type { ReactElement } from 'react'
import { ensureProfilesLoaded, refreshProfilesQuietly, useProfilesUi } from './ui.ts'
import { usePendingWorktree } from './worktree-pending-hook.ts'
import { openWorktreeDialog } from './worktree-ui.ts'
import type { ProfilesSnapshot } from './api.ts'
import css from './WorktreeChip.module.css'

/** 简单的分支图标（自绘，不依赖 ui-primitives 的图标导出面）。 */
export function BranchGlyph({ size = 14 }: { readonly size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={css.worktreeChipIcon}>
      <circle cx="4.5" cy="3.5" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="4.5" cy="12.5" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="11.5" cy="5.5" r="1.6" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4.5 5.1v5.8M11.5 7.1c0 2-2.4 3.1-4.4 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

/** 路径比较：win32 下大小写与分隔符都归一。 */
function samePath(left: string, right: string): boolean {
  return left.replace(/\\/g, '/').toLowerCase() === right.replace(/\\/g, '/').toLowerCase()
}

/** 源目录在快照里的别名；找不到时为 null。 */
function sourceAlias(snapshot: ProfilesSnapshot | null, sessionId: string, source: string): string | null {
  const profileId = snapshot?.sessions[sessionId]
  if (profileId === undefined) return null
  const profile = snapshot?.profiles.find(candidate => candidate.id === profileId)
  if (profile === undefined) return null
  if (samePath(profile.root, source)) return profile.rootAlias
  return profile.extras.find(extra => samePath(extra.path, source))?.alias ?? null
}

/** 会话顶部的 worktree 标记：没有记录时不渲染（普通会话一个像素都不多）。 */
export function WorktreeHeaderChip({ sessionId }: { readonly sessionId?: string | null }): ReactElement | null {
  const profiles = useProfilesUi()
  // 记录可能由模型工具（session_worktree）写入，客户端不会收到通知：每次挂载（切到该
  // 会话）都静默刷一次快照，避免 chip 要等整页刷新才出现。
  useEffect(() => {
    ensureProfilesLoaded()
    void refreshProfilesQuietly()
  }, [])
  if (typeof sessionId !== 'string' || sessionId === '') return null
  const record = profiles.snapshot?.worktrees[sessionId]
  if (record === undefined) return null
  const primary = record.primary
  const alias = primary === null ? null : sourceAlias(profiles.snapshot, sessionId, primary.source)
  // 主检出可空：只登记了附加检出时会话 cwd 没动，chip 只报附加条数。
  const title = primary !== null
    ? `Git 工作树：${primary.branch}\n${primary.path}`
    : `已登记 ${record.extras.length} 个附加检出（会话工作目录未动）`
  const label = primary !== null ? primary.branch : `${record.extras.length} 个附加检出`
  return (
    <button
      type="button"
      className={css.worktreeChip}
      title={title}
      onClick={() => { openWorktreeDialog({ sessionId }) }}
    >
      <BranchGlyph size={14} />
      <span className={css.worktreeChipLabel}>{label}</span>
      {primary !== null && record.extras.length > 0 && <span className={css.worktreeChipAlias}>+{record.extras.length}</span>}
      {alias !== null && <span className={css.worktreeChipAlias}>@{alias}</span>}
    </button>
  )
}

/** 新会话 hero 行的入口：未记时是「工作树」按钮，已记录（待引导）时显示分支名，已建时显示分支名（只有附加检出时显示条数）。 */
export function WorktreeHeroButton({ sessionId }: { readonly sessionId?: string | null }): ReactElement | null {
  const profiles = useProfilesUi()
  const pending = usePendingWorktree(sessionId)
  useEffect(() => { ensureProfilesLoaded() }, [])
  if (typeof sessionId !== 'string' || sessionId === '') return null
  const record = profiles.snapshot?.worktrees[sessionId]
  const active = record !== undefined || pending !== undefined
  const label = record !== undefined
    ? record.primary?.branch ?? `${record.extras.length} 个附加检出`
    : pending !== undefined ? (pending.name ?? '待引导') : '工作树'
  const title = record !== undefined
    ? record.primary !== null ? `Git 工作树：${record.primary.branch}` : `已登记 ${record.extras.length} 个附加检出`
    : pending !== undefined
      ? '已记录：下一条消息将带上 worktree 指引（点击可修改或取消）'
      : '在 Git 工作树中开始这个会话'
  return (
    <button
      type="button"
      className={active ? `${css.worktreeChip} ${css.worktreeChipActive}` : css.worktreeChip}
      title={title}
      onClick={() => { openWorktreeDialog({ sessionId }) }}
    >
      <BranchGlyph size={14} />
      <span className={css.worktreeChipLabel}>{label}</span>
    </button>
  )
}
