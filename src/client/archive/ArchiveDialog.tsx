/**
 * 「按时间归档」弹窗。
 *
 * 用户在这里给一个「x 天」阈值，确认后把该工作区/工作组（或整个侧栏）里最后活动早于
 * 这个阈值且未置顶的会话归档（只是从侧栏隐藏，会话不删除、可在「全部对话（显示已归档）」里恢复）。
 *
 * 版式一律取宿主的设计语言（根 `_docs/dsh-web-ui.md` 2.7）：容器用 `ui-primitives` 的
 * `Modal`（标题、关闭钮、说明段、footer 四个座位都由它提供，本文件不自绘 chrome），
 * 输入与按钮用宿主的 `Input` / `Button`，正文只排内容、不再套一层带左右内边距的卡片
 * ——嵌套内边距会把 24px 的正文缩进翻倍，那正是「和宿主弹窗看起来不一样」的来源。
 *
 * 候选会话不在这里算：浏览区把自己的快照交给 `sessionsOf`，弹窗拿它现算——弹窗里写的
 * 「将归档 N 个会话」因此与侧栏画出来的行来自同一份快照（入口在 `client/index.ts` 的
 * 菜单贡献里，那里拿不到侧栏数据）。
 * @module client/archive/ArchiveDialog
 */
import { useMemo } from 'react'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import { archiveSessions } from './api.ts'
import { countStalePinnedSessions, MAX_ARCHIVE_DAYS, parseDays, selectStaleSessions, type ArchiveCandidate } from './select.ts'
import { closeArchive, setArchiveBusy, setArchiveDays, setArchiveError, useArchiveUi, type ArchiveTarget } from './ui.ts'
import css from './ArchiveDialog.module.css'

/**
 * 局部类名映射。类名映射是 `dsws-[local]`，本文件的局部名必须带 `archive` 前缀——
 * 裸名（`field`/`list`/`count`）会与 fork 里同名的宿主类坍缩成同一个全局选择器。
 */
const cls = {
  modal: css.archiveModal,
  modalContent: css.archiveModalContent,
  body: css.archiveBody,
  field: css.archiveField,
  label: css.archiveLabel,
  daysRow: css.archiveDaysRow,
  daysInput: css.archiveDaysInput,
  unit: css.archiveUnit,
  presets: css.archivePresets,
  invalid: css.archiveInvalid,
  count: css.archiveCount,
  list: css.archiveList,
  more: css.archiveMore,
  error: css.archiveError,
}

/** 快捷阈值（天）：常用档位，点一下即填到输入框。 */
const PRESET_DAYS = [7, 30, 90, 180] as const

/** 面板里列出的会话标题上限：只用来让用户确认「是不是这批」，不承载完整清单。 */
const PREVIEW_LIMIT = 5

/** 空表常量：避免每次渲染新建数组打穿 memo。 */
const EMPTY: readonly ArchiveCandidate[] = []

/** 归档弹窗 props。 */
export interface ArchiveDialogProps {
  /**
   * 该目标的成员会话（浏览区从自己的快照里算：工作区/工作组/整栏成员 + 行上的最后活动时间）。
   * 已归档的会话由调用方排除；置顶会话带标记进来，由 `selectStaleSessions` 排除。
   */
  readonly sessionsOf: (target: ArchiveTarget) => readonly ArchiveCandidate[]
}

/** 说明段开头的目标称呼：工作区/工作组带名字，整栏归档直接说范围。 */
function targetLabel(target: ArchiveTarget): string {
  switch (target.kind) {
    case 'workspace': return `工作区「${target.name}」`
    case 'profile': return `工作组「${target.name}」`
    case 'all': return '所有工作区、工作组与未分组会话'
  }
}

/**
 * 渲染归档弹窗；常驻挂载，可见性由模块状态控制（与工作区行、工作组行两处菜单共用）。
 * @param props - 候选会话查询。
 * @returns Modal 元素。
 */
export function ArchiveDialog({ sessionsOf }: ArchiveDialogProps) {
  const { request, days, busy, error } = useArchiveUi()
  const parsed = parseDays(days)
  const candidates = useMemo(
    () => (request === null ? EMPTY : sessionsOf(request)),
    [request, sessionsOf],
  )
  const stale = useMemo(
    () => (parsed === null ? EMPTY : selectStaleSessions(candidates, parsed)),
    [candidates, parsed],
  )
  // 超过阈值但因置顶被排除的个数：无候选时要说清是被置顶挡住的，不含糊成「都在阈值以内」。
  const pinnedStale = useMemo(
    () => (parsed === null ? 0 : countStalePinnedSessions(candidates, parsed)),
    [candidates, parsed],
  )

  const confirm = async (): Promise<void> => {
    if (parsed === null || stale.length === 0 || busy) return
    setArchiveBusy(true)
    setArchiveError(null)
    try {
      const outcome = await archiveSessions(stale.map(candidate => candidate.sessionId))
      if (outcome.failed.length === 0) {
        // 全部成功：关掉弹窗，行自己从侧栏消失（这就是可见的反馈）。
        closeArchive()
        return
      }
      const first = outcome.failed[0]?.error ?? ''
      setArchiveError(
        `已归档 ${outcome.archived.length} 个，${outcome.failed.length} 个未能归档${first === '' ? '' : `：${first}`}`,
      )
    } catch (cause) {
      setArchiveError((cause as Error).message || String(cause))
    } finally {
      setArchiveBusy(false)
    }
  }

  const description = request === null
    ? undefined
    : `${targetLabel(request)}里最后活动超过 ${parsed ?? '—'} 天没有变动的会话会被归档（已置顶的会话除外）；会话不会删除，可在「全部对话（显示已归档）」里恢复。`

  return (
    <Modal
      open={request !== null}
      onClose={closeArchive}
      closeLabel="关闭"
      title="按时间归档"
      description={description}
      className={cls.modal}
      contentClassName={cls.modalContent}
      footer={(
        <>
          <Button variant="outline" disabled={busy} onClick={closeArchive}>取消</Button>
          <Button
            variant="primary"
            disabled={busy || stale.length === 0 || parsed === null}
            onClick={() => { void confirm() }}
          >
            归档 {stale.length} 个
          </Button>
        </>
      )}
    >
      {request !== null && (
        <div className={cls.body}>
          <div className={cls.field}>
            <span className={cls.label}>归档阈值</span>
            <div className={cls.daysRow}>
              <Input
                className={cls.daysInput}
                type="text"
                inputMode="numeric"
                value={days}
                aria-label="归档阈值（天）"
                aria-invalid={parsed === null}
                data-modal-autofocus
                onChange={event => { setArchiveDays(event.target.value) }}
              />
              <span className={cls.unit}>天</span>
              <div className={cls.presets}>
                {PRESET_DAYS.map(preset => (
                  <Button
                    key={preset}
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => { setArchiveDays(String(preset)) }}
                  >
                    {preset} 天
                  </Button>
                ))}
              </div>
            </div>
            {parsed === null && (
              <p className={cls.invalid} role="alert">请输入 1–{MAX_ARCHIVE_DAYS} 之间的整数天数。</p>
            )}
          </div>
          {error !== null && <div className={cls.error} role="alert">{error}</div>}
          {parsed !== null && stale.length === 0 && (
            <div className={cls.count}>
              {pinnedStale > 0
                ? `没有可归档的会话：超过 ${parsed} 天的只有已置顶会话，不会归档。`
                : `没有符合条件的会话：最后活动都在 ${parsed} 天以内。`}
            </div>
          )}
          {stale.length > 0 && (
            <>
              <div className={cls.count}>将归档 {stale.length} 个会话：</div>
              <ul className={cls.list} aria-label="将被归档的会话">
                {stale.slice(0, PREVIEW_LIMIT).map(candidate => (
                  <li key={candidate.sessionId} title={candidate.title}>
                    {candidate.title.trim() === '' ? candidate.sessionId : candidate.title}
                  </li>
                ))}
              </ul>
              {stale.length > PREVIEW_LIMIT && (
                <div className={cls.more}>另有 {stale.length - PREVIEW_LIMIT} 个未列出。</div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  )
}