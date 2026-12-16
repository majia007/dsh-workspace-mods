/**
 * Git 工作树对话框：为下一条消息选目录与统一分支名（只记意图），或退出当前工作树。
 *
 * 列表每行直接给两段信息：源目录自己的「当前分支」与它在本会话的「工作树」分支（未创建
 * 就写「未创建」；不显示完整路径，路径只放悬停提示）。右侧标角色（当前工作目录 / 附加
 * 检出 / 可创建工作树 / 子仓库 / 非 Git 仓库）。只有还没有工作树的 Git 目录有勾选框——
 * 已有工作树的目录不能重复创建（换分支先退出工作树）。顶部摘要是即时动作（退出工作树 /
 * 清除检出记录）；底部「下一条消息时创建」仍是页面内存里的待引导意图，点击后关闭对话框，
 * 入口 chip 变待建态。三个入口（会话行菜单、新会话 hero、会话顶部 chip）共用这一个对话框。
 * @module client/profiles/WorktreeDialog
 */
import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { cancelWorktreePending, guideWorktree, closeWorktreeDialog, restoreWorktree, useWorktreeUi } from './worktree-ui.ts'
import { usePendingWorktree } from './worktree-pending-hook.ts'
import type { WorktreeDirView, WorktreeInfoView } from './api.ts'
import { insideDirectory, samePath } from './paths.ts'
import { BranchGlyph } from './WorktreeChip.tsx'
import css from './WorktreeDialog.module.css'

/** 源目录的展示名：别名优先，没有别名时退回目录尾段。 */
function dirLabel(dir: WorktreeDirView): string {
  if (dir.alias !== null && dir.alias !== '') return dir.alias
  const segments = dir.path.split(/[\\/]+/).filter(segment => segment !== '')
  return segments.length === 0 ? dir.path : segments[segments.length - 1]!
}

/** 路径尾段（记录里的源目录已不在当前目录列表时兜底展示）。 */
function lastSegment(path: string): string {
  const segments = path.split(/[\\/]+/).filter(segment => segment !== '')
  return segments.length === 0 ? path : segments[segments.length - 1]!
}

/** 路径的展示名：在当前目录列表里找得到就用别名，否则退回尾段。 */
function sourceLabel(info: WorktreeInfoView | null, source: string): string {
  const dir = info?.dirs.find(candidate => samePath(candidate.path, source))
  return dir === undefined ? lastSegment(source) : dirLabel(dir)
}

/** 这条目录在会话记录里的检出路（主检出或附加检出）；没记录为 undefined。 */
function checkoutPathOf(info: WorktreeInfoView | null, dir: WorktreeDirView): string | undefined {
  const record = info?.worktree ?? null
  if (record === null) return undefined
  const all = [...record.primary === null ? [] : [record.primary], ...record.extras]
  return all.find(entry => samePath(entry.source, dir.path) || samePath(entry.path, dir.path))?.path
}

/** 一组工作目录：工作组的目录与挂在它下面展示的子仓库。 */
interface DirSection {
  readonly group: WorktreeDirView
  readonly children: readonly WorktreeDirView[]
}

/**
 * 把 Host 返回的扁平目录列表分组：子仓库挂回包含它的最深的组目录。
 * Host 把子仓库追加在组目录之后、不保证紧邻；按路径归属分组后，子仓库紧跟在父目录下面。
 */
function buildSections(dirs: readonly WorktreeDirView[]): readonly DirSection[] {
  const groups = dirs.filter(dir => dir.kind === 'group')
  const buckets = new Map<string, { group: WorktreeDirView; children: WorktreeDirView[] }>()
  for (const group of groups) buckets.set(group.path, { group, children: [] })
  for (const dir of dirs) {
    if (dir.kind !== 'child') continue
    let owner: WorktreeDirView | undefined
    for (const group of groups) {
      if (!insideDirectory(dir.path, group.path)) continue
      if (owner === undefined || group.path.length > owner.path.length) owner = group
    }
    if (owner !== undefined) buckets.get(owner.path)?.children.push(dir)
  }
  return [...buckets.values()]
}

/** 复制分支名的小图标：两个叠放的圆角矩形。 */
function CopyGlyph(): ReactElement {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true" focusable="false">
      <rect x="1.5" y="3.5" width="6" height="6.5" rx="1.25" fill="none" stroke="currentColor" strokeWidth="1.1" />
      <rect x="4.5" y="1.5" width="6" height="6.5" rx="1.25" fill="none" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  )
}

/** 勾号图标（勾选框与复制成功共用）。 */
function CheckGlyph({ size = 10 }: { readonly size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 10 10" fill="none" aria-hidden="true" focusable="false">
      <path d="M1.8 5.2 4 7.4 8.2 2.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 待建意图的时钟小图标。 */
function ClockGlyph(): ReactElement {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="5.6" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 4.9V8l2.1 1.4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 提示行的小信息图标。 */
function InfoGlyph(): ReactElement {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.3" />
      <path d="M8 7.2v3.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="8" cy="5" r=".8" fill="currentColor" />
    </svg>
  )
}

/** 复制工作树分支名的小按钮：点一下复制并填进下方「统一分支名」，短暂显示勾号。 */
function CopyBranchButton({ branch, onCopy }: {
  readonly branch: string
  readonly onCopy: (branch: string) => void
}): ReactElement {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
  }, [])
  const copy = (): void => {
    onCopy(branch)
    setCopied(true)
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      setCopied(false)
      timer.current = null
    }, 1_200)
  }
  return (
    <button
      type="button"
      className={`${css.worktreeCopy}${copied ? ` ${css.worktreeCopyDone}` : ''}`}
      title="复制工作树分支名并填入下方「统一分支名」"
      aria-label={`复制工作树分支 ${branch}`}
      onClick={copy}
    >
      {copied ? <CheckGlyph size={12} /> : <CopyGlyph />}
    </button>
  )
}

/**
 * 一条工作组的目录行：每行显示「当前分支 + 工作树状态」，右侧是角色/可建性标签。
 * 只有没有工作树的 Git 目录可勾选（`<label>` + 原生 checkbox，整行可点、可键盘操作）；
 * 已有工作树、非 Git 目录是不可点的静态行，用分支图标或短横占位保持对齐。
 */
function GroupRow({ dir, worktreePath, selected, busy, onToggle, onCopy }: {
  readonly dir: WorktreeDirView
  readonly worktreePath: string | undefined
  readonly selected: boolean
  readonly busy: boolean
  readonly onToggle: (path: string) => void
  readonly onCopy: (branch: string) => void
}): ReactElement {
  const checkout = dir.worktree
  const label = dirLabel(dir)
  const selectable = dir.repo && checkout === null
  const nonRepo = !dir.repo

  let badge: string
  let badgeTitle: string
  let badgeClass: string
  if (nonRepo) {
    badge = '非 Git 仓库'
    badgeTitle = '不是 Git 仓库，不能创建工作树'
    badgeClass = css.worktreeRowTagQuiet
  } else if (checkout?.role === 'primary') {
    badge = '当前工作目录'
    badgeTitle = '会话当前的工作目录在这个工作树里'
    badgeClass = css.worktreeRowTagPrimary
  } else if (checkout !== null) {
    badge = '附加检出'
    badgeTitle = '已登记为附加检出：会话可读写，但不切换会话工作目录'
    badgeClass = css.worktreeRowTagExtra
  } else if (dir.current) {
    badge = '当前工作目录'
    badgeTitle = '会话当前的工作目录就是这个源目录（还没有工作树）'
    badgeClass = css.worktreeRowTagPrimary
  } else {
    badge = '可创建工作树'
    badgeTitle = '还没有工作树；勾选后，下一条消息发出时会为它创建工作树'
    badgeClass = css.worktreeRowTagQuiet
  }
  const showDot = badgeClass === css.worktreeRowTagPrimary

  const top = (
    <div className={css.worktreeRowTop}>
      <span className={css.worktreeRowAlias}>{label}</span>
      <span className={`${css.worktreeRowTag} ${badgeClass}`} title={badgeTitle}>
        {showDot && <span className={css.worktreeBadgeDot} aria-hidden="true" />}
        {badge}
      </span>
    </div>
  )

  if (nonRepo) {
    return (
      <div className={`${css.worktreeRow} ${css.worktreeRowStatic}`}>
        <span className={css.worktreeRowLead} aria-hidden="true"><span className={css.worktreeRowDash}>–</span></span>
        <div className={css.worktreeRowMain}>{top}</div>
      </div>
    )
  }

  const meta = (
    <div className={css.worktreeMeta}>
      <span className={css.worktreeMetaItem}>
        <span className={css.worktreeMetaLabel}>当前分支</span>
        <span className={css.worktreeMetaValue} title={`源目录：${dir.path}`}>{dir.branch ?? '—'}</span>
      </span>
      <span className={css.worktreeMetaSep} aria-hidden="true">·</span>
      <span className={css.worktreeMetaItem}>
        <span className={css.worktreeMetaLabel}>工作树</span>
        {checkout === null
          ? <span className={`${css.worktreeMetaValue} ${css.worktreeMetaValueNone}`} title="该目录在本会话里还没有工作树">未创建</span>
          : (
            <>
              <span
                className={css.worktreeMetaValue}
                title={worktreePath === undefined ? `工作树分支：${checkout.branch}` : `工作树路径：${worktreePath}`}
              >
                {checkout.branch}
              </span>
              {checkout.role !== 'follows' && <CopyBranchButton branch={checkout.branch} onCopy={onCopy} />}
            </>
          )}
      </span>
    </div>
  )

  if (selectable) {
    return (
      <label className={`${css.worktreeRow} ${css.worktreeRowSelectable}${selected ? ` ${css.worktreeRowSelected}` : ''}`}>
        <input
          type="checkbox"
          className={css.worktreeRowInput}
          checked={selected}
          disabled={busy}
          aria-label={`选择 ${label} 创建工作树`}
          onChange={() => { onToggle(dir.path) }}
        />
        <span className={`${css.worktreeCheck}${selected ? ` ${css.worktreeCheckOn}` : ''}`} aria-hidden="true">
          {selected ? <CheckGlyph /> : null}
        </span>
        <div className={css.worktreeRowMain}>{top}{meta}</div>
      </label>
    )
  }

  return (
    <div className={`${css.worktreeRow} ${css.worktreeRowStatic}`}>
      <span className={css.worktreeRowLead} aria-hidden="true"><BranchGlyph size={14} /></span>
      <div className={css.worktreeRowMain}>{top}{meta}</div>
    </div>
  )
}

/**
 * 一条子仓库行：不单独勾选，随父目录检出；工作树分支显示父检出的分支并注明随谁检出。
 */
function ChildRow({ dir, parentAlias, parentWorktreePath }: {
  readonly dir: WorktreeDirView
  readonly parentAlias: string
  readonly parentWorktreePath: string | undefined
}): ReactElement {
  const checkout = dir.worktree
  const worktreeTitle = checkout === null
    ? `父目录 ${parentAlias} 还没有工作树；子仓库会随父目录一并检出`
    : parentWorktreePath === undefined
      ? `随 ${parentAlias} 检出`
      : `父目录工作树路径：${parentWorktreePath}（子仓库随父检出）`
  return (
    <div className={`${css.worktreeRow} ${css.worktreeRowStatic} ${css.worktreeRowChild}`}>
      <span className={css.worktreeRowLead} aria-hidden="true"><span className={css.worktreeRowTreeMark}>└</span></span>
      <div className={css.worktreeRowMain}>
        <div className={css.worktreeRowTop}>
          <span className={css.worktreeRowAlias}><span className={css.worktreeSubTag}>子</span>{dirLabel(dir)}</span>
          <span className={`${css.worktreeRowTag} ${css.worktreeRowTagQuiet}`} title="子仓库随父检出一并检出，不单独勾选">子仓库</span>
        </div>
        <div className={css.worktreeMeta}>
          <span className={css.worktreeMetaItem}>
            <span className={css.worktreeMetaLabel}>当前分支</span>
            <span className={css.worktreeMetaValue} title={`源目录：${dir.path}`}>{dir.branch ?? '—'}</span>
          </span>
          <span className={css.worktreeMetaSep} aria-hidden="true">·</span>
          <span className={css.worktreeMetaItem}>
            <span className={css.worktreeMetaLabel}>工作树</span>
            <span
              className={`${css.worktreeMetaValue}${checkout === null ? ` ${css.worktreeMetaValueNone}` : ''}`}
              title={worktreeTitle}
            >
              {checkout === null ? '未创建' : checkout.branch}
              <span className={css.worktreeMetaSuffix}>（随 {parentAlias}{checkout === null ? '' : ' 检出'}）</span>
            </span>
          </span>
        </div>
      </div>
    </div>
  )
}

/** 已记录的待建意图条：说清下一条消息生效、列出目录与分支，并提供取消。 */
function PendingBanner({ pending, info, onCancel }: {
  readonly pending: { readonly sources: readonly string[]; readonly name?: string }
  readonly info: WorktreeInfoView | null
  readonly onCancel: () => void
}): ReactElement {
  const names = pending.sources.map(source => sourceLabel(info, source)).join('、')
  const branch = pending.name !== undefined && pending.name !== '' ? `（分支 ${pending.name}）` : '（分支待确认）'
  return (
    <div className={css.worktreePending} role="status">
      <span className={css.worktreePendingIcon} aria-hidden="true"><ClockGlyph /></span>
      <span className={css.worktreePendingText}>
        已记录，待下一条消息生效：为 <strong>{names}</strong> 创建工作树{branch}
      </span>
      <button type="button" className={css.worktreeCancelLink} onClick={onCancel}>取消记录</button>
    </div>
  )
}

/**
 * 渲染对话框。
 * @returns Modal 元素；未打开时为 null。
 */
export function WorktreeDialog(): ReactElement | null {
  const ui = useWorktreeUi()
  const pending = usePendingWorktree(ui.sessionId)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [name, setName] = useState('')
  const [rulesOpen, setRulesOpen] = useState(false)
  const inputId = useId()

  // 重新打开时带出页面内存里的待建意图（改目录/改分支名都从这里接着来）。
  useEffect(() => {
    if (!ui.open || pending === undefined) return
    setSelected(new Set(pending.sources))
    setName(pending.name ?? '')
  }, [ui.open, pending])

  // 关闭时清掉草稿：下次从新会话打开不该带着上次的目录与分支名。
  useEffect(() => {
    if (ui.open) return
    setSelected(new Set())
    setName('')
    setRulesOpen(false)
  }, [ui.open])

  if (!ui.open) return null
  const info = ui.info
  const dirs = info?.dirs ?? []
  const record = info?.worktree ?? null
  const primary = record?.primary ?? null
  const extras = record?.extras ?? []
  const sections = info === null ? [] : buildSections(info.dirs)
  const mainDir = info?.mainDir ?? null
  const mainDirView = mainDir === null ? undefined : dirs.find(dir => dir.kind === 'group' && samePath(dir.path, mainDir))
  const mainAlias = mainDirView !== undefined ? dirLabel(mainDirView) : mainDir !== null ? lastSegment(mainDir) : null
  const checkouts = record === null ? [] : [...record.primary === null ? [] : [record.primary], ...record.extras]
  const mainHasCheckout = mainDir !== null
    && checkouts.some(entry => samePath(entry.source, mainDir) || samePath(entry.path, mainDir))
  const mainSelected = mainDir !== null && !mainHasCheckout && [...selected].some(path => samePath(path, mainDir))
  // 会话当前实际所在的源目录（未进入工作树时）：取最深的「没有检出且在 cwd 下」的组目录。
  // 摘要与动态提示用它说「会话当前在 / 保持在哪个源目录」，cwd 不在任何组目录下时为 null。
  const currentSourceView = dirs
    .filter(dir => dir.kind === 'group' && dir.worktree === null && dir.current)
    .sort((left, right) => right.path.length - left.path.length)[0]
  const currentSourceAlias = currentSourceView === undefined ? null : dirLabel(currentSourceView)

  const sessionLabel = ui.sessionTitle === null || ui.sessionTitle === '' ? '空白会话' : ui.sessionTitle
  const groupLabel = info?.profileName === null || info?.profileName === undefined ? '' : ` · 工作组「${info.profileName}」`
  const description = `当前会话：${sessionLabel}${groupLabel}`

  const toggle = (path: string): void => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  // 复制工作树分支名：同时填进统一分支名输入框，批量建同名检出时一步到位。
  const copyBranch = (branch: string): void => {
    setName(branch)
    void navigator.clipboard?.writeText(branch).catch(() => {})
  }

  const cancelPending = (): void => {
    void cancelWorktreePending().then((failure) => {
      if (failure !== null) return
      setSelected(new Set())
      setName('')
    })
  }

  // 列表下方的动态提示：是否选中会话主目录决定会不会切换工作目录。
  let noteText: string
  let noteMuted = false
  if (selected.size === 0) {
    noteMuted = true
    if (checkouts.length === 0) {
      noteText = '选择要创建或进入工作树的目录；可以多选。'
    } else {
      const hint = primary !== null ? '退出工作树' : '清除检出记录'
      noteText = `已有工作树的目录不能重复创建；要换分支，请先${hint}。`
    }
  } else if (mainSelected && mainAlias !== null) {
    noteText = `已选中会话主目录 ${mainAlias}：将切换会话工作目录到它的工作树；其余所选目录登记为附加检出。`
  } else if (primary !== null) {
    noteText = `本次只新增附加检出：会话工作目录仍是 ${sourceLabel(info, primary.source)} 的工作树 ${primary.branch}，不会切换。`
  } else if (mainAlias === null) {
    noteText = '只有会话主目录的检出会切换工作目录，其余所选目录登记为附加检出。'
  } else if (currentSourceAlias === null) {
    noteText = `未选中会话主目录 ${mainAlias}：只登记附加检出，会话工作目录不变。`
  } else {
    noteText = `未选中会话主目录 ${mainAlias}：只登记附加检出，会话工作目录保持在 ${currentSourceAlias} 源目录。`
  }

  const ctaLabel = pending !== undefined
    ? '更新记录（下一条消息生效）'
    : selected.size > 1 ? `下一条消息时创建 ${selected.size} 个工作树` : '下一条消息时创建工作树'

  return (
    <Modal
      open={ui.open}
      onClose={closeWorktreeDialog}
      closeLabel="关闭"
      title="Git 工作树"
      description={description}
      className={css.worktreeModal}
      contentClassName={css.worktreeContent}
      footer={(
        <div className={css.worktreeFoot}>
          <div className={css.worktreeFieldHead}>
            <label className={css.worktreeFieldLabel} htmlFor={inputId}>统一分支名</label>
            <span className={css.worktreeFieldHint}>留空则开始后确认</span>
            <button
              type="button"
              className={css.worktreeRulesLink}
              aria-expanded={rulesOpen}
              onClick={() => { setRulesOpen(open => !open) }}
            >
              检出规则
            </button>
          </div>
          <div className={css.worktreeFootRow}>
            <input
              id={inputId}
              className={css.worktreeNameInput}
              value={name}
              placeholder="例如 feature/xxx"
              aria-label="统一分支名"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => { setName(event.currentTarget.value) }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                if (selected.size === 0 || ui.busy || ui.loading) return
                event.preventDefault()
                guideWorktree([...selected], name)
              }}
            />
            <Button
              variant="primary"
              disabled={ui.busy || ui.loading || selected.size === 0}
              onClick={() => { guideWorktree([...selected], name) }}
            >
              {ctaLabel}
            </Button>
          </div>
          <p className={css.worktreeFootNote}>点按只记在当前页面：下一条消息发出时，会话会先建好分支再进入工作树；关闭或刷新即丢失。</p>
          {rulesOpen && (
            <div className={css.worktreeRules}>
              <ul>
                <li>检出建在源仓库的 <code>{info?.directory ?? '.worktrees'}/&lt;分支&gt;</code> 下；分支名里的路径分隔符等不安全字符会转义，中文原样保留。</li>
                <li>只有会话主目录的检出会成为会话工作目录；其余目录的检出登记为附加检出，不切换工作目录。</li>
                <li>已有工作树的目录不能重复创建；同一目录换分支，需要先退出工作树。</li>
                <li>父目录下最多 {info?.depth ?? 3} 层的独立仓库会随父检出按原名检到同一相对位置（需事先有同名分支），不单独勾选。</li>
                <li>退出工作树后，已建检出与分支保留；未提交的改动会留在检出目录里。</li>
              </ul>
            </div>
          )}
        </div>
      )}
    >
      <div className={css.worktreeRoot}>
        {pending !== undefined && <PendingBanner pending={pending} info={info} onCancel={cancelPending} />}
        {ui.error !== null && <div className={css.worktreeError} role="alert">{ui.error}</div>}
        {info === null && ui.loading && <div className={css.worktreeHint}>读取中…</div>}
        {info !== null && (
          <>
            {primary !== null
              ? (
                <div className={css.worktreeSummary}>
                  <span className={css.worktreeSummaryIcon} aria-hidden="true"><BranchGlyph size={14} /></span>
                  <div className={css.worktreeSummaryMain}>
                    <div className={css.worktreeSummaryTitle}>
                      会话正在 <strong>{sourceLabel(info, primary.source)}</strong> 的工作树 <strong>{primary.branch}</strong> 中
                    </div>
                    <div className={css.worktreeSummarySub}>
                      {extras.length > 0 ? `另有 ${extras.length} 个附加检出 · ` : ''}
                      退出后回到 {sourceLabel(info, primary.source)} 源目录，已建检出与分支保留
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={ui.busy}
                    title={`立即生效：会话工作目录回到 ${sourceLabel(info, primary.source)} 源目录；已建检出与分支保留`}
                    onClick={() => { void restoreWorktree() }}
                  >
                    退出工作树
                  </Button>
                </div>
              )
              : record !== null && extras.length > 0
                ? (
                  <div className={css.worktreeSummary}>
                    <span className={css.worktreeSummaryIcon} aria-hidden="true"><BranchGlyph size={14} /></span>
                    <div className={css.worktreeSummaryMain}>
                      <div className={css.worktreeSummaryTitle}>
                        会话未进入工作树，已登记 <strong>{extras.length}</strong> 个附加检出
                      </div>
                      <div className={css.worktreeSummarySub}>
                        {currentSourceAlias === null
                          ? '会话工作目录未变 · 附加检出不改变工作目录'
                          : `会话工作目录仍是 ${currentSourceAlias} 源目录 · 附加检出不改变工作目录`}
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={ui.busy}
                      title="立即生效：清除附加检出记录；检出与分支保留，会话工作目录不变"
                      onClick={() => { void restoreWorktree() }}
                    >
                      清除检出记录
                    </Button>
                  </div>
                )
                : (
                  <div className={`${css.worktreeSummary} ${css.worktreeSummaryQuiet}`}>
                    <span className={css.worktreeSummaryIcon} aria-hidden="true"><BranchGlyph size={14} /></span>
                    <div className={css.worktreeSummaryMain}>
                      <div className={css.worktreeSummaryTitle}>
                        尚未进入工作树
                        {currentSourceAlias !== null && (
                          <> · 会话当前在 <strong>{currentSourceAlias}</strong> 源目录</>
                        )}
                      </div>
                    </div>
                  </div>
                )}
            {dirs.length > 0
              ? (
                <>
                  <div className={css.worktreeListHead}>
                    <span className={css.worktreeListTitle}>工作目录</span>
                    <span className={css.worktreeListHint}>勾选要创建工作树的目录</span>
                  </div>
                  <div className={css.worktreeList} role="group" aria-label="工作目录">
                    {sections.map(section => (
                      <Fragment key={section.group.path}>
                        <GroupRow
                          dir={section.group}
                          worktreePath={checkoutPathOf(info, section.group)}
                          selected={selected.has(section.group.path)}
                          busy={ui.busy}
                          onToggle={toggle}
                          onCopy={copyBranch}
                        />
                        {section.children.map(child => (
                          <ChildRow
                            key={child.path}
                            dir={child}
                            parentAlias={dirLabel(section.group)}
                            parentWorktreePath={checkoutPathOf(info, section.group)}
                          />
                        ))}
                      </Fragment>
                    ))}
                  </div>
                  <div className={css.worktreeNote}>
                    <span className={css.worktreeNoteIcon} aria-hidden="true"><InfoGlyph /></span>
                    <span className={noteMuted ? css.worktreeNoteMuted : undefined}>{noteText}</span>
                  </div>
                </>
              )
              : (
                <div className={css.worktreeHint}>
                  没有可用的源目录：读不到这个会话的工作区目录。先在侧栏添加工作区，或给它设置工作组归属。
                </div>
              )}
            {info.profileName === null && dirs.length > 0 && (
              <p className={css.worktreeHint}>
                这个会话没有绑定工作组：只为它自己的工作区目录创建工作树；想一次给多个仓库用同名分支，先把它们放进一个工作组。
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
