/**
 * 批量归档会话（Host 侧执行面）。
 *
 * 「快速归档」的判定在客户端（行上显示的最后活动时间就是它算出来的，见
 * `client/archive/select.ts`），Host 只负责执行：把给定的会话 id 逐个交给宿主的
 * 工作区注册表。这样归档口径与侧栏看到的时间完全一致，Host 不必再复制一份
 * 「最近活动」的推导。
 *
 * 归档是宿主的按会话操作（`WorkspaceRegistry.archiveSession`），幂等：已归档的 id
 * 直接返回。活动检查由注册表自己做，正在跑的会话会被它拒绝——这里把拒绝原文逐条
 * 带回给面板，而不是让整批失败（一个会话不能归档不该吞掉其余会话）。
 *
 * 不接 `stopActivity`：阈值是「x 天没有活动」，会话本该是静的；真撞上正在跑的会话时
 * 由注册表拒绝，比先停掉用户的工作更符合「快速归档」的语义。
 * @module host/archive
 */
import type { Context } from '@deepseek-ai/cordis'
import type { NoteFn } from './state-store.ts'

/** 一次归档请求的结果：成功归档的 id 与逐个失败的原因（原文回给面板）。 */
export interface ArchiveOutcome {
  readonly archived: readonly string[]
  readonly failed: ReadonlyArray<{ readonly sessionId: string; readonly error: string }>
}

/** 工作区注册表的最小面：只用到归档这一个方法。 */
interface ArchiveRegistry {
  archiveSession?: (sessionId: string) => Promise<void>
}

/**
 * 逐个归档给定的会话。
 * @param ctx - Host 上下文（取 `workspaceRegistry`；缺失时整批无法执行）。
 * @param sessionIds - 要归档的会话 id（判定已在客户端完成）。
 * @param note - 诊断记录：逐条失败写一条，供 `set_plugin` 后的日志排查。
 * @returns 成功与失败的清单；单个会话的拒绝不影响其余会话。
 * @throws 注册表不可用时抛出，让路由回 500（面板显示原文）。
 */
export async function archiveSessions(
  ctx: Context,
  sessionIds: readonly string[],
  note: NoteFn,
): Promise<ArchiveOutcome> {
  const registry = readRegistry(ctx, note)
  const archived: string[] = []
  const failed: Array<{ sessionId: string; error: string }> = []
  for (const sessionId of sessionIds) {
    try {
      await registry(sessionId)
      archived.push(sessionId)
    } catch (error) {
      failed.push({ sessionId, error: (error as Error).message || String(error) })
      note(`archive ${sessionId}`, error)
    }
  }
  return { archived, failed }
}

/**
 * 取宿主的归档入口。
 *
 * 每次调用都重新读服务：`apply` 时注册表可能还没出现，而归档动作发生在用户点击之后。
 * @param ctx - Host 上下文。
 * @param note - 诊断记录。
 * @returns 绑定好 `this` 的归档函数。
 */
function readRegistry(ctx: Context, note: NoteFn): (sessionId: string) => Promise<void> {
  const registry = readService(ctx, note)
  const archive = registry?.archiveSession
  if (registry === undefined || archive === undefined) {
    throw new Error('宿主工作区注册表不可用：无法归档会话')
  }
  // 注册表是类实例（或它的 traceable proxy），方法必须留在原对象上调用，不能抽成裸函数。
  return (sessionId: string) => archive.call(registry, sessionId)
}

/** 读工作区注册表服务；服务缺失或读取本身抛错都按「没有」处理。 */
function readService(ctx: Context, note: NoteFn): ArchiveRegistry | undefined {
  try {
    const registry = ctx.get('workspaceRegistry') as ArchiveRegistry | undefined
    return registry ?? undefined
  } catch (error) {
    note('workspaceRegistry', error)
    return undefined
  }
}