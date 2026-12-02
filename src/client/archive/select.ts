/**
 * 「快速归档」的候选挑选（纯函数）。
 *
 * 判定口径与侧栏行上的时间一致：行的最后活动时间取宿主 `updatedAt`（最近一次用户
 * 提示）与本插件 `workspaceSidebarActivity` 投影里的最新事件时间中的较大者（见
 * `client/tree.ts` 的 `sessionUpdatedAt`），所以「x 天以外」在界面上说的就是行上
 * 显示的那个时间。
 *
 * 归档本身只是宿主归档集合的写入（会话不删除、可在「全部对话（显示已归档）」里恢复），
 * 所以这里只做筛选，不碰任何存储。
 * @module client/archive/select
 */

/** 一天的毫秒数。 */
export const DAY_MS = 86_400_000

/** 阈值上限：输入框与解析共用同一个范围（天）。 */
export const MAX_ARCHIVE_DAYS = 999

/** 一个候选会话：侧栏快照里画得出来的那一行。 */
export interface ArchiveCandidate {
  /** 会话 id（提交给 Host 的就是它）。 */
  readonly sessionId: string
  /** 行标题（空白会话为空串，面板显示时退回 id）。 */
  readonly title: string
  /** 行上显示的最后活动时间（epoch ms）。 */
  readonly lastActivityAt: number
}

/**
 * 解析用户输入的天数。
 * @param input - 输入框原文。
 * @returns 1..999 的整数；空串、小数、越界或非数字都是 null（面板提示重新输入）。
 */
export function parseDays(input: string): number | null {
  const trimmed = input.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const days = Number(trimmed)
  if (!Number.isSafeInteger(days) || days < 1 || days > MAX_ARCHIVE_DAYS) return null
  return days
}

/**
 * 挑出「最后活动早于 cutoff」的候选。
 * @param candidates - 该目标的成员会话（已排除归档中的）。
 * @param days - 阈值天数（调用方保证已解析；非正数或越界一律返回空表）。
 * @param now - 当前时间（epoch ms），可注入以便测试。
 * @returns 需要归档的候选，保持传入顺序。
 */
export function selectStaleSessions(
  candidates: readonly ArchiveCandidate[],
  days: number,
  now: number = Date.now(),
): readonly ArchiveCandidate[] {
  if (!Number.isSafeInteger(days) || days < 1) return []
  const cutoff = now - days * DAY_MS
  return candidates.filter(candidate => candidate.lastActivityAt < cutoff)
}

/**
 * 把多份成员名单合成一份（「管理项目」菜单的整栏归档）。
 *
 * 工作组绑定的会话本来就在它所属工作区的名单里：两份名单直接拼接会让同一个会话
 * 出现两次，弹窗里的数量与行数对不上，提交时也会重复发同一个 id。
 * @param groups - 多份会话 id 名单（工作区成员、工作组绑定成员、未分组会话）。
 * @returns 去重后的 id，保持首次出现的顺序。
 */
export function unionSessionIds<T extends string>(
  ...groups: readonly (readonly T[])[]
): T[] {
  const seen = new Set<T>()
  const ids: T[] = []
  for (const group of groups) {
    for (const id of group) {
      if (seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
  }
  return ids
}