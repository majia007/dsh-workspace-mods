/**
 * 会话行菜单里的「设置工作组归属…」入口。
 *
 * 会话行菜单是宿主声明的 `sidebar.workspaces.session.menu.item` 列表槽（见
 * `contract/slots.ts`），入口只负责把这一行的会话 id 与标题交给配置对话框，并关掉
 * 菜单——对话框自己读 Host 快照并显示该会话当前的归属。
 *
 * 行本身必须用宿主的 {@link MenuItemButton}：槽位只要求 `role="menuitem"` 的 button，
 * 裸 button 会排进菜单但拿不到菜单行样式（浏览器默认边框 + 与其它行不同的左缩进），
 * 在一列有图标、有快捷键的菜单里格外突兀。组件式行与数据行共用同一份样式与键盘巡回。
 * @module client/profiles/SessionMenuEntry
 */
import { MenuItemButton } from '@deepseek-ai/dsh-client-ui-primitives'
import { StackedFoldersIcon } from '../rows/Rows.tsx'
import { openProfiles } from './ui.ts'

/** 菜单项拿到的宿主面（只取本入口用到的字段）。 */
export interface SessionMenuEntryProps {
  /** 这一行展示的会话 id。 */
  readonly sessionId: string
  /** 行标题：对话框顶部显示「此会话」时用它，没标题（空白会话）时为空串。 */
  readonly displayTitle: string
  /** 菜单开合状态；选中后先关菜单再开对话框。 */
  readonly useMenuOpenState: () => readonly [boolean, (open: boolean) => void]
}

/**
 * 渲染菜单项。
 * @param props - 行会话 id、行标题与菜单开合钩子。
 * @returns 宿主菜单行（`role="menuitem"`，样式由共享菜单提供）。
 */
export function SessionMenuEntry({ sessionId, displayTitle, useMenuOpenState }: SessionMenuEntryProps) {
  const [, setMenuOpen] = useMenuOpenState()
  return (
    <MenuItemButton
      icon={<StackedFoldersIcon size={16} />}
      onSelect={() => {
        setMenuOpen(false)
        openProfiles({ sessionId, sessionTitle: displayTitle })
      }}
    >
      设置工作组归属…
    </MenuItemButton>
  )
}
