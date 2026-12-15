/**
 * 新会话 hero 行的工作组 chip：归属标记 + 移出动作 + 状态反馈。
 *
 * 宿主 hero 的「工作区」chip 显示 Workspace 标题、本身是工作区选择器；工作组是插件自己
 * 的归属概念，所以在同一行的 `conversation.hero.options` 槽另挂一枚 chip。首次加载占位，
 * 绑定时可以直接点 × 排队解绑，只有解绑在途才禁用 ×。失败保留 Host 原文并允许重试。
 *
 * 叉号只做「移出本会话」：不移动工作区、不归档、不删会话；后续换工作区继续按「目标
 * 目录是否在当前组的目录集合里」判定（见 `workspace-adopt`）。
 * @module client/profiles/HeroWorkgroupChip
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { StackedFoldersIcon } from '../rows/Rows.tsx'
import { useProfileClaims } from './claims.ts'
import { workgroupNameOf, type PendingRemoval } from './hero-label.ts'
import { bindProfileSession, ensureProfilesLoaded, useProfilesUi } from './ui.ts'
import { isUnbinding, useUnbinding } from './unbinding.ts'
import css from './HeroWorkgroupChip.module.css'

/** hero 行 options 槽的注入面：会话 id 由槽位渲染器以位置参数传入。 */
export interface HeroWorkgroupChipProps {
  readonly sessionId?: string | null
}

/**
 * 渲染工作组 chip。
 * @param props - 会话 id（拿不到时为 null）。
 * @returns chip 元素；快照加载中给占位、未归属工作组时返回 null。
 */
export function HeroWorkgroupChip({ sessionId }: HeroWorkgroupChipProps): ReactElement | null {
  const profiles = useProfilesUi()
  const claims = useProfileClaims()
  const pending = useUnbinding(sessionId)
  const [removal, setRemoval] = useState<(PendingRemoval & { error: string | null }) | null>(null)
  const valid = typeof sessionId === 'string' && sessionId !== ''
  const claimed = valid ? claims.get(sessionId) : undefined
  const binding = valid ? profiles.snapshot?.sessions?.[sessionId] : undefined
  const profileId = claimed ?? binding
  useEffect(() => { if (valid) ensureProfilesLoaded() }, [sessionId, valid])
  // 另一个入口解除了归属或改绑后，不把旧失败带到下一次同组绑定。
  useEffect(() => {
    if (!pending && removal !== null && (removal.sessionId !== sessionId || removal.profileId !== profileId)) {
      setRemoval(null)
    }
  }, [pending, profileId, removal, sessionId])
  if (!valid) return null

  // 首帧 effect 还没发请求，loading 也是 false；没拿到快照不等于没有归属。
  if (profiles.snapshot === null) {
    if (profiles.loading || profiles.error === null) {
      return <span className={css.heroChipSkeleton} role="status" aria-busy="true" aria-label="正在读取工作组" />
    }
    return (
      <button
        type="button"
        className={`${css.heroChip} ${css.heroChipError} ${css.heroChipRetry}`}
        title={`读取工作组失败：${profiles.error}`}
        onClick={() => { ensureProfilesLoaded() }}
      >读取工作组失败，重试</button>
    )
  }
  const name = workgroupNameOf(profiles.snapshot, claimed, sessionId, pending ? removal : null)
  if (name === null) return null

  const bindingInFlight = claimed !== undefined && claimed !== binding
  const busy = pending || bindingInFlight
  const failure = !busy && removal?.sessionId === sessionId && removal.profileId === profileId ? removal.error : null
  const title = failure !== null
    ? `工作组：${name}\n移出失败：${failure}`
    : pending
      ? `正在把本会话移出工作组「${name}」…`
      : bindingInFlight
        ? `工作组：${name}（绑定中…）`
        : `本会话的工作组：${name}`

  const unbind = (): void => {
    // 多个视图共享同一条写入队列，点击时再读一次，防止另一个入口刚刚提交过解绑。
    if (profileId === undefined || isUnbinding(sessionId)) return
    const target = { sessionId, profileId, error: null }
    setRemoval(target)
    const finish = (error: string | null): void => {
      // 晚到的结果只更新自己那次点击；撤认领与解绑标记由队列统一管理。
      setRemoval(current => current !== target ? current : error === null ? null : { ...target, error })
      if (error !== null) console.warn('[workspace-sidebar] 移出工作组失败:', error)
    }
    void bindProfileSession(sessionId, null).then(finish, (reason: unknown) => {
      finish((reason as Error)?.message || String(reason))
    })
  }

  return (
    <span
      className={failure !== null ? `${css.heroChip} ${css.heroChipError}` : css.heroChip}
      title={title}
      role="group"
      aria-label={title}
      aria-busy={busy}
    >
      {busy
        ? <span className={css.heroChipSpinner} role="status" aria-label={title} />
        : <StackedFoldersIcon size={14} className={css.heroChipIcon} />}
      <span className={css.heroChipLabel} role={failure === null ? undefined : 'alert'}>
        {failure === null ? name : `移出失败：${name}`}
      </span>
      <button
        type="button"
        className={css.heroChipRemove}
        title={failure !== null ? `重试移出工作组：${failure}` : pending ? title : '移出工作组'}
        aria-label={failure !== null ? `重试把本会话移出工作组「${name}」：${failure}` : `把本会话移出工作组「${name}」`}
        disabled={pending}
        onClick={unbind}
      >×</button>
    </span>
  )
}
