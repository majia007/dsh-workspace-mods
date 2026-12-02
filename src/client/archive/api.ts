/**
 * 「快速归档」的浏览器端数据面。
 *
 * 一条 POST：`{ action: 'archive', sessionIds }`，Host 逐个归档并把成功/失败清单一起
 * 回给面板。判定「哪些会话算 x 天以外」在客户端（`select.ts`），Host 只执行——理由见
 * `host/archive.ts`。不设条数上限：整栏归档可能一次提交很多 id，请求体大小由路由的
 * 读取上限兜底，条数闸门没有意义。
 * @module client/archive/api
 */

/** 一次归档请求的结果（与 Host `host/archive.ts` 的 `ArchiveOutcome` 同形）。 */
export interface ArchiveOutcome {
  /** 成功归档的会话 id。 */
  readonly archived: readonly string[]
  /** 逐个失败的原因（宿主原文）。 */
  readonly failed: ReadonlyArray<{ readonly sessionId: string; readonly error: string }>
}

/** 唯一路由；与 Host `host/routes.ts` 的 `PROFILE_ROUTE` 同步。 */
const ROUTE = '/workspace-sidebar/api/profiles'

/**
 * 归档一批会话。
 * @param sessionIds - 已按阈值挑好的会话 id。
 * @returns Host 的成功/失败清单。
 * @throws Host 拒绝整次请求（非 2xx 或 `ok:false`）时抛出原文。
 */
export async function archiveSessions(sessionIds: readonly string[]): Promise<ArchiveOutcome> {
  const response = await fetch(ROUTE, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'archive', sessionIds }),
  })
  const text = await response.text()
  let parsed: unknown = null
  try {
    parsed = text === '' ? null : JSON.parse(text)
  } catch {
    throw new Error(`接口返回的不是 JSON（HTTP ${response.status}）`)
  }
  const record = parsed as { ok?: boolean; error?: string; archived?: unknown; failed?: unknown } | null
  if (!response.ok || record?.ok !== true || !Array.isArray(record.archived)) {
    throw new Error(record?.error || `请求失败（HTTP ${response.status}）`)
  }
  const failed = Array.isArray(record.failed)
    ? record.failed
      .map(entry => {
        const item = entry as { sessionId?: unknown; error?: unknown }
        return {
          sessionId: typeof item?.sessionId === 'string' ? item.sessionId : '',
          error: typeof item?.error === 'string' ? item.error : String(item?.error ?? ''),
        }
      })
      .filter(entry => entry.sessionId !== '')
    : []
  return {
    archived: record.archived.filter((id): id is string => typeof id === 'string'),
    failed,
  }
}
