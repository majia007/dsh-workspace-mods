/**
 * Git 工作树对话框：选源目录（可多选）与分支名，记一条引导意图，
 * 或把会话迁回源目录。
 *
 * 三个入口（会话行菜单、新会话 hero、会话顶部 chip）共用这一个对话框——工作组可能跨
 * 多个仓库，源目录逐条列出并标出「当前分支 / 可建性」，多选时用同一个分支名记意图：
 * 下一条消息前把指引追加进该轮，由模型先建好同名分支再逐个仓库调 `session_worktree`
 * 进入。父目录下（默认递归 3 层）的独立仓库只列出来、不单独勾选：它们随父检出一并
 * 建出（须事先有同名分支），直接检出到父检出里的同一相对路径。数据由
 * `worktree-info` 动作按会话现算，迁回走 `worktree` 动作；检出池目录从 Host
 * 读实际生效值，不在客户端写死。
 * @module client/profiles/WorktreeDialog
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { cancelWorktreePending, guideWorktree, closeWorktreeDialog, restoreWorktree, useWorktreeUi } from './worktree-ui.ts'
import { usePendingWorktree } from './worktree-pending-hook.ts'
import type { WorktreeDirView, WorktreeInfoView } from './api.ts'
import { BranchGlyph } from './WorktreeChip.tsx'
import css from './WorktreeDialog.module.css'

/** 源目录的展示名：别名优先，没有别名时退回目录尾段。 */
function dirLabel(dir: WorktreeDirView): string {
  if (dir.alias !== null && dir.alias !== '') return dir.alias
  const segments = dir.path.split(/[\\/]+/).filter(segment => segment !== '')
  return segments.length === 0 ? dir.path : segments[segments.length - 1]!
}

/** 当前 worktree 的源目录在列表里的展示名。 */
function sourceLabel(info: WorktreeInfoView, source: string): string {
  const dir = info.dirs.find(candidate => candidate.path === source)
  return dir === undefined ? source : dirLabel(dir)
}

/** 复制分支名的小图标：两个叠放的圆角矩形。 */
function CopyGlyph(): ReactElement {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <rect x="1.5" y="3.5" width="6" height="6.5" rx="1.25" fill="none" stroke="currentColor" strokeWidth="1.1" />
      <rect x="4.5" y="1.5" width="6" height="6.5" rx="1.25" fill="none" stroke="currentColor" strokeWidth="1.1" />
    </svg>
  )
}

/**
 * 一条源目录行：工作组的目录可选（多选时带自绘勾选框），子仓库随父检出一并建、只作展示。
 *
 * 分支名独占一行、旁边一个复制按钮（批量建同名检出时直接用），仓库根退到分支名的
 * `title` 里——路径与别名会把行撑成三行，实际只需要「这是哪个仓库、在哪个分支」。
 */
function DirRow({ dir, multi, selected, busy, onToggle, onCopy }: {
  readonly dir: WorktreeDirView
  readonly multi: boolean
  readonly selected: boolean
  readonly busy: boolean
  readonly onToggle: (path: string) => void
  readonly onCopy: (branch: string) => void
}): ReactElement {
  const [copied, setCopied] = useState(false)
  const child = dir.kind === 'child'
  const active = !child && dir.repo && !busy
  const dimmed = !child && !dir.repo

  // 复制分支名：批量建同名检出时拿去粘，不让人对着三四行手抄。
  const copy = (): void => {
    if (dir.branch === null) return
    onCopy(dir.branch)
    setCopied(true)
    window.setTimeout(() => { setCopied(false) }, 1_200)
  }

  return (
    <div
      className={`${css.worktreeRow} ${child ? css.worktreeRowChild : ''} ${selected ? css.worktreeRowSelected : ''} ${dimmed ? css.worktreeRowDisabled : ''}`}
      role={child ? undefined : 'checkbox'}
      aria-checked={child ? undefined : selected}
      aria-disabled={child ? undefined : !active}
      tabIndex={active ? 0 : -1}
      onClick={() => { if (active) onToggle(dir.path) }}
      onKeyDown={(event) => {
        if (!active || event.target !== event.currentTarget) return
        if (event.key !== ' ' && event.key !== 'Enter') return
        event.preventDefault()
        onToggle(dir.path)
      }}
    >
      {multi && !child && (
        <span className={`${css.worktreeCheck} ${selected ? css.worktreeCheckOn : ''}`} aria-hidden="true">
          {selected ? '✓' : ''}
        </span>
      )}
      <span className={css.worktreeRowMain}>
        <span className={css.worktreeRowAlias}>
          {child && <span className={css.worktreeSubTag}>子</span>}
          {dirLabel(dir)}
        </span>
        {dir.branch !== null && (
          <span className={css.worktreeMeta}>
            <span className={css.worktreeBranch} title={dir.repositoryRoot ?? dir.path}>
              分支 {dir.branch}
            </span>
            <button
              type="button"
              className={css.worktreeCopy}
              title="复制分支名并填入输入框"
              aria-label={`复制分支名 ${dir.branch}`}
              onClick={(event) => { event.stopPropagation(); copy() }}
            >
              {copied ? '✓' : <CopyGlyph />}
            </button>
          </span>
        )}
      </span>
      {!child && (
        <span className={css.worktreeRowTag}>
          {dir.current ? '当前' : dir.repo ? '可建' : '非 Git 仓库'}
        </span>
      )}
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

  // 重新打开时带出页面内存里的意图（改目录/改分支名都从这里接着来）。
  useEffect(() => {
    if (!ui.open || pending === undefined) return
    setSelected(new Set(pending.sources))
    setName(pending.name ?? '')
  }, [ui.open, pending])
  // 打开或数据到达时给一个默认选中：第一条「可建且不在当前」的目录（子仓库不可选）。
  useEffect(() => {
    if (!ui.open || ui.info === null) return
    setSelected((previous) => {
      if (previous.size > 0) return previous
      const candidates = ui.info!.dirs.filter(dir => dir.repo && dir.kind === 'group')
      const pick = candidates.find(dir => !dir.current) ?? candidates[0]
      return pick === undefined ? new Set() : new Set([pick.path])
    })
  }, [ui.open, ui.info])
  // 关闭时清掉草稿：下次从一个新会话打开不该带着上次的目录与分支名。
  useEffect(() => {
    if (ui.open) return
    setSelected(new Set())
    setName('')
  }, [ui.open])

  if (!ui.open) return null
  const info = ui.info
  const dirs = info?.dirs ?? []
  const candidates = dirs.filter(dir => dir.repo && dir.kind === 'group')
  const multi = candidates.length > 1
  const current = info?.worktree ?? null
  const sessionLabel = ui.sessionTitle === null || ui.sessionTitle === ''
    ? '（空白会话）'
    : ui.sessionTitle
  const groupLabel = info?.profileName === null || info?.profileName === undefined
    ? ''
    : ` · 工作组「${info.profileName}」`
  const description = `当前会话：${sessionLabel}${groupLabel}`

  const toggle = (path: string): void => {
    setSelected((previous) => {
      if (!multi) return new Set([path])
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  // 复制分支名：同时填进统一分支名输入框，批量建同名检出时一步到位。
  const copyBranch = (branch: string): void => {
    setName(branch)
    void navigator.clipboard?.writeText(branch).catch(() => {})
  }

  return (
    <Modal
      open={ui.open}
      onClose={closeWorktreeDialog}
      closeLabel="关闭"
      title="Git 工作树"
      description={description}
      className={css.worktreeModal}
      footer={(
        <>
          <input
            className={css.worktreeNameInput}
            value={name}
            placeholder={multi ? '统一分支名（留空则开始后确认）' : '分支名（留空则开始后确认）'}
            aria-label="分支名"
            onChange={(event) => { setName(event.currentTarget.value) }}
          />
          <Button
            variant="primary"
            disabled={ui.busy || ui.loading || selected.size === 0}
            onClick={() => { guideWorktree([...selected], name) }}
          >
            {selected.size > 1 ? `记 ${selected.size} 个仓库的引导` : '记引导，下一条消息生效'}
          </Button>
        </>
      )}
    >
      <div className={css.worktreeRoot}>
        {current !== null && (
          <div className={css.worktreeCurrent}>
            <div className={css.worktreeCurrentTitle}>
              <BranchGlyph size={14} />
              <span>
                {current.primary !== null
                  ? (
                    <>
                      当前在 <strong>{current.primary.branch}</strong>，源 {sourceLabel(info!, current.primary.source)}
                      {current.extras.length === 0 ? '' : `（另有 ${current.extras.length} 个附加检出）`}
                    </>
                  )
                  : (
                    <>
                      已登记 <strong>{current.extras.length}</strong> 个附加检出（会话工作目录未动，只有主目录的检出会切 cwd）
                    </>
                  )}
              </span>
            </div>
            <div
              className={css.worktreeCurrentPath}
              title={current.primary?.path ?? current.extras.map(extra => `${extra.source} → ${extra.path}`).join('\n')}
            >
              {current.primary?.path ?? current.extras.map(extra => `${extra.source} → ${extra.path}`).join('\n')}
            </div>
            <div>
              <Button variant="outline" disabled={ui.busy} onClick={() => { void restoreWorktree() }}>
                {current.primary === null ? '清除检出记录' : '迁回源目录'}
              </Button>
            </div>
          </div>
        )}
        {pending !== undefined && (
          <div className={css.worktreeCurrent}>
            <div className={css.worktreeCurrentTitle}>
              <BranchGlyph size={14} />
              <span>
                已记录（当前页面）：下一条消息将带上 worktree 指引（分支 <strong>{pending.name ?? '开始后确认'}</strong>）
              </span>
            </div>
            <div>
              <Button variant="outline" disabled={ui.busy} onClick={() => { void cancelWorktreePending() }}>
                取消记录
              </Button>
            </div>
          </div>
        )}
        {ui.error !== null && <div className={css.worktreeError} role="alert">{ui.error}</div>}
        {ui.loading && info === null && <div className={css.worktreeHint}>读取中…</div>}
        {!ui.loading && dirs.length === 0 && (
          <div className={css.worktreeHint}>
            没有可用的源目录：读不到这个会话的工作区目录。先在侧栏添加工作区，或给它设置工作组归属。
          </div>
        )}
        {dirs.length > 0 && (
          <div className={css.worktreeList} role="group" aria-label="源目录">
            {dirs.map(dir => (
              <DirRow
                key={dir.path}
                dir={dir}
                multi={multi}
                selected={selected.has(dir.path)}
                busy={ui.busy}
                onToggle={toggle}
                onCopy={copyBranch}
              />
            ))}
          </div>
        )}
        {info !== null && info.profileName === null && dirs.length > 0 && (
          <p className={css.worktreeHint}>
            这个会话没有绑定工作组：只为它自己的工作区目录记一条引导；想一次给多个仓库用同名分支，先把它们放进一个工作组。
          </p>
        )}
        <p className={css.worktreeHint}>
          点「记引导」只把设置记在当前页面里：下一条消息发出前，指引会追加进该轮，由会话先建好分支再逐个仓库进入 worktree；记录不进 Host 内存也不落盘，关闭/刷新页面即丢弃。分支名留空时，会话开始后会先向你确认。
        </p>
        {info !== null && dirs.length > 0 && !ui.loading && (
          <p className={css.worktreeHint}>
            检出建在源仓库的 <code>{info.directory}/&lt;分支&gt;</code>（分支名里的路径分隔符等不安全字符会转义成单段目录名，中文原样保留）；
            多选时用同一个分支名逐个进入，只有主目录的检出会成为会话工作目录，其余登记为附加检出（工作目录不动）。父目录下最多 {info.depth} 层的独立仓库会随父检出按原名检出到同一相对位置（须事先有同名分支），不用单独选（层数可在插件配置里改）。
            工作区归属与工作组绑定不变。
          </p>
        )}
      </div>
    </Modal>
  )
}
