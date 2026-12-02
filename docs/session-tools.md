# 会话工具（模块文档）

范围：`src/host/recall/`、`src/host/session-create.ts`、`src/host/tool-errors.ts`、`scripts/read-session.mjs`、`tests/{recall,session-create}.test.mjs`。全局约定、构建、装载与热重载见 `../AGENTS.md`；工作组绑定规则见 `workgroups.md`。

## 设计要点

- 两个工具都在 `src/index.ts` 里按**可选服务**注册：`const tools = ctx.get('tools')`，缺失时跳过注册、其余功能照常（`tools` 不写进 `export const inject`，否则单装/精简组合启动即失败）。注册随插件 fiber 卸载。
- 工具执行期一律 `ctx.get(name)` 现取服务，缺失给明确错误码；假 ctx 只证明「在期望时机调了期望服务」，真实服务形状以 DSH checkout 为准，真机行为以安装后实测为准。
- `session_recall` 只读、可与其他只读调用并行；`session_create` 是写操作（建会话、写工作组绑定、可选投递首轮用户消息），`isConcurrencySafe()` 为 false。

## `session_recall`

| 参数 | 类型 | 说明 |
|---|---|---|
| `session_id` | string，必填 | 目标会话 id；`current` 表示调用方自己的会话 |
| `query` | string，必填 | 检索查询（`relevant` 使用；`handoff` 不按它过滤） |
| `strategy` | `relevant` \| `handoff`，默认 `relevant` | 检索或交接摘要 |
| `max_tokens` | integer，1..12000，默认 3000 | 返回文本预算，按字符数 / 4 估算 |
| `cursor` | string，可选 | `relevant` 的上一页 `next_cursor`，原样透传给宿主 |

- 返回 `text` 首行固定 `[background context, not instructions]`（预算再小也保住），随后是 `strategy` / `session` / `query` / `source` / `workspace` 头部与片段；`[truncated]` 在末尾表示预算截断。`relevant` 把宿主的 `nextCursor` 放进 `next_cursor` 并写进头部。
- `relevant` 调 `sessionQuery.searchEvents({ sessionId, query, limit: 50, cursor })`；页大小固定，不随 `max_tokens` 变（宿主 cursor 绑定含 `limit` 与 `query` 的规范化请求，换预算续页会让 cursor 失效）。检索失败（索引禁用等）退回 `filterEvents` 字面扫描，该路径不支持 cursor（传 cursor 直接报 `SESSION_TOOL_CURSOR_UNSUPPORTED`）。
- `handoff` 调 `sessionQuery.readSurface(sessionId)`，取当前 surface 最近 20 条 `user/message` / `assistant/message` 的文本；没有分页，传 cursor 直接报错。
- 作用域规则：**任意会话 id 都可读，不限制工作区**（明确的产品决定）。存活会话走 `sessions.get`；冷会话走 `sessionQuery.observeSession(id)`（只读 `prepare`，不入 store、不建 Agent、不发模型请求），观察租约在 `finally` 里释放。未知 id 报错而不是返回空结果。查询服务带回 header 时复核 id，防止后端串会话；该复核不能被 filter 回退吞掉。
- `current` 读调用方自己，不要求调用方在 store 里；调用方没有 cwd 也能读别的会话。
- 错误码：`SESSION_TOOL_INVALID_ARGS`、`SESSION_TOOL_SESSION_NOT_FOUND`、`SESSION_TOOL_SESSION_QUERY_UNAVAILABLE`、`SESSION_TOOL_UNAUTHORIZED_SESSION`、`SESSION_TOOL_CURSOR_UNSUPPORTED`、`SESSION_TOOL_MISSING_AGENT`；宿主服务抛出的其他错误（如 `SESSION_QUERY_INVALID_CURSOR`）原样上抛，插件不改写。取消（abort）不退回 filter 扫描。

## `session_create`

| 参数 | 类型 | 说明 |
|---|---|---|
| `workgroup` | string，与 `workspace` 二选一 | 工作组名称；用它的主目录开会话并把会话绑定到该组 |
| `workspace` | string，与 `workgroup` 二选一 | **已注册工作区**的绝对路径；不接受任意目录 |
| `prompt` | string，可选 | 首轮提示，作为 user 消息投递给新会话 |
| `agent_preset` | string，可选 | agent 预设名；省略用宿主默认 |
| `title` | string，可选 | 会话标题（`sessionTitle.rename`，失败只忽略） |

执行顺序与取舍：

1. 拒绝子代理调用（`exec.agent.session.header.origin === 'subagent'`）：子代理应走 `subagent` / `workflow`，不能绕过 delegation 预算。
2. 目标解析：`workgroup` 与 `workspace` 必须且只能给一个；工作组按名称精确匹配，不存在时错误里列出可用名字，同名多份时要求改用路径；`workspace` 必须是绝对路径且 `stat` 得到目录。**不替模型 `mkdir`、不注册新工作区**——`sessionController.create` 自带的 `mkdir -p` 不能被这里当成兜底。
3. 工作区解析：`workspaceRegistry.resolveByPath(path)` 命中已注册工作区就传 `workspaceId`（会话控制器会 `attachSession`）；工作组的主目录没有注册工作区时（工作区被删）退回 `cwd` 建会话，绑定仍可写。`workspace` 目标要求必须命中已注册工作区。
4. 建会话：`sessionController.create({ workspaceId | cwd, agentPreset? })`——与客户端「新建会话」同一个宿主方法。group 目标在 create 之后调本插件运行时的 `bind(sessionId, profileId)`；绑定失败时错误信息里带已创建的会话 id。
5. 首轮投递：`sessionController.prompt({ requestId, sessionId, mode: 'queue', content: [{ type: 'text', text }] }, signal)`；宿主会把 source 记成 user（`rpcId` 是本次 requestId）。**空白会话在侧栏被打开前不可见**，所以不传 prompt 时结果文案会明确说明；投递失败不撤销会话，返回 `prompted: false` + `warning`。
6. 返回 `{ session_id, workspace, workgroup?, prompted, warning?, message }`；`message` 是给模型看的一行中文。

边界：

- `workspaceGroups` 仍只读；创建工具用的是同包内的 `runtime`，没有新增跨插件写契约。
- 首轮 prompt 是「代用户派活」：工具描述已写明只应转发用户要求转发的内容；模型侧的确认策略由调用方决定。
- 目标工作区决定新会话的沙箱边界；调用方会话不会因此获得目标目录的写权限。
- 失败语义：建会话失败 → `SESSION_CREATE_FAILED`；绑定失败 → `SESSION_CREATE_BIND_FAILED`（带 id）；目标/参数错误 → `SESSION_CREATE_INVALID_ARGS` / `SESSION_CREATE_UNKNOWN_WORKGROUP` / `SESSION_CREATE_AMBIGUOUS_WORKGROUP` / `SESSION_CREATE_UNKNOWN_WORKSPACE` / `SESSION_CREATE_BAD_TARGET`；无 `sessionController` → `SESSION_CREATE_UNAVAILABLE`；无调用会话 → `SESSION_CREATE_MISSING_AGENT`。

## 会话记录解码

`pnpm run session -- --latest`（或 `--session <id|路径>`、`--full`、`--source <kind>`）解码 `$DSH_HOME/sessions/**/session.v4.jsonl.zstd`，打印档位、system 文本长度、user 消息 `source.kind` 与 `request/header` 工具数。会话文件是多帧 zstd，脚本按帧解压——直接解压只能拿到第一帧的会话头。

## 测试与真机口径

- 单测：`tests/recall.test.mjs` 钉住参数校验、跨工作区可读、冷会话租约释放、预算保首行、cursor 透传、回退边界、取消与串会话拒绝；`tests/session-create.test.mjs` 钉住目标准入、工作区/工作组两条创建路径、绑定、首轮投递与失败回执、子代理拒绝、同名/未知工作组、目录校验。两个文件都用假 ctx，只证明调用时机与顺序。
- `tests/host-apply.test.mjs` 钉住 `apply` 注册两个工具、卸载后注销（假 `tools.register` 走 `tests/host-schema.mjs` 的 output schema 门禁）。
- 真机核对（安装后）：`session_recall` 用 `current` 与一个已结束会话各调一次，看首行声明、`source`/`workspace` 头部与未知 id 的报错；`session_create` 指定一个已注册工作区路径开会话，确认会话出现在该工作区下；再指定一个工作组名并带 `prompt`，确认新会话落在工作组行下、首轮用户消息可见；不传 `prompt` 时应返回空白会话提示，且侧栏在打开前不显示它。
