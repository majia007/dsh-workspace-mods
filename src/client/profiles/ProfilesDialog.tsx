/**
 * 工作组配置对话框。
 *
 * 配置的真源在 Host：这里只渲染 `useProfilesUi()` 的快照，所有变更经
 * `runProfileMutation()` 落到 `$DSH_HOME/workspace-sidebar.json`，面板不乐观更新
 * （失败时直接显示 Host 的原文）。从会话行打开时面板顶部显示该会话当前的归属，
 * 并给每份配置一个「用于此会话」的显式绑定入口——工作组与目录不自动挂钩，绑定
 * 是唯一的归属手段。
 *
 * **从会话进入时的三条约束**（目的：任务的工作区与工作组的目录集合不脱节）：
 * 1. 只列**包含**该会话工作区的工作组（组里任何一条目录与之相等）；不匹配的隐藏并报数量。
 * 2. 已归属的会话可直接改绑到其它包含其工作区的工作组（当前已绑定的那一项只标「此会话」）。
 * 3. 新建工作组预填该会话的工作区，保存前校验它仍在目录表里。
 *
 * 编辑器里所有目录都是同一种行（别名 + 目录下拉 + 移除），默认主目录只是其中被标记
 * 的那一个：右侧的「设为默认主目录」直接改标记，不需要先把某个目录填进单独的槽。
 * 从工作组新建默认落在这条目录；会话自己的主目录在创建/绑定时定，缺失或失效才用
 * 组默认值。顶部只读 chip 和工作树默认源看的是会话主目录。
 * 目录只能从侧栏已有的工作区里选，不接受手输路径：手输只会打错一个看着对的
 * 路径，然后整份配置静默不命中。当前值不在工作区列表里时（工作区已被删、或旧配置
 * 本来就是手输的）照原样保留并标注，下拉不得顺手把已经配好的目录清掉。
 * @module client/profiles/ProfilesDialog
 */
import { useEffect, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkspaceExtraView, WorkspaceProfileView } from './api.ts'
import { bindProfileSession, clearEditRequest, closeProfiles, runProfileMutation, useProfilesUi, type ProfilesUiState } from './ui.ts'
import { useUnbinding } from './unbinding.ts'
import { profileContainsPath, samePath } from './paths.ts'
import type { FilterSelectOption } from '../ui/filter-select.ts'
import { FilterSelect } from '../ui/FilterSelect.tsx'
import css from './ProfilesDialog.module.css'

/**
 * 局部类名映射。CSS Modules 的编译模式是 `dsws-[local]`，本文件的局部名必须带
 * `profiles` 前缀：`root`/`list`/`empty`/`rowActions` 这类裸名会与 fork 里同名的
 * 宿主类坍缩成同一个全局选择器，而本文件在 `CSS_SHEET_ORDER` 里晚于侧栏注入——冲突
 * 属性的胜者会变成对话框，反过来改掉侧栏布局。映射层让 JSX 保持短名，类名本身
 * 仍是全限定的。
 */
const cls = {
  modal: css.profilesModal,
  root: css.profilesRoot,
  hint: css.profilesHint,
  hintGroup: css.profilesHintGroup,
  sessionLine: css.profilesSessionLine,
  sessionLabel: css.profilesSessionLabel,
  sessionValue: css.profilesSessionValue,
  sessionState: css.profilesSessionState,
  error: css.profilesError,
  list: css.profilesList,
  empty: css.profilesEmpty,
  row: css.profilesRow,
  rowMain: css.profilesRowMain,
  titleLine: css.profilesTitleLine,
  name: css.profilesName,
  badge: css.profilesBadge,
  badgeSession: css.profilesBadgeSession,
  pathLine: css.profilesPathLine,
  extrasLine: css.profilesExtrasLine,
  rowActions: css.profilesRowActions,
  danger: css.profilesDanger,
  listFooter: css.profilesListFooter,
  form: css.profilesForm,
  field: css.profilesField,
  label: css.profilesLabel,
  input: css.profilesInput,
  dirs: css.profilesDirs,
  dirsHead: css.profilesDirsHead,
  dirRow: css.profilesDirRow,
  dirAlias: css.profilesDirAlias,
  dirPath: css.profilesDirPath,
  dirMain: css.profilesDirMain,
  mainBadge: css.profilesMainBadge,
  notice: css.profilesNotice,
  confirm: css.profilesConfirm,
  confirmList: css.profilesConfirmList,
  confirmActions: css.profilesConfirmActions,
  formFooter: css.profilesFormFooter,
}

/** 编辑器里的一行目录：别名 + 路径。默认主目录只是被标记的那一行。 */
interface DraftDir {
  alias: string
  path: string
}

/** 编辑器的草稿：新建时没有 id，编辑时带回原 id。 */
interface Draft {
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

/** 对话框 props。 */
interface ProfilesDialogProps {
  /** 可选的目录：侧栏工作区列表（空表时下拉只有占位项）。 */
  readonly workspaces: readonly ProfilesDialogWorkspace[]
  /** 在这份工作组的默认主目录里新建一个会话（目录解析与 navigation 调用在浏览区）。 */
  readonly onStartSession: (profile: WorkspaceProfileView) => void
  /** 从会话进入时的锚点：该会话所属工作区（未知时 null，不做包含校验）。 */
  readonly sessionWorkspace: ProfilesDialogWorkspace | null
  /** 会话 id → 展示标题：保存冲突的二次确认要按标题列出会被解绑的会话。 */
  readonly sessionTitleOf: (sessionId: string) => string
}

const EMPTY_DRAFT: Draft = { name: '', dirs: [{ alias: '', path: '' }], main: 0 }

function draftOf(profile: WorkspaceProfileView): Draft {
  return {
    id: profile.id,
    name: profile.name,
    dirs: [{ alias: profile.rootAlias, path: profile.root }, ...profile.extras.map(extra => ({ ...extra }))],
    main: 0,
  }
}

/** 下拉项文案：标题通常就是目录名（与路径尾段重复），只有重命名过才并排显示。 */
function choiceLabel(workspace: ProfilesDialogWorkspace): string {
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
 * @returns 可作为别名的字符串（可能为空，例如路径只有盘符）。
 */
function aliasOfPath(path: string): string {
  const segments = path.split(/[\\/]+/).filter(segment => segment !== '')
  return (segments[segments.length - 1] ?? '').replace(/\s+/g, '-').replace(/[\\/:]/g, '-')
}

/**
 * 目录选择器：选项只有侧栏已有的工作区，可以按关键词筛（带筛选的公共下拉
 * `client/ui/FilterSelect`）。
 *
 * 当前值不在可选项里时原样保留并标注——下拉不该把已经配好的目录静默清掉（工作区被删、
 * 或旧配置是手输的路径都会走到这里）。这一行不可选，只负责说清「现在是什么」。
 * @param props - 当前值、可选目录、无障碍标签、要排除的已用目录、附加类名与变更回调。
 * @returns 带筛选的下拉。
 */
function DirectorySelect({ value, workspaces, label, exclude, onChange, className }: {
  value: string
  workspaces: readonly ProfilesDialogWorkspace[]
  label: string
  exclude: readonly string[]
  onChange: (path: string) => void
  className?: string
}) {
  const used = (path: string): boolean => exclude.some(other => samePath(other, path))
  const known = workspaces.some(workspace => samePath(workspace.path, value))
  const options: FilterSelectOption[] = workspaces
    .filter(workspace => !used(workspace.path))
    .map(workspace => ({ value: workspace.path, label: choiceLabel(workspace), title: workspace.path }))
  // 当前值可能被 exclude 掉（同一组内不能重复目录）或整个不在工作区列表里，两种都要有
  // 落点，否则受控控件会退化成空白占位而用户以为值丢了。
  const selected = value === '' ? undefined : options.find(option => samePath(option.value, value))
  if (value !== '' && selected === undefined) {
    options.unshift({
      value,
      label: known ? value : `${value}（不在工作区列表中）`,
      title: value,
      disabled: true,
    })
  }
  return (
    <FilterSelect
      // FilterSelect 用字符串全等标勾；旧配置的大小写或分隔符可能与已登记工作区不同。
      value={selected?.value ?? value}
      options={options}
      label={label}
      placeholder={workspaces.length === 0 ? '还没有工作区目录' : '选择工作区目录…'}
      searchLabel="筛选工作区目录"
      emptyLabel="没有匹配的工作区目录"
      className={className}
      onChange={onChange}
    />
  )
}

/** 一份配置的附加目录摘要（别名列表；完整路径在悬浮提示里）。 */
function extrasSummary(profile: WorkspaceProfileView): string {
  if (profile.extras.length === 0) return '无附加目录'
  return profile.extras.map(extra => extra.alias).join('、')
}

/** 一份配置的目录集合是否包含这条路径（与 Host 的 `profileContainsDirectory` 同口径）。 */
function containsPath(profile: WorkspaceProfileView, path: string): boolean {
  return profileContainsPath(profile, path)
}

/**
 * 渲染配置对话框；可见性由模块状态控制，组件常驻在浏览区里。
 * @param props - 可选目录、新建会话回调、会话工作区锚点与会话标题查询。
 * @returns Modal 元素。
 */
export function ProfilesDialog(props: ProfilesDialogProps) {
  const ui = useProfilesUi()
  // 关闭或换会话时让本次编辑与请求反馈一并退场，晚到的绑定结果不能写到下次打开的面板。
  return ui.open ? <OpenProfilesDialog key={ui.sessionId} {...props} ui={ui} /> : null
}

/** 一次打开期间的编辑、确认与反馈；快照仍由公共状态持有。 */
function OpenProfilesDialog({ workspaces, onStartSession, sessionWorkspace, sessionTitleOf, ui }: ProfilesDialogProps & { ui: ProfilesUiState }) {
  const { open, sessionId, sessionTitle, editProfileId, snapshot, error } = ui
  const [binding, setBinding] = useState<'bind' | 'unbind' | null>(null)
  const unbinding = useUnbinding(sessionId)
  const loading = ui.loading || binding !== null || unbinding
  const [draft, setDraft] = useState<Draft | null>(null)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  /** 保存冲突：这些会话会被解绑，等用户确认后才真正保存。 */
  const [pendingUnbind, setPendingUnbind] = useState<readonly string[] | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)

  const profiles = snapshot?.profiles ?? []
  // resolved 只有存活的 agent；从侧栏直接打开冷会话时，也要能看到并解除已有归属。
  const live = sessionId === null ? undefined : snapshot?.resolved.find(entry => entry.sessionId === sessionId)
  const currentId = live === undefined && sessionId !== null ? snapshot?.sessions[sessionId] : live?.profileId
  const current = profiles.find(profile => profile.id === currentId)
  const bound = current !== undefined
  /** 会话工作区锚点：只有它能判断「包含」，未知时不做包含筛选或校验。 */
  const anchorPath = sessionWorkspace === null ? null : sessionWorkspace.path
  const anchorLabel = sessionWorkspace === null ? '' : (sessionWorkspace.title.trim() || sessionWorkspace.path)
  const visibleProfiles = anchorPath === null
    ? profiles
    : profiles.filter(profile => containsPath(profile, anchorPath) || current?.id === profile.id)
  const hiddenCount = profiles.length - visibleProfiles.length

  // 工作区行的编辑入口：快照到位后才找得到那份配置，取到即进入编辑器；请求只用一次。
  useEffect(() => {
    if (loading || error !== null || editProfileId === null || snapshot === null) return
    const target = snapshot.profiles.find(profile => profile.id === editProfileId)
    if (target !== undefined) setDraft(draftOf(target))
    clearEditRequest()
  }, [loading, error, editProfileId, snapshot])

  /**
   * 保存草稿。
   * @param acknowledgeUnbind - 用户已确认「保存并解除」时传 true。
   */
  const save = async (acknowledgeUnbind = false): Promise<void> => {
    if (draft === null) return
    // 从会话进入时：新建/编辑后的目录表必须仍包含该会话的工作区，否则绑定立刻失效。
    if (anchorPath !== null && !draft.dirs.some(dir => dir.path !== '' && samePath(dir.path, anchorPath))) {
      setLocalError(`工作组必须包含此会话的工作区：${anchorLabel}`)
      return
    }
    const main = draft.dirs[draft.main] ?? draft.dirs[0] ?? { alias: '', path: '' }
    const extras: WorkspaceExtraView[] = draft.dirs
      .filter((_, index) => index !== draft.main)
      .map(dir => ({ alias: dir.alias, path: dir.path }))
    const unboundCount = pendingUnbind?.length ?? 0
    const result = await runProfileMutation({
      action: 'save',
      acknowledgeUnbind,
      profile: {
        ...(draft.id === undefined ? {} : { id: draft.id }),
        name: draft.name,
        root: main.path,
        rootAlias: main.alias,
        extras,
      },
    })
    if (result.error === null) {
      setDraft(null)
      setLocalError(null)
      setPendingUnbind(null)
      setNotice(acknowledgeUnbind && unboundCount > 0 ? `已保存；${unboundCount} 个会话已解除绑定` : null)
      return
    }
    if (result.conflicts.length > 0) {
      // 冲突不是错误：先按标题列出会被解绑的会话，等用户二次确认。
      setPendingUnbind(result.conflicts)
      setLocalError(null)
      return
    }
    setLocalError(result.error)
  }

  const remove = async (id: string): Promise<void> => {
    const result = await runProfileMutation({ action: 'delete', id })
    setPendingDelete(null)
    setLocalError(result.error)
    if (result.error === null && draft?.id === id) setDraft(null)
  }

  const bind = async (profileId: string | null): Promise<void> => {
    if (sessionId === null || loading) return
    // 绑定队列是静默写入，不占公共 loading；面板需单独防重并展示进度。
    setBinding(profileId === null ? 'unbind' : 'bind')
    setLocalError(null)
    setNotice(null)
    const error = await bindProfileSession(sessionId, profileId).catch((reason: unknown) => (reason as Error)?.message || String(reason))
    setBinding(null)
    setLocalError(error)
    setNotice(error === null
      ? (profileId === null ? '已解除绑定' : '已绑定到该工作组')
      : null)
  }

  /**
   * 改动草稿即作废待确认的解绑清单。
   *
   * 否则「保存并解除绑定」会拿着旧清单提交被改过的目录表：Host 会解开清单之外、
   * 用户没看过的会话（或清单已失效却仍报「已解除绑定」）。
   */
  const changeDraft = (updater: (current: Draft | null) => Draft | null): void => {
    setDraft(updater)
    setPendingUnbind(null)
  }

  const patchDraft = (patch: Partial<Draft>): void => {
    changeDraft(current => current === null ? current : { ...current, ...patch })
  }

  const patchDir = (index: number, patch: Partial<DraftDir>): void => {
    changeDraft(current => {
      if (current === null) return current
      const dirs = current.dirs.map((dir, position) => position === index ? { ...dir, ...patch } : dir)
      return { ...current, dirs }
    })
  }

  /** 移除默认主目录时由同位的下一行（或新的末行）接手标记。 */
  const removeDir = (index: number): void => {
    changeDraft(current => {
      if (current === null || current.dirs.length <= 1) return current
      const dirs = current.dirs.filter((_, position) => position !== index)
      const main = current.main === index
        ? Math.min(index, dirs.length - 1)
        : current.main > index ? current.main - 1 : current.main
      return { ...current, dirs, main }
    })
  }

  const shownError = localError ?? error
  const shownNotice = unbinding || binding === 'unbind' ? '正在解除绑定…' : binding === 'bind' ? '正在绑定工作组…' : notice

  return (
    <Modal
      open={open}
      onClose={closeProfiles}
      closeLabel="关闭"
      title="工作组管理"
      className={cls.modal}
      footer={<Button variant="outline" disabled={loading} onClick={closeProfiles}>关闭</Button>}
    >
      <div className={cls.root}>
        <div className={cls.hintGroup}>
          <p className={cls.hint}>
            工作组：一组目录（默认主目录 + 若干附加目录）。绑定的会话会拿到其余目录的「别名 → 路径」，这些目录同时登记为可写目录。
          </p>
          <p className={cls.hint}>
            编辑工作组：目录只能从侧栏工作区里选。点击工作组的「新建会话」会在默认主目录打开会话。
          </p>
          <p className={cls.hint}>
            {sessionId === null || anchorPath === null
              ? '会话归属：显式绑定。从工作组新建会话，或为已有会话指定包含其工作区的工作组。'
              : bound
                ? `会话归属：已归属「${current?.name ?? '工作组'}」；可直接改绑到其它包含「${anchorLabel}」的工作组，或解除绑定。`
                : `会话归属：显式绑定。只列出包含「${anchorLabel}」的工作组。`}
          </p>
        </div>
        {workspaces.length === 0 && (
          <div className={cls.notice}>
            侧栏还没有工作区目录：先用标题栏的「添加工作区」加一个目录，再回来配置工作组。
          </div>
        )}
        {sessionId !== null && anchorPath === null && (
          <div className={cls.notice}>无法确定该会话的工作区：只能查看或编辑工作组，不能绑定。</div>
        )}
        {sessionId !== null && (
          <div className={cls.sessionLine} aria-busy={loading}>
            <span className={cls.sessionLabel}>此会话</span>
            {/* 会话标题：从行菜单带过来的 displayTitle；空白会话没有标题。 */}
            <span className={cls.sessionValue} title={sessionTitle ?? undefined}>
              {sessionTitle === null || sessionTitle.trim() === '' ? '未命名会话' : sessionTitle}
            </span>
            <span className={cls.sessionState} title={current?.name}>
              {current?.name ?? (snapshot === null ? (loading ? '正在读取归属…' : '归属未知') : '未归属工作组')}
            </span>
            {bound && (
              <Button variant="ghost" size="sm" disabled={loading} onClick={() => { void bind(null) }}>解除绑定</Button>
            )}
          </div>
        )}
        {hiddenCount > 0 && (
          <div className={cls.notice}>另有 {hiddenCount} 个工作组不包含「{anchorLabel}」，已隐藏。</div>
        )}
        {pendingUnbind !== null && (
          <div className={cls.confirm}>
            <p className={cls.hint}>保存会解除以下 {pendingUnbind.length} 个会话的绑定：</p>
            <ul className={cls.confirmList}>
              {pendingUnbind.map(id => <li key={id}>{sessionTitleOf(id)}</li>)}
            </ul>
            <div className={cls.confirmActions}>
              <Button variant="outline" size="sm" disabled={loading} onClick={() => { setPendingUnbind(null) }}>取消</Button>
              <Button variant="primary" size="sm" disabled={loading} onClick={() => { void save(true) }}>保存并解除绑定</Button>
            </div>
          </div>
        )}
        {shownNotice !== null && <div className={cls.notice} role="status">{shownNotice}</div>}
        {shownError !== null && <div className={cls.error} role="alert">{shownError}</div>}

        {draft === null && (
          <>
            <div className={cls.list}>
              {snapshot === null && loading && <div className={cls.empty} role="status">正在读取工作组…</div>}
              {snapshot !== null && profiles.length === 0 && <div className={cls.empty}>还没有工作组。新建一个，把几个目录放进同一个工作组。</div>}
              {profiles.length > 0 && visibleProfiles.length === 0 && (
                <div className={cls.empty}>没有包含「{anchorLabel}」的工作组：可以新建一个。</div>
              )}
              {visibleProfiles.map(profile => (
                <div className={cls.row} key={profile.id}>
                  <div className={cls.rowMain}>
                    <div className={cls.titleLine}>
                      <span className={cls.name}>{profile.name}</span>
                      {sessionId !== null && current?.id === profile.id && <span className={cls.badgeSession}>此会话</span>}
                    </div>
                    <div className={cls.pathLine} title={profile.root}>默认主目录：{profile.root}（{profile.rootAlias}）</div>
                    <div className={cls.extrasLine} title={profile.extras.map(extra => `${extra.alias} → ${extra.path}`).join('\n')}>
                      {extrasSummary(profile)}
                    </div>
                  </div>
                  <div className={cls.rowActions}>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setDraft(draftOf(profile))
                        setLocalError(null)
                        setNotice(null)
                        setPendingUnbind(null)
                      }}
                    >
                      编辑
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={loading}
                      onClick={() => { onStartSession(profile); closeProfiles() }}
                    >
                      新建会话
                    </Button>
                    {/* 允许任务中途改绑：候选须包含该会话工作区，当前已绑定的那一项不再重复显示。 */}
                    {sessionId !== null && anchorPath !== null && current?.id !== profile.id && containsPath(profile, anchorPath) && (
                      <Button variant="ghost" size="sm" disabled={loading} onClick={() => { void bind(profile.id) }}>用于此会话</Button>
                    )}
                    {pendingDelete === profile.id
                      ? (
                          <>
                            <Button variant="ghost" size="sm" className={cls.danger} onClick={() => { void remove(profile.id) }}>确认删除</Button>
                            <Button variant="ghost" size="sm" onClick={() => { setPendingDelete(null) }}>取消</Button>
                          </>
                        )
                      : (
                          <Button variant="ghost" size="sm" className={cls.danger} onClick={() => { setPendingDelete(profile.id) }}>删除</Button>
                        )}
                  </div>
                </div>
              ))}
            </div>
            <div className={cls.listFooter}>
              <Button
                variant="primary"
                size="sm"
                onClick={() => {
                  // 从会话进入时预填该会话的工作区，省得再从下拉里找一遍。
                  setDraft(anchorPath === null
                    ? { ...EMPTY_DRAFT, dirs: [{ alias: '', path: '' }] }
                    : { name: '', dirs: [{ alias: aliasOfPath(anchorPath), path: anchorPath }], main: 0 })
                  setLocalError(null)
                  setNotice(null)
                  setPendingUnbind(null)
                }}
              >
                新建工作组
              </Button>
            </div>
          </>
        )}

        {draft !== null && (
          <div className={cls.form}>
            <label className={cls.field}>
              <span className={cls.label}>名称</span>
              <input
                className={cls.input}
                value={draft.name}
                placeholder="例如：插件开发（含 harness 源码）"
                onChange={event => { patchDraft({ name: event.target.value }); setLocalError(null) }}
              />
            </label>
            <div className={cls.field}>
              <span className={cls.label}>目录</span>
              <div className={cls.dirs}>
                {draft.dirs.map((dir, index) => (
                  <div className={cls.dirRow} key={index}>
                    <input
                      className={`${cls.input} ${cls.dirAlias}`}
                      value={dir.alias}
                      placeholder="别名"
                      aria-label={`目录 ${index + 1} 的别名`}
                      onChange={event => { patchDir(index, { alias: event.target.value }); setLocalError(null) }}
                    />
                    <DirectorySelect
                      value={dir.path}
                      workspaces={workspaces}
                      label={`目录 ${index + 1} 的路径`}
                      className={cls.dirPath}
                      exclude={draft.dirs.filter((_, position) => position !== index).map(other => other.path)}
                      onChange={path => {
                        // 选目录时补一个默认别名（用户填过的不动，否则会被自己的手输覆盖）。
                        patchDir(index, dir.alias.trim() === ''
                          ? { path, alias: aliasOfPath(path) }
                          : { path })
                        setLocalError(null)
                      }}
                    />
                    <span className={cls.dirMain}>
                      {index === draft.main
                        ? <span className={cls.mainBadge}>默认主目录</span>
                        : (
                            <Button
                              variant="ghost"
                              size="sm"
                              aria-label={`设为默认主目录：${dir.alias || dir.path || `目录 ${index + 1}`}`}
                              onClick={() => { patchDraft({ main: index }); setLocalError(null) }}
                            >
                              设为默认主目录
                            </Button>
                          )}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={draft.dirs.length <= 1}
                      onClick={() => { removeDir(index); setLocalError(null) }}
                    >
                      移除
                    </Button>
                  </div>
                ))}
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => { patchDraft({ dirs: [...draft.dirs, { alias: '', path: '' }] }) }}
                  >
                    添加目录
                  </Button>
                </div>
              </div>
              <p className={cls.hint}>
                会话主目录在创建或绑定时确定，决定工作树的默认源目录。会话未记录主目录，或原目录已移出工作组时，使用组的默认主目录。
              </p>
            </div>
            <div className={cls.formFooter}>
              <Button
                variant="outline"
                disabled={loading}
                onClick={() => { setDraft(null); setLocalError(null); setPendingUnbind(null) }}
              >
                取消
              </Button>
              <Button
                variant="primary"
                disabled={loading || pendingUnbind !== null}
                onClick={() => { void save() }}
              >
                保存
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
