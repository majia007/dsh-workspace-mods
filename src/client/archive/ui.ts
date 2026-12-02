/**
 * 「快速归档」弹窗的界面状态（模块级单例）。
 *
 * 只有一份状态：为哪个目标打开、阈值天数、写入是否在途、最近一次失败原文。打开入口
 * 有三个（工作区行的菜单、工作组行的菜单、标题栏「管理项目」菜单的整栏归档），前两个
 * 在客户端 apply 里注册、拿不到侧栏的 React 数据，所以入口只记下「为谁打开」，候选会话
 * 由挂在浏览区里的对话框用当下面前的快照算（`WorkspaceBrowser` 的 `sessionsOf`）。这样
 * 弹窗里的候选与侧栏画出来的行来自同一份快照，而不是各算一遍。
 * @module client/archive/ui
 */
import { useSyncExternalStore } from 'react'

/** 归档入口的目标：宿主工作区行、侧栏里的工作组行，或整个侧栏。 */
export type ArchiveTarget =
  | { readonly kind: 'workspace'; readonly id: string; readonly name: string }
  | { readonly kind: 'profile'; readonly id: string; readonly name: string }
  /** 整个侧栏：所有工作区、工作组绑定与未分组会话（标题栏「管理项目」菜单的入口）。 */
  | { readonly kind: 'all' }

/** 弹窗状态。 */
export interface ArchiveUiState {
  /** 打开的目标；关闭时为 null。 */
  readonly request: ArchiveTarget | null
  /** 阈值原文（输入框里显示的就是它，字符串是为了让用户能清空后重填）。 */
  readonly days: string
  /** 写入在途。 */
  readonly busy: boolean
  /** 最近一次失败原文（部分失败也走这里，成功时为 null）。 */
  readonly error: string | null
}

/** 默认阈值：一个月。 */
const DEFAULT_DAYS = '30'

let state: ArchiveUiState = { request: null, days: DEFAULT_DAYS, busy: false, error: null }
const listeners = new Set<() => void>()

function setState(patch: Partial<ArchiveUiState>): void {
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
 * 订阅整份状态。
 * @returns 当前状态（对象身份只在变更时更换）。
 */
export function useArchiveUi(): ArchiveUiState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

/**
 * 打开弹窗（每次打开都回到默认阈值与「无错误」）。
 * @param request - 目标：工作区行或工作组行。
 */
export function openArchive(request: ArchiveTarget): void {
  setState({ request, days: DEFAULT_DAYS, busy: false, error: null })
}

/** 关闭弹窗。 */
export function closeArchive(): void {
  setState({ request: null, busy: false, error: null })
}

/**
 * 改阈值原文。
 * @param days - 输入框里的字符串（空串是合法的中间态，确认时再判）。
 */
export function setArchiveDays(days: string): void {
  setState({ days, error: null })
}

/**
 * 设置写入在途。
 * @param busy - 是否在途。
 */
export function setArchiveBusy(busy: boolean): void {
  setState({ busy })
}

/**
 * 写入失败原文。
 * @param error - 原文；null 表示清掉。
 */
export function setArchiveError(error: string | null): void {
  setState({ error })
}