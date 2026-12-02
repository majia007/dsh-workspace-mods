/**
 * 工作组绑定的跨页面自愈：找出「该再重读一次快照」的会话。
 *
 * 侧栏的归属读的是本页内存里的 profiles 快照（唯一真源在 Host）。别的页面（远程
 * web UI、另一个标签页）从工作组新建会话时，绑定是那个页面写的；本页只会因「会话
 * 数量变化」重读一次，而那次 GET 可能先于绑定 POST 到达 Host，快照里没有这条绑定，
 * 行被画回工作区行，之后再没有触发点。这里只做判定——列表里出现、快照里还没绑定、
 * 且重试次数没用完的会话。重试有上限：真的未绑定也只是多两次 GET。
 *
 * @module client/profiles/settle
 */

/** 每次重读之间等的毫秒数：给绑定 POST 抵达 Host 留出窗口（远程页面跨网络时更慢）。 */
export const BINDING_SETTLE_MS = 1200

/** 同一会话最多安排几次延迟重读。 */
export const BINDING_SETTLE_ATTEMPTS = 2

/**
 * 取出这次需要安排重读的会话，并累计它们的重试次数（同一会话最多两次）。
 *
 * 记账发生在取出时而不是重读完成后：重读由调用方合并成一次，期间新出现的会话
 * 归下一轮判定处理。
 * @param sessionIds - 侧栏当前列表里的会话 id。
 * @param bound - 本页快照里的「会话 → 工作组」表。
 * @param attempts - 已安排过的重读次数（就地累加）。
 * @returns 要安排重读的会话 id（保持输入顺序）。
 */
export function takeUnsettledSessions(
  sessionIds: readonly string[],
  bound: Readonly<Record<string, string>>,
  attempts: Map<string, number>,
): string[] {
  const pending: string[] = []
  const seen = new Set<string>()
  for (const sessionId of sessionIds) {
    if (seen.has(sessionId)) continue
    seen.add(sessionId)
    if (bound[sessionId] !== undefined) continue
    const used = attempts.get(sessionId) ?? 0
    if (used >= BINDING_SETTLE_ATTEMPTS) continue
    attempts.set(sessionId, used + 1)
    pending.push(sessionId)
  }
  return pending
}
