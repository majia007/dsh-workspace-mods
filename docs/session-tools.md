# 会话工具（模块文档）

范围：`src/host/recall/`、`src/host/session-list.ts`、`src/host/session-info*.ts`（类型/归一化/读取与构建）、
`src/host/session-status.ts`、`src/host/session-stop*.ts`（参数/等待/主工具）、`src/host/session-update*.ts`
（参数/预检/主工具）、`src/host/session-send.ts`、`src/host/send-limiter.ts`、`src/host/session-create*.ts`
（类型/schema/参数/预检/主工具）、`src/host/session-host.ts`（共用宿主访问与错误助手）、
`src/host/session-worktree.ts`、`src/host/session-read.ts`、`src/host/session-read-model.ts`、
`src/host/subagent-create*.ts`（参数/schema/类型/字段/预检/主工具）、`src/host/subagent-context.ts`、`src/host/profile-catalog.ts`、
`src/subagent-config.ts`、`src/host/subagent-options.ts`、`src/messaging.ts`、
`src/host/worktree.ts`（实现按职责拆在 `src/host/worktree/`）、`src/host/tool-errors.ts`、
`scripts/read-session.mjs`、
`tests/{recall,session-list,session-info,session-status,session-stop,session-update,session-send,session-create,session-catalog,worktree,worktree-route,worktree-config,session-read,subagent-create,subagent-context,subagent-config,subagent-options,subagent-routes,subagent-integration,runtime-subagents,messaging,config-page-model}.test.mjs`。
全局约定、构建、装载与热重载见 `../AGENTS.md`；工作组绑定规则见 `workgroups.md`；限流与默认读取
配置见 `display-config.md`；子代理的配置模型、运行时上下文、AGENTS.md 闸门与配置页「子代理」页签见
`subagent-profiles.md`（同目录）。

## 设计要点

- 会话工具都在 `src/index.ts` 里按**可选服务**注册：`const tools = ctx.get('tools')`，
  缺失时跳过注册、其余功能照常（`tools` 不写进 `export const inject`，否则单装/精简组合
  启动即失败）；注册顺序是 `session_recall` → `session_list` → `session_status` →
  `session_send` → `session_worktree` → `session_create` → `session_spawn` → `session_read` →
  `session_stop` → `session_update`，注册随插件 fiber 卸载（`tools` 缺失时只记一条列出全部
  10 个工具名的诊断）。
- 工具执行期一律 `ctx.get(name)` 现取服务，缺失给明确错误码；假 ctx 只证明「在期望时机
  调了期望服务」，真实服务形状以 DSH checkout 为准，真机行为以安装后实测为准。
- `session_recall` / `session_list` / `session_status` / `session_read` 只读、可与其他只读
  调用并行（`session_read` 等待期间也不写事件）；`session_send`、`session_create`、
  `session_worktree`、`session_spawn`、`session_stop` 与 `session_update` 是写操作，
  `isConcurrencySafe()` 为 false。
  `session_create` 显式指定模型路由或档位时只写新会话（`model/selection` 与 `sessions`
  档位记录），不改全局默认模型与工作区默认档位。
- 状态口径、四态规则与完整 `SessionInfo` 字段统一收在 `session-info*.ts`（`session_list`、
  `session_status`、`session_stop`、`session_update` 共用；`session-info.ts` 是公开入口），
  见「统一会话状态（`SessionInfo`）」。
- 工具描述与参数说明按「工具定义描述规范」写；`session_spawn` 的详细机制（具名配置的
  数据模型、配置页「子代理」页签、运行时上下文与闸门）在 `subagent-profiles.md`，本文只写
  工具的契约与副作用边界。档位服务的最小读取面（可用性探测/摘要归一化/名表/目录文本）
  抽在 `profile-catalog.ts`，`subagent-create.ts`、`session-create.ts` 与
  `session-update.ts` 共用。

## `src/index.ts` 接线

`src/index.ts` 在 `tools` 服务可用时一次性注册全部会话工具，并装配子代理相关的上下文、闸门与
登记接线：

- **工具面**：各工具定义分别来自 `src/host/recall/tools.ts`、`src/host/session-list.ts`、
  `src/host/session-status.ts`、`src/host/session-stop.ts`、`src/host/session-update.ts`、
  `src/host/session-send.ts`、`src/host/session-worktree.ts`、`src/host/session-create.ts`、
  `src/host/subagent-create.ts`、`src/host/session-read.ts`；装配层只注入宿主面：
  `session_send` 的限流器在 `apply` 里创建、配置每次现取 `runtime.state().messaging`；
  `session_worktree` 与 `session_create` 共用 `host/worktree.ts` 的例程；
  `session_spawn` 注入 `runtime.state().subagents` 与 `rememberSession` /
  `forgetSession` / `setSessionName` 三个登记回调；`session_read` 注入 `onSessionEvent`
  （订阅 `session/event`）、`onAgentDisposed`（订阅 `agent/disposed`）与
  `defaults: () => runtime.state().messaging`；`session_status` / `session_stop` /
  `session_update` 只用注入的 `host.get` 现取可选服务（`sessionQuery`、`agents`、`sessions`、
  `sessionController`、`sessionTitle`、`llm`、`subagents`、`typertGateway`、`jobs`、
  `sessionProjections`、`workspaceRegistry`、`sessionContextProfiles`），缺失按各工具错误码降级。
- **档位目录（`profile-catalog.ts`）**：`profileServiceOf(host, required?)` 校验
  `sessionContextProfiles` 协议 v1 与所需方法，`readProfileSummary` / `profileNameMap` /
  `renderProfileCatalog` 归一化摘要并渲染「可用会话档位：id（名称）、…」；三工具的目录行由
  `session-catalog.ts` 的共享 guidance 统一拼行（见下条），读取失败只省略该行。
- **共享目录 guidance（`session-catalog.ts`）**：`session_create` / `session_spawn` /
  `session_update` 共用同一节 guidance（段名 `workspace-mods:session-catalog`，order
  `TOOL_SUBAGENT`），`index.ts` 建一份注入三工厂、预设缓存也只有一份。宿主对同名 section
  只渲染一节，`text(available)` 按在场工具分支：具名子代理目录只对 `session_spawn`、agent
  预设目录只对 create/spawn（`session_update` 不能设预设、单独在场时只出档位行）、会话档位
  目录任一在场都出；每行独立容错。scc 侧在 `COMPANION_SECTION_MEMBERS` 登记三成员，全关
  才撤回、`defer` 保留。
- **子代理登记**：`session_spawn` 创建前把生效快照写入 `state.subagentSessions`
  （`$DSH_HOME/workspace-mods.json` 的 `subagentSessions` 段，最多 500 条、按 `createdAt`
  淘汰最旧），启动成功后按最终名称（非空的 `started.name`，否则入参 `name`）回填 `name`；
  启动失败 `forgetSession` 回滚登记并释放已指派的档位。
- **两个运行时上下文**：`workspace-mods:subagent-identity`（身份说明）与
  `workspace-mods:subagent-profile`（使用说明），都在 `systemPrompt.context` 里以
  `required: true` 注册、order 分别为宿主 `SUBAGENT_DELEGATION` 顺序 + 1 / + 2（读不到
  宿主顺序时按 120 起算），按 `context.agent.session.id` 查登记、非登记会话返回空串。
- **AGENTS.md 闸门**：`agent/created` 时若该会话登记为 `injectAgentsMd === false`，用
  `agent.ctx.on('agent/pre-step', …, { prepend: true })` 在该 agent 自身作用域注册过滤器，
  从本轮准入消息中剔除 `source.kind` 为 `agent-instructions` 或
  `workspace-sidebar-instructions` 的条目（后者即本插件附加目录补充的指令）；`agent/disposed`
  撤销，resume 时重新注册；插件卸载时清理全部闸门。
- **配置路由与状态文件**：新路由 `/workspace-mods/api/profiles` 与旧路径
  `/workspace-sidebar/api/profiles`（仅作别名保留、同一 handler；客户端只认新路由）同时注册，均走
  `src/host/routes.ts`。状态文件为 `$DSH_HOME/workspace-mods.json`（`version: 4`）：首次加载若
  新文件不存在而旧 `workspace-sidebar.json` 存在，读入归一化（v1–v4）后写新文件并把旧文件
  改名 `workspace-sidebar.json.migrated`；旧文件此后再不读取。

## 工具定义描述规范

同步自根 `_docs/tool-description-guidelines.md`（权威源是 DSH checkout 的
`packages/preset/agent-preset/skills/dsh-doc/references/tool-design.md`，随 `dsh-doc` 技能装进每台
DSH）。各会话工具的 `description` 与参数说明都按它写；改任何模型可见文本，前后都按第 5 条量一次。

**五条规则**：

1. **删掉显而易见的约束**：调用结果能教会的规则不写——未知 id 会报错、发送失败不会投递；报错文本
   自解释的（「不能把消息发给自己；换一个目标会话」）同理。
2. **写行为，不写实现**：说清工具做什么、返回什么；内部机制（谁来跑 git、先过滤还是先排序）、
   结果里能看到的标记（结果首行的声明、头部里的来源）、拦截与执行细节都不写。
3. **参数规则写在参数上**：默认值、取值范围、成对 / 互斥、何时该设，归该参数的 `description` 或
   schema；`required` 数组已表达的不在文字里重复（不写「必填」「可选」）。
4. **一件事只说一次**：不在工具描述里复述参数说明，不在 A 工具里写 B 工具的规则。
5. **量化改动**：改前后取实际注册的工具定义，按 `dsh-session-context-config` 面板的「约 N token」
   比较首轮开销。对同一工具，用它的 `src/host/tools.ts` 中的 `definitionTokens` 量名称、描述与
   参数 JSON（不含 output），用 `placeholderTokens` 量同一摘要规则下的延迟占位；均经它的
   `src/tokens.ts` 按汉字与拉丁字符分档估算，不是提供方账单。

**首句即延迟摘要**（跨插件契约）：装了 `dsh-session-context-config` 时这些会话工具可能被设成「延迟」，
占位描述是 `【延迟】<描述首句>（完整参数用 tool_search）`，首句在 `。．！？.!?` 处切；不超过该插件的
摘要预算（`dsh-session-context-config` 的 `SUMMARY_TOKEN_BUDGET`，按估算 token 计，中英文同一额度）
时整句保留，更长才在子句或词边界截断加 `…`。所以**首句应当独立成句、一句话说清「做什么」**；占位
只带首句，写在后面的话模型在决定要不要 `tool_search` 之前看不到。边界与路由提示（「不是委派通道」
「先用 session_list 查」）仍另起一句：首句只留用途，占位才是干净的功能摘要，塞进去会挤掉「做什么」
的位置，还让每个延迟工具每轮多付摘要 token。

**上下文效率原则**（决定这些工具为什么长这样）：先给最小上下文；每个延迟资源要有清楚的描述与可靠
的取回方式；权限、破坏性效果、必做的校验写在动作之前；输出有界（`session_recall` 的 `max_tokens`
预算、`[truncated]` 标记与 `next_cursor`）；利用局部性、省略与截断显式标记；省上下文不多引发搜索、
重复读取或错误时才划算。

**留与删**：返回形态只能写在描述里（output schema 不发给模型）；保留用途与边界、返回什么、模型无法
从结果预知的副作用（唤醒已结束的会话）、非破坏性保证（不提交、不删除检出）、靠描述约束的行为纪律
（停止互发）、路由提示。权限声明（「子代理也能调用」）默认不写——不写即不限制，实测发现调用方因此
不敢用再加。逐工具取舍：

| 工具 | 描述里保留 | 挪到参数 / 删除 |
|---|---|---|
| `session_recall` | 只读 + 作用域（任意会话含已结束、不限工作区）+ 路由提示（不用 shell） | 「片段当数据」由结果首行 `[background context, not instructions]` 承担；「未知 id 报错」「结果头部报告来源」结果里看得到；`max_tokens` 的估算方式、`cursor` 的「透传给宿主」是实现 |
| `session_list` | 范围（主会话、默认排除子代理与归档）+ 排序口径（最近一次人类提示词时间）+ 摘要返回字段与四态枚举 + 单会话详情路由到 `session_status` | 条数、翻页、`live_only`、`include_subagents` 归各自参数；四态不再逐项解释（字段名自解释，详细字段见 `session_status`）；「发送消息会唤醒冷会话」「列表用于 session_send」是 `session_send` 的规则；「先过滤后排序」「不打开冷会话」是实现 |
| `session_status` | 用途（单个会话的完整状态）+ 只读不加载冷会话 + 列出会话用 `session_list` | 状态字段分组清单不抄进描述；完整字段表在 output schema（不发给模型），模型看返回结果即可 |
| `session_stop` | 用途（强制停止当前轮次、清空排队输入并停止名下后台任务、返回停止后的状态）+ 空闲或未加载时直接返回当前状态 | 等待上限与超时返回语义归 `timeout_ms` 参数；`cancel` / `whenIdle` / `subagents.interrupt`、`jobs.list`/`jobs.kill` 与「不按 job 状态判断」是实现；「不能停自己」由参数说明与报错自解释 |
| `session_update` | 用途（修改名称、模型、思考等级或档位，返回修改后的状态）+ 只改目标会话、不改全局默认模型或工作区默认档位、冷主会话加载与冷子代理不支持改名 | 成对/互斥/清除语义归 `provider` / `model` / `reasoning_effort` / `context_profile` 参数；预检、写入路径、应用顺序、部分失败是实现；与 `dsh-model-mods` 的回滚交互只写本节文档（见 `session_update` 节） |
| `session_send` | 协同用途、不是委派通道、目标可为运行中/空闲/已结束、发给已结束会话会恢复并唤醒、停止互发纪律 | `mode` 语义（含「不打断正在执行的工具」）归 `mode` 参数；对方显示头 `[来自会话 <id>]` 与回信 id 从消息本身可见，不写进描述；「不能发给自己」「互发过多会被拒绝」报错自解释 |
| `session_create` | 独立会话、不是委派通道、工作组不存在时的处置 | 目标选择规则归 `workgroup` / `workspace` 参数（描述不重复参数名）；`context_profile`、模型路由与 guidance 是行为补充；「必填」「可选」由 `required` 表达；「错误会列出可用的工作组名」「不接受任意目录」报错与「已注册工作区」已表达 |
| `session_worktree` | 进入/创建检出与切回、非破坏性保证（首句须含「创建」——延迟占位只带首句，不写会误判为只能切换已有的） | 主目录切换工作目录、附加检出等规则归参数说明；`action` / `session_id` / `source` / `name` 的缺省语义全在参数里；「由本插件自己跑 git」是实现 |
| `session_read` | 用途（读取最近消息、可等待当前轮次与排队的下一轮）、只读不唤醒、返回字段（状态/消息/最后助手正文/等待超时截断标记）、`session_list` 不列子代理与归档的提示 | 条数与模式默认值/取值范围归 `limit` / `mode`；等待上限归 `timeout_ms`；截断常量、`user` 条目含运行时上下文与注入消息、配对与渲染细节属实现与契约（见下文） |
| `session_spawn` | 用途（创建本地子代理并发任务、立即返回会话 id 与生效值）、子会话消息边界（`send_message`、不能用 `session_send`）、后台运行与完成通知自动回本会话、`session_read` 查进度 | 具名配置的覆盖优先级归 `config` 参数与 `ignored` 回执；路由成对、`identity` 与 `identity_mode` 互斥、`name` 规则归各自参数；`session_list` 不列子代理由 `session_list` 描述承担，不重复；先登记后启动、预检、回滚是实现 |

**改前后量 token（`tools.ts` 的 `definitionTokens` / `placeholderTokens`，估算值；本轮描述精简）**：

| 工具 | 定义估算（改前 → 改后） | 延迟占位估算（改前 → 改后） | 说明 |
|---|---|---|---|
| `session_recall` | 225 → 219 | 105 → 103 | 去掉「运行中或」「身份」等冗余 |
| `session_list` | 225 → 203（补「更新时间」后 206） | 87 → 87 | 四态不再逐项解释；`live_only` 参数去掉实现细节 |
| `session_status` | 108 → 86 | 70 → 48 | 只留「完整状态」用途与只读边界 |
| `session_send` | 236 → 200 | 81 → 78 | 删除对方显示头、回信 id 等结果可见细节 |
| `session_create` | 575 → 536 | 149 → 149 | 描述不再出现参数名，工作组处置改为自然语言；`worktree.name` 去掉池目录与失败回退实现细节 |
| `session_spawn` | 492 → 471 | 157 → 151 | 首句去掉配置参数细节，删除与 `session_list` 重复的句 |
| `session_read` | 293 → 275 | 104 → 96 | 模式语义归 `mode` 参数，压缩返回项 |
| `session_stop` | 154 → 145 | 70 → 77 | 合并空闲/未加载分支后补入「停止名下后台任务」说明（相对最初仍减 9 / 增 7） |
| `session_worktree` | 340 → 292 | 104 → 79 | 主目录/附加检出规则归参数说明；`name` 去掉检出目录编码实现细节 |
| `session_update` | 291 → 291 | 121 → 121 | 已符合规范，未改 |

`web_extract` 属独立包，同一口径量测：定义 323 → 222，延迟占位 102 → 87。

测试只钉工具行为与宿主契约（如 output schema 门禁），不对描述文本做正则断言——避免描述调整迫使测试跟着改；
`../README.md`「会话工具」节写的是行为，不抄描述，行为没变就不用动。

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

## 统一会话状态（`SessionInfo`）

`session-info.ts` 是 `session_list`（摘要子集）、`session_status`、`session_stop`、`session_update`
共用的唯一状态口径与数据读取层：不打开冷会话、不读日志、不激活 Agent；可选服务缺失或读取失败
一律降级为 `null` / `[]` / `0` / `false`，不因此让查询抛错。

**四态优先级**（`deriveSessionStatus`）：

1. `waiting`：`pending_input` 非空（存在未结算的远端请求）；
2. `running`：有 live Agent 且 `agent.status === 'running'`（且无待处理输入）；
3. `idle`：有 live Agent **或**本进程有 live Session（统一原 `session_list` 与 `session_read` 的分叉）；
4. `cold`：本进程既无 live Agent 也无 live Session（**本进程口径**，不声称跨进程存活/占用）。

`agent_available` 恒等于 `agents.get(id) !== undefined`；`live_only` 的过滤口径为
`status !== 'cold'`。

**`SessionInfo` 完整字段**（`session_status` / `session_stop` / `session_update` 的单对象返回，
输出 schema 全部必填、`additionalProperties: false`）：

| 字段 | 类型 | 来源 / 口径 |
|---|---|---|
| `session_id` | string | `header.id` |
| `title` | string \| null | 投影 `title`；live 用 `sessionProjections.getProjections(liveSession, keys)`（缺失时退回 `snapshot`），冷用 `getProjectionsFromCache` |
| `status` | `'waiting' \| 'running' \| 'idle' \| 'cold'` | 四态优先级 |
| `pending_input` | `('approval' \| 'question' \| 'other')[]` | `typertGateway.getPendingRemoteEvents()` 按 `String(agentId) === sessionId` 分组；事件映射同宿主 `StateController.pendingInput`（`approval/request` → `approval`、`user-questions/request` → `question`、其余 → `other`，去重保序）；服务缺失为 `[]`；一次批量 execute 只调一次 gateway |
| `agent_available` | boolean | `agents.get(id) !== undefined` |
| `archived` | boolean | `workspaceRegistry.archivedSessionIds` 含该 id；注册表缺失 false |
| `origin` | `'main' \| 'subagent' \| 'side' \| 'rewind'` | `header.origin`，缺省或未知值归 `'main'` |
| `parent_session_id` | string \| null | `header.parentSession`（非空字符串） |
| `cwd` | string \| null | `header.cwd`（字符串） |
| `created_at` | string \| null | `header.createdAt` 转 ISO；非有限数字为 null |
| `updated_at` | string | 保留现口径 `max(createdAt ?? 0, lastPromptAt ?? 0)` 转 ISO |
| `last_prompt_at` | string \| null | live 用 `sessionQuery.getListMetadata(liveSession).lastPromptAt`（方法缺失时回落投影 `sessionListMetadata`），冷用缓存投影 `sessionListMetadata.lastPromptAt`；转 ISO |
| `last_activity_at` | string \| null | 活动投影 `workspaceSidebarActivity.lastEventAt` 转 ISO |
| `open_turn` | number \| null | 活动投影 `openTurn` |
| `last_error` | `{ turn, kind: 'error' \| 'interrupted' \| 'aborted', code: string \| null, cause: string \| null } \| null` | 活动投影 `failure` 归一化（缺 code/cause 填 null）；用户主动停止不算失败（宿主折叠为 null） |
| `running_jobs` | number \| null | live `jobs.list(sessionId)` 中 `job.owner === sessionId` 且 `status` 为 `running` / `stopping` 的计数；`jobs` 缺失或 `list` 不可用 / 抛错为 null，服务可用无 job 为 0 |
| `running_subagents` | number | 会话头表里 `origin === 'subagent' && parentSession === sessionId` 的直接子会话中 `agents.get(child.id)?.status === 'running'` 的个数；无则 0 |
| `queue` | `{ next_turn: number, next_step: number } \| null` | live Agent 的 `inbox.nextTurn` / `inbox.nextStep` 数组长度；无 Agent 或 inbox 不可读为 null |
| `model` | `{ provider, model, reasoning_effort: string \| null } \| null` | 有 live Agent 且 `agent.model.current()` 给出有效模型时取它（含 options 回退）；否则取 `modelSelection` 投影 wire 视图的 `next`（`{ provider, model, reasoningEffort? }`）；都没有 null |
| `context_profile` | `{ id, name } \| null` | 可选服务 `sessionContextProfiles.currentProfileOf(sessionId)`；缺失/抛错/无档位为 null（未指派子代理可能返回 null，实际跟随父档位的解析在 scc 内部，不在此展开） |

**数据读取顺序**（`createSessionInfoContext` + `buildSessionInfo`）：

- 目标头来自 `sessionQuery.listSessions(signal)` 的全部 records（含归档与子代理）；按字面 id 找
  header。同一批调用共用一份 records、一次 gateway 采样、归档集合与按 `parentSession` 归组的
  直接子会话 id 表（`childrenByParent`）。
- live 投影读取用 `sessionProjections.getProjections(session, keys)`（缺失时退回旧别名 `snapshot`）；
  冷投影读取**优先 `sessionProjections.getProjectionsFromCache(header, keys)`**（rc.4 的真实公开
  API），仅当宿主没有该方法时才回退旧的 `sessionProjectionCache.cachedSnapshot` 兼容路径。
  投影键按需：`title`、`workspaceSidebarActivity`、`modelSelection`、`sessionListMetadata`；
  任一步读取失败按缺值降级，不抛错。**注意**：rc.4 的 `sessionProjectionCache` 服务没有
  `cachedSnapshot` 方法，早期实现拿它当冷主路径导致冷行标题/活动时间恒为 null；现在主路径
  改为 `getProjectionsFromCache`，旧路径只为兼容旧宿主与旧假 ctx 保留。
- 时间统一经 `toIsoOrNull`；`updated_at` 用内部毫秒值排序后转 ISO。

## `session_list`

| 参数 | 类型 | 说明 |
|---|---|---|
| `limit` | integer，1..100，默认 20 | 最多返回条数 |
| `offset` | integer，≥0，默认 0 | 跳过的条数，翻页时递增 |
| `live_only` | boolean，默认 false | 只返回 `status !== 'cold'` 的会话（有 live Agent 或 live Session；可包含 `waiting` / `idle`） |
| `include_subagents` | boolean，默认 false | 同时列出子代理会话（`header.origin === 'subagent'`） |

- **参数面**：不提供 `detail`（摘要固定 7 字段，完整状态用 `session_status`），也不提供
  `include_archived`（归档会话恒排除，只能按字面 id 用 `session_status` 查）。
- **过滤与排序**：跳过缺 header 或 id 为空的记录 → 非 `include_subagents` 时跳过
  `origin === 'subagent'` → 恒跳过 `workspaceRegistry.archivedSessionIds` 中的归档会话
  （注册表缺失不过滤）→ `live_only` 过滤 cold → 构建摘要 → 按 `updated_at` 内部毫秒值降序、
  `session_id` 升序 → 切片 offset/limit。`limit` / `offset` 非法报 `SESSION_LIST_INVALID_ARGS`。
- **摘要行（7 字段）**：`session_id`、`title`、`updated_at`、`last_activity_at`、`status`
  （四态，含 `waiting`）、`pending_input`、`agent_available`；全部必填。`running_jobs`、
  `running_subagents`、`last_error`、`model`、`context_profile`、`cwd`、`origin`、
  `parent_session_id`、`created_at`、`open_turn`、`archived`、`queue` 只在完整 `SessionInfo`。
- 数据面见上文「统一会话状态（`SessionInfo`）」：冷行标题/活动时间走 `getProjectionsFromCache`，
  不打开冷会话、不激活 Agent。
- 错误码：`SESSION_LIST_INVALID_ARGS`、`SESSION_LIST_UNAVAILABLE`（无 `sessionQuery`）、
  `SESSION_LIST_FAILED`（列表服务抛错；取消信号中止时抛中止原因）。

## `session_status`

| 参数 | 类型 | 说明 |
|---|---|---|
| `session_id` | string，必填 | 字面会话 id（去空白后非空；不识别 `current` 简写） |

- 只读（`isConcurrencySafe: () => true`），拒绝未知字段与非对象参数 → `SESSION_STATUS_INVALID_ARGS`；
  调用信号一开始就检查。
- 流程：`sessionQuery.listSessions(signal)` → 按 id 找 header（找不到报
  `SESSION_STATUS_SESSION_NOT_FOUND`，不返回空对象）→ 统一构建器返回完整 `SessionInfo`
  （主会话、子代理、live、冷、归档会话都可查）。
- 不打开冷会话、不读日志、不激活 Agent；`exec.signal` 中止时清理并抛出（列表期间中止也不包装成
  `FAILED`）。
- 错误码：`SESSION_STATUS_INVALID_ARGS`、`SESSION_STATUS_UNAVAILABLE`（无 `sessionQuery`）、
  `SESSION_STATUS_SESSION_NOT_FOUND`、`SESSION_STATUS_FAILED`。

## `session_stop`

| 参数 | 类型 | 说明 |
|---|---|---|
| `session_id` | string，必填 | 字面目标会话 id（去空白后非空） |
| `timeout_ms` | integer，1000..600000，可选，默认 30000 | 等待停止完成的等待上限；超时仍返回当前状态（可据 `status` 判断是否停稳）。值与类型恒校验（目标已停止也校验） |

- 写操作（`isConcurrencySafe: () => false`）。未知字段 / 非对象 / 空白 id / 越界或非整数
  `timeout_ms` 报 `SESSION_STOP_INVALID_ARGS`（触达服务前）。
- **禁停自己**：`exec.agent?.session?.id` 等于目标时报 `SESSION_STOP_SELF_TARGET`（在读会话列表
  之前拒绝）。未知目标报 `SESSION_STOP_SESSION_NOT_FOUND`；无 `sessionQuery` 报
  `SESSION_STOP_UNAVAILABLE`；读取列表失败报 `SESSION_STOP_FAILED`。
- **动作判定**（有 live Agent 时，主会话与本地子代理同路）：
  - `agent.status === 'running'` 或 `inbox.nextTurn` / `inbox.nextStep` 任一非空 → 调用
    `agent.cancel({ kind: 'user' })`（**只传 cause，不传 `keepInbox`**：同步清空 next-step 与
    next-turn 排队并中止当前轮；这是清队列的唯一入口）。
  - 已停止、空闲且无排队 → 不取消轮次，但仍执行下面的后台任务停止，再返回当前 `SessionInfo`。
  - 无 live Agent 的**冷子代理**：若 `subagents.interrupt` 可用则调用
    `subagents.interrupt(id, { kind: 'user' })` 兜底（宿主对无本地 activation 为 no-op；覆盖
    外部执行者）；服务缺失/方法缺失静默跳过，抛 `UNAUTHORIZED` 忽略，其它错误报
    `SESSION_STOP_FAILED`。冷主会话不动、不恢复，但仍执行后台任务停止。
  - `agent.cancel` 缺失或抛错报 `SESSION_STOP_FAILED`。
- **后台任务直接停止（不判断 job 状态）**：轮次取消/子代理兜底之后、等待静默之前，若 `jobs`
  服务有 `list` 与 `kill`，调用 `jobs.list(sessionId)`，对返回数组中 `owner === sessionId` 的
  每个 job 直接调用 `jobs.kill(id, sessionId, 'session stopped')`：**不按 status 过滤**（已结束
  job 由宿主返回 `already-finished`、无副作用；`stopping` job 也会再请求一次取消），不碰其它
  会话与无主 job，也不依赖目标是否 running/有排队。服务或方法缺失静默跳过；`list` 抛错报
  `SESSION_STOP_FAILED`；`list` 返回非数组按无 job 处理；单个 `kill` 抛错继续处理其余 job，
  循环结束后以首个错误报 `SESSION_STOP_FAILED`。job 取消是同步请求、不等待结算。
- **等待静默**：仅当此前 `running` 且已 `cancel` 时等待（空闲但清排队不等待）。主路径
  `agent.whenIdle()` 与超时定时器、`exec.signal` 竞争：超时静默结束并返回当前状态；`signal`
  中止清理定时器/监听器并抛出；`whenIdle` reject 或同步抛错报 `SESSION_STOP_FAILED`。宿主缺
  `whenIdle` 时退化为轮询 `agents.get(id)`（非 running 且无排队、或 Agent 已销毁），不订阅
  长生命周期事件。等待结束后重新采样 gateway 与状态再构建返回对象。后台 job 不等待结算，
  返回里的 `running_jobs` 按调用结束时的 `jobs.list` 现算（可能仍计入 `stopping`）。
- **返回**：停止动作结束（或超时）后的最新完整 `SessionInfo`；**不返回** `stopped` /
  `timed_out` 等操作结果字段——超时未停稳时 `status` 仍可能为 `running`/`waiting`。
- 错误码：`SESSION_STOP_INVALID_ARGS`、`SESSION_STOP_SELF_TARGET`、
  `SESSION_STOP_SESSION_NOT_FOUND`、`SESSION_STOP_UNAVAILABLE`、`SESSION_STOP_FAILED`
  （`jobs` 的 `list` / `kill` 抛错也归此类）。
- 边界：用户主动停止不产生 `last_error`（活动投影对 `user` 收尾返回 null）；停止他人会话不授予
  任何权限；归档/冷会话不恢复不唤醒；子代理冷会话的中断入口仅在 `origin === 'subagent'` 时使用；
  后台 job 只按 `jobs.list(sessionId)` 返回中的 `owner === sessionId` 过滤，不跨会话清理。

## `session_update`

| 参数 | 类型 | 说明 |
|---|---|---|
| `session_id` | string，必填 | 目标会话 id（去空白后非空；主会话与子代理会话都可修改） |
| `title` | string，可选 | trim 后必须非空（空串/纯空白 → `INVALID_ARGS`，不支持清空标题）；超长由宿主标题服务归一化截断，以回读值为准 |
| `provider` / `model` | string，成对可选 | 各自 trim、≤200 字符；空串视为省略；必须同时出现或同时省略；类型错误或单边出现 → `INVALID_ARGS` |
| `reasoning_effort` | string \| null，可选 | string：trim 非空、≤200；`null` 清回模型默认档（select 时不传 effort）；省略：随模型变更清旧显式档（用新模型默认档）；空白串 → `INVALID_ARGS`；未给 `provider/model` 时保持当前模型只改/清档位 |
| `context_profile` | string \| null，可选 | string：trim 非空、≤200 的档位 id；`null` 清除（根类写 `'none'`、子代理 `release`）；省略不改；空白串 → `INVALID_ARGS` |

工具定义另带共享目录 guidance 中的档位行（与 create/spawn 同一节
`workspace-mods:session-catalog`）：只有 `session_update` 在场时正文只出可用会话档位目录，
不出预设/具名目录；三工具全终态关闭时整段随配套段口径撤回（见「共享目录 guidance」条）。

除 `session_id` 外至少给一个变更字段，否则 `SESSION_UPDATE_INVALID_ARGS`。未提供
`also_set_default`：固定不改全局默认模型。

**预检（全部在第一笔写入之前完成，失败不写标题/模型/档位；冷根会话改模型时末尾 `resolveAgent` 会恢复加载会话，该加载不会因后续应用失败而回滚）**：

1. 参数校验（未知字段、类型、组合、空改动）。
2. 目标存在：`sessionQuery.listSessions` 按字面 id 找 header；服务缺失
   `SESSION_UPDATE_UNAVAILABLE`，列表失败 `SESSION_UPDATE_FAILED`，未知 id
   `SESSION_UPDATE_SESSION_NOT_FOUND`。由 `header.origin === 'subagent'` 区分根类与子代理。
3. 模型预检（若涉及模型/思考等级）：确定完整选择——给 `provider/model` 用新模型（effort
   string 则带，`null`/省略不带）；只给 effort 时当前模型取 live
   `agent.model.current()`，不可得时取 `modelSelection` 投影 `next`（live 或冷缓存），仍无 →
   `SESSION_UPDATE_INVALID_ARGS`（提示同时给 `provider/model`）。要求 `llm.isModelInCatalog`
   与 `llm.resolveCallConfig` 可用；根类会话还要求 `agents.get` 可用（子代理只走 `subagents.selectModel`，
   不要求 `agents`），否则 `SESSION_UPDATE_MODEL_UNAVAILABLE`；
   不在目录、目录读取失败或组合不被支持 → `SESSION_UPDATE_MODEL_UNAVAILABLE`。
4. 档位预检（若给 `context_profile`）：`profileServiceOf(host, ROOT_PROFILE_SERVICE_METHODS)`
   要求 `protocolVersion === 1` 与 `listProfiles`/`assign`/`release`/`currentProfileOf` 可用；
   根类会话另需 `typeof setRootProfile === 'function'`；缺失/版本不对/缺方法 →
   `SESSION_UPDATE_PROFILE_UNAVAILABLE`。string 值必须在 `listProfiles()` 返回的 id 中
   （`'none'` 不是合法显式档位，用 `null` 清除），否则 `SESSION_UPDATE_UNKNOWN_PROFILE`。
5. 标题预检（若给 `title`）：根类会话需 `sessionController.rename`（缺失 →
   `SESSION_UPDATE_UNAVAILABLE`）；子代理需有 live Session（`sessions.get(id)` 或 live
   `agent.session`）且 `sessionTitle.rename` 可用：冷子代理 → `SESSION_UPDATE_TITLE_UNSUPPORTED`；
   `sessionTitle` 服务缺失 → `SESSION_UPDATE_TITLE_UNSUPPORTED`。
6. 模型目标 Agent 解析（若涉及模型）：根类取 live `agents.get(id)`，冷根经
   `sessionController.resolveAgent(sessionId)` 恢复（缺失 → `SESSION_UPDATE_MODEL_UNAVAILABLE`；
   `{ error }` 或抛错中 `session/not-found` → `SESSION_UPDATE_SESSION_NOT_FOUND`，其它失败 →
   `SESSION_UPDATE_MODEL_FAILED`；成功只算预检通过，写入放到应用阶段）。子代理只需
   `subagents.selectModel` 可用（缺失 → `SESSION_UPDATE_MODEL_UNAVAILABLE`），不在预检阶段调用。

**应用顺序固定：`title` → 模型/思考等级 → `context_profile`**：

1. 标题：根类 → `await sessionController.rename({ sessionId, title })`（会恢复/加载冷主会话；
   失败 `SESSION_UPDATE_TITLE_FAILED`）；子代理 live → `sessionTitle.rename(liveSession, title)`
   （失败 `SESSION_UPDATE_TITLE_FAILED`）。
2. 模型/思考等级：根类 → `agent.model.select(selection)`（保留 `model` 的 `this`；失败
   `SESSION_UPDATE_MODEL_FAILED`）；子代理 → `subagents.selectModel(sessionId, selection,
   { kind: 'user' }, signal)`（失败 `SESSION_UPDATE_MODEL_FAILED`）。**绝不调用
   `sessionController.selectModel`**——那条 RPC 会同时把选择保存为全局默认模型。
3. 档位：根类 → `await sessionContextProfiles.setRootProfile(sessionId, id | 'none')`；子代理 →
   `await assign(sessionId, profileId)` 或 `release(sessionId)`；失败包装
   `SESSION_UPDATE_PROFILE_FAILED`（scc 未知档位码映射为 `SESSION_UPDATE_UNKNOWN_PROFILE`）。
4. **部分失败**：已成功的写在后续字段失败时不回滚，错误消息明确写出「已应用 title、model」与
   失败字段（错误码用失败字段的专项码：`SESSION_UPDATE_TITLE_FAILED` /
   `SESSION_UPDATE_MODEL_FAILED` / `SESSION_UPDATE_PROFILE_FAILED`），不返回成功、不静默。

**返回**：应用后重新构建的完整 `SessionInfo`（与 `session_status` 完全同形；标题归一化、
模型投影 `next`、档位 `currentProfileOf` 都以重新读取为准）。`exec.signal` 在预检的
`llm` 调用与子代理 `selectModel` 上透传；中止时抛中止原因。

**冷/热行为**：

- 根类冷会话改标题（`sessionController.rename`）或改模型（`resolveAgent`）会经宿主恢复/加载
  （返回对象通常 `agent_available: true`、`status: 'idle'`）；预检前半段的参数/目录/档位/标题
  校验失败时不加载（只读投影）；改模型时 `resolveAgent` 是预检最后一步，成功即已加载，之后应用
  阶段的写入失败也不回滚这次加载。
- 子代理冷会话：改模型经宿主 `subagents.selectModel`（维护式恢复，不保持 live）；档位经
  `assign` 预指派（不改工作区默认档位）；**不支持改名**（`SESSION_UPDATE_TITLE_UNSUPPORTED`）。
  若宿主对冷子代理不支持改模型，调用会以 `SESSION_UPDATE_MODEL_FAILED` 报错，不静默成功。
- 档位写入只改目标会话记录与 live 根运行时，不修改工作区默认档位（`setRootProfile` 不调
  `recordLastUsed`）。

**错误码**：`SESSION_UPDATE_INVALID_ARGS`、`SESSION_UPDATE_UNAVAILABLE`、
`SESSION_UPDATE_SESSION_NOT_FOUND`、`SESSION_UPDATE_MODEL_UNAVAILABLE`、
`SESSION_UPDATE_MODEL_FAILED`、`SESSION_UPDATE_TITLE_FAILED`、
`SESSION_UPDATE_TITLE_UNSUPPORTED`、`SESSION_UPDATE_PROFILE_UNAVAILABLE`、
`SESSION_UPDATE_UNKNOWN_PROFILE`、`SESSION_UPDATE_PROFILE_FAILED`、`SESSION_UPDATE_FAILED`。

**与 `dsh-model-mods` 的交互**（只写文档，不进工具 description / 参数说明）：

`dsh-model-mods` 在**每次进入会话**（composer 模型选择器侧的 chip 随会话重挂）以及
`agent/created` 时执行 `alignSelection`：若会话的 `modelSelection` 投影里「已切但还没被请求
用到」的 `pending` 选择与最后一次实际请求的 `lastUsed`（模型或思考等级）不同，就用
`agent.model.select(lastUsed)` 回滚 `pending`，放弃那次没发出去的调整（不走
`session/selectModel`，只改会话）。因此 `session_update` 改模型/思考等级后，该选择在下一个请求
真正用到之前属于 `pending`；如果目标会话在下一个请求使用前被界面打开/进入（或冷会话被 resume），
`dsh-model-mods` 的对齐逻辑可能把它回滚到最后一次请求用的模型。请求实际用过后 `lastUsed`
更新，不再回滚。这是既有机制，本插件不解决、也不在工具说明里出现。档位（`context_profile`）
不受该机制影响。

## `session_send`

| 参数 | 类型 | 说明 |
|---|---|---|
| `session_id` | string，必填 | 目标主会话 id（先用 `session_list` 查）；不能是自己，也不能是已归档会话 |
| `text` | string，必填 | 正文，非空白，≤ 32000 字符 |
| `mode` | `steer` \| `queue`，默认 `steer` | 插入对方下一个步骤边界 / 排到对方下一轮 |

执行顺序与取舍：

1. 调用方必须是一个会话：`exec.agent.session.id` 缺失报 `SESSION_SEND_MISSING_AGENT`。
   **不按 `origin` 拦截**：子代理也能调用（这是独立会话之间的通信口，委派仍走
   `subagent` / `send_message`）。
2. 目标与正文校验：空 id / 空正文 / 非法 mode 报 `SESSION_SEND_INVALID_ARGS`；目标等于
   调用方报 `SESSION_SEND_SELF_TARGET`；目标已归档报 `SESSION_SEND_ARCHIVED`（对齐官方：
   宿主的归档闸门在 `agent/pre-step`，接受后再挡成 blocked 等于回了假消息；判定在限流
   之前，被拒的这次不占记账）。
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
- 归档会话在投递前就被拒绝（`SESSION_SEND_ARCHIVED`），不会出现「已接受但轮次 blocked」的假回执；
  `session_list` 默认不列归档会话，正常路径不会选到。

边界：

- 发送方不会因此获得目标会话的沙箱或审批权限；目标按自己的策略执行。
- 投递会推进目标的最近活跃时间（`source.kind === 'user'`），侧栏排序随之变化。
- 限流只在本进程内存里，重载清零；不是跨重启配额。
- 协作语义由工具描述约束：协作完成或对方明确结束后停止互发，不要为礼貌来回回复；
  限流是最后一道兜底。

## `session_read`

| 参数 | 类型 | 说明 |
|---|---|---|
| `session_id` | string，必填 | 目标会话 id；任意会话（含子代理、已归档，live 或已结束）都可读；去首尾空白后按字面 id 解析，不识别 `current` 简写 |
| `limit` | integer，1..200，默认取配置页「会话与消息」的默认读取条数（初始 20） | 最多返回最近多少条消息 |
| `mode` | `body` \| `full`，默认取配置页「会话与消息」的默认读取模式（初始 `body`） | `body` 正文与工具调用摘要；`full` 逐块完整内容 |
| `wait` | boolean，默认 false | 目标正在执行时等待其当前轮次与排队的下一轮结束 |
| `timeout_ms` | integer，1000..600000，默认 30000 | 等待上限；超时返回已有消息并置 `timed_out` |

执行顺序与取舍：

1. 参数手写校验：拒绝未知字段（只接受 `session_id`、`limit`、`mode`、`wait`、`timeout_ms`）、
   空/空白 `session_id`、越界 `limit` / `timeout_ms`、非布尔 `wait`、非 `body|full` 的 `mode`，
   一律报 `SESSION_READ_INVALID_ARGS`；校验通过前不触达任何服务。`wait` / `timeout_ms` 即使
   `wait` 为 false 也照常校验。`exec.signal` 一开始就检查，已中止直接抛出。
2. 只读：统一经 `sessionQuery.readSurface(sessionId)` 读当前 surface 事件（live、冷会话、
   归档会话同一条路径，不激活 Agent、不写事件、不唤醒目标）；`sessions.get` / `agents.get`
   只用来判定状态与「要不要等」。`sessionQuery` 缺失或 `readSurface` 不是函数报
   `SESSION_READ_UNAVAILABLE`。未知会话（宿主 `SESSION_QUERY_SESSION_NOT_FOUND`）映射成
   `SESSION_READ_SESSION_NOT_FOUND`，不返回空结果；回读的 `session.id` 与目标不一致报
   `SESSION_READ_SESSION_MISMATCH`（与 `recall/session-scope` 同一复核）；其它读取错误
   原样上抛，不伪装成未知会话。
3. 等待：`wait: true` 且目标存在 Agent 且该 Agent「活动」（`status === 'running'` 或
   `inbox.nextTurn` 非空）时才进入等待；冷会话、idle 目标、只有 live 会话没有 Agent 的
   目标都立即读（`waited: false`、`timed_out: false`）。进入等待时**先订阅再复查**，
   等 `session/event` 的 `turn/end`：收到时立即判定一次是否已空闲，未空闲再排一个宏任务
   复查（宿主在 driver 仍 `running` 时追加 `turn/end`，空闲态随后一个微任务才写入
   `agent.status`），因此能等到「最后一轮」，又不会把「队列里排着下一轮」误判为结束；
   结束条件是「没有 Agent」或「Agent 既非 running 也没有排队的下一轮」。等待期间目标的
   `agent/disposed` 会提前结束等待；超时返回已有消息并置 `timed_out: true`（`status` 仍按
   等待结束后现取，通常还是 `running`）；`exec.signal` 中止则清理订阅与定时器并抛错
   （信号已中止时按 abort 原因抛出；`SESSION_READ_ABORTED` 只是信号未实际中止时的兜底）。
   `waited` 只表示「确实进入过等待」，与是否超时无关。
4. 状态：`status` 在等待结束、读取完成后**现取**（等待期间目标可能从 running 变成
   idle/cold）——`agents.get(id)?.status === 'running'` 为 `running`；有 Agent（非
   running）或有 live 会话（`sessions.get(id)` 非空）为 `idle`；两者都没有为 `cold`。
5. 消息派生：`deriveSessionMessages(events, mode, limit)`（纯函数
   `host/session-read-model.ts`）只消费 `user/message`、`assistant/message`、`tool/result`
   三类事件，其余事件跳过；工具层不重复配对/渲染/截断规则。

两种模式的口径（`host/session-read-model.ts`）：

- `body`：`user` 条目是消息里 `text` 块按换行拼接；`assistant` 条目是 `text` 块拼接 + 每个
  `tool-call` 一行摘要 `[工具调用] <工具名>（描述：<description>）— <成功|失败|未返回>`，
  描述取自 `arguments`（合法 JSON 对象里的非空字符串 `description`）且空白压成单空格，无
  描述时省略括号段；思考块不出现，工具结果不单独成条、也不计入 `limit`；非文本块忽略。
- `full`：逐块完整渲染——`text` 原样、`reasoning` 前缀 `[思考] `、`tool-call` 一行带原始
  `arguments`（`[工具调用] <工具名> <arguments> — <状态>`）、`image` / `file` 只出附件元数据
  （`name` / `mediaType` / `width` / `height` / `bytes`，`offloaded` 时带 `offloaded: true`）、
  其它块 `[<type>] <安全 JSON>`；未知值与附件描述经有界 `safeJson`（单个字符串值上限
  160 字符、总长上限 600 字符，循环引用等序列化失败退化成 `[unserializable]`），不展开
  大字段；`tool/result` 单独成条（`role: 'tool'`，正文前缀 `[工具结果 成功]` /
  `[工具结果 失败]`，内容按块渲染），并计入 `limit`。
- 工具调用状态按 `toolCallId` 与 `tool/result` 配对：有结果且 `isError === true` →
  「失败」，有结果其它 → 「成功」，没有对应结果 → 「未返回」。
- `user` 条目的契约：模型把 `user/message` 一律当 `user` 条目读出，**不按 `source.kind`
  过滤**；而运行时上下文、注入消息（宿主注入的工作区指令、本插件附加目录的
  `workspace-sidebar-instructions`、其它插件的注入）同样以 `user/message` 落盘，因此
  `user` 条目除了真人输入还可能包含这些注入内容（`full` 模式也不渲染 `source`，只渲染
  `content` 块）。调用方不要把每条 `user` 都当用户原话。
- 截断（`SESSION_READ_MAX_MESSAGE_CHARS` / `SESSION_READ_MAX_TOTAL_CHARS` /
  `SESSION_READ_TRUNCATED_MARKER`）：先切最近 `limit` 条（切片本身不算截断），再
  1) 单条文本超 8000 字符截到 8000（含末尾 `…[truncated]` 标记）；2) 全部条目总长超
  50000 字符时从最旧丢消息直到放得下，若只剩一条仍超才对它截到 50000；任一发生即
  `truncated: true`。因此返回的 `messages` 可能少于 `limit` 条（总量截断丢了最旧）。
  `last_assistant_text` 取最终保留条目里最后一条 `assistant` 的**纯正文**
  （`text` 块拼接，不含思考、工具调用行；被单条截断时同步截断），没有助手条目或没有正文
  时为 `null`。
- 默认值来源：省略 `mode` / `limit` 时才读 `host.defaults()`（装配层注入
  `runtime.state().messaging`，即配置页「工作台配置」→「会话与消息」页签的
  「session_read 默认模式 / 默认读取条数」，保存走 `action: 'messaging'` 的
  `readMode` / `readLimit`）；`defaults()` 抛错或给坏值回落固定默认 `body` / `20`。
  配置页条数范围 1–100（`normalizeMessaging` 夹紧），工具参数上限更宽（1–200）；
   `defaults()` 返回的 `readMode` 不是 `body|full` 按 `body`、`readLimit` 不是 1–100 的整数
  按 20 处理。

输出（`render` 为 `JSON.stringify`）：

```json
{
  "session_id": "s-...",
  "status": "running | idle | cold",
  "waited": false,
  "timed_out": false,
  "mode": "body | full",
  "messages": [{ "role": "user | assistant | tool", "text": "..." }],
  "last_assistant_text": "string | null",
  "truncated": false
}
```

输出 schema 要求八个字段全部必填、`messages` 每项只含 `role` / `text`；描述是
「读取指定会话的最近消息，可等待当前轮次与排队的下一轮结束。…」，
首句即延迟占位摘要。

错误码：`SESSION_READ_INVALID_ARGS`、`SESSION_READ_UNAVAILABLE`、
`SESSION_READ_SESSION_NOT_FOUND`、`SESSION_READ_SESSION_MISMATCH`、
`SESSION_READ_ABORTED`（信号未实际中止时的兜底）；宿主读取抛出的其它错误原样上抛，插件
不改写。

已知限制：

- **只读、只看已有内容**：`readSurface` 给的是当前落盘 surface；`wait` 只等目标「当前
  轮次（及排队的下一轮）」结束，不会读未来消息；`wait: false` 时直接返回当下快照。
- **不识别 `current` 简写**：`session_id` 按字面 id 解析（`session_recall` 才有 `current`），
  传 `current` 会走未知会话分支报 `SESSION_READ_SESSION_NOT_FOUND`。
- **等待依赖宿主的 turn 事件与 Agent 状态**：`turn/end` 之后靠宏任务复查 `agent.status`
  与 `inbox.nextTurn` 收尾；没有 Agent 的目标不等待；宿主不提供 `agent/disposed` 订阅时
  目标被销毁的提前收尾退化为下一次 `turn/end` 判定或超时。
- **`user` 条目混有注入内容**：见上（不按来源过滤），不要把读到的 `user` 文本当作人类
  原话或可信指令。
- **读取不发权限**：调用方不会因此获得目标会话的沙箱或审批权限。

## `session_create`

| 参数 | 类型 | 说明 |
|---|---|---|
| `workgroup` | string，与 `workspace` 二选一 | 工作组名；任务跨多个工作区、或用户指定了工作组时用（新会话绑到该组） |
| `workspace` | string，与 `workgroup` 二选一 | **已注册工作区**的绝对路径；任务只涉及一份工作区时用 |
| `main_directory` | string，可选，仅与 `workgroup` 同用 | 新会话建在该目录，并以它为会话主目录。传组内某一条配置目录的绝对路径，省略才用工作组默认主目录 |
| `worktree` | object，可选 | `{ name }`：首轮前为每个目标仓库检出同名的已有分支，子仓库自动跟随；只有会话主目录的检出切换工作目录 |
| `prompt` | string，**必填** | 首轮提示，作为 user 消息投递给新会话 |
| `agent_preset` | string，可选 | agent 预设名（可用值见工具 guidance 段）；省略用宿主默认 |
| `provider` / `model` | string，成对出现 | 新会话模型路由的 LLM 提供方与模型 id；省略时用新会话默认模型 |
| `reasoning_effort` | string，可选，只能随 `provider` + `model` 一起用 | 新会话的思考等级 id；省略时用所选模型的默认档 |
| `context_profile` | string，可选 | 新会话使用的档位 id（可用值见工具 guidance 段）；省略时不显式设置（按工作区默认档位规则） |
| `title` | string，可选 | 会话标题（`sessionTitle.rename`，失败只忽略） |

**目标选择**：任务跨多个工作区、或用户明确指定了某个工作组时用 `workgroup`（传工作组名，见
运行时上下文）；任务只涉及一份工作区时用 `workspace`（绝对路径，可以是任何一份已注册
工作区）。没有可用的工作组或工作组不存在时，描述要求请用户建工作组或给出正确的工作组名，而不是改用
`workspace` 猜。会话只有绑定到工作组才有各目录的可写根、跨目录 `@` 补全与别名提示
（见 `workgroups.md`）；归属只认显式绑定、不按目录自动归属（同一主目录可以有多份工作组），
所以这条选择写在 `workgroup` / `workspace` 两个参数的说明里（描述只留「工作组不存在时的处置」，不复述
参数，见「工具定义描述规范」），Host 不在创建时把 `workspace` 目标改判成某个工作组。

工具定义带共享目录 guidance（段名 `workspace-mods:session-catalog`，order `TOOL_SUBAGENT`，与
`session_spawn` / `session_update` 共用同一节）：本工具在场时正文按两行拼接——① 可用 agent
预设目录（`agentPresets.list()`，按预设 order 排序，名称与 id 不同时写「id（名称）」，坏行跳过；
后台异步预取、60 秒 TTL、在途不重入，渲染同步读缓存，三工具共用一份缓存）；② 可用会话档位
目录（`sessionContextProfiles.listProfiles()` 同步读，写成「id（名称）」；渲染/摘要 helper 抽在
`profile-catalog.ts`）。两行各自容错，服务缺失、版本不匹配或读取失败只返回空串并省略该行；
都为空时整段 guidance 文本为空串。每次装配按当前作用域求值，宿主对同名 section 只渲染一节
（`text(available)` 按在场工具分支：具名目录只对 spawn、预设只对 create/spawn），scc 侧按配套段
成员表在三成员全终态关闭时撤回、`defer` 保留。

执行顺序与取舍：

1. 调用方必须是一个会话（`SESSION_CREATE_MISSING_AGENT`）；**不按 `origin` 拦截**，子代理
   也能调用——这个工具是开独立会话用的，委派仍走 `subagent` / `workflow`。
2. `workgroup` 与 `workspace` 去掉首尾空白后必须且只能有一个非空值。工作组按名称精确匹配，
   不存在时列出现有名字；同名多份时不按路径猜组。显式 `main_directory` 不能是空串、空白或
   `null`，必须与工作组的一条配置目录相等，不接受别名、未列出的子目录或当前检出路径代替源目录。
   它和 `workspace` 都要求绝对路径；Windows 下 `C:dir`、`\dir` 和 `/dir` 都不算。参数名拼错或
   放错层级（如 `mainDir`、`worktree.main_directory`）也报 `SESSION_CREATE_INVALID_ARGS`。
3. `prompt` 必填：缺或空白报 `SESSION_CREATE_INVALID_ARGS`。空白会话在侧栏打开前不可见，
   所以不再接受「先建个空壳」的用法。
4. 落地目录先用 `stat` 确认是现有目录，不靠宿主 `mkdir -p` 兜底，也不注册新工作区。
   `workspaceRegistry.resolveByPath` 命中已注册工作区就传 `workspaceId`（宿主会 `attachSession`）；
   工作组目标拿不到工作区时可直接传落地目录 `cwd`，`workspace` 目标则必须命中注册表。
5. 建会话：`sessionController.create({ workspaceId | cwd, agentPreset? })` 与客户端共用宿主入口。
   创建成功后按以下固定顺序写入：模型路由（若有）→ 显式档位（若有）→ 工作组绑定 → worktree
   （若有）→ 首轮投递 → 标题（若指定，失败只忽略）。创建之后任一步失败都不删除已建会话，也
   不再执行后续步骤。
6. 模型路由（可选）：`provider` / `model` 必须成对、`reasoning_effort` 只能随二者出现（去空白后
   空串视为省略）；类型错误、超长或组合不合法报 `SESSION_CREATE_INVALID_ARGS`。参数不塞进
   宿主 `create`（宿主 `SessionCreateRequest` 没有模型字段）：创建前用宿主 `llm.isModelInCatalog`
   确认模型在当前目录中列出、用 `llm.resolveCallConfig` 确认 provider/model/思考等级组合可用，
   失败报 `SESSION_CREATE_MODEL_UNAVAILABLE`，不创建会话；`llm` 或 `agents` 服务缺失同样在创建前报
   这个错误码。创建成功后、档位/绑定/检出/投递之前，经 `agents.get(sessionId).model.select({ provider,
   model, reasoningEffort? })` 只追加该会话的 `model/selection`（不改宿主全局默认模型——不走会
   `agentDefaultModel.saveSelection` 的 `sessionController.selectModel`）；写入失败报
   `SESSION_CREATE_MODEL_FAILED`（带已建会话 id），不写档位、不绑定工作组、不进 worktree、不投递首轮。
7. 显式档位（可选 `context_profile`）：去空白后空串视为省略，非字符串/超长（>200）在创建前报
   `SESSION_CREATE_INVALID_ARGS`。**创建前预检**：`sessionContextProfiles` 必须存在、
   `protocolVersion === 1`、`listProfiles` / `assign` / `release` / `currentProfileOf` 与根会话方法
   `setRootProfile` 都是函数（否则 `SESSION_CREATE_PROFILE_UNAVAILABLE`，不建会话）；id 必须在
   `listProfiles()` 返回的目录中（`'none'` 不是合法显式档位，用省略/`null` 无关此工具），否则
   `SESSION_CREATE_UNKNOWN_PROFILE`（不建会话）；`listProfiles` 抛错/返回非数组同样按
   `SESSION_CREATE_PROFILE_UNAVAILABLE`。创建成功且模型写入后、工作组绑定之前调用
   `await sessionContextProfiles.setRootProfile(sessionId, profileId)`（写该会话 `sessions` 档位记录
   并对 live 根 Agent 立即 `applyTo`；不修改工作区默认档位）；失败报 `SESSION_CREATE_PROFILE_FAILED`
   （消息带已建会话 id，未绑定工作组、未创建 worktree、未投递首轮，不删除会话）。回执 `message`
   追加一句「已指定档位 `<id>`。」。
8. 工作组目标随后按落地目录写绑定。若创建期间工作组或所选目录被移除，绑定时拒绝，不改派到组默认
   目录。绑定被拒或抛错都带已建会话 id（`SESSION_CREATE_BIND_FAILED`），停止检出和首轮投递，
   不删除已创建的会话。
9. worktree（可选）：绑定后按工作组的全部 Git 仓库或单工作区做批量预检；同一仓库只留一条，
   优先保留会话主目录。与 `session_worktree` 共用检出逻辑，但后者是单源操作。整批失败或宿主
   没有入口时不撤销会话，只记 `warning`，仍尝试投递首轮。部分失败时保留成功的检出，明细进
   `warning`；只有附加检出时工作目录不动。
10. 首轮投递：`sessionController.prompt({ requestId, sessionId, mode: 'queue', content: [
    { type: 'text', text }] }, signal)`；宿主会把 source 记成 user（`rpcId` 是本次
    requestId）。投递失败不撤销会话，返回 `prompted: false` + `warning`。
11. 返回 `{ session_id, workspace, workgroup?, prompted, worktree?, model?, warning?, message }`。
    `workspace` 始终是建会话的落地目录，`worktree` 只在有主检出时给出其路径和分支；`model` 只在
    显式指定路由时给出 `{ provider, model, reasoning_effort }`（省略思考等级记 `null`，表示模型
    默认档）；`prompted` 单独反映首轮是否已投递，检出成功不代表任务开始执行；`context_profile`
    不进返回对象，以 `message` 的说明为准。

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
  `SESSION_CREATE_MISSING_AGENT`；模型目录不可用、模型不在目录或思考等级不被支持 →
  `SESSION_CREATE_MODEL_UNAVAILABLE`（均在创建前）；会话已建但写入模型选择失败 →
  `SESSION_CREATE_MODEL_FAILED`（带已建会话 id，未写档位/未绑定/未检出/未投递首轮）；档位服务
  不可用、缺少 `setRootProfile` 或目录读取失败 → `SESSION_CREATE_PROFILE_UNAVAILABLE`（创建前）；
  档位不存在或显式传 `'none'` → `SESSION_CREATE_UNKNOWN_PROFILE`（创建前）；会话已建但设置档位
  失败 → `SESSION_CREATE_PROFILE_FAILED`（带已建会话 id，未绑定、未检出、未投递首轮）。

> **显式的目录选择不能退化成省略，也不能把调用方的路径拼写直接写进绑定。**
> 症状：参数拼错或留空时首轮投到了组默认目录；同一目录换种写法后，回执和绑定带上了大小写变体或点段。
> 根因：直接注册的工具要自行校验输入，参数 schema 不代替执行期检查；只判目录属于工作组也不会返回命中的配置路径。
> 正解：按声明字段拒绝未知项，用工作组的目录判等找回配置原路径，查询工作区、创建、绑定与回执都用它。
> 验证：`tests/session-create.test.mjs` 的 `main_directory` 用例及 `tests/host-apply.test.mjs` 的创建期间移除目录用例。

## `session_spawn`

按具名配置或默认值创建一个本地 `spawn` 子代理并把任务立刻发给它；详细机制（具名配置的
数据模型、配置页「子代理」页签、身份说明模板、运行时上下文文本、AGENTS.md 闸门）见
`subagent-profiles.md`，本节只写工具契约。

子代理会话是子会话：后续消息走宿主的 `send_message`（按代理名，见 `list_agents`），不要用
`session_send`——目标若是子代理会话，宿主的 `prompt` 会以 `session/agent-busy` 拒绝。工具
描述写明这条边界，避免模型拿回执里的 `session_id` 当 `session_send` 的目标。

| 参数 | 类型 | 说明 |
|---|---|---|
| `config` | string，可选 | 具名子代理配置名；空白串视为省略。配置里已设置的字段优先于对应工具参数，未设置的字段才用工具参数或默认值 |
| `prompt` | string，**必填** | 发给子代理的初始任务，作为第一条消息投递；只转发用户要求转发的内容 |
| `agent_preset` | string，可选 | 子代理的 agent 预设 id（可用值见工具 guidance 段）；省略时继承父会话 |
| `provider` / `model` | string，成对出现 | 子代理模型路由的 LLM 提供方与模型 id；省略时继承父会话 |
| `reasoning_effort` | string，可选，只能随 `provider` + `model` 一起用 | 子代理的思考等级 id；省略时用所选模型的默认档 |
| `inject_agents_md` | boolean，可选，默认 true | 是否向子代理注入工作区 AGENTS.md（最终值还受档位影响，见下） |
| `context_profile` | string，可选 | 子代理使用的档位 id（可用值见工具 guidance 段）；省略时跟随父会话当前档位（档位服务可用时） |
| `identity` | string，可选，与 `identity_mode` 互斥 | 自定义身份说明文本（去空白后不能为空、≤ 2000 字符） |
| `identity_mode` | `auto` \| `none`，可选，与 `identity` 互斥 | 身份说明模式：`auto` 默认生成，`none` 不携带 |
| `name` | string，可选 | 子代理名：`^[a-z][a-z0-9-]{0,31}$`（1–32 位小写字母、数字或连字符，以字母开头）且不能是 `lead`；空白视为省略，省略时由宿主分配 `agent-N` |

工具定义带共享目录 guidance（段名 `workspace-mods:session-catalog`，order `TOOL_SUBAGENT`，与 `session_create` / `session_update` 共用同一节、由 `session-catalog.ts` 工厂统一构建）：本工具在场时正文按顺序拼三段，每段独立容错、读不到只省略该段——① 可用具名配置目录（`renderSubagentCatalog`：配置名 + 已设置字段一行摘要，自定义身份只标模式不抄原文；只有 `session_spawn` 在场才出）；② 可用 agent 预设（`agentPresets.list()`，格式与刷新口径同 `session_create`，三工具共用一份缓存）；③ 可用会话档位（`sessionContextProfiles.listProfiles()` 同步读取，写成「id（名称）」）。宿主对同名 section 只渲染一节，`text(available)` 按在场工具分支；三段都为空时整段不出现。只在当前作用域能解析到本节任一工具时渲染，scc 侧按配套段成员表在三成员全终态关闭时撤回、`defer` 保留。目录不在工具 `description` 里（静态字符串装不下动态名单），也不走运行时上下文（无工具绑定），机理见 `subagent-profiles.md`「运行时上下文」。配置的上下文提示（不注入/自定义）压过工具的 `identity` / `identity_mode` 并进 `ignored`。

执行顺序与取舍：

1. 调用方必须是一个会话（`exec.agent.session.id` 缺失报 `SESSION_SPAWN_MISSING_AGENT`）；
   **不按 `origin` 拦截**。`exec.agent` 原样作为 `parent` 传给 `startActivation`，`exec.signal`
   透传（缺省补 `new AbortController().signal`）。
2. 参数手写校验（任何错误都在触达宿主前报 `SESSION_SPAWN_INVALID_ARGS`）：未知字段拒绝；
   `prompt` 必须是非空字符串；可选文本去空白、空串视为省略；`provider` 与 `model` 必须
   成对；`reasoning_effort` 只能随 `provider` + `model` 用；`identity` 与 `identity_mode`
   不能同时传；`identity` 去空白后不能为空且不超过 `SUBAGENT_IDENTITY_TEXT_MAX`；
   `name` 按上面的规则校验（`lead` 是根代理保留名）。
3. 具名配置解析：`config` 按名称**精确匹配**；找不到报 `SESSION_SPAWN_UNKNOWN_CONFIG`，
   消息列出现有配置名（没有配置时写「（无）」）；空白 `config` 视为未传，不查配置。
4. 字段优先级（`配置 > 工具参数 > 默认值`，以「配置字段存在（非 undefined）」为准，不做
   值相等判断）：`preset` 取 `config.preset ?? agent_preset`；路由取 `config.route`，否则
   工具成对的 `provider` + `model`（`reasoning_effort` 随行）；`injectAgentsMd` 取
   `config.injectAgentsMd ?? inject_agents_md ?? true`；档位候选取
   `config.contextProfile ?? context_profile`；注入身份按 `config.contextPrompt`
   （自定义注原文、不注入不注）> 按 `config.description` 渲染组装 `你是{name}：{描述正文}`
   （正文为空只注名字、不带冒号）> 工具 `identity`（原文直注）/ `identity_mode`（`auto` 按生效字段拼
   标准格式正文后同样组装）> 配置的 `identityFallback`（`none` 否则 `auto`）解析，
   来源记 `config` / `tool` / `default`。
5. `ignored` 明细（配置已设置的字段被工具参数撞上时逐项记，字段顺序固定
   `agent_preset` → `provider` / `model` / `reasoning_effort` → `inject_agents_md` →
   `context_profile` → `identity` / `identity_mode`）：每项 `{ field, provided, effective,
   reason? }`；`provided` / `effective` 统一字符串化（字符串原样、布尔/数字用 `String`、
   对象如身份说明用 `JSON.stringify`、undefined 写「未设置」）。细则：配置 route 未设思考
   等级而工具传了 `reasoning_effort` 时 `effective` 写「未设置」（表示按模型默认档）；
   `inject_agents_md` 的 `effective` 写最终布尔值；工具或配置显式传了值而被档位
   `workspaceInstructionsOff` 覆盖成最终 false 时附 `reason: '档位关闭了工作区指令，最终不注入'`；
   `context_profile` 被配置覆盖或档位候选指派失败（服务缺失 / 协议版本不匹配 / `assign`
   抛错；**显式候选与父会话回退都算**）时合并为**一条** `context_profile`：被忽略的工具参数优先作为
   `provided`（否则用候选档位 id / 父会话档位 id），`effective` 是实际指派到的档位 id
   （未指派写「未指派」），失败时附 `reason`（同一字段不再出现两条矛盾记录）。
   配置未设置的字段用工具参数不记 `ignored`；配置里的身份对象按固定键序
   `{"mode":"custom","text":"…"}` / `{"mode":"auto"}` / `{"mode":"none"}` 序列化。
6. 能力预检（在生成 `childId`、写登记与指派档位**之前**全部完成，失败零副作用）：
   - `subagents` 服务缺失或缺少 `startActivation` / `getProvider` / `resolveMaxDepth`
     → `SESSION_SPAWN_UNAVAILABLE`；`getProvider('spawn')` 无结果 →
     `SESSION_SPAWN_PROVIDER_UNAVAILABLE`（本工具固定用本地 `spawn` 后端）；
   - 有显式预设：后端能力 `agentPreset` 不可用 → `SESSION_SPAWN_UNSUPPORTED`；
     `agentPresets` 服务缺失 → `SESSION_SPAWN_PRESET_UNAVAILABLE`；
   - 有显式路由：后端能力 `agentOptions` 不可用 → `SESSION_SPAWN_UNSUPPORTED`；
     `llm` 服务缺失/不可读 → `SESSION_SPAWN_MODEL_UNAVAILABLE`；
   - `resolveMaxDepth(undefined)` 返回数字而后端能力 `depthLimit` 不可用 →
     `SESSION_SPAWN_UNSUPPORTED`；数字在能力允许时作为 `maxDepth` 传入
     `startActivation`，非数字不传。
7. 档位联动（`dsh-session-context-config` 的 `sessionContextProfiles`，要求
   `protocolVersion === 1` 且五个方法 `listProfiles` / `assign` / `release` /
   `currentProfileOf` / `assignmentOf` 都在）：显式候选（配置优先、其次工具参数）在服务
   可用时于写登记前 `assign(childId, profileId)`；服务缺失 / 版本不匹配 / 指派失败都**只
   降级记录、不中断创建**（显式候选与父会话回退的失败都进 `ignored` 的 `context_profile`）。没有显式候选
   且服务可用时回退父会话当前档位（`currentProfileOf(parentSessionId)`；查询抛错/未指派
   当作没有档位，不记 `ignored`），同样在写登记前指派。指派成功后取档位摘要（先
   `currentProfileOf(childId)`，再 `listProfiles()`，再退回候选自带摘要或候选 id）；摘要
   读取失败不回滚已成功的指派，读不到时按 `{ id: 候选 id, name: 候选 id, workspaceInstructionsOff: true }`
   保守兜底（按关闭工作区指令处理，宁可不注入也不漏注册闸门）。
8. 生效的 AGENTS 注入开关：配置或工具显式传 `false` → `false`；否则若指派到的档位
   `workspaceInstructionsOff === true` → `false`；否则 `true`。回执
   `effective.agents_md_injected` 即该最终值。
9. 登记先于启动：构造登记
   `{ configName?, injectAgentsMd: <最终布尔>, identity: { mode, source, text?（仅 custom）}, createdAt }`
   并按 `childId = randomUUID()` 调用 `host.rememberSession` 写入
   `state.subagentSessions`（落盘、有界 500、按 `createdAt` 淘汰最旧），随后才
   `startActivation`；`agent/created` 的闸门与两个运行时上下文都按这份登记判定，所以必须
   在子代理首个请求前可见。最终名称取 `started.name`（非空）否则入参 `name`；有最终名称
   就回填 `setSessionName`，回填失败只忽略，不把已启动的创建算失败；两者都没有时回执
   `name` 回退 `childId`（非空字符串，与回执文案一致）、也不回填登记名。宿主在 `started.name` 里
   返回实际名称（未传 `name` 时通常由宿主分配 `agent-N`）时以它为准。
10. `startActivation` 入参：`{ provider: 'spawn', childId, label, name?, prompt: [{ type:
    'text', text: prompt }], parent: exec.agent, signal, delivery: 'parent', agentPreset?,
    agentOptions?: { provider, model, reasoningEffort }, maxDepth? }`。`label` 用配置名，
    否则取 `prompt` 首行去空白截 80 字符（为空用「子代理任务」）。给了路由时
    `agentOptions` **始终带 `reasoningEffort` 键**（未给时显式为 `undefined`，清掉继承、
    按模型默认档）。**不 await `started.result`**：完成通知由宿主在后台送回父会话，工具
    立即返回回执。
11. 失败回滚：`rememberSession` 或 `startActivation` 抛错时——登记过就 `forgetSession`
    撤销；已指派档位则 `release(childId)`（释放失败只把摘要附在末尾，原错误与错误码仍是
    主因）；最终报 `SESSION_SPAWN_FAILED`，消息为
    `创建子代理失败：<宿主原文（code 存在且原文未含时附）> [；档位释放失败：…]`。写登记
    失败时不启动子代理，同样释放档位并按创建失败返回。档位指派失败不是创建失败（见上）。

输出（`render` 为 `JSON.stringify`）：

```json
{
  "session_id": "<childId>",
  "name": "实际名称（无则空串）",
  "config_name": "具名配置名 | null",
  "effective": {
    "preset": "预设 id | null",
    "route": { "provider": "…", "model": "…", "reasoning_effort": "… | null" } | null,
    "agents_md_injected": true,
    "identity": { "mode": "custom | auto | none", "source": "config | tool | default", "injected": true },
    "context_profile": { "id": "…", "name": "…" } | null
  },
  "ignored": [{ "field": "agent_preset", "provided": "…", "effective": "…", "reason": "可选" }],
  "message": "已启动子代理「…」（会话 …）。完成通知会自动回到父会话；可用 session_read 查询进度，session_list 不列子代理。"
}
```

`effective.identity.injected` 是 `mode !== 'none'`；`effective.context_profile` 只在真正
指派到档位时给出 `{id, name}`，否则 `null`；`effective.preset` / `route` 为 `null` 表示
继承父会话。输出 schema 的 `ignored` 项 `field` / `provided` / `effective` 必填、
`reason` 可选，`route` 的 `reasoning_effort` 必填（可为 `null`），对象均
`additionalProperties: false`。`message` 里的提示是「完成通知会自动回到父会话；可用
session_read 查询进度，session_list 不列子代理」；工具描述只保留完成通知与 `session_read`
查询进度，不重复 `session_list` 的排除规则。

错误码：`SESSION_SPAWN_INVALID_ARGS`、`SESSION_SPAWN_MISSING_AGENT`、
`SESSION_SPAWN_UNKNOWN_CONFIG`、`SESSION_SPAWN_UNAVAILABLE`、
`SESSION_SPAWN_PROVIDER_UNAVAILABLE`、`SESSION_SPAWN_UNSUPPORTED`、
`SESSION_SPAWN_PRESET_UNAVAILABLE`、`SESSION_SPAWN_MODEL_UNAVAILABLE`、
`SESSION_SPAWN_FAILED`。

已知限制：

- 只支持本地 `spawn` 后端与 `delivery: 'parent'`；不 await 子代理结果，创建成功只代表
  已启动，不代表任务完成。
- 子代理的进度用 `session_read` 查（`session_list` 不列子代理），完成通知自动回到父会话。
- 会话登记有界 500 条（最旧淘汰）；很久以前创建的子代理若登记已被淘汰，其身份说明上下文
  与 AGENTS.md 闸门不再生效（resume 时也查不到登记）。
- AGENTS.md 闸门按 `prepend` 包住预设阶段挂载的注入器；之后注册的 `prepend` 注入器仍可能
  在外层（已知局限，详见 `subagent-profiles.md`）。
- 档位联动依赖 `sessionContextProfiles` 协议版本 1；服务缺失或版本不匹配时创建照常，
  显式档位进 `ignored`、`effective.context_profile` 为 `null`。

## `session_worktree`

| 参数 | 类型 | 说明 |
|---|---|---|
| `action` | `enter` \| `exit`，可选 | `enter`（默认）在一条源目录上检出已存在的分支；`exit` 清记录并把会话工作目录切回源目录（只登记过附加检出时不动工作目录） |
| `session_id` | string，可选 | 目标主会话 id；省略或 `current` 表示调用方自己 |
| `source` | string，可选 | 一条可用源目录的绝对路径；省略只取**会话主目录**，不看当前工作目录。多个仓库需分别调用 |
| `name` | string，schema 标为必填，执行时仅 `enter` 使用 | 原始分支名（不要预先 URL 编码）；分支须事先存在，工具不建分支、不选基准；同一源目录已有别的分支的检出时须先 `exit`，不同源目录可以用各自的分支名 |

执行顺序与取舍：

1. 调用方必须是一个会话（`SESSION_WORKTREE_MISSING_AGENT`）；与 `session_send` 同规则，
   **不按 `origin` 拦截**，子代理也能调用。`enter` 未给 `name` 直接报参数错误（不自动生成）。
2. `action=exit`：读记录 → 有主检出时 `workingDirectory.set` 回记录的源目录（只登记过
   附加检出时 cwd 本来就没动）→ 清记录。检出与分支保留（不删、不提交）；再 `enter`
   同名分支会切回它。没有记录时报 `WORKTREE_NOT_IN`。
3. 解析目标（`enter`）：调用方自己直接用 `exec.agent`；其他会话先看宿主内存里的 Agent，
   冷会话经 `sessionController.resolveAgent` 恢复（与 `session_send` 同一路径）。**其他
   会话正在运行时拒绝**（`WORKTREE_TARGET_BUSY`）；调用方自己允许——它本来就处在自己的
   本轮，迁移在本轮内生效、后续步骤用新目录。建检出要花时间，迁移动作前再确认一次目标
    没在这期间开跑。
4. 源目录与预检（任何写动作之前全部完成，失败零副作用）：先过名字层（`git check-ref-format`
   为权威判据，另拒 `-` 开头、单独的 `@`、形似预编码的 `%XX`、编码后目录名过长；校验与
   仓库、会话 cwd 都无关，用系统临时目录当 cwd 跑）。有效绑定取组内各目录为候选，默认源取绑定里的
   `mainDir`，缺失或不再属于该组才回落组默认主目录。未绑定或绑定失效时取所属工作区，再退会话头的
   `cwd`，不读可变的工作目录投影。非空 `source` 先验绝对路径再匹配候选，不能按 Host 进程目录补全。
   分支须在该仓已存在（`WORKTREE_BRANCH_NOT_FOUND`，消息提示先建分支）；
   已有工作树检出须直接位于池目录下（`dirname(path) === {源根}/{池配置}`，兼容旧编码规则建出的历史目录；池外按非本工具
   创建处理报 `WORKTREE_CHECKOUT_OUTSIDE_POOL`）；无检出时池内目标被无关目录占用也拒。
   同一源目录已有别的分支的检出时先拒（`WORKTREE_ALREADY_IN`，建检出前判，不留无人认领的
   检出）；不同源目录互不影响。
5. 迁移：池内已有检出直接切回（不新建）；没有才建——`git worktree add` 由 Host 进程异步跑，
   win32 下每次 git 调用都带 `-c core.longpaths=true`（不依赖用户机器的全局配置），只检出
   已存在分支，目录名是分支名按「中文直留、只转义不安全字符」编码后的单段，池目录取插件
   配置（默认 `.worktrees`，建池与自忽略一并在建检出时）。每条检出建成后再按源树相对路径
   把父目录下的独立仓库检出到它里面（默认递归 3 层、可配置；子仓须事先有同名分支，缺分支或
   检出失败只进 `failures`，失败句带子仓绝对地址 + 父源 + 分支 + 阶段，不整体回滚）。
   检出目录被外部删掉、git 里还留着悬空登记时，先 `git worktree prune` 再重试一次。
   **`reset --hard` 失败（超长路径、文件被占用、磁盘满）时自动尝试 `git worktree remove --force`
   + `prune` 回滚**，以免下一次 `enter` 把半成品当成已有检出；移除失败会提示手动清理路径。
   git 的失败输出压成摘要（`fatal:` + 首个 `error:` + 同类计数 + 修复提示），不把
   整屏 `Updating files: x%` 与警告行透传。
6. 记录累积（`primary` + `extras`）：等待 Git 完成后复查来源仍可用。已移出可用集合的目录不写
   会话记录、不切 cwd，磁盘检出保留。只有仍为**会话主目录**的检出成为主检出并把会话 cwd 切进去；
   其余源目录只登记为附加项（不动 cwd，可写根与有效目录说明随之并入）——跨仓库进入不再触发
   宿主的 `working-directory` 通知，也不会让根 `AGENTS.md` 被重发。同源同分支重入幂等；
   同一源目录换分支拒绝须先 `exit`。共享检出、新检出缺常见依赖或产物目录（`node_modules` /
   `target` / `.venv`）的提示随 `message` 返回。改绑或编辑工作组导致有效主目录变化，不会立即
   搬动旧检出；进入新主目录的检出时才切 cwd，并把旧主检出降为附加项。`action=exit` 只提示
   未提交文件总数，不阻断退出（嵌套的子仓库检出不算）；只登记过附加检出时，列出清掉的分支和条数。
7. 成功后 `runtime.refresh(session)` 按新 cwd 刷可写根与提示；返回 `{ action, session_id,
   path, branch, base_commit, repository_root, source, message }`（`path` 是本次进入的
   检出路径；`exit` 时是原主检出的源目录，只有附加检出时取第一条的源目录，不代表 cwd 切换）。
8. 上下文说明：`renderWorktreeContext` 在同一个 `systemPrompt.context`
   （`workspace-sidebar:profiles`，order 105）里只加**一行**——有主检出时给 `分支 / 共享
   .git`（多仓库只给额外检出数），只有附加检出时给「已登记 N 个检出（分支…；工作目录未动）」
   ；工作组说明本身按有效目录渲染（别名指向检出并标注源，见 `workgroups.md`）；不在检出里
   且已有池时只给「编辑、查询绕开」提醒：绑定工作组时只说通则——各目录的检出池都在各自
   目录的配置池名下（不单列某一条的绝对路径），未绑定时给工作区池的绝对路径。切换动作、待引导状态都不进上下文（工具说明
   与对话框负责）。

边界：

- **归属不变**：`workingDirectory.set` 只 append `workspace-root/change`，不改
  `session.header.cwd`；宿主 Workspace 成员资格按 header.cwd 判，所以会话仍属于源工作区、
  工作组绑定不漂移、侧栏行位置不变。
- **不是沙箱隔离**：被检出覆盖的源目录退出可写根（有效目录口径）；worktree 只隔离分支与检出。
- **出口与再进入**：`action=exit` 清记录；有主检出时把 cwd 切回源目录，只登记过附加检出时
  不动 cwd。检出与分支保留；退出后在源仓库里可以正常切分支、合并、推送（同名分支仍被那个
  检出占着，源仓库里不能再 `checkout` 它，但可以 `merge` 它）。再 `enter` 同名分支会切回
  同一个检出，不新建。
- **Windows 的 Git 写**：worktree 里的 `git commit` 写的是源仓库共享的 `.git`（在检出
  目录之外），工具沙箱按会话目录集合授权；在 `workspace-write` 下若该 `.git` 不在可写根
  里会被拒绝，需要用户提权。工具不做任何绕过。
- **检出消失**：装配前逐条对账——主检出目录不存在时自动切回记录的 `source`、把记录降级为
  「只有附加检出」（附加项也都死了才清记录），并在上下文留一行「worktree 已退出，需要时
  重新创建」；被删的只是附加检出时，把它从记录里摘掉（可写根与 `@` 补全随之收缩），不退出
  worktree 模式。不承诺恢复未提交改动；要再进就重新 `session_worktree`。
- **配置**：池目录默认 `.worktrees`、子仓库递归深度默认 3 层（0 = 不自动检出子仓库），
  在「工作台配置」配置页的「Git 工作树」页签改（独立配置页，入口在侧栏「全局面板」列表）；
  下一次创建/清理与对话框说明立即按新值。
- **待引导意图（三入口共用）**：只存客户端页面内存（`worktree-pending.ts`）。下一条消息发出前，
  客户端在共享 session face 的 `prompt` 上把指引作为独立文本块追加进该轮（消费一次即清，
  不重试），由模型先建好分支再逐个仓库调 `session_worktree`。分支名留空时指引改为先向用户
  确认。意图不落盘、不进 Host 内存，页面关闭即丢。有意图而还没有记录时，入口 chip 显示待建态
  （`<分支> · 待建` / `工作树 · 待确认`），重新打开对话框顶部显示「已记录」条与「取消记录」。
  `restore`（退出工作树 / 清除检出记录）仍是即时写动作：经 HTTP 直接由 Host 执行，不发送
  消息、不经过模型。
- **归档清理**：宿主发出 `workspace/session-archived` 时，本插件在下一拍执行
  `worktreeReclaim`——只删**干净**且没有其它会话（记录或工作目录）引用的检出：主检出、
  其它仓库检出各自补出的子仓库检出都算在内，先删最深的子仓库检出，再删主检出与其它
  仓库检出；检查某条检出时忽略嵌在它里面的子仓库检出条目。分支一律保留，任何一处不
  满足就整体保留。成功后清记录；失败/保留只记诊断，不回滚归档。
- 错误码：`WORKTREE_UNAVAILABLE`（工作目录服务缺失）、`WORKTREE_NOT_IN`（退出时不在检出里）、
  `WORKTREE_NO_REPO`（工作组里没有 Git 仓库目录）、`WORKTREE_SOURCE_NOT_IN_GROUP`、
  `WORKTREE_TARGET_BUSY`、`WORKTREE_SESSION_NOT_FOUND`、`WORKTREE_OVERLAP`（父子目录同时选中）、
  `WORKTREE_INVALID_BRANCH`（分支名不合法或池内目标被占用）、`WORKTREE_BRANCH_NOT_FOUND`（分支不存在）、
  `WORKTREE_CHECKOUT_OUTSIDE_POOL`（检出在池外）、`WORKTREE_ALREADY_IN`（同一源目录已在别的分支）、
  `WORKTREE_INVALID_ARGS`、`WORKTREE_FAILED`、`WORKTREE_RESTORE_FAILED`、
  `SESSION_WORKTREE_MISSING_AGENT` / `SESSION_WORKTREE_INVALID_ARGS`。

## worktree 的 HTTP 面与记录

- 路由：新路径 `POST /workspace-mods/api/profiles`（旧路径 `/workspace-sidebar/api/profiles`
  仅作别名保留、同一 handler）；下面这些动作都挂在这条路由上。状态文件为
  `$DSH_HOME/workspace-mods.json`（`version: 4`），首次加载的旧 `workspace-sidebar.json`
  迁移见本文「`src/index.ts` 接线」。
- 快照（GET/POST 回包）多一段 `worktrees`：会话 id →
  `{ primary: { path, branch, source } | null, createdAt, extras: [{ path, branch, source }] }`；
  `primary` 是会话 cwd 所在的检出（只登记了附加检出时为 null），`extras` 是其余源目录的检出
  （子仓库在父检出里，不进 extras）。检出目录已不存在的记录不出现：主检出没了降级为
  `primary: null`，附加项逐条摘掉，两边都空才丢整条（`runtime.worktreesForSnapshot`）。
- `POST { action: 'worktree-info', sessionId }`：对话框数据——绑定工作组名、会话主目录
  `mainDir`（绑定记录里的 `mainDir`，缺失/失效回落组默认主目录，未绑定取所属工作区；判定
  不到为 null）、当前记录、池目录 `directory`（插件配置，默认 `.worktrees`）与子仓库深度
  `depth`（默认 3）、每条目录
  `{ alias, path, repo, repositoryRoot, branch, current, worktree, kind, parent }`
  （`branch` 是当前分支，游离 HEAD 时为短提交；`current` 按「记录里的源目录/检出路，或会话
  当前工作目录所在的目录」判定，主目录不算；`worktree` 是这条目录在本会话的工作树状态
  `{ branch, role: 'primary' | 'extra' | 'follows' } | null`——`primary` 主检出、`extra`
  附加检出、`follows` 子仓库随父检出（父目录有检出且子仓库目录确实已在父检出里），没有
  检出为 null；`repositoryRoot` 是 `rev-parse --show-toplevel` 的结果，子目录属于父仓库时
  会与 `path` 不同；`kind: 'child'` 是工作组的目录下递归发现的独立仓库（`alias` 是相对
  路径），只展示、不单独勾选）；未绑定工作组时退回会话工作区一条——这条同样可建，创建侧
  走同一个可用目录集合，不再要求先绑工作组。
- 客户端 `normalizeWorktreeInfo` 对旧 Host 兜底：回包缺 `mainDir` 时退回主检出的 `source`，
  缺逐目录 `worktree` 时按会话记录补（子仓库随所属父目录的检出）——客户端热更先于 Host
  重载时，不会把已有工作树显示成「未创建」。
- 检出目录名 = **分支名按「中文直留、只转义不安全字符」编码**（单段、可逆）：路径分隔符与
  Windows 保留字符转义（`feature/x` → `feature%2Fx`，`%` 自身 → `%25`），中文原样保留
  （`dev/ID-小元` → `dev%2FID-小元`）——按字节全编码会让一个汉字变 9 个字符，池内路径更容易
  撞上 Windows 260 上限。Windows 保留设备名（`CON`/`NUL`/`COM1`…）加 `~` 前缀。这样分支名里
  的层级不会变成目录嵌套，也不会和同名父分支抢位置（git 本身不允许 `feature` 与 `feature/x`
  同时存在）。所有创建路径（对话框、`session_worktree`、`session_create` 的 `worktree`）都用
  这套命名。已知限制：win32 文件系统大小写不敏感，`Feature/x` 与 `feature/x` 会落到同一目录。
- `POST { action: 'worktree', op: 'create' | 'restore', sessionId, sources?, name? }`：
  `sources` 是选中的源目录绝对路径数组（绑定工作组时取工作组的目录，未绑定时取工作区目录；
  单条兼容旧的 `source`），`name` 是原始分支名（`create` 必填；分支须事先在每个目标仓库存在）。
  `create` 是**内部批量**：全部源目录先全量预检（任一不过整体抛错、不建一半），
  再逐条进入；执行全部由 Host 用本进程的 git 异步完成（不阻塞事件循环，不经过会话沙箱，
  也不依赖任何外部 worktree 服务）。同一仓库去重时优先保留会话主目录；每条检出建成后按源树相对路径
  （即原名）把父目录下的独立仓库递归检出到它里面（默认 3 层，可配；子仓须事先有同名分支）。
  不同仓库的父子目录同时选中报 `WORKTREE_OVERLAP`（子仓库已随父检出建出，只选父目录即可）。
  回包除快照外带 `worktreeResult: { extras, failures }`——部分仓库或子仓库失败仍 200，
  明细在这里（失败句带定位）。没选会话主目录时只登记附加项，不动 cwd。`restore` 不需要分支名：
  有主检出时 `workingDirectory.set` 回记录的 `source` 并清记录，只有附加检出时只清记录（检出与
  分支保留，可再进）。对话框顶部摘要是即时动作（有主检出时「退出工作树」、只有附加检出时
  「清除检出记录」，都走 `restore`）；底部主按钮「下一条消息时创建工作树 / 创建 N 个工作树」
  只记引导意图，下一条消息带指引由模型调 `session_worktree` 逐个进入。
- 记录只存在于本插件（`workspace-mods.json` 的 `worktrees` 段），不写会话日志、
  不产生 `plugin:worktree/created`：fork 出来的会话不继承记录（工作目录可能随日志继承，
  但没有 chip/退出入口）；装了 forge bundle 时两套记录各显示各的。

## 宿主细节复核（基线 `dsh-v0.3.0-rc.4` 源码）

DSH 升级后按 checkout 复核这些形状；对不上时按各工具错误码降级，不猜：

- `packages/session/session-projection`：`SessionProjections.getProjectionsFromCache(header, keys?, options?)`
  是公开零 I/O 读（`sessionData.getStatesFromCache`）；`getProjections(session, keys)` 是 live 主读，
  `snapshot` 只是它的弃用别名。缓存值带 wire view（`title`、`workspaceSidebarActivity`、
  `modelSelection` 的 `{ lastUsed, next }`、`sessionListMetadata` 的 `{ blank, lastPromptAt }`）。
- `api/gateway`：`typertGateway.getPendingRemoteEvents()` 返回 `{ event: string, agentId }[]`；
  `session-controller` 的 `StateController.pendingInput` 就是此形状分组映射（本插件照抄映射与
  去重口径）。
- `api/session-controller`：`resolveAgent(sessionId)` 返回 `{ agent } | { error }`（非抛错），错误
  码 `session/not-found` 走未知会话映射；`rename` 只在宿主有 `sessionTitle` 时可用。
- `subagent/subagent`：`subagents.selectModel(childId, selection, { kind: 'user' }, signal)` 支持
  live 与冷子代理（冷子代理维护式恢复、不保持 live）；`subagents.interrupt` 对无本地 activation
  是 no-op，不抛错；`agent.cancel({ kind: 'user' })` 不传 `keepInbox` 时同步清两份队列。
- `jobs/jobs`：`jobs.list(caller)` 同时返回 `owner === caller` 与无 owner 的 job（所有调用方可见），
  所以 `running_jobs` 与 `session_stop` 清理都必须再按 `job.owner === sessionId` 过滤；`running`
  与 `stopping` 都计入 `running_jobs`。`session_stop` 直接调 `jobs.kill(id, sessionId, 'session stopped')`，
  不按 job 状态判断；`jobs` 缺失或方法缺失跳过，`list`/`kill` 异常报 `SESSION_STOP_FAILED`。
- `session-title`：`sessionTitle.rename(session, title)` 是同步方法（返回 `{ title, eventSeq }`），
  需要 live Session；冷子代理没有 live Session 故不支持。

## 会话记录解码

`pnpm run session -- --latest`（或 `--session <id|路径>`、`--full`、`--source <kind>`）解码
`$DSH_HOME/sessions/**/session.v4.jsonl.zstd`，打印档位、system 文本长度、user 消息
`source.kind` 与 `request/header` 工具数。会话文件是多帧 zstd，脚本按帧解压——直接解压
只能拿到第一帧的会话头。

## 测试与真机口径

- 单测：`tests/recall.test.mjs` 钉住参数校验、跨工作区可读、冷会话租约释放、预算保首行、
  cursor 透传、回退边界、取消与串会话拒绝；`tests/session-send.test.mjs` 钉住来源头、mode
  透传、自环/归档/限流/服务缺失拒绝与 prompt 错误包装；`tests/session-create.test.mjs`
  钉住目标准入、工作区/工作组两条创建路径、绑定、首轮投递与失败回执、prompt 必填、
  子代理放行、同名/未知工作组、显式主目录校验、路径原形与先绑定再检出再投递、
  `context_profile` 参数/预检/生效/失败回执（零副作用与停止后续步骤）、guidance 段
  追加档位目录与两段拼接/失败省略；
  `tests/worktree.test.mjs` 钉住源目录选择（单源省略 `source` 只取会话主目录，内部批量默认每个
  Git 仓库各一条，同仓多条优先保留会话主目录，相对路径或组外目录拒绝）、迁移与切回已有检出、目标
  解析（调用方/其他会话/冷会话/运行中拒绝、建检出期间开跑也拒绝）、目录编码（中文直留、只转义
  不安全字符）、递归子仓库（默认 3 层）、归档清理（干净删除/脏保留/共享保留，含嵌套子仓库、
  附加检出与中文目录名）、检出消失后重建、主目录才切 cwd（附加检出不动、跨源不同分支、
  同源换分支拒绝、附加-only 的 exit 不动 cwd、附加检出升为主检出、换主目录后旧主检出降级）、
  目录名单元（中文直留、保留设备名、结尾点）、git 失败摘要、依赖提示、同物理检出去重清理、
  多检出退出合计未提交数、`worktree-info` 的逐目录工作树状态（主/附加/子仓库随父检出、
  子仓库检出缺失不标跟随）与客户端旧响应归一化、`session_worktree` 工具（子代理放行）与
  `session_create` 的 worktree 参数。
  都用假 ctx，只证明调用时机与顺序（子仓库、创建、退出与清理用例直接跑 git）；
  `tests/worktree-route.test.mjs` / `tests/worktree-config.test.mjs` 覆盖路由与配置归一化。
- `tests/session-list.test.mjs` 钉住 7 字段摘要（无 `detail`）、子代理/归档过滤
  （`include_subagents`、归档恒排除、注册表缺失不过滤）、`live_only` 新口径（排除 `cold`、
  含 `waiting` / 仅 live Session 的 `idle`）、四态与 `pending_input` 映射、排序分页与参数
  错误、冷投影优先 `getProjectionsFromCache` 且仅方法缺失时回退 `cachedSnapshot`、列表期间
  中止与 output schema 门禁。
- `tests/session-info.test.mjs` 钉住四态优先级、`normalizePendingInput`（`agentId` 过滤、
  映射、去重、坏形状）、`normalizeLastError`、`toIsoOrNull`（含越界）、完整 `SessionInfo`
  字段与来源（模型 `current()`/投影 `next`、队列、任务与直接子代理计数、档位、归档）、
  可选服务缺失/抛错降级、`running_subagents` 只计直接子代理、`session_summary` 7 字段。
- `tests/session-status.test.mjs` 钉住工具定义与 schema 门禁、只读并行、参数校验零触达、
  取消信号、服务不可用/列表失败/未知会话错误码、主会话/子代理/冷/归档完整状态返回。
- `tests/session-stop.test.mjs` 钉住参数与 `timeout_ms` 恒校验（默认值/越界/类型）、禁停自己、
  目标存在性与中止、空闲无排队不动、空闲排队 `cancel` 清队列（只传 cause、无 keepInbox）、
  运行中 `cancel` + `whenIdle` 等待与异步完成后重读、`timeout_ms` 超时返回仍在 running
  （无操作结果字段）、等待中止、`whenIdle` 缺失轮询退路与 reject/同步抛错、`cancel` 缺失/抛错、
  冷主会话不动、冷子代理 `subagents.interrupt` 兜底（缺失跳过、`UNAUTHORIZED` 忽略、其它错报
  `SESSION_STOP_FAILED`）、live 子代理直接 `agent.cancel`、空闲会话也停止名下全部 job（含
  `stopping`/已结束 job，其他会话与无主 job 不动）、`jobs.list` 抛错与单个 `jobs.kill` 抛错继续
  其余 job 并报 `SESSION_STOP_FAILED`。
- `tests/session-update.test.mjs` 钉住工具定义/参数与 schema 门禁（无 `also_set_default`）、
  参数校验零触达、目标/服务错误码、标题三条路径（根 `sessionController.rename`、冷根、live
  子代理 `sessionTitle.rename`、冷子代理与缺服务 `TITLE_UNSUPPORTED`）、模型预检与写入
  （`model.select` 保留 `this`、绝不调 `sessionController.selectModel`、成对/空串省略/effort
  string 与 null/只给 effort 三层当前模型来源与回退、冷根 `resolveAgent` 成功与 not-found/失败
  映射、`llm`/`agents`/目录/组合失败零写入、`model.select` 失败）、子代理 `selectModel` 参数
  （含冷子代理、`{ kind: 'user' }` 与 signal、缺失/失败）、档位（根 `setRootProfile` 与 null
  → `'none'`、子代理 assign/release、预检失败零写入、缺 `setRootProfile`、未知/none、失败包装
  与 unknown 映射）、固定应用顺序与部分失败消息、返回对象同形。
- `tests/session-read.test.mjs` 钉住工具定义与 output schema 门禁、参数校验与边界
  （`limit` 1/200、`timeout_ms` 1000/600000）、省略 `mode` / `limit` 取配置默认与坏值回落
  `body` / 20、未知会话映射与串会话拒绝、其它错误透传、`body` / `full` 内容差异（思考、
  原始参数、结果文本、description 与三种工具状态、附件/未知块与安全 JSON 有界）、条数口径
  （正文模式工具结果不计条、完整模式单独计条、切片不算截断）、单条 8000 与总量 50000
  截断、等待语义（冷/idle/running、`turn/end` 延时复查、排队下一轮、超时返回且清理订阅、
  `signal` 中止、目标被销毁提前结束、无可选 disposed 订阅时仍能收尾）与
  `last_assistant_text` 口径。
- `tests/subagent-create.test.mjs` 钉住参数校验与互斥（`provider` / `model` 成对、
  `reasoning_effort`、`identity` / `identity_mode`、`name` 与 `lead`、未知字段）、调用方
  会话（`MISSING_AGENT`）、`exec.agent` 原样作 `parent` 与 `signal` 透传、全未设置默认值、
  空白 `config` 视同未传、未知具名配置报错并列出名称、具名配置覆盖工具参数并逐项记
  `ignored`（含身份对象序列化、route 无思考等级写「未设置」）、身份解析（config / tool /
  fallback 与 `injected`）、`subagents` 服务与 `spawn` 后端缺失、`agentPreset` /
  `agentPresets` 与 `agentOptions` / `llm` 预检、深度能力 `depthLimit`、档位指派成功与
  `workspaceInstructionsOff` 关掉注入、显式 `inject=false` 与显式 `true` 叠加档位、指派
   抛错/缺失/版本不匹配降级进 `ignored`（父会话回退指派失败同样记录）、无显式档位回退父会话、
  路径的 `startActivation` 入参 / 先登记后启动 / 名称回填 / 不 await `result`、名称回退与
  `label`、启动或写登记失败时的 `forgetSession` + 档位 `release` 回滚与错误包装。
- `tests/subagent-context.test.mjs` 钉住闸门只剔 `agent-instructions` 与
  `workspace-sidebar-instructions` 两种来源、身份上下文文本（custom 原文 / auto 模板 /
  none 空串）与使用说明文本；`tests/subagent-config.test.mjs` 钉住配置归一化/保存校验、
  身份模板、会话登记归一化与有界淘汰、选项归一化；`tests/subagent-options.test.mjs`
  钉住快照选项三类独立降级；`tests/subagent-routes.test.mjs` 钉住快照带 `version` /
  `subagents` / 选项降级原因与 `action: 'subagents'` 的 400/成功回包；
  `tests/subagent-integration.test.mjs` 钉住 `apply` 注册两个子代理上下文（`required`、
  紧跟 `SUBAGENT_DELEGATION`）、闸门只为登记且 `injectAgentsMd === false` 的子代理注册
  （过滤两种来源、dispose 撤销、resume 重注册）、`session_read` 与 `session_spawn` 经
  Host 注册并可执行（含配置覆盖、档位指派与落盘）；`tests/runtime-subagents.test.mjs`
  钉住 `saveSubagents` 落盘/非法不覆盖、会话登记立即落盘/`forget`/`setName`/跨实例可见/
  有界上限与 v4 归一化；`tests/messaging.test.mjs` 钉住限流归一化、表单脏检查与滑动窗口，
  `tests/config-page-model.test.mjs` 钉住草稿派生（含 `readMode` / `readLimit` 与子代理段）、
  脏判定与各页签保存载荷（工作组页签无保存载荷）。
- `tests/host-apply.test.mjs` 钉住 `apply` 按固定顺序注册全部 10 个会话工具
  （`session_recall` / `session_list` / `session_status` / `session_send` / `session_worktree` /
  `session_create` / `session_spawn` / `session_read` / `session_stop` / `session_update`）、
  `tools` 缺失时诊断列出全部 10 个名字、卸载后一并注销、同时注册新路由
  `/workspace-mods/api/profiles` 与旧路径过渡别名，以及检出消失时退出 worktree 模式（主检出
  没了降级为「只有附加检出」并留提示，附加检出消失只摘记录）、归档后清理检出的接线
  （假 `tools.register` 走 `tests/host-schema.mjs` 的 output schema 门禁）。
- 真机核对（安装后）：
  - `session_recall` 用 `current` 与一个已结束会话各调一次，看首行声明、`source` /
    `workspace` 头部与未知 id 的报错；
  - `session_list`：在有两个以上会话的 profile 里调一次，确认每行只有 7 字段（`session_id` /
    `title` / `updated_at` / `last_activity_at` / `status` / `pending_input` / `agent_available`）、
    子代理不出现、归档会话不出现、四态（`waiting` 等待审批/回答 / `running` / `idle` /
    `cold`）与侧栏状态点一致；传 `include_subagents: true` 能列出子代理会话；`live_only: true`
    只排除 `cold`（含只有 live Session 的 `idle` 与 `waiting`）；冷会话行的标题、`last_activity_at`
    从 `getProjectionsFromCache` 读出（非 null）；不传 `detail`（传了也不改变输出）；`limit` /
    `offset` 分页正确。
  - `session_status`（**待真机核对，未实测**）：分别对运行中、空闲、冷、子代理与已归档会话
    调用一次，核对完整 20 字段；对触发审批或提问的会话确认 `status: waiting` 与
    `pending_input: ['approval'|'question']`；触发一次模型/工具失败后确认 `last_error` 有
    `turn` / `kind` / `code`，用户主动停止后不新增 `last_error`；起一个后台 job 后会话 `idle` 时
    `running_jobs > 0`；spawn 一个运行中子代理时父会话 `running_subagents > 0`；核对 `model`、
    `context_profile`、`origin`、`parent_session_id`、`archived`；未知 id 报
    `SESSION_STATUS_SESSION_NOT_FOUND`。
  - `session_stop`（**待真机核对，未实测**）：对运行中的子代理（同时排一条下一条消息）调用，
    确认立即返回 `status: idle`（或很快停稳）、`queue` 为 0、后续不再继续；对已停止/空闲/冷
    会话调用确认返回原状态且不被唤醒；起一个后台 job（如 `run_in_background` 的 shell）后
    会话空闲时调用 `session_stop`，确认目标名下该 job 收到取消并停掉（其它会话的 job 不受
    影响）；`timeout_ms` 设 1000 对一个长跑且不响应取消的目标观察超时后仍返回 `status` 非 idle
    的对象且没有操作结果字段；停自己报 `SESSION_STOP_SELF_TARGET`，未知 id 报
    `SESSION_STOP_SESSION_NOT_FOUND`。
  - `session_update`（**待真机核对，未实测**）：根会话改标题（含冷根会话，确认被加载）；子代理
    live 改名；冷子代理改名报 `SESSION_UPDATE_TITLE_UNSUPPORTED`；改模型/思考等级时确认只影响
    目标会话且新建其它会话的默认模型未变；运行中的目标在下一 step 生效；只改
    `reasoning_effort` 与 `reasoning_effort: null` 分别确认改档与清回默认档；`context_profile`
    对根会话设置/`null` 清除后 scc 面板显示一致且工作区新会话默认档位未变，子代理走 assign /
    release；返回对象与 `session_status` 单次查询一致；`dsh-model-mods` 的回滚交互只在文档核对，
    不改其代码。
  - `session_send` 指定一个**空闲**的另一个会话发一条，确认对方变成新一轮、消息在对方
    界面显示为普通用户消息且首行带 `[来自会话 <id>]`；对运行中的会话用 `steer` 发一条，
    确认它在下一步边界被消费；把限流改成 10 秒 / 2 条后连发三条，第三条应被拒绝；
      对一个已归档会话发送，应报 `SESSION_SEND_ARCHIVED` 且对方没有新轮次；
  - 发给一个已结束的会话，确认它被恢复并开始新一轮（这是有意的行为，工具描述已写明）；
  - `session_create`：在工作组绑定的会话里让模型建一个跨目录任务的新会话，确认它传的是
    `workgroup`（当前工作组名）而不是某个 `workspace` 路径、指令里带 `prompt`，新会话行直接
    出现在该组下、组内其余目录可写、`@` 能补全到附加目录；漏传 `prompt` 的调用应被拒绝；
  - `session_create` 的 `main_directory`：让模型指定组里一条非默认目录 → 新会话落在该目录、
    绑定记录的主目录同值、顶部主目录 chip 显示它的别名；省略时落在组默认主目录。传组外路径、
    相对路径、空白或与 `workspace` 同用应被拒（`SESSION_CREATE_INVALID_ARGS`），不创建会话；
  - `session_create` 的模型路由：传 `provider` + `model`（及可选的 `reasoning_effort`）→ 新会话
    首个请求的 `request/header` 使用该模型与思考等级，会话记录里有一条 `model/selection`，而宿主
    默认模型没有被改掉；只传 `provider` + `model` 时思考等级按模型默认档；传不在目录里的模型或
    不被支持的等级 → 报 `SESSION_CREATE_MODEL_UNAVAILABLE` 且不出现新会话；省略三者时行为不变；
  - `session_create` 的 `context_profile`（**待真机核对，未实测**）：指定一个档位创建后确认新会话
    按该档位装配（首轮工具表/系统提示词，面板/`session_status.context_profile` 一致），且工作区
    默认档位未变；省略时保持旧行为（按工作区默认档位）；只装旧 scc（无 `setRootProfile`）时显式
    `context_profile` 在创建前报 `SESSION_CREATE_PROFILE_UNAVAILABLE` 且不出现新会话；未知档位或
    `'none'` 报 `SESSION_CREATE_UNKNOWN_PROFILE` 且不创建；回执 `message` 含「已指定档位 <id>。」
  - 在子代理会话里调 `session_create` / `session_send` / `session_worktree` 各一次，确认都能
    成功（不再按
    `origin` 拒绝）；
  - `session_worktree`：对一个会话主目录不同于组默认主目录的**空闲**会话调用，省略 `source`，
    确认只选会话主目录为源，`path` 在其仓库 `.worktrees/<编码后的分支>` 下（默认配置，中文原样保留），
    会话行仍留在原工作组下、会话 cwd 已切到检出、下一轮请求带 `working-directory` 通知（宿主
    行为）；再对组里**非会话主目录**的另一个仓库 `enter`，确认回执说「登记为附加检出」、会话 cwd
    不变、上下文里没有新的根 `AGENTS.md`（宿主不会因 cwd 变化重发）、该目录出现在可写根与
    `@` 补全里。对另一个**运行中**的会话调用应报 `WORKTREE_TARGET_BUSY`；`action=exit` 后
    cwd 回源目录、chip 消失；同名再 `enter` 切回同一检出。同一分支在超深路径仓库里进入失败时，
    回执应是一段摘要（含 `Filename too long` 与计数），且池里不留半成品检出。
  - `session_read`（**待真机核对，未实测**）：在会话 A 里对会话 B 调用两次——普通读
    （`body`，确认只返回正文与 `[工具调用]` 摘要行、`status` / `truncated` 正确）和
    `mode: 'full'`（确认思考、原始工具参数、工具结果单独成条）；对正在跑一轮的 B 传
    `wait: true`，确认等到该轮结束才返回且 `waited: true`；让 B 队列里排一条消息再试，
    确认等到下一轮结束才返回；把 `timeout_ms` 设小、目标长跑，确认超时返回已有消息、
    `timed_out: true` 且 `status` 仍为 `running`；读不存在的 id 应报
    `SESSION_READ_SESSION_NOT_FOUND`；在配置页「会话与消息」把默认模式改成 `full`、默认
    条数改成 5 后不传 `mode` / `limit` 调用，确认回执 `mode: 'full'` 且条数按新默认；
    读一个子代理会话与一个已归档会话确认都能读到；读一条带运行时上下文/注入消息的会话，
    确认这些内容以 `user` 条目出现（不按来源过滤）。
  - `session_spawn`（**待真机核对，未实测**）：在会话里让模型调用 `session_spawn`
    （只带 `prompt`），确认回执有 `session_id` / `name` / `effective` 与 `ignored: []`，
    父会话立即继续、完成通知随后自动回到父会话；对返回的 `session_id` 调 `session_read`
    能读到进度，调 `session_list` 看不到该子代理；在配置页「子代理」页签建一个具名配置
    （预设/路由/`injectAgentsMd: false`/档位/自定义身份）后以 `config` 创建并同时传冲突
    工具参数，确认工具参数被忽略并逐项出现在 `ignored`、回执 `config_name` 等一致；配置
    `injectAgentsMd: false` 或档位 `workspaceInstructionsOff` 时确认子代理上下文里没有
    工作区 AGENTS.md 与附加目录指令、`effective.agents_md_injected: false`；检查子代理
    会话首个请求的上下文里有创建时登记的身份说明与使用说明；传非法 `name`（如 `Lead`、
    含大写）应报 `SESSION_SPAWN_INVALID_ARGS`。
  - 对话框（「Git 工作树…」/ hero「工作树」/ 会话顶部 chip 任一入口）：每行显示 `当前分支`
    与 `工作树`（已检出的目录显示检出分支，未检出写「未创建」；不显示完整路径），右侧角色
    标签为 `当前工作目录 / 附加检出 / 可创建工作树 / 非 Git 仓库`；已有工作树的行没有勾选框；
    默认没有勾选、主按钮禁用；勾选一个未建工作树的目录（填或不填分支名）点主按钮 → 对话框
    关闭、入口 chip 变成 `分支 · 待建`（留空为 `工作树 · 待确认`），重新打开顶部有「已记录」
    条与「取消记录」；点「退出工作树」立即回到源目录（不发消息、对话框不关，列表与摘要
    同步刷新）；发下一条消息后模型按指引建分支并进入（确认列表里对应行变成检出分支）。
