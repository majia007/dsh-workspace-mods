/**
 * 会话状态的纯归一化规则：时间、待处理输入、最近异常中止与四态派生。
 * 不读宿主服务，供 `session-info-read.ts` 与测试直接复用。
 * @module host/session-info-normalize
 */
import { isRecord } from './session-host.ts'
import type { PendingInputKind, SessionLastError, SessionLifecycleStatus } from './session-info-types.ts'

/**
 * 有限数字时间戳转 ISO 字符串；其他值（缺失/NaN/越界）返回 null。
 */
export function toIsoOrNull(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  try {
    const date = new Date(value)
    if (!Number.isFinite(date.getTime())) return null
    return date.toISOString()
  } catch {
    return null
  }
}

/**
 * 按会话 id 归一化未结算的远端事件（映射与去重口径同宿主 StateController.pendingInput）。
 * @param events - `typertGateway.getPendingRemoteEvents()` 的返回值（任意形状按缺失处理）。
 * @param sessionId - 目标会话 id。
 * @returns 去重后的待处理类别（保留首次出现顺序）。
 */
export function normalizePendingInput(events: unknown, sessionId: string): PendingInputKind[] {
  if (!Array.isArray(events) || sessionId === '') return []
  const kinds = new Set<PendingInputKind>()
  for (const entry of events) {
    if (!isRecord(entry)) continue
    if (String(entry['agentId']) !== sessionId) continue
    const event = entry['event']
    kinds.add(event === 'approval/request'
      ? 'approval'
      : event === 'user-questions/request'
        ? 'question'
        : 'other')
  }
  return [...kinds]
}

/**
 * 归一化最近异常中止事实；未知形状按「无失败」处理。
 */
export function normalizeLastError(value: unknown): SessionLastError | null {
  if (!isRecord(value)) return null
  const turn = value['turn']
  const kind = value['kind']
  if (typeof turn !== 'number' || !Number.isSafeInteger(turn) || turn <= 0) return null
  if (kind !== 'error' && kind !== 'interrupted' && kind !== 'aborted') return null
  const code = value['code']
  const cause = value['cause']
  return {
    turn,
    kind,
    code: typeof code === 'string' && code !== '' ? code : null,
    cause: typeof cause === 'string' && cause !== '' ? cause : null,
  }
}

/**
 * 状态四态的唯一派生规则（优先级见 `session-info.ts` 模块注释）。
 * @param pendingInput - 归一化后的待处理输入类别。
 * @param agentStatus - live Agent 的 status（无 Agent 时任意）。
 * @param agentAvailable - 本进程是否有该会话的 live Agent。
 * @param sessionAvailable - 本进程是否有该会话的 live Session。
 * @returns waiting / running / idle / cold。
 */
export function deriveSessionStatus(
  pendingInput: readonly PendingInputKind[],
  agentStatus: unknown,
  agentAvailable: boolean,
  sessionAvailable: boolean,
): SessionLifecycleStatus {
  if (pendingInput.length > 0) return 'waiting'
  if (agentAvailable && agentStatus === 'running') return 'running'
  if (agentAvailable || sessionAvailable) return 'idle'
  return 'cold'
}
