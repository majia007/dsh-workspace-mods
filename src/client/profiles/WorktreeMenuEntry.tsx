/**
 * 会话行菜单里的「Git 工作树…」入口。
 *
 * 与「设置工作组归属…」同一形状：只把这一行的会话 id 与标题交给对话框，目录列表与
 * 工作树状态由对话框现读。用宿主的 `MenuItemButton` 渲染（裸 button 拿不到菜单行样式）。
 * @module client/profiles/WorktreeMenuEntry
 */
import { MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives'
import { BranchGlyph } from './WorktreeChip.tsx'
import { openWorktreeDialog } from './worktree-ui.ts'
import type { SessionMenuEntryProps } from './SessionMenuEntry.tsx'

/**
 * 渲染菜单项。
 * @param props - 行会话 id、行标题与菜单开合钩子。
 * @returns 宿主菜单行。
 */
export function WorktreeMenuEntry({ sessionId, displayTitle, useMenuOpenState }: SessionMenuEntryProps) {
  const [, setMenuOpen] = useMenuOpenState()
  return (
    <MenuItemButton
      icon={<BranchGlyph size={16} />}
      onSelect={() => {
        setMenuOpen(false)
        openWorktreeDialog({ sessionId, sessionTitle: displayTitle })
      }}
    >
      Git 工作树…
    </MenuItemButton>
  )
}
