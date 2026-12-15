/**
 * 会话顶部的只读主目录 chip。
 *
 * 会话主目录决定工作树默认源与主检出，创建或绑定时确定。工作区不会随检出变化，
 * 此处也不提供事后改主目录的入口。
 * 只在会话已绑定工作组时渲染：未绑定会话的主目录就是它自己的工作区，侧栏行已经写了。
 * @module client/profiles/MainDirChip
 */
import { useEffect } from 'react'
import type { ReactElement } from 'react'
import { mainDirView } from './main-dir.ts'
import { ensureProfilesLoaded, refreshProfilesQuietly, useProfilesUi } from './ui.ts'
import css from './MainDirChip.module.css'

/** 顶部主目录 chip 的注入面：会话 id 由槽位渲染器以位置参数传入。 */
export interface MainDirChipProps {
  readonly sessionId?: string | null
}

/** 单文件夹图标（自绘，不依赖 ui-primitives 的图标导出面）。 */
function FolderGlyph({ size = 14 }: { readonly size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={css.mainDirChipIcon}>
      <path
        d="M2.2 4.7c0-.7.5-1.2 1.2-1.2h2.4l1.2 1.4h5.6c.6 0 1.2.5 1.2 1.2v6.1c0 .7-.6 1.2-1.2 1.2H3.4c-.7 0-1.2-.5-1.2-1.2V4.7Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * 渲染只读主目录 chip。
 * @param props - 会话 id（拿不到时为 null）。
 * @returns chip 元素；未归属工作组、配置已删或快照未到时返回 null。
 */
export function MainDirChip({ sessionId }: MainDirChipProps): ReactElement | null {
  const profiles = useProfilesUi()
  // 切会话时补读其它页面或工具写下的归属；和工作树 chip 共用在途请求，不抢面板错误。
  useEffect(() => {
    if (typeof sessionId !== 'string' || sessionId === '') return
    ensureProfilesLoaded()
    void refreshProfilesQuietly()
  }, [sessionId])
  const view = mainDirView(profiles.snapshot, sessionId)
  if (view === null) return null
  const title = `会话主目录：${view.label}\n${view.path}\n工作组：${view.groupName}`
  return (
    <span className={css.mainDirChip} title={title} role="status" aria-label={title}>
      <FolderGlyph size={14} />
      <span className={css.mainDirChipLabel}>{view.label}</span>
    </span>
  )
}
