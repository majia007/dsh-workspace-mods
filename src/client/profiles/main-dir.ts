/**
 * 会话主目录 chip 的取名（纯函数，单测直读）。
 *
 * 主目录读 Host 快照的 `mainDirs`（Host 已校验并回落默认主目录）；别名从当前工作组
 * 的目录表里反查，查不到（配置被编辑过、目录已不在表里）就退到路径末段。
 * @module client/profiles/main-dir
 */
import type { ProfilesSnapshot } from './api.ts'
import { samePath } from './paths.ts'

/** 顶部主目录 chip 的展示数据。 */
export interface MainDirView {
  /** 目录在工作组里的别名；目录已不在表里时是路径末段。 */
  readonly label: string
  /** 主目录绝对路径。 */
  readonly path: string
  /** 所属工作组名。 */
  readonly groupName: string
}

/**
 * 解析某个会话的主目录展示数据。
 * @param snapshot - 本页的 profiles 快照（未加载时为 null）。
 * @param sessionId - 会话 id（槽位 inject 传入，可能拿不到）。
 * @returns 展示数据；未归属、配置已删或快照未到时为 null。
 */
export function mainDirView(
  snapshot: ProfilesSnapshot | null | undefined,
  sessionId: string | null | undefined,
): MainDirView | null {
  if (typeof sessionId !== 'string' || sessionId === '') return null
  const profileId = snapshot?.sessions?.[sessionId]
  if (profileId === undefined) return null
  const profile = snapshot?.profiles.find(candidate => candidate.id === profileId)
  if (profile === undefined) return null
  const path = snapshot?.mainDirs?.[sessionId] ?? profile.root
  const alias = samePath(profile.root, path)
    ? profile.rootAlias
    : profile.extras.find(extra => samePath(extra.path, path))?.alias
  return { label: alias ?? lastSegment(path), path, groupName: profile.name }
}

/** 路径末段（`D:\work\web` → `web`）；取不到时退回整条路径。 */
function lastSegment(path: string): string {
  const segments = path.split(/[\\/]+/).filter(segment => segment !== '')
  return segments[segments.length - 1] ?? path
}
