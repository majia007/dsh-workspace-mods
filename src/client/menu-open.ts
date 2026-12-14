/**
 * 行菜单打开态的旧宿主（0.2.2）判据。
 *
 * 宿主 0.3.0 起把「哪一行的菜单开着」从「打开的目标对象」换成「触发元素的实例 id」，
 * `sidebar.workspaces` 注入面随之改名（`contextMenuTarget` → `contextMenuOpener`）。
 * 同一份 fork 要同时跑在两版宿主上：0.3.0 走 id 自比（见 Rows 的 `menuOpener`），
 * 旧宿主走这里的按目标判等。
 *
 * 判据抽成纯函数是为了能直接测：这条分支此前没有任何测试，漏改时的表现不是报错，
 * 而是整块侧栏静默回退宿主原版（error boundary 兜住渲染抛错）。
 * @module menu-open
 */
import type { ContextMenuTarget } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** 组行判等要的两个身份：工作区行看 workspaceId，工作组行看 profileId。 */
export interface ProjectRowIdentity {
  readonly workspaceId?: WorkspaceId | undefined
  readonly profileId?: string | undefined
}

/**
 * 组行（工作区行 / 工作组行）的菜单是否由本行打开。
 * @param target - 旧宿主发布的当前打开目标；没有菜单或菜单已关闭时为 null / undefined。
 * @param row - 本行身份。
 * @returns 本行是否点亮菜单打开态。
 */
export function projectMenuOpen(target: ContextMenuTarget | null | undefined, row: ProjectRowIdentity): boolean {
  if (target === null || target === undefined) return false
  if (target.kind === 'workspace') {
    return row.workspaceId !== undefined && target.value.workspaceId === row.workspaceId
  }
  // 工作组行：菜单目标是它自己的目标族（工作组不是宿主工作区，不能借 workspace 目标）。
  return target.kind === 'workgroup' && row.profileId !== undefined && target.value.profileId === row.profileId
}

/**
 * 会话行的菜单是否由本行打开。
 * @param target - 旧宿主发布的当前打开目标。
 * @param sessionId - 本行的会话。
 * @returns 本行是否点亮菜单打开态。
 */
export function sessionMenuOpen(target: ContextMenuTarget | null | undefined, sessionId: SessionId): boolean {
  if (target === null || target === undefined) return false
  return target.kind === 'session' && target.value.sessionId === sessionId
}
