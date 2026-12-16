/**
 * Git 工作树对话框的界面状态（模块级单例）。
 *
 * 与 `profiles/ui.ts` 同一套做法：状态只有对话框开没开、为哪个会话打开、最近一次
 * `worktree-info` 数据与错误；写入全部走 Host 路由，不乐观更新。
 *
 * 三个入口（会话行菜单、新会话 hero、会话顶部 chip）都只调 `openWorktreeDialog()`，
 * 对话框自己读数据——入口不各自拼一份目录列表，避免三处判断「哪条目录可创建/进入
 * 工作树」漂移。
 * @module client/profiles/worktree-ui
 */
import { useSyncExternalStore } from 'react'
import { fetchWorktreeInfo, runWorktreeAction, type WorktreeInfoView } from './api.ts'
import { clearPendingWorktree, setPendingWorktree } from './worktree-pending.ts'
import { refreshProfilesQuietly } from './ui.ts'

/** 对话框状态。 */
export interface WorktreeUiState {
  readonly open: boolean
  /** 为哪个会话打开；关闭时为 null。 */
  readonly sessionId: string | null
  /** 该会话的行标题（空白会话可能是空串）。 */
  readonly sessionTitle: string | null
  /** 最近一次读取的数据；首次读取前为 null。 */
  readonly info: WorktreeInfoView | null
  /** 首次/重新读取在途。 */
  readonly loading: boolean
  /** 写操作在途（迁回）。 */
  readonly busy: boolean
  /** 最近一次失败原文。 */
  readonly error: string | null
}

let state: WorktreeUiState = {
  open: false,
  sessionId: null,
  sessionTitle: null,
  info: null,
  loading: false,
  busy: false,
  error: null,
}
const listeners = new Set<() => void>()

function setState(patch: Partial<WorktreeUiState>): void {
  state = { ...state, ...patch }
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* 单个订阅者出错不影响其它人 */
    }
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * 订阅整个状态。
 * @returns 当前状态（对象身份只在变更时更换）。
 */
export function useWorktreeUi(): WorktreeUiState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

/** 重新读一次当前会话的数据；没有打开的会话时立即完成。 */
export async function reloadWorktreeInfo(): Promise<void> {
  const sessionId = state.sessionId
  if (sessionId === null) return
  setState({ loading: true, error: null })
  try {
    const info = await fetchWorktreeInfo(sessionId)
    // 读取期间对话框被关掉/换了会话：丢弃这份结果。
    if (state.sessionId !== sessionId) return
    setState({ info, loading: false })
  } catch (error) {
    if (state.sessionId !== sessionId) return
    setState({ loading: false, error: (error as Error).message || String(error) })
  }
}

/**
 * 打开对话框并读一次数据。
 * @param options - 目标会话与行标题。
 */
export function openWorktreeDialog(options: { sessionId: string; sessionTitle?: string }): void {
  setState({
    open: true,
    sessionId: options.sessionId,
    sessionTitle: options.sessionTitle ?? '',
    info: null,
    loading: true,
    busy: false,
    error: null,
  })
  void reloadWorktreeInfo()
}

/** 关闭对话框，保留数据供下次打开时立即有内容。 */
export function closeWorktreeDialog(): void {
  setState({ open: false, sessionId: null, sessionTitle: null, busy: false, error: null })
}

/**
 * 跑迁回写操作。部分建失败时把明细放进错误行，不把整个操作当失败。
 * @param body - 除 `action`/`sessionId` 外的动作字段。
 * @returns 失败原文（成功为 null）。
 */
async function runWorktreeMutation(body: Record<string, unknown>): Promise<string | null> {
  const sessionId = state.sessionId
  if (sessionId === null) return '没有打开的会话'
  setState({ busy: true, error: null })
  try {
    const outcome = await runWorktreeAction({ action: 'worktree', sessionId, ...body })
    // 记录与工作目录都变了：快照（行/hero/顶部 chip）与对话框一起刷新。
    void refreshProfilesQuietly()
    const info = await fetchWorktreeInfo(sessionId)
    const partial = outcome.failures.length === 0
      ? null
      : `有 ${outcome.failures.length} 个仓库没建成：${outcome.failures.map(failure => `${failure.source}（${failure.message}）`).join('；')}`
    setState({ info, busy: false, error: partial })
    return partial
  } catch (error) {
    const message = (error as Error).message || String(error)
    setState({ busy: false, error: message })
    return message
  }
}

/**
 * 记一条 worktree 引导意图（不预建、不迁移）：下一条消息前由
 * `installPendingPromptTrigger` 把指引追加进该轮，由模型先建分支再调
 * `session_worktree` 进入。三个入口（行菜单 / hero / chip）同走引导。
 * 分支名可留空，留空时指引改为让会话先向用户确认。
 * @param sources - 工作组的目录绝对路径（至少一条）。
 * @param name - 统一分支名；空串表示留空待确认。
 * @returns 失败原文（成功为 null）。
 */
export function guideWorktree(
  sources: readonly string[],
  name: string,
): string | null {
  const sessionId = state.sessionId
  if (sessionId === null) return '没有打开的会话'
  if (sources.length === 0) return '至少选择一条源目录'
  setPendingWorktree(sessionId, {
    sources,
    ...name.trim() === '' ? {} : { name: name.trim() },
  })
  setState({ error: null })
  closeWorktreeDialog()
  return null
}

/**
 * 丢掉当前会话的待创建意图（新会话还没发消息时）。
 * @returns 失败原文（成功为 null）。
 */
export async function cancelWorktreePending(): Promise<string | null> {
  const sessionId = state.sessionId
  if (sessionId === null) return '没有打开的会话'
  clearPendingWorktree(sessionId)
  setState({ error: null })
  return null
}

/**
 * 退出当前工作树（立即生效）：有主检出时把会话工作目录切回记录的源目录并清记录；
 * 只有附加检出时只清记录、不动工作目录。
 * @returns 失败原文（成功为 null）。
 */
export async function restoreWorktree(): Promise<string | null> {
  return await runWorktreeMutation({ op: 'restore' })
}
