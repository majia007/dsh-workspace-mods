/**
 * 新会话 hero 里工作组 chip 的取名：写入在途时看本机意图，落定后只看快照。
 *
 * 单列出来是为了让这段判定能脱离 React 与 CSS Modules 单测（组件文件 import 了
 * `.module.css`，Node 测试不能直接读）。快照里找不到该配置（配置已删）或会话 id
 * 拿不到时返回 null，调用方据此不渲染 chip。
 *
 * @module client/profiles/hero-label
 */
import type { ProfilesSnapshot } from './api.ts'

/** 撤掉认领后，仍要能给用户看到正在移出的是哪一组。 */
export interface PendingRemoval {
  readonly sessionId: string
  readonly profileId: string
}

/**
 * 解析某个会话应显示的工作组名。
 * @param snapshot - 本页的 profiles 快照（未加载时为 null）。
 * @param claimedProfileId - 本机认领表里该会话的归属（绑定往返期间才有）。
 * @param sessionId - 会话 id（槽位 inject 传入，可能拿不到）。
 * @param removing - 仅解绑在途时传入点击对象，不把它写回认领表。
 * @returns 工作组名；未归属、配置已删或会话 id 无效时为 null。
 */
export function workgroupNameOf(
  snapshot: ProfilesSnapshot | null | undefined,
  claimedProfileId: string | undefined,
  sessionId: string | null | undefined,
  removing?: PendingRemoval | null,
): string | null {
  if (typeof sessionId !== 'string' || sessionId === '') return null
  // 宿主可复用已归属别组的空白会话；这时快照不是空的，但还没反映刚发出的绑定。
  const removingId = removing?.sessionId === sessionId ? removing.profileId : undefined
  const profileId = claimedProfileId ?? removingId ?? snapshot?.sessions?.[sessionId]
  if (profileId === undefined) return null
  return snapshot?.profiles?.find(profile => profile.id === profileId)?.name ?? null
}
