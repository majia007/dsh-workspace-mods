/**
 * 宿主 `ui-workspace` 导航/快捷键契约的**裁剪副本**。
 *
 * 本 fork 只替换 `sidebar.workspaces` 的组件，菜单、会话操作对话框、toast、快捷键命令都在
 * 宿主包里运行，所以我们只需要三件东西：`openWorkspace`（从工作组建会话时在会话成为主视图
 * 之前拿到 id）、`startSession` 的入参形状、`WorkspaceShortcutState`（标题栏动作簇读
 * `addRequested` 等请求状态）。
 *
 * 完整的 `UiWorkspace` / `WorkspaceShortcutControls` 实现副本（旧的 `navigation.ts` /
 * `shortcuts.ts` / `session-actions/` / `toast/`）没有接线、也不会被合并，已删除；将来要
 * 自己接其中一块，从 DSH checkout 重新 vendor **当时**的版本，不要恢复历史副本。
 * @module client/contract/workspace
 */
import type { DraftInitializationOptions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** 会话初稿准备与 agent 预设（`startSession` 的选填项）。 */
export interface StartSessionOptions extends DraftInitializationOptions {
  /** 会话使用的 agent 预设；省略时用 Host 默认。 */
  readonly agentPreset?: string
}

/** 本 fork 消费的宿主导航面：只有「连接工作区并打开它的会话」这一条。 */
export interface UiWorkspace {
  /**
   * 连接一个工作区并打开它的会话（已有空白会话时复用它）。
   * @param workspaceId - 目标工作区。
   * @param beforeOpen - 会话成为主视图**之前**同步拿到会话 id 的钩子；之后被导航取代时跳过。
   * @param options - 会话选填项。
   * @returns 打开完成；被取代的请求可能建了会话但不会打开它。
   */
  openWorkspace(
    workspaceId: WorkspaceId,
    beforeOpen?: (sessionId: SessionId) => void,
    options?: Pick<StartSessionOptions, 'agentPreset'>,
  ): Promise<void>
}

/** 浏览区消费的瞬时请求状态：本 fork 只读 `addRequested` 与 `searchRequest`，其余两个字段保留与宿主对象同形。 */
export interface WorkspaceShortcutState {
  readonly searchRequest: number
  readonly addRequested: boolean
  readonly directoryBusy: boolean
  readonly renameTarget: { readonly sessionId: SessionId; readonly currentTitle: string } | null
}
