/**
 * 会话工具的统一状态对象（`SessionInfo`）与数据读取的公开入口。
 *
 * 实现按职责拆在 `session-info-types.ts`（类型与输出 schema）、`session-info-normalize.ts`
 * （纯归一化）与 `session-info-read.ts`（宿主读取与构建）；本模块只做 re-export，保持
 * 既有导入面。`session_list`、`session_status`、`session_stop`、`session_update` 共用
 * 同一份状态口径与数据源：不打开冷会话、不读日志、不激活 Agent；可选服务缺失或读取
 * 失败一律降级为 null / [] / 0 / false，不因此让查询抛错。
 *
 * 状态四态按优先级派生：
 * 1. waiting：存在未结算的远端请求（审批/提问/其它，来自 `typertGateway.getPendingRemoteEvents()`）；
 * 2. running：有 live Agent 且 Agent 处于 running（且上一条不成立）；
 * 3. idle：有 live Agent 或本进程有 live Session；
 * 4. cold：本进程既无 live Agent 也无 live Session（不声称跨进程存活/占用）。
 * @module host/session-info
 */
export * from './session-info-types.ts'
export {
  buildSessionInfo,
  buildSessionSummary,
  createSessionInfoContext,
  findSessionHeader,
} from './session-info-read.ts'
export {
  deriveSessionStatus,
  normalizeLastError,
  normalizePendingInput,
  toIsoOrNull,
} from './session-info-normalize.ts'
