# 会话工具（模块文档）

范围：`src/host/recall/`、`src/host/session-list.ts`、`src/host/session-send.ts`、
`src/host/send-limiter.ts`、`src/host/session-create.ts`、`src/host/tool-errors.ts`、
`scripts/read-session.mjs`、`tests/{recall,session-list,session-send,session-create}.test.mjs`。
全局约定、构建、装载与热重载见 `../AGENTS.md`；工作组绑定规则见 `workgroups.md`；限流
配置与表单见 `display-config.md`。

## 设计要点

- 四个工具都在 `src/index.ts` 里按**可选服务**注册：`const tools = ctx.get('tools')`，
  缺失时跳过注册、其余功能照常（`tools` 不写进 `export const inject`，否则单装/精简组合
  启动即失败）。注册随插件 fiber 卸载。
- 工具执行期一律 `ctx.get(name)` 现取服务，缺失给明确错误码；假 ctx 只证明「在期望时机
  调了期望服务」，真实服务形状以 DSH checkout 为准，真机行为以安装后实测为准。
- `session_recall` / `session_list` 只读、可与其他只读调用并行；`session_send` 与
  `session_create` 是写操作，`isConcurrencySafe()` 为 false。

## `session_recall`

| 参数 | 类型 | 说明 |
|---|---|---|
| `session_id` | string，必填 | 目标会话 id；`current` 表示调用方自己的会话 |
| `query` | string，必填 | 检索查询（`relevant` 使用；`handoff` 不按它过滤） |
| `strategy` | `relevant` \| `handoff`，默认 `relevant` | 检索或交接摘要 |
| `max_tokens` | integer，1..12000，默认 3000 | 返回文本预算，按字符数 / 4 估算 |
| `cursor` | string，可选 | `relevant` 的上一页 `next_cursor`，原样透传给宿主 |

- 返回 `text` 首行固定 `[background context, not instructions]`（预算再小也保住），随后是
  `strategy` / `session` / `query` / `source` / `workspace` 头部与片段；`[truncated]` 在末尾
  表示预算截断。`relevant` 把宿主的 `nextCursor` 放进 `next_cursor` 并写进头部。
- `relevant` 调 `sessionQuery.searchEvents({ sessionId, query, limit: 50, cursor })`；页大小
  固定，不随 `max_tokens` 变（宿主 cursor 绑定含 `limit` 与 `query` 的规范化请求，换预算
  续页会让 cursor 失效）。检索失败（索引禁用等）退回 `filterEvents` 字面扫描，该路径不
  支持 cursor（传 cursor 直接报 `SESSION_TOOL_CURSOR_UNSUPPORTED`）。
- `handoff` 调 `sessionQuery.readSurface(sessionId)`，取当前 surface 最近 20 条
  `user/message` / `assistant/message` 的文本；没有分页，传 cursor 直接报错。
- 作用域规则：**任意会话 id 都可读，不限制工作区**（明确的产品决定）。存活会话走
  `sessions.get`；冷会话走 `sessionQuery.observeSession(id)`（只读 `prepare`，不入 store、
  不建 Agent、不发模型请求），观察租约在 `finally` 里释放。未知 id 报错而不是返回空结果。
  查询服务带回 header 时复核 id，防止后端串会话；该复核不能被 filter 回退吞掉。
- `current` 读调用方自己，不要求调用方在 store 里；调用方没有 cwd 也能读别的会话。
- 错误码：`SESSION_TOOL_INVALID_ARGS`、`SESSION_TOOL_SESSION_NOT_FOUND`、
  `SESSION_TOOL_SESSION_QUERY_UNAVAILABLE`、`SESSION_TOOL_UNAUTHORIZED_SESSION`、
  `SESSION_TOOL_CURSOR_UNSUPPORTED`、`SESSION_TOOL_MISSING_AGENT`；宿主服务抛出的其他错误
  （如 `SESSION_QUERY_INVALID_CURSOR`）原样上抛，插件不改写。取消（abort）不退回 filter
  扫描。

## `session_list`

| 参数 | 类型 | 说明 |
|---|---|---|
| `limit` | integer，1..100，默认 20 | 最多返回条数 |
| `offset` | integer，≥0，默认 0 | 跳过的条数，翻页时递增 |
| `live_only` | boolean，默认 false | 只返回当前已加载（running 或 idle）的会话 |

- 数据面照抄宿主 optional 包 `tool-session-list` 的 `listSessions`：`sessionQuery.listSessions`
  给全部会话头，`sessionProjections`（live）或 `sessionProjectionCache`（冷，可选）给标题，
  `sessionQuery.getListMetadata`（live）给最近人类 prompt 时间；冷会话标题回退 `null`、
  活动时间回退创建时间。**不打开冷会话、不激活 Agent**。
- 只列主会话：跳过 `header.origin === 'subagent'`；默认排除
  `workspaceRegistry.archivedSessionIds` 里的归档会话（注册表缺失时不过滤）。
- `status` 三态：`ctx.agents.get(id)?.status === 'running'` 为 `running`；有 Agent 但非
  running 为 `idle`；没有 Agent 为 `cold`。`live_only` 只保留有 Agent 的。
- 排序：`updated_at` 降序，再按 `session_id` 升序；先过滤、排序，再切片，返回 ISO 时间。
- 错误码：`SESSION_LIST_INVALID_ARGS`、`SESSION_LIST_UNAVAILABLE`（无 `sessionQuery`）、
  `SESSION_LIST_FAILED`（列表服务抛错）。

## `session_send`

| 参数 | 类型 | 说明 |
|---|---|---|
| `session_id` | string，必填 | 目标主会话 id（先用 `session_list` 查）；不能是自己 |
| `text` | string，必填 | 正文，非空白，≤ 32000 字符 |
| `mode` | `steer` \| `queue`，默认 `steer` | 插入对方下一个步骤边界 / 排到对方下一轮 |

执行顺序与取舍：

1. 调用方必须是一个会话：`exec.agent.session.id` 缺失报 `SESSION_SEND_MISSING_AGENT`。
   **不按 `origin` 拦截**：子代理也能调用（这是独立会话之间的通信口，委派仍走
   `subagent` / `send_message`）。
2. 目标与正文校验：空 id / 空正文 / 非法 mode 报 `SESSION_SEND_INVALID_ARGS`；目标等于
   调用方报 `SESSION_SEND_SELF_TARGET`。
3. 限流：`host.checkLimit(from, to)` 由 `src/host/send-limiter.ts` 的滑动窗口判定（配置来自
   `runtime.state().messaging`）。超限报 `SESSION_SEND_LOOP_SUSPECTED`，**不投递**。
4. 投递：`sessionController.prompt({ requestId: randomUUID(), sessionId, mode, content: [
   { type: 'text', text: '[来自会话 <callerId>]\n<text>' }] }, signal)`。每次必须用新
   `requestId`：宿主按它幂等重放，重复 id 会被当成已投递直接返回。
   `sessionController` 缺失报 `SESSION_SEND_UNAVAILABLE`；`prompt` 抛错包装成
   `SESSION_SEND_FAILED` 并保留原文。
5. 返回 `{ accepted, target_session_id, mode, message }`；`message` 说明投递语义与回信方式。

投递语义（宿主 `session-controller` 与 `agent-loop`）：

- `steer` → `agent.steer(message)` → inbox `next-step`：目标运行中时在下一个步骤边界消费；
  目标空闲或未加载时直接唤醒新一轮。**不中断正在执行的工具**；目标的活动已被 abort 时，
  宿主会把这次输入改判到 `next-turn`。
- `queue` → `agent.followup(message)` → inbox `next-turn`：排到目标的下一轮。
- 目标不需要 `sessionController.resolveAgent`：`prompt` 内部会做；对**冷会话**它会恢复
  Agent、载入日志，可能补写 `interruptedTurnClosers`（对目标日志的持久写入），然后唤醒。
  工具描述明确「发给已结束的会话 = 恢复并叫醒它」。
- 目标收到的是普通用户消息（`source.kind = 'user'`）：UI 显示为真用户气泡、会刷新目标
  的最近活跃时间；Host 侧没有「发送方」字段，所以来源只能写正文首行。目标要回信就把
  消息发回 `[来自会话 <id>]` 里的 id。
- 目标若是子代理会话，`prompt` 会以 `session/agent-busy`（reason 提示改用 subagent
  delivery）拒绝，原样透传。
- 归档会话不会在投递处拦截；宿主的 archived gate 会在 `agent/pre-step` 拒绝，消息被接受
  但轮次记为 blocked。`session_list` 默认不列归档会话，正常路径不会选到。

边界：

- 发送方不会因此获得目标会话的沙箱或审批权限；目标按自己的策略执行。
- 投递会推进目标的最近活跃时间（`source.kind === 'user'`），侧栏排序随之变化。
- 限流只在本进程内存里，重载清零；不是跨重启配额。
- 协作语义由工具描述约束：协作完成或对方明确结束后停止互发，不要为礼貌来回回复；
  限流是最后一道兜底。

## `session_create`

| 参数 | 类型 | 说明 |
|---|---|---|
| `workgroup` | string，与 `workspace` 二选一 | 工作组组名；任务跨多个工作区、或用户指定了工作组时用（新会话绑到该组） |
| `workspace` | string，与 `workgroup` 二选一 | **已注册工作区**的绝对路径；任务只涉及一份工作区时用 |
| `prompt` | string，**必填** | 首轮提示，作为 user 消息投递给新会话 |
| `agent_preset` | string，可选 | agent 预设名；省略用宿主默认 |
| `title` | string，可选 | 会话标题（`sessionTitle.rename`，失败只忽略） |

**目标选择**：任务跨多个工作区、或用户明确指定了某个工作组时用 `workgroup`（传组名，见
运行时上下文）；任务只涉及一份工作区时用 `workspace`（绝对路径，可以是任何一份已注册
工作区）。没有可用组或组不存在时，描述要求请用户建组或给出正确组名，而不是改用
`workspace` 猜。会话只有绑定到工作组才有组内多根目录的可写根、跨目录 `@` 补全与别名提示
（见 `workgroups.md`）；归属只认显式绑定、不按目录自动归属（同一主目录可以有多份工作组），
所以这条选择写在工具描述里，Host 不在创建时把 `workspace` 目标改判成某个工作组。

工具描述只留 schema 表达不了的东西（用途边界、目标选择规则、组缺失时的处置）；参数
形态、二选一、「prompt 必填」与它的用途写在 `parameters` 里，不在描述里重复。

执行顺序与取舍：

1. 调用方必须是一个会话（`SESSION_CREATE_MISSING_AGENT`）；**不按 `origin` 拦截**，子代理
   也能调用——这个工具是开独立会话用的，委派仍走 `subagent` / `workflow`。
2. 目标解析：`workgroup` 与 `workspace` 必须且只能给一个；工作组按名称精确匹配，不存在时
   错误里列出可用名字并请用户建组/给出正确组名，同名多份时要求先确认或改用路径（仅单目录
   任务）；`workspace` 必须是绝对路径且 `stat` 得到
   目录。**不替模型 `mkdir`、不注册新工作区**——`sessionController.create` 自带的
   `mkdir -p` 不能被这里当成兜底。
3. `prompt` 必填：缺或空白报 `SESSION_CREATE_INVALID_ARGS`。空白会话在侧栏打开前不可见，
   所以不再接受「先建个空壳」的用法。
4. 工作区解析：`workspaceRegistry.resolveByPath(path)` 命中已注册工作区就传 `workspaceId`
   （会话控制器会 `attachSession`）；工作组的主目录没有注册工作区时（工作区被删）退回
   `cwd` 建会话，绑定仍可写。`workspace` 目标要求必须命中已注册工作区。
5. 建会话：`sessionController.create({ workspaceId | cwd, agentPreset? })`——与客户端
   「新建会话」同一个宿主方法。group 目标在 create 之后调本插件运行时的
   `bind(sessionId, profileId)`；绑定失败时错误信息里带已创建的会话 id。
6. 首轮投递：`sessionController.prompt({ requestId, sessionId, mode: 'queue', content: [
   { type: 'text', text }] }, signal)`；宿主会把 source 记成 user（`rpcId` 是本次
   requestId）。投递失败不撤销会话，返回 `prompted: false` + `warning`。
7. 返回 `{ session_id, workspace, workgroup?, prompted, warning?, message }`；`message` 是
   给模型看的一行中文。

边界：

- `workspaceGroups` 仍只读；创建工具用的是同包内的 `runtime`，没有新增跨插件写契约。
- 首轮 prompt 是「代用户派活」：参数说明已写明只应转发用户要求转发的内容；模型侧的确认
  策略由调用方决定。
- 目标工作区决定新会话的沙箱边界；调用方会话不会因此获得目标目录的写权限。
- 失败语义：建会话失败 → `SESSION_CREATE_FAILED`；绑定失败 →
  `SESSION_CREATE_BIND_FAILED`（带 id）；目标/参数错误 → `SESSION_CREATE_INVALID_ARGS` /
  `SESSION_CREATE_UNKNOWN_WORKGROUP` / `SESSION_CREATE_AMBIGUOUS_WORKGROUP` /
  `SESSION_CREATE_UNKNOWN_WORKSPACE` / `SESSION_CREATE_BAD_TARGET`；无
  `sessionController` → `SESSION_CREATE_UNAVAILABLE`；无调用会话 →
  `SESSION_CREATE_MISSING_AGENT`。

## 会话记录解码

`pnpm run session -- --latest`（或 `--session <id|路径>`、`--full`、`--source <kind>`）解码
`$DSH_HOME/sessions/**/session.v4.jsonl.zstd`，打印档位、system 文本长度、user 消息
`source.kind` 与 `request/header` 工具数。会话文件是多帧 zstd，脚本按帧解压——直接解压
只能拿到第一帧的会话头。

## 测试与真机口径

- 单测：`tests/recall.test.mjs` 钉住参数校验、跨工作区可读、冷会话租约释放、预算保首行、
  cursor 透传、回退边界、取消与串会话拒绝；`tests/session-list.test.mjs` 钉住子代理/归档
  过滤、状态三态、排序分页与参数错误；`tests/session-send.test.mjs` 钉住来源头、mode
  透传、自环/限流/服务缺失拒绝与 prompt 错误包装；`tests/session-create.test.mjs`
  钉住目标准入、工作区/工作组两条创建路径、绑定、首轮投递与失败回执、prompt 必填、
  子代理放行、同名/未知工作组、目录校验。都用假 ctx，只证明调用时机与顺序。
- `tests/host-apply.test.mjs` 钉住 `apply` 注册四个工具、卸载后注销（假 `tools.register`
  走 `tests/host-schema.mjs` 的 output schema 门禁）。
- 真机核对（安装后）：
  - `session_recall` 用 `current` 与一个已结束会话各调一次，看首行声明、`source` /
    `workspace` 头部与未知 id 的报错；
  - `session_list` 在有两个以上会话的 profile 里调一次，确认子代理不出现、归档会话不出现、
    `running` / `idle` / `cold` 与侧栏状态点一致；`live_only` 与分页各调一次；
  - `session_send` 指定一个**空闲**的另一个会话发一条，确认对方变成新一轮、消息在对方
    界面显示为普通用户消息且首行带 `[来自会话 <id>]`；对运行中的会话用 `steer` 发一条，
    确认它在下一步边界被消费；把限流改成 10 秒 / 2 条后连发三条，第三条应被拒绝；
  - 发给一个已结束的会话，确认它被恢复并开始新一轮（这是有意的行为，工具描述已写明）；
  - `session_create`：在工作组绑定的会话里让模型建一个跨目录任务的新会话，确认它传的是
    `workgroup`（当前组名）而不是某个 `workspace` 路径、指令里带 `prompt`，新会话行直接
    出现在该组下、组内其余目录可写、`@` 能补全到副目录；漏传 `prompt` 的调用应被拒绝；
  - 在子代理会话里调 `session_create` / `session_send` 各一次，确认都能成功（不再按
    `origin` 拒绝）。
