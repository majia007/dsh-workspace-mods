/**
 * 待创建意图的 React 订阅入口（store 与触发钩子在 `worktree-pending.ts`，那边不引 React，
 * 便于在 node 单测里直驱）。
 * @module client/profiles/worktree-pending-hook
 */
import { useSyncExternalStore } from 'react'
import { getPendingWorktree, subscribePendingWorktree, type PendingWorktree } from './worktree-pending.ts'

/**
 * 订阅某会话的待创建意图（hero 按钮/对话框用）。
 * @param sessionId - 会话 id。
 * @returns 当前意图或 undefined。
 */
export function usePendingWorktree(sessionId: string | null | undefined): PendingWorktree | undefined {
  return useSyncExternalStore(
    subscribePendingWorktree,
    () => getPendingWorktree(sessionId),
    () => getPendingWorktree(sessionId),
  )
}
