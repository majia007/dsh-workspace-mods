/**
 * 新会话 hero 行的工作组只读标记。
 *
 * 宿主 hero 的「工作区」chip 显示 Workspace 标题、本身是工作区选择器，插件不能也没有
 * 理由改写它；工作组是插件自己的归属概念，所以在同一行的 `conversation.hero.options`
 * 槽里另挂一枚只读 chip。归属读本页的 profiles 快照（绑定在途时读本机认领），没有归属
 * 时不渲染。
 *
 * @module client/profiles/HeroWorkgroupChip
 */
import { useEffect } from 'react'
import type { ReactElement } from 'react'
import { StackedFoldersIcon } from '../rows/Rows.tsx'
import { useProfileClaims } from './claims.ts'
import { workgroupNameOf } from './hero-label.ts'
import { ensureProfilesLoaded, useProfilesUi } from './ui.ts'
import css from './HeroWorkgroupChip.module.css'

/** hero 行 options 槽的注入面：会话 id 由槽位渲染器以位置参数传入。 */
export interface HeroWorkgroupChipProps {
  readonly sessionId?: string | null
}

/**
 * 渲染只读工作组 chip。
 * @param props - 会话 id（拿不到时为 null）。
 * @returns chip 元素；未归属工作组或快照里查不到配置时返回 null。
 */
export function HeroWorkgroupChip({ sessionId }: HeroWorkgroupChipProps): ReactElement | null {
  const profiles = useProfilesUi()
  const claims = useProfileClaims()
  // hero 可能是页面第一屏：侧栏还没打开过时快照是空的，这里补一次读取（在途请求会被复用）。
  useEffect(() => { ensureProfilesLoaded() }, [])
  if (typeof sessionId !== 'string' || sessionId === '') return null
  const name = workgroupNameOf(profiles.snapshot, claims.get(sessionId), sessionId)
  if (name === null) return null
  return (
    <span className={css.heroChip} title={`本会话的工作组：${name}`}>
      <StackedFoldersIcon size={14} className={css.heroChipIcon} />
      <span className={css.heroChipLabel}>{name}</span>
    </span>
  )
}
