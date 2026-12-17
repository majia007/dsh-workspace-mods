/**
 * 工作组配置对话框的纯草稿模型：建草稿、目录增删、默认主目录调整与保存载荷。
 *
 * 单独成文件便于在 Node 里脱离 React 与 CSS Modules 单测；组件只负责渲染与异步调用。
 * @module client/profiles/profiles-dialog-model
 */
import type { WorkspaceProfileView } from './api.ts'
import { samePath } from './paths.ts'

/** 编辑器里的一行目录：别名 + 路径。默认主目录只是被标记的那一行。 */
export interface DraftDir {
  alias: string
  path: string
}

/** 编辑器的草稿：新建时没有 id，编辑时带回原 id。 */
export interface Draft {
  id?: string
  name: string
  dirs: DraftDir[]
  /** 默认主目录在 `dirs` 里的下标。 */
  main: number
}

/** 目录下拉的来源：侧栏已有的工作区（用户在那里看得见的就是这份列表）。 */
export interface ProfilesDialogWorkspace {
  /** 绝对目录路径——写进配置的值。 */
  readonly path: string
  /** 工作区标题；默认就是目录名，重命名过才带额外信息。 */
  readonly title: string
}

/** 把一份配置转成编辑器草稿：默认主目录固定排在首行下标 0。 */
export function draftOf(profile: WorkspaceProfileView): Draft {
  return {
    id: profile.id,
    name: profile.name,
    dirs: [{ alias: profile.rootAlias, path: profile.root }, ...profile.extras.map(extra => ({ ...extra }))],
    main: 0,
  }
}

/** 新建草稿：从会话进入时预填该会话的工作区并自动补别名，省得再从下拉里找一遍。 */
export function newDraft(anchorPath: string | null): Draft {
  return anchorPath === null
    ? { name: '', dirs: [{ alias: '', path: '' }], main: 0 }
    : { name: '', dirs: [{ alias: aliasOfPath(anchorPath), path: anchorPath }], main: 0 }
}

/** 下拉项文案：标题通常就是目录名（与路径尾段重复），只有重命名过才并排显示。 */
export function choiceLabel(workspace: ProfilesDialogWorkspace): string {
  const title = workspace.title.trim()
  if (title === '') return workspace.path
  return workspace.path.toLowerCase().endsWith(title.toLowerCase())
    ? workspace.path
    : `${title} — ${workspace.path}`
}

/**
 * 从目录路径推一个默认别名。Host 要求别名非空且不含空白与路径分隔符（它进的是提示
 * 文本，模型按 `别名 → 路径` 读），所以挑目录尾段并把空白换成 `-`；用户填过的不动。
 * @param path - 选中的目录。
 * @returns 可作为别名的字符串（路径为空或只有分隔符时为空串）。
 */
export function aliasOfPath(path: string): string {
  const segments = path.split(/[\\/]+/).filter(segment => segment !== '')
  return (segments[segments.length - 1] ?? '').replace(/\s+/g, '-').replace(/[\\/:]/g, '-')
}

/** 一份配置的附加目录摘要（别名列表；完整路径在悬浮提示里）。 */
export function extrasSummary(profile: WorkspaceProfileView): string {
  if (profile.extras.length === 0) return '无附加目录'
  return profile.extras.map(extra => extra.alias).join('、')
}

/** 草稿的目录表是否仍包含指定目录（从会话进入时保存前的前置校验）。 */
export function draftHasDirectory(draft: Draft, path: string): boolean {
  return draft.dirs.some(dir => dir.path !== '' && samePath(dir.path, path))
}

/** 移除一行目录；移除默认主目录时由同位的下一行（或新的末行）接手标记。 */
export function removeDraftDir(draft: Draft, index: number): Draft {
  if (draft.dirs.length <= 1) return draft
  const dirs = draft.dirs.filter((_, position) => position !== index)
  const main = draft.main === index
    ? Math.min(index, dirs.length - 1)
    : draft.main > index ? draft.main - 1 : draft.main
  return { ...draft, dirs, main }
}

/** 保存载荷的构造：默认主目录成为 `root`/`rootAlias`，其余目录成为 `extras`。 */
export function buildSavePayload(draft: Draft, acknowledgeUnbind: boolean): Record<string, unknown> {
  const main = draft.dirs[draft.main] ?? draft.dirs[0] ?? { alias: '', path: '' }
  const extras = draft.dirs
    .filter((_, index) => index !== draft.main)
    .map(dir => ({ alias: dir.alias, path: dir.path }))
  return {
    action: 'save',
    acknowledgeUnbind,
    profile: {
      ...(draft.id === undefined ? {} : { id: draft.id }),
      name: draft.name,
      root: main.path,
      rootAlias: main.alias,
      extras,
    },
  }
}
