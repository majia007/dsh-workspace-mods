# AGENTS.md — @jia-tools/dsh-workspace-mods

替换侧栏的工作区浏览区（`sidebar.workspaces`）：最近活动排序、常驻名称筛选、空项目过滤（视图选项里可勾选隐藏没会话行的项目，名称筛选期间不生效）、标题栏一键折叠全部、折叠组状态汇总、行时间取最新活动、草稿与异常中止标记、滚动只在列表内。另提供工作组：自定名称 + 一组带别名的目录，绑定到会话后注入「别名 → 路径」的运行时上下文（从组行或面板新建、面板改绑、分叉、无参新建、主视图空白会话换到组内目录、`session_create`，都显式写入），把当前工作目录之外的有效目录登记为该会话的可写根，并把它们并进 `@` 补全（候选是绝对路径，跨目录引用不用手抄路径），在首次读写某附加目录时把该目录链上的 `AGENTS.md` 按需注入（预算复用宿主 `agent-instructions` 行的配置；压缩后按可见性补发，模型已用 `read` 整份读过（含长行/上限截断前段）的同一份内容不再注入）；并通过只读 Host 服务 `workspaceGroups` 把会话绑定的目录集合交给按会话收集 command/skill 的插件（消费方按需 `ctx.inject`，服务缺失时各自退化为只扫工作目录）；从工作组新建的会话首次画出来就在该组行下面（显示之前同步认领并排队写绑定，网络往返期间由认领兜住行位置）。**会话主目录**存绑定记录 `mainDir`，取创建或绑定时的工作区，分叉复制父会话的有效值；有效绑定中缺失或已移除的目录只在读取时回落组默认主目录，不回填。会话顶部只读显示，不能改选；`header.cwd` 不随工作树变化。主视图空白会话用宿主工作区选择器切到组内目录时保留归属，组外不继承；hero 工作组 chip 的 × 只解绑，解绑中不继承，失败可重试。侧栏工作区行「+」等其它入口不触发换区继承。工作区行与工作组行的「...」菜单里都能「按时间归档…」，标题栏的「管理项目」菜单（添加工作区 / 配置工作组 / 按时间归档）也能对整个侧栏做一次：给一个 x 天阈值，把该目标（或整个侧栏：所有工作区 + 工作组绑定 + 未分组会话）里最后活动早于 x 天且未置顶的会话归档（判定在客户端、执行在 Host，会话不删除、可取消归档）。另提供会话工具：只读召回 `session_recall`、主会话列表 `session_list`（摘要固定 7 字段：会话 id、标题、更新时间、最近活动时间、四态 `waiting/running/idle/cold`、待处理输入与是否有 live Agent；默认不含子代理、`include_subagents` 可列；恒排除归档、无 `detail`；冷读走 `getProjectionsFromCache`）、单会话完整状态 `session_status`、会话间发消息 `session_send`（queue/steer，带一道宽松的滑动窗口限流，限流配置在「工作台配置」配置页的「会话与消息」页签）、在已注册工作区/工作组创建独立会话的 `session_create`（必须带首条提示词，工作组目标可指定 `main_directory` 作为会话主目录，可同时指定新 worktree；可用成对的 `provider` + `model` 与随行的 `reasoning_effort` 显式指定新会话的模型路由，只写入该会话的 `model/selection`、不改全局默认；可用 `context_profile` 显式指定新会话档位，经 scc `setRootProfile` 写根会话记录、省略按工作区默认档位且不改工作区默认）、强制停止并清队列、直接取消名下后台任务的 `session_stop`（`agent.cancel({kind:'user'})` 不带 `keepInbox`；冷子代理经 `subagents.interrupt` 兜底；`jobs.list(sessionId)` 后对 owner 匹配的 job 逐个 `jobs.kill`，不判断 job 状态；`timeout_ms` 等待超时仍返回当前状态）、修改标题/模型/思考等级/档位的 `session_update`（预检失败不写、固定顺序 title→model→context_profile、绝不调 `sessionController.selectModel`、返回完整 `SessionInfo`），以及把任意会话迁进 Git worktree 的 `session_worktree`（`action=enter|exit`：在一条源目录上检出已存在的分支（一次一个目录、工具不建分支、`name` 必填且传原始名；`source` 省略时取会话主目录——绑定记录里的 `mainDir`（缺失或失效回落组默认主目录），未绑定则所属工作区，再退 `header.cwd`——不看当前工作目录投影）；**只有主目录的检出会把会话 cwd 切进检出**，其余源目录只登记为附加检出、cwd 不动（跨仓库进入不触发宿主的 `working-directory` 通知，也不会重发根 `AGENTS.md`）；`exit` 有主检出时切回源目录、只登记附加检出时只清记录；同一源目录换分支须先 `exit`，不同源目录可用各自分支名；子仓库自动跟随；创建/切换/清理全部由本插件自己跑 git（win32 每次调用带 `core.longpaths`，`reset` 失败尝试回滚、移除失败提示手工清理路径，git 失败输出压成摘要），不依赖上游包）；新增 `session_read`（按 body/full 读取任意会话的最近消息，可等待目标当前轮次与排队的下一轮结束，只读不唤醒，单条 8000 字 / 总量 50000 字截断，默认模式与条数读配置页）与 `session_spawn`（按具名配置或默认值创建本地 spawn 子代理，立即返回会话 id/名称/生效值/`ignored`，不 await 结果；档位经 scc 的 `sessionContextProfiles` 显式指派，服务缺失/版本不匹配/指派失败降级进 `ignored`；启动失败回滚登记与已指派档位）。客户端给 worktree 三个入口：会话行菜单「Git 工作树…」、新会话 hero 的「工作树」按钮、会话顶部（`conversation.session.header.utilities`）的分支 chip，三者共用一个对话框。对话框每行直接给两段信息：**当前分支**（源目录自己的分支）与**工作树**（本会话该目录检出的分支；未创建写「未创建」；不显示完整路径，路径只放悬停提示；复制按钮只挂在工作树分支上，点到统一分支名输入框），右侧角色标签 `当前工作目录 / 附加检出 / 可创建工作树 / 子仓库 / 非 Git 仓库`（取代以往含糊的「当前 / 可建」）；只有还没有工作树的 Git 目录有 checkbox（已有工作树的目录不能重复创建，换分支先退出），默认不预选、未选时主按钮禁用；列表下方按勾选动态提示会不会切会话工作目录（只有选中主目录的检出才切 cwd）。顶部摘要去掉长路径：有主检出时「会话正在 <别名> 的工作树 <分支> 中」+「退出工作树」，只有附加检出时条数 +「清除检出记录」，没有记录时一行「尚未进入工作树」——都是即时写动作（走 `restore`，不发送消息、不经过模型）。底部统一分支名（可留空）+ 主按钮写「下一条消息时创建工作树 / 创建 N 个工作树」（已有待建记录时是「更新记录（下一条消息生效）」），点按钮只记一条引导意图（页面内存、消费一次）：下一条消息发出前把指引追加进该轮，由模型先建好同名分支再逐个仓库调 `session_worktree` 进入，主目录的检出成为会话 cwd、其余登记为附加检出（cwd 不动）；分支名留空时指引改为让会话先向用户确认。有记录/待建意图时入口 chip 显示待建态（`<分支> · 待建` / `工作树 · 待确认`），重新打开对话框顶部有「已记录」条与「取消记录」。父目录下（默认递归 3 层）的独立仓库只展示、不单独勾选（跟在父目录下、带「子」标；工作树列显示「<分支>（随 <父别名> 检出）」/「未创建（随 <父别名>）」），随父检出直接检出到同一相对路径；未绑定工作组的会话按它自己的工作区走同一条引导，不要求先建工作组；长说明收进页脚可展开的「检出规则」。`worktree-info` 逐目录返回 `worktree: { branch, role: 'primary' | 'extra' | 'follows' } | null` 与会话主目录 `mainDir`（客户端 `normalizeWorktreeInfo` 对旧 Host 缺字段时按记录兜底）；工作组说明按**有效目录**渲染（别名指向检出并标注源、源目录退出可写根与补全，`directoriesFor` 同口径）；`renderWorktreeContext` 只注入一行 worktree 状态（有主检出时给分支与共享 .git，多仓库只给额外检出数；只有附加检出时给条数与分支并注明工作目录未动；普通会话里只说明工作区里的 worktree 目录要绕开）；记录落在 `workspace-mods.json` 的 `worktrees` 段（`{ primary: { path, branch, source } | null, createdAt, extras }`，旧格式自动升级），只认本插件建的检出；池目录默认 `.worktrees`、子仓库递归深度默认 3（「工作台配置」配置页的「Git 工作树」页签可改）。另提供子代理编排与「工作台配置」全页配置页：具名子代理配置、`session_spawn`、`session_read`、`workspace-mods:subagent-identity` / `workspace-mods:subagent-profile` 两个运行时上下文、按登记剔除工作区指令的 AGENTS.md 闸门（机制与已知局限见 `docs/subagent-profiles.md`），以及 `sidebar.panellist` 入口 + `main` 页面组成的配置页（页签含侧栏显示 / 会话与消息 / Git 工作树 / 子代理 / 工作组，见 `docs/display-config.md`；工作组页签无草稿、仅放打开工作组管理对话框的入口）。行为相对上游的有意改动（含新增的默认条数/自动折叠配置）见 `docs/sidebar-fork.md` 清单。

**权限与作用边界**：配置读写走一条 HTTP 路由（`/workspace-mods/api/profiles`，先过宿主 connection 信任栅栏的 `admit`——rc.1→master 通用，旧构建的 `requestRejection` 作兜底、回退只认回环 Host，POST 要求 `application/json`；旧 `/workspace-sidebar/api/profiles` 作别名保留，同一 handler），状态落 `$DSH_HOME/workspace-mods.json`（`version: 4`，含 `display`：每组默认条数与自动折叠小时，`messaging`：会话间消息限流窗口与条数 + `session_read` 默认模式/条数，`worktree`：检出池目录与子仓库递归深度，`subagents`：具名子代理配置（描述信息/上下文提示）与默认描述信息，`subagentSessions`：有界 500 的子代理会话登记；首次加载若新文件不存在而旧 `workspace-sidebar.json`（v1–v4）存在，读入归一化为 v4 写新文件并把旧文件改名 `workspace-sidebar.json.migrated`）；配置入口是「工作台配置」全页配置页（`sidebar.panellist` 注册 id `workspace-mods`、order 50、label「工作台配置」，自绘图标；`main` key `workspace-mods`、`presentation: 'panel'`，有 layout 服务时 `closePanel` 调 `selectPanel(null)`，无 layout 时不传关闭钮）；`plugins.bundle.config` / `plugins.row.config` 与 `ConfigSection` 已删除。带草稿的页签（侧栏显示 / 会话与消息 / Git 工作树 / 子代理）各自草稿/脏判定/保存/还原/状态行，「工作组」页签无草稿、无保存/还原，只放打开工作组管理对话框的按钮，保存只提交当前页签动作（`display` / `messaging` / `worktree-config` / `subagents`，`subagents` 严格校验失败 400 不落盘），「重新读取」重拉并丢弃全部草稿；保存成功用返回快照更新基线（非脏页签跟随、脏页签保留）；Host 侧注入 `systemPrompt` 与 `sandboxPolicy`（前者写运行时上下文，后者按会话登记可写根），按需注入附加目录的 `AGENTS.md`（预算读宿主 `agent-instructions` 行的配置，不复制常量），注册 `workspaceSidebarActivity` 会话投影，并**包装宿主 `ctx.fileReferences.list`**（把工作组里工作目录之外的目录并进 `@` 补全候选；并入后整份菜单截到 20 条，未归属会话不截取、宿主其余行为不变，服务缺失时动态 inject 不触发、静默跳过）；只读监听 `session/event` 的 `tool/result` 用于标记补全索引陈旧（只标记、旧值继续应答；索引按补全范围共享、无 TTL，同组多会话一棵；会话创建/恢复时也标一次）；子代理相关：两个运行时上下文 `workspace-mods:subagent-identity` / `workspace-mods:subagent-profile`（`required:true`、`interpolate:false`、全局动态文本，按登记会话 id 求值，order 紧跟 `SUBAGENT_DELEGATION`）；`session_create` / `session_spawn` / `session_update` 三个工具共用一节宿主 `guidance` 段（段名 `workspace-mods:session-catalog`、order `TOOL_SUBAGENT`，`src/host/session-catalog.ts` 建一份注入三工厂）向调用方动态列出目录行——具名子代理配置只在 `session_spawn` 在场时出、agent 预设只在 create/spawn 在场时出、会话档位三者任一在场都出（宿主对同名 section 只渲染一节，`text(available)` 按在场工具分支拼行），三工具在当前作用域都不可解析时不渲染，scc 侧按配套段成员表（三成员全终态关闭才撤回、`defer` 保留）；每条配置另有独立的上下文提示配置（不注入/使用描述信息/自定义，缺省使用描述信息），与给调用方看的描述信息分离（解析顺序见 `docs/subagent-profiles.md`）；登记且 `injectAgentsMd === false` 的子代理在 `agent/created` 于 `agent.ctx.on('agent/pre-step', filter, { prepend: true })` 注册闸门，剔除 `source.kind ∈ {'agent-instructions','workspace-sidebar-instructions'}` 的消息（`reject` 原样、只改本轮准入消息），`agent/disposed` 撤销、resume 重注册；档位联动按可选服务 `ctx.get('sessionContextProfiles')` 校验 `protocolVersion === 1` 后消费（不写静态 `inject`），服务缺失/版本不匹配/指派失败降级进 `ignored` 或不可用原因，`injectAgentsMd` 在档位 `workspaceInstructionsOff` 时最终为 false；子代理详细机制见 `docs/subagent-profiles.md`。**写会话事件的工具**：`session_send` 向目标会话投递一条 user 消息（`sessionController.prompt`，queue/steer），`session_create` 只在它新建的会话里投递首轮用户消息（显式指定模型路由时另追加该会话的 `model/selection`；显式档位经 scc `setRootProfile` 写根记录），`session_worktree` 切换会话工作目录（宿主 `workingDirectory.set` 追加 `workspace-root/change`，插件不另写日志事件），`session_spawn` 经宿主 `subagents.startActivation` 启动新子代理会话并投递首条任务（不 await 结果），`session_stop` 经 `agent.cancel({ kind: 'user' })`（不传 `keepInbox`）中止当前轮并清空排队（冷子代理经 `subagents.interrupt` 兜底），并直接对 `jobs.list(sessionId)` 里 `owner === sessionId` 的 job 逐个 `jobs.kill(id, sessionId, 'session stopped')`（不判断 job 状态；已结束 job 由宿主返回 already-finished）；`session_update` 改名走 `sessionController.rename`/`sessionTitle.rename`、模型走 `agent.model.select`/`subagents.selectModel`、档位走 scc `setRootProfile`/`assign`/`release`（绝不调 `sessionController.selectModel`）；`session_read` / `session_list` / `session_status` / `session_recall` 只读；其余功能不写现有会话的事件、不改工具参数。改动面只有：宿主 `sidebar.workspaces` 注册项的 `component`、投影注册表里一个只读单元、会话行菜单槽 `sidebar.workspaces.session.menu.item` 的归属与工作树两个条目、`sidebar.panellist` 与 `main` 的配置页注册、`fileReferences.list` 一个方法的包装、客户端 `sessions.fork`（分叉继承归属）、`uiWorkspace.startSession`（无参新会话继承归属）与 `uiWorkspace.openWorkspace`（换工作区保留归属）三个方法的包装、会话头的主目录 chip（`conversation.session.header.actions`）与工作树 chip（`conversation.session.header.utilities`）、`conversation.hero.options` 的工作组标签和工作树按钮、locale 命名空间 `workspace-sidebar`、localStorage 五个键（侧栏宽度、视图状态、空项目过滤、异常中止已读、已完成已读），外加**只读**宿主键 `dsh.conversation.<sessionId>`（草稿）、`dsh.sessions.current`（仅工作树标记兼容兜底，写绑定读本页 `retainedBy.mainView`）与 `dsh.layout.widths`（0.3.0 侧栏宽度存档，挂载恢复时优先于插件键）。崩溃时 error boundary 把浏览区回退成宿主原件，不影响其余 UI。各会话工具按可选服务 `ctx.get('tools')` 注册（固定顺序 `session_recall` → `session_list` → `session_status` → `session_send` → `session_worktree` → `session_create` → `session_spawn` → `session_read` → `session_stop` → `session_update`，`tools` 缺失时诊断列出全部 10 名）：`session_recall` / `session_list` / `session_status` / `session_read` 只读；`session_list` 摘要固定 7 字段（含四态与 `pending_input`，默认不含子代理与归档，`include_subagents` 可列、无 `detail`），状态口径与完整 `SessionInfo` 在 `src/host/session-info.ts`（`waiting`/`running`/`idle`/`cold`；`pending_input` 来自 `typertGateway.getPendingRemoteEvents`；`running_jobs` 按 `jobs.list` 的 `owner === sessionId` 过滤；冷投影走 `sessionProjections.getProjectionsFromCache`，仅无该方法时回退 `sessionProjectionCache.cachedSnapshot`）；`session_status` 按字面 id 返回完整 `SessionInfo`；`session_send` 调宿主 `sessionController.prompt` 向另一个已存在的主会话投递消息（默认 steer、可 queue），按本进程内存里的滑动窗口限流（配置在「工作台配置 → 会话与消息」），拒绝自发自收与已归档目标；`session_create` 调宿主 `sessionController.create` 建会话、用本插件运行时写工作组绑定，只接受已注册工作区或已有工作组，必须带首条提示词，可选显式模型路由（创建前经 `llm` 校验，创建后经 `agent.model.select` 写入该会话的模型选择）与 `context_profile`（创建前预检 scc 协议 v1 与 `setRootProfile` 且 id 在目录中，创建后、绑定前写入，不改工作区默认档位）；`session_spawn` 调宿主 `subagents` 服务创建本地 spawn 子代理、按具名配置/参数解析生效值、经 scc 服务指派档位（可选），失败回滚登记与档位；`session_stop` 停当前轮并清队列（`agent.cancel({kind:'user'})` 不带 `keepInbox`，冷子代理走 `subagents.interrupt`），并直接对 `jobs.list(sessionId)` 里 `owner === sessionId` 的 job 逐个 `jobs.kill`（不判断 job 状态）；`timeout_ms` 内等 `whenIdle`，缺方法时轮询；`session_update` 预检不写（冷根会话改模型时的恢复加载除外）、按 title → model → context_profile 应用、部分失败报错写明已应用项，模型只写目标会话；`session_status` / `session_stop` / `session_update` 返回同一套完整 `SessionInfo`；档位服务读取与目录渲染抽在 `src/host/profile-catalog.ts`（与 `session_spawn` 共用）；工具都**不按 `origin` 拦截**，子代理也能调用（委派仍走 subagent / workflow）；`session_worktree` 与 `session_create` 的 `worktree` 参数共用一个迁移例程（git 全部由本包直接跑，不依赖 `ctx.worktrees`）。

## 模块文档

| 模块 | 范围 | 文档 | 何时读 |
|---|---|---|---|
| 侧栏浏览区（fork） | `src/client/index.ts`、`src/client/{rows,tree,stores,drafts,aborts,completions,hide-empty,menu-open,contract,vendor}/`、`src/client/width-preference.ts`、`src/client/WorkspacePicker.tsx`、`src/client/WorkspacePicker.module.css`、`src/client/path-suffix.ts`、`src/activity.ts`、`src/host/activity.ts`、`upstream.json`、`scripts/upstream-check.mjs`、`tests/{group-status,session-recency,drafts,aborts,completions,hide-empty,menu-open,sidebar-width}.test.mjs` | `docs/sidebar-fork.md` | 改排序/筛选/空项目过滤/折叠汇总/行时间/悬停冻结/草稿/异常中止/滚动、工作区选择器，或跟进上游 fork 时 |
| 工作组 | `src/host/{profiles,state-store,prompt,runtime,routes,reference-index,reference-completion,instructions}.ts`（指令补充实现拆在 `src/host/instructions/`）、`src/client/profiles/`（含 `WorktreeChip` / `WorktreeDialog` / `WorktreeMenuEntry` / `worktree-ui` / `worktree-pending` / `worktree-pending-hook` / `MainDirChip` / `workspace-adopt` / `adopt` / `unbinding` / `main-dir` / `profiles-dialog-model` / `worktree-dialog-model`）、`src/client/ui/`（带筛选下拉的公共组件 `FilterSelect` 与纯函数 `filter-select.ts`）、`tests/{profiles,profile-runtime,profiles-paths,state-store,reference-completion,fork-inherit,start-inherit,binding-settle,hero-workgroup-chip,profiles-quiet-refresh,workspace-adopt,profiles-dialog,worktree-dialog,host-instructions,filter-select}.test.mjs` | `docs/workgroups.md` | 改工作组绑定/提示注入/可写根/`@` 补全/附加目录 `AGENTS.md` 补充/配置面板/HTTP 面/分叉继承/新会话继承/跨页面绑定自愈/worktree 记录、对话框与待创建意图、配置面板里的下拉控件时 |
| 快速归档 | `src/host/archive.ts`、`src/host/routes.ts` 的 `archive` 动作、`src/client/archive/`、`src/client/index.ts` 的菜单贡献、`src/client/rows/WorkspaceBrowser.tsx` 的标题栏「管理项目」菜单、`tests/{host-archive,client-archive}.test.mjs` | `docs/quick-archive.md` | 改归档阈值口径/菜单条目/批量执行/归档弹窗时 |
| 会话工具 | `src/host/recall/`、`src/host/session-list.ts`、`src/host/session-info*.ts`（类型/归一化/读取与构建）、`src/host/session-status.ts`、`src/host/session-stop*.ts`（参数/等待/主工具）、`src/host/session-update*.ts`（参数/预检/主工具）、`src/host/session-send.ts`、`src/host/send-limiter.ts`、`src/host/session-create*.ts`（类型/schema/参数/预检/主工具）、`src/host/session-read.ts`、`src/host/session-read-model.ts`、`src/host/subagent-create*.ts`（参数解析/schema/类型/字段/预检/主工具）、`src/host/session-host.ts`（共用宿主访问与错误助手）、`src/host/profile-catalog.ts`（档位服务探测/摘要/目录渲染，`session_spawn`/`session_create`/`session_update` 共用）、`src/host/session-catalog.ts`（三工具共享目录 guidance：预设缓存 + 按在场工具分支拼行，段名 `workspace-mods:session-catalog`）、`src/host/session-worktree.ts`、`src/host/worktree.ts`（实现拆在 `src/host/worktree/`）、`src/worktree-config.ts`、`src/host/tool-errors.ts`、`tests/{recall,session-list,session-info,session-status,session-stop,session-update,session-send,session-create,session-catalog,session-read,subagent-create,worktree,worktree-route,worktree-config,worktree-pending}.test.mjs`、`scripts/read-session.mjs` | `docs/session-tools.md` | 改跨会话召回、会话列表与统一状态、状态查询、停止、修改（标题/模型/档位）、会话间发送、限流、创建会话、读取会话（`session_read`）、创建子代理（`session_spawn`）、worktree 迁移/配置/清理、首轮投递、错误码或会话记录解码脚本时 |
| 子代理 | `src/subagent-config.ts`、`src/host/subagent-context.ts`（两个运行时上下文、AGENTS.md 闸门与 Host 接线）、`src/host/subagent-options.ts`、`src/host/runtime.ts` 的子代理登记、`src/client/config/` 的子代理页签（`SubagentPanel.tsx`）、`tests/{subagent-config,subagent-options,subagent-context,subagent-routes,runtime-subagents,subagent-integration}.test.mjs` | `docs/subagent-profiles.md` | 改具名子代理配置、描述信息与上下文提示、会话登记与淘汰、AGENTS.md 闸门、与 scc `sessionContextProfiles` 档位联动时 |
| 「工作台配置」配置页与显示/消息/工作树配置 | `src/display.ts`、`src/messaging.ts`、`src/worktree-config.ts`、`src/client/config/`（`ConfigPage.tsx` 页面壳 + `SubagentPanel.tsx` 子代理页签 + `ConfigControls.tsx` 公共控件 + `page-model.ts`）、`src/client/rows/WorkspaceBrowser.tsx` 的水位/时间折叠、`src/host/{profiles,routes,runtime,state-store}.ts` 的 `display`/`messaging`/`worktree`/`subagents` 配置段、`tests/{display,messaging,worktree-config,profiles,profile-runtime,state-store,config-page-model,subagent-routes,host-archive}.test.mjs` | `docs/display-config.md` | 改配置页版式/页签/草稿保存语义、默认条数与自动折叠、限流与 `session_read` 默认值、工作树配置、状态文件 v4 与迁移、快照与配置动作时 |

未列出的文件（构建 preset、locale、测试脚本、离线 harness、类型面）没有模块文档，知识都在本文档。模块局部内容出现即写进模块文档，不因「量小」暂存根；所有任务都需要的限制与警告只留根。

## 共享基础设施（vendored 副本）

五份**生成文件**（全仓一份规范源，同步渲染后随包提交；勿手改——同步会覆盖，门禁会失败）：

| 文件 | 作用 |
|---|---|
| `build/preset-kernel.mjs` | 构建 preset 的稳定内核；`build/preset.mjs` 只写本包差异（`CSS_SHEET_ORDER`、`dsws-` 前缀） |
| `src/host/connection-fence.ts` | connection 信任栅栏（路由的 `guard()` 包一层 `fenceRequest`，回退 403） |
| `src/client/tokens.module.css` | 共享字号变量块，按 `dsws-` 前缀生成（`CSS_SHEET_ORDER` 首位） |
| `tests/host-schema.mjs` | 宿主 `tools.register` 的 **output schema** 方言镜像（测试侧门禁）；本包的会话工具（`session_recall` / `session_list` / `session_status` / `session_send` / `session_stop` / `session_update` / `session_worktree` / `session_create` / `session_read` / `session_spawn`）用它做注册门禁 |
| `scripts/test-reporter-quiet.mjs` | 安静版 test reporter（`pnpm test` 默认挂它，只打失败明细 + 一行汇总） |

`tests/shared-vendored.test.mjs` 是配套门禁：头行 `@<sha256>` = 正文（LF 归一）内容哈希；CSS 里禁止 `--dsh-plugin-*` 与裸 `--fs-*` / `--font-boost`；`lib/client.js` 里只允许带 `dsws-` 前缀的名字。门禁读 `lib/` 产物，`pnpm test` 前先 `pnpm build`。

## 构建与验证

```bash
pnpm build            # tsc（出 lib/types 的 js + d.ts）→ tsdown（出 lib/index.js + lib/client.js）
pnpm run typecheck    # tsc --noEmit
node --check lib/index.js && node --check lib/client.js
pnpm test             # 默认门禁层：harness + client-artifact / host-apply / shared-vendored（读 lib/，先 build）
pnpm run test:sidebar / test:workgroups / test:archive / test:session-tools / test:subagent / test:config
                      # 模块层：直测 src/*.ts（不经 harness、不读 lib/，无需先 build），改哪个模块跑哪个
pnpm run test:all     # 全量：harness + tests/**（发版前或整仓回归时跑）
node scripts/harness.mjs   # 离线激活：物化 browser factory 并调用 apply（桩只证明模块求值与 apply 的同步部分）
```

输出收敛：`pnpm build`（tsdown `--logLevel warn`，干净构建零输出、警告与错误照常）与 `pnpm test`（安静 reporter，只打失败明细 + 一行汇总）默认安静；完整日志用 `pnpm run build:verbose` / `pnpm run test:verbose`（后者是默认门禁层的 verbose 版，全量 verbose 用 `test:all:verbose`）。

**测试分层**：默认 `pnpm test` 只跑门禁层（产物形态、Host 装配、vendored 哈希三道门禁 + harness 离线激活），模块逻辑测试不进默认层——每次 build 全跑的主要成本是 `worktree.test.mjs` 的真实 git 用例（Windows 单次 git spawn ~70ms，单文件占全量九成以上），其余模块同理；改完模块在开发期跑对应模块脚本即为验证，发版前用 `test:all` 全量兜底。模块脚本与上文「模块文档」表的对应：侧栏浏览区→`test:sidebar`、工作组→`test:workgroups`、快速归档→`test:archive`、会话工具→`test:session-tools`、子代理→`test:subagent`、「工作台配置」→`test:config`；跨模块文件在各所属模块脚本中重复列出（`profiles`/`profile-runtime`/`state-store` 归工作组与配置页、`worktree-config` 归会话工具与配置页、`subagent-routes` 归子代理与配置页、`host-archive` 归快速归档与配置页）。门禁层三文件（`client-artifact`/`host-apply`/`shared-vendored`）不归任何模块脚本，只走默认层与 `test:all`；全仓文件并集须恒等于 `tests/**/*.test.mjs`，增删测试文件时同步改对应脚本。

真机：`pnpm build` 后约 1s client HMR 自动重挂 entry（不要刷新页面），再看侧栏；渲染层行为按「真机核对」人工核对。

基线校验：构建期用 `DSH_SRC`（缺省 checkout 根见生成的 `build/preset-kernel.mjs` 里的常量）读 checkout 的 `packages/client/web/src/platform.ts`，与生成内核里钉住的 `PLATFORM_MODULES_BASELINE` 比对，不符即构建失败——DSH 升级改了模块表，这里会拦住。

**改了 `src/` 必须重新 `pnpm build`**：安装与 `client-artifact` / `harness.mjs` 加载的都是 `lib/` 产物，不是源码。

## 与官方 preset 的偏差

官方 preset（`packages/client/tsdown.client.ts`）不能直接 import（依赖 checkout 内部文件），`build/preset.mjs` 复刻其产物契约四条：client 产物调 `window.__ModuleLoader__.load({ id: <包名>, factory })`；externals = 平台基线（PLATFORM_MODULES，构建期用 DSH_SRC 对照 checkout 校验，漂移即报错）；`*.module.css` 由 lightningcss 编译成类名映射并在 factory 执行时按文件注入带 tag 的 `<style>`；Node 半边输出 `lib/index.js`、tsc 输出 `lib/types/**`。本包两条硬边界 + 沿用项：

1. **`src/client/rows/` 与上游 1:1 的结构约束**（不拆、不重命名，行为改动只限 `docs/sidebar-fork.md` 的清单）归 `docs/sidebar-fork.md`，新增行为改动要同步该清单。
2. **CSS Modules 类名模式用 `dsws-[local]`**（官方是 `[hash]_[local]`；恒等映射的 `[local]` 只在类名本身就是完整命名空间名时成立（`dsh-me-*` BEM 这类），本包类名是局部名（`sessionRow` 等），恒等会掉前缀、DOM 类名缺命名空间）。`dsws-` 前缀让类名映射可预测、选择器与 DOM 类名一一对应。
3. **样式注入经注册表按 `CSS_SHEET_ORDER` 定序**（官方是每文件独立即注）：前缀式类名让跨文件同名类坍缩为同一全局选择器（`renameInput` 在 rows 两文件同属性冲突），冲突属性的胜者由 `<style>` 顺序决定——`CSS_SHEET_ORDER` 按 tokens → Picker → Rows → Browser → ArchiveDialog → FilterSelect → HeroWorkgroupChip → MainDirChip → WorktreeChip → ProfilesDialog → WorktreeDialog → ConfigPage 排序（tokens 只定义字号变量、必须最先；归档弹窗与带筛选的下拉随后，三枚 chip 在配置对话框之前，配置页样式表最后注入）。注册表等十二张表到齐后按清单序注入（同名标签复用，正文变化时原地更新），import 链重排不会翻转视觉；新增 `*.module.css` 必须登记进清单，漏登记构建直接报错。注入顺序由 `scripts/harness.mjs` 断言。
4. 构建形态：client bundle 直接从 `src/client/index.ts` 构建（不走官方两段式 lib/types 链，sourcemap 直指 TS 源）；只实现用到的契约面（无 assets 路由、无 require.async 局部 chunk、无 bundle 纯度门）；卸载后样式残留是官方同款取舍；Node 半边 `fixedExtension: false`。
5. 本包特有：Host 半侧是会话投影 + 工作组 + 会话工具 + 子代理配置/上下文/闸门/档位消费 + 配置页快照（`lib/index.js` 自包含、不引外部依赖）；无 vendor 别名、无 require-shim、无纯函数独立产物；client bundle 大（fork 源码与 vendored 契约在包内）。

## 约定

- 全文中文；代码标识符用英文。
- **命名**：包名 `dsh-` + kebab-case；`cordis.patch.yml` 的行 id 是包名去掉 `dsh-` 前缀；`profile`（部署档案）、`preset`（模型/agent 预设）、`mode`（会话头部「模式」）是宿主已占的词，不要拿来当词根。
- **内部名字保留旧前缀**：对外包名/行 id 是 `workspace-mods`；HTTP 路由（`/workspace-mods/api/profiles`）与状态文件（`$DSH_HOME/workspace-mods.json`）已改名（旧路由只作别名保留、旧状态文件只读一次迁移）。仍保留 `workspace-sidebar` 名字的只有历史内部标识：运行时上下文 `workspace-sidebar:profiles`、指令来源 kind `workspace-sidebar-instructions`、会话投影 `workspaceSidebarActivity`、locale 命名空间 `workspace-sidebar`、历史 localStorage 键、菜单/槽位旧 id（如 `workspace-sidebar:main-dir`、`workspace-sidebar:worktree`、`workspace-sidebar:archive`、`workspace-sidebar:edit-workgroup`）与 CSS 前缀 `dsws-`——它们有历史快照/检查点/存档兼容代价且非用户可见协议，不是漏改；新建对象用 `workspace-mods:*`（如两个子代理上下文）。
- **bundle patch 的 `name` 写包名**：`@jia-tools/dsh-workspace-mods`，不要写 `./lib/index.js`；相对入口会被 loader 解析成 `file://…`，插件页的组件行只能显示模块路径，拿不到 `locale` 元数据。
- **CSS 类名空间**：fork 用 `dsws-` 前缀（`dsws-[local]` 映射，见「与官方 preset 的偏差」），不要与宿主哈希类名或其它插件混用。
- **槽位注册必须包 `ctx.slots.inject(slot, () => register)`**：裸 `register` 在冷启动（声明方尚未激活）时抛错，该 entry fiber 直接 failed；装载进运行中的页面却正常，极易误判为「热重载没问题」。本插件的会话行菜单条目按此注册。
- **代码注释规范**：类/函数级注释写「职责 + 为什么这么设计」；行内只写这一处代码读不出的单点约束和取舍；不写逐行翻译、不写「从哪拆来的/以前怎样」这类过程记录。注释过时比没有更糟——读到与代码矛盾的注释当场以代码为准修或删。行内注释同样用中文。
- 单点约束写进注释，跨文件规则写进本文档并互留锚点，同一约束不双份维护。
- **界面文案**：按钮/菜单项写**动作**（「设置工作组归属…」「配置工作组」），对话框标题写**对象名**（「工作组管理」）；长说明按句分段（`.dsws-profilesHintGroup`），句内不手写换行——JSX 的换行会被折成一个空格插进中文句子中间，排出来参差不齐。
- **产物 `lib/` 禁止入 git**（`.gitignore` 已忽略）：需要时 `pnpm build`，不提交、不放进补丁；测试/harness 加载的就是它，克隆/清理后先 build。
- 本目录是独立 git 仓库（可单独使用）；提交时机是「阶段成果自验通过」时，不要自行 push。

## 样式约定

- `*.module.css` 构建期由 `build/preset.mjs` 的 lightningcss 插件编译（pattern `dsws-[local]`，类名映射稳定且全限定；`:not()` 内的类同样映射、`:global(...)` 只放元素/属性选择器如 `html[data-input-modality]`、`[data-slot]`）。每个文件一个注入器模块，factory 求值期登记进注册表、按 `CSS_SHEET_ORDER` 定序注入带 `data-plugin-css` tag 的 `<style>`（顺序即视觉契约，见「与官方 preset 的偏差」）。
- **新增样式表的局部类名必须带域前缀**：类名映射是 `dsws-[local]`，不同文件里的同名局部类会坍缩成同一个全局选择器，胜者由 `CSS_SHEET_ORDER` 决定（本插件把配置类样式表 ProfilesDialog、WorktreeDialog、ConfigPage 排在最后）。工作组的对话框最初用了 `root`/`list`/`empty`/`rowActions`，注入后直接改掉侧栏的 `gap`、`min-width` 与列表 `max-height`，表现为工作区间距变大、标题栏按钮被挤出、列表只能单向滚。现在一律 `profiles*`；标题栏动作按钮也从 `iconButton` 改名 `headerButton`（见坑「同名类跨表共享」）。`tests/client-artifact.test.mjs` 的跨表同名断言只放行两处历史同名类（`renameInput`、`title`），新增样式表必须登记进 `CSS_SHEET_ORDER` 并跑该断言。
- **对话框一律用宿主 `ui-primitives` 的 `Modal`**（本地副本，同步自根 `_docs/dsh-web-ui.md` 2.7）：标题、关闭钮、说明段（`description`）、footer 四个座位都由组件提供，**不要 `headless` 自绘 header/关闭钮**。几何：卡片 `width:min(380px,100%)` / `padding:0 0 24px` / `gap:20px` / `radius-panel` / `bg-layer-2` / `elevation-prominent`；header `padding:22px 24px 12px`（高 58px、标题 16/24/500、关闭钮 28×28 `label-secondary`）；description 14/22 `label-primary` + `padding:0 24px`；body `padding:0 24px`（紧跟 header 时 `margin-top:8px`、有 description 时 20）；footer `flex-end / gap:8px / padding:0 24px`，卡片底部自带 24px；**footer 槽里的 `Button` 非必要不传 `size`**（用组件默认档），也不用 `className` 给页脚按钮定宽/高（如 `min-width` 下限）——同一弹窗页脚按钮尺寸必须一致（如「新建工作组」曾误带 `size="sm"` 与编辑态「取消 / 保存」高矮不一），紧凑尺寸只留给行内小按钮。加宽用双类名 `min(440px,100%)`（宿主先例 `RiskConfirmation`）+ `max-height:100%` + `overflow:hidden`，滚动交给 `contentClassName`。**正文不要再套带左右内边距的卡片**（24px 会变成 34–36px，观感立刻偏离宿主）；正文块间距统一 12px（宿主在 8–16 之间取值：列表到其后的错误/状态 8、主体段之间 16）、字段内「标签 → 控件」6px，不给单块再叠 `margin-top`；列表 13/20 `label-primary` + `padding-left:18px` + 允许换行（宿主归档确认框同款）、状态行 12/18 `label-secondary`、错误 12/18 错误色、简单输入优先用 `Input`（32 高 / 14-22 / `bg-layer-1` / `radius-md`，`className` 落在包裹层上）、数字输入用 `type=text` + `inputMode=numeric`、初始焦点用 `data-modal-autofocus`。
- **宿主 Modal 卡片固定 380px**（ui-primitives 的 `.dialog { width: min(380px,100%) }`，且 `overflow: hidden`）：内容更宽时不要给内容设 `min-width`（会被裁掉），而是经 `className` 传一条双类名规则（`.profilesModal.profilesModal`）提高特异性加宽卡片；双类名是为了不依赖宿主样式表与插件样式表的注入先后。
- **唯一来源是宿主设计 token**：新增样式一律 `var(--dsw-*)`，不抄宿主 hex、不写死几何值。
- **需要筛选的长列表/动态目录下拉用公共组件 `src/client/ui/FilterSelect.tsx`**（不要用原生 `<select>` 顶替需要搜索的长列表，也不要等宿主升级）；**配置页全部下拉豁免**：含子代理的预设/提供方/模型/思考等级/档位目录与读取模式、注入开关、身份模式等，统一用原生 `<select>`（页面不需要搜索，无障碍与键盘行为更稳；先例 `ConfigControls.tsx` 的 `SelectControl` 与 `docs/display-config.md`）：运行基线 `0.2.2-rc.5` 的 `ui-primitives` 没有 Select / Combobox，`Menu` 的 `search` 筛选属性从 `0.2.3-alpha.1` 才有，所以卡片壳用基线里就有的 `MenuSurface`（宿主菜单材质 + macOS backing）、外部点击用 `useDismissOnOutsidePointer`，坐标由 `filter-select.ts` 的 `placeFilterCard` 按触发器与视口几何算成 `position: fixed`，浮层必须 `createPortal` 到 `document.body`（宿主 `Modal` 的卡片是 `overflow: hidden`，留在对话框里的浮层会被裁掉），`z-index` 取宿主菜单浮层同值 1100（Modal 是 1000）。定位是「先量后放 + 同值 bail」，滚轮/缩放时每次都量、坐标不变就不提交新对象——漏掉 bail 会变成「setState → 重渲染 → 再量」的循环。键盘/ARIA 是 combobox 模式（焦点全程在筛选框、`aria-activedescendant` 指向高亮行、Escape 只收浮层且 `preventDefault` 让外面的 Modal 不接管）。
- **字号响应规则**：小字号只有四档，按信息层级取、不照抄宿主 px——11 = 角标/计数/代码片段/标签胶囊（最小档）；12 = 辅助说明与元信息（描述、提示、状态行、工具名、分组标题、时间）；13 = 正文与行标题；14 = 输入框/按钮文字。字号与固定 `line-height` 只写 `var(--dsws-fs-N, Npx)` 与 `calc(Npx + var(--dsws-font-boost, 0px))`；变量块是**生成文件** `src/client/tokens.module.css`（规范源在根仓 `_shared/css/tokens.css`，同步时加 `dsws-` 前缀；`CSS_SHEET_ORDER` 里必须排第一，供其余样式表引用）。14/15px 与上游逐值一致；非标准字号下按用户设置缩放，这是相对上游的有意偏差。完整变量块（本地副本，同步自根 `_docs/dsh-web-ui.md` 2.0）：

  ```css
  body {
    --dsws-font-boost: max(0px, calc(var(--dsh-content-font-size, 14px) - 15px));
    --dsws-fs-11: min(var(--dsh-content-font-size, 14px), calc(11px + var(--dsws-font-boost)));
    --dsws-fs-12: min(var(--dsh-content-font-size, 14px), calc(12px + var(--dsws-font-boost)));
    --dsws-fs-13: min(var(--dsh-content-font-size, 14px), calc(13px + var(--dsws-font-boost)));
    --dsws-fs-14: min(var(--dsh-content-font-size, 14px), calc(14px + var(--dsws-font-boost)));
  }
  ```

  `happy-dom` 不解析 `min()`：结构断言测试要把 `--dsws-fs-*` 覆盖成设计值。
- **实心状态色块的前景**用 `--dsw-alias-bg-layer-3`（随主题翻转）；写 `#fff` 深色主题下会错。
- **胶囊与圆点必须配 `corner-shape: round`**：宿主给所有元素套了 `superellipse(1.5)`，不退出会把 pill 方化、圆点变超椭圆（宿主 spec 只扫 `packages/`，插件不在覆盖内）。
- client 插件自身 cordis inject：`['slots', 'uiWorkspace', 'locale', 'contextMenus']`（`uiWorkspace` 供工作组新建会话在会话成为主视图之前拿到 id，见 `contract/slots.ts` 的 `OpenWorkspace`；`contextMenus` 是菜单注册表——工作区行与工作组行的菜单贡献都注册在它上面，缺了它 apply 不跑、工作组行的「...」按钮也不出现；`layout` 不进静态 inject，配置页关闭动作经 `ctx.inject(['layout'], ...)` 动态捕获可选服务，无 layout 时不传 `closePanel`、页头不渲染关闭钮）；`package.json` 的 `dsh.client.inject` 另列 13 个宿主 client 包（与 fork 基线的上游 `ui-workspace` 清单同值，含 `@deepseek-ai/dsh-client-ui-context-menu`；上游 rc.3 起多列了 `@deepseek-ai/dsh-client-ui-session-status`，本包未跟），是包名边（informational），只驱动这些包 factory 的到达/预取顺序，不做 cordis 组合、不提供服务注入——fork 的值依赖只有平台种子（`tests/client-artifact.test.mjs` 钉的 externals 五行，比 fork 基线多一条 `react-dom`——带筛选下拉的浮层用它的 `createPortal`），契约面是 `src/client/contract/` 的源码副本与 type-only import，运行时不 require 这些包的 `./client` 导出。

## Client bundle 模块表（require 面）

client bundle 里 `require` 能拿到什么由三层决定（核对来源：宿主 checkout）：

1. **平台种子表**（静态，所有 bundle 相同）：`PLATFORM_MODULES`（`packages/client/web/src/platform.ts`，11 项：react / react/jsx-runtime / react-dom / react-dom/client / `@deepseek-ai/cordis` / zod / `@tanstack/react-virtual` / dsh-client-store / ui-slots / **ui-primitives** / dockkit）。require 第一跳命中种子表，与插件自己的 `dsh.client` 声明无关。
2. **graph 行**（动态）：声明了 `dsh.client`（`platform:'web'`）且有 `exports["./client"]` 的包各占一行（`<pkg>` 与 `<pkg>/client` 同键）。要稳定 require 另一个包，把它列进 `dsh.client.external`——Host 据此拓扑排序让依赖 factory 先到（自指与环直接报错）；未到达的 require 抛 `missed the module table`。本插件的 fork 不 require 其它 graph 行的导出（契约面是 `src/client/contract/` 等源码副本与 type-only import，产物 externals 只有平台种子）；`dsh.client.inject` 另列的 13 个宿主 client 包只是包名边（informational），仅驱动其 factory 的到达/预取顺序，不做 cordis 组合、不提供服务注入——服务注入只看 client 入口自己的 `export const inject = ['slots', 'uiWorkspace', 'locale', 'contextMenus']` 与运行时 `ctx.inject`；运行时另经 `ctx.inject(['sessions'])` 包分叉入口、`ctx.inject(['uiWorkspace','workspaces','sessions'])` 装两个导航包装。服务缺失时静默跳过。
3. 包内局部 chunk：`require.async('./client.x.js')`（未用）。

坑：宿主包自己的依赖（`clsx` 等）不在表内，require 不到——所以有 `vendor/`；声明 `dsh.client` 但没构建产物 → Host 启动报 `client bundle not found; run pnpm run build before launch`；诊断入口 `window.__DSH_BOOT__` 与浏览器页面控制台。

> ⚠️ **内联 type 绑定的 import 会被 rolldown 保留语句**
> 症状：产物残留模块表外的裸 `require("@deepseek-ai/...")`，激活时抛 `missed the module table`（esbuild 会连 require 一起删，rolldown 保留语句）。
> 根因：`import { type X } from '...'`（绑定全 type、但语句不是 `import type`）——rolldown 擦除绑定、保留语句本身，输出裸 require。
> 正解：全 type 绑定的 import 一律写 `import type { ... }`；`tests/client-artifact.test.mjs` 的纯度断言（模块表外的 @deepseek-ai require 面为空）是守护。

## 装载、安装与热重载

- 安装：`plugin_manager` 的 `install_bundle` 指向本目录；profile 里装成 `link:`（junction），`pnpm build` 后 `lib/` 即被加载的产物。**不要手改 profile**（不往 profile 的 `node_modules` 拷文件，不改 profile 的 `package.json` / `cordis.patch.yml`），装载、卸载、更新一律走 `install_bundle` / `remove_bundle`。同版本重复安装返回 `already-installed`，更新先 `remove_bundle` 再 `install_bundle`（或先改 version）。安装结果以返回里的 **`application: applied`** 为准。
- **Windows pnpm junction 坑**：junction 目标可能被拼坏（`profileDir\D:\...`）；删掉悬空 junction 重建指向本目录即可。
- **client bundle 改动有 HMR**：桌面每 500ms stat-poll `lib/client.js`，`pnpm build` 后约 1s 自动重挂 entry，**不要刷新页面**（刷新会绕过 HMR 重挂，且可能把 DSH 刷崩）；HMR 不 watch `src/`，所以仍必须先 build。
- **Host 改动不会自动热更**：`chokidar` 忽略 `node_modules` 里的 link 包，必须用 `plugin_manager` 的 `set_plugin` 对 `include:workspace-mods` 关→开（`enabled:false` 再 `true`）；`application: applied` 且 `list_plugins` 的 `fiberPhase` 回 `active` 才算新 Host 已加载。只 build 不重载 = 验证到旧代码。
- ⚠️ **控制台的 `duplicate factory registration` 是 throw，不是提示**：连续 build 时页面控制台会出现 `client-modules: duplicate factory registration for "@jia-tools/dsh-workspace-mods" (bundle executed twice without invalidate?)`。该报错来自同 id 已注册时的直接 `throw`（`packages/client/modules/src/client/system.ts`）：第二次执行不会再注册 factory，旧 factory 仍在、新 bundle 未注册。先确认 reload 是否先 invalidate，再判新行为是否生效——「新行为仍即时生效」**需真机复验**。
- **client 插件必须导出 `inject`**：漏掉时该 entry 激活失败，web-boot 审计逐条点名（非 required 条目只 warning，页面照常起）。真正回滚 profile 的是桌面崩溃恢复对话框的「禁用第三方插件」→ `sanitizeProfile`：把 `cordis.patch.yml` 移作 `.bak-<ts>`、`dsh.profile.bundles` 重置为官方集。

## 真机核对

- 渲染层核对按 `.dsws-` 前缀定位插件节点；只验行为与 DOM 状态，不拿 `window.__DSH_BOOT__.entries` 当装载判据（那是页面初装快照，只含官方行）。
- `pnpm build` 后等 client HMR 重挂（约 1s），**不刷新页面**；Host 侧改动先按「装载、安装与热重载」用 `set_plugin` 关→开。
- 各模块的观察锚点与已实测项分别在 `docs/sidebar-fork.md`、`docs/workgroups.md` 的「真机核对」节；新增锚点必须可 grep、唯一、稳定。

## 坑

> ⚠️ **新样式表的裸局部类名会跨表覆盖 fork 的宿主类**
> 症状：装上工作组后，工作区间距变大、标题栏按钮消失、列表高度被砍且只能单向滚动。
> 根因：类名映射是 `dsws-[local]`，新表的 `root`/`list`/`empty`/`rowActions` 与 fork 同名局部类坍缩成同一全局选择器；本表最后注入，冲突属性全由它胜出。
> 正解：局部类一律带域前缀（`profiles*`），对话框另用双类名加宽 Modal；`tests/client-artifact.test.mjs` 的跨表同名断言是守护，只放行 `renameInput`/`title`。

> ⚠️ **同名类跨表共享时，后注入的表只覆盖它自己写了的属性**
> 症状：标题栏动作簇第一个按钮的图标只剩右半。
> 根因：标题栏与行内按钮共用 `dsws-iconButton`；行内那份带 `margin: -4px`，标题栏表后注入只改宽高、没重置边距；动作簇 `max-width` 还停在两按钮时代的 60px。
> 正解：标题栏按钮独立命名 `headerButton`，动作簇 `max-width` = 内容宽 `calc(3 * 28px)`（按钮之间零 gap）；核对 `.dsws-headerActions` 的 `clientWidth === scrollWidth === 84`、按钮中心间距 28。

> ⚠️ **宿主的折叠/重开会把侧栏宽度写回契约默认值**
> 症状：把侧栏拖宽后折叠一次再展开，宽度掉回默认值；此后重载、重启都停在窄宽度。
> 根因：layout store 的 `toggleSidebar` 约定「关掉就忘掉拖拽宽度」，重开时把 `sidebar` 写回 `SIDEBAR_DEFAULT`；持久化若把所有正向变化都当用户拖拽，这次默认值就覆盖了存档。0.3.0 虽然自己持久化宽度（`dsh.layout.widths`），折叠时把它写成 0、重开同样写回默认值，所以这条两版都成立；两个存档的取值顺序见 `docs/sidebar-fork.md`「侧栏宽度」。
> 正解：宽度 0 只记「关着」，重开后的第一个正向宽度视为默认值、换回记住的宽度（`persistSidebarWidth` 的 `closed`/`remembered`）；核对：拖宽后收起→展开宽度不变、`dsh-workspace-sidebar:sidebar-width` 仍为拖出来的值。

> ⚠️ **类名映射不排序会破坏可重复构建**
> 症状：同一份 `src` 连续 build，`lib/client.js` 每次哈希不同，diff 只有 classMap 键序。
> 根因：lightningcss 的 `exports` 是哈希表迭代序，进程间不稳定，直接序列化进 bundle。
> 正解：`build/preset.mjs` 按键排序（内核里实现）；`tests/client-artifact.test.mjs` 断言各张表的键升序。

> ⚠️ **注释里的控制字符会静默混入源码**
> 症状：以 `\a` 开头的文本被写成单个反斜杠加 a（BEL 不可见），grep 与肉眼都难发现。
> 根因：誊写转义时把 `\a` 当成合法转义。
> 正解：改注释后全仓扫 `[\x00-\x08\x0b\x0c\x0e-\x1f]`；注释只写普通文本。

> ⚠️ **worktree 全部由本包自己跑 git，不依赖上游 worktree 包**
> 症状：会话迁进 worktree 后 `git commit` 被沙箱拒绝；或担心卸载 `@deepseek-ai/dsh-experimental-worktree` 会让功能失效。
> 根因：创建/切换/清理都由 `host/worktree.ts` 用 Host 进程的 git 完成；池目录与子仓库深度来自本插件配置（默认 `.worktrees` / 3 层，见 `src/worktree-config.ts`），与上游包无关。`WORKTREE_UNAVAILABLE` 现在只在 `workingDirectory` 服务缺失时出现。提交仍走工具沙箱：worktree 的 `.git` 在检出目录之外，`workspace-write` 下若不在可写根里会被拒绝。
> 正解：不需要安装上游包；需要提交时由用户提权；别把创建工作改回 `ctx.worktrees.create`——会丢掉复用分支、目录编码、子仓库跟随与归档清理的自洽性。

> **worktree 记录只认本插件建的检出**
> 症状：用 forge 面板建的 worktree 不显示在会话顶部 chip、hero 按钮与对话框里。
> 根因：状态来自 `workspace-mods.json` 的 `worktrees` 段（本插件写），不读上游的 `plugin:worktree/created`（读那条记录要 import 宿主运行时包，破坏 `lib/index.js` 自包含）。
> 正解：两套记录各自显示；文档写明「装了 forge bundle 时二选一」。迁移后记录与 `workingDirectory` 投影不一致时（例如手动 `cd`）以记录为准，迁回仍是回到记录的 `source`。

> ⚠️ **跨仓库进 worktree 会让宿主重发根 AGENTS.md：只有主目录检出才许切 cwd**
> 症状：会话本来在 web 工作区，给 server 仓库进了 worktree 之后，上下文里客户端的 `AGENTS.md` 被换成服务端的（宿主的 `agent-instructions` 发一条 `replace`），并多一条 `working-directory` 变更通知。
> 根因：宿主 baseline identity 只含 `path.relative(cwd, projectRoot)`（checkout `packages/context/agent-instructions/src/config.ts`），跨仓库切换时两边都是空串，宿主认为「还是同一个项目、只是 AGENTS.md 内容变了」，于是之后每次 pre-step 的 reconcile 都按新内容 replace。这不是本插件注入的，插件侧也没有合法手段阻止（过滤消息会让宿主记账后模型永久看不到）。
> 正解：只有**主目录**（绑定工作组时是绑定记录里的会话主目录，缺失或失效只在读取时回落组默认主目录；未绑定时取所属工作区，再退 `header.cwd`，不取可变投影）的检出才 `workingDirectory.set`，其余源目录只登记为附加检出（可写根 + `@` 补全，cwd 不动）。同仓库内切换内容相同不会触发；跨仓库进入也不再触发。机制与取舍见 `docs/session-tools.md`「`session_worktree`」。

> ⚠️ **子仓库检出直接落在父检出里，目标位置已有内容就只记失败**
> 症状：给多仓库项目建检出后，父检出里的子项目目录是空的；或子仓库出现在「没建成」明细里。
> 根因：`git worktree` 只检出自己仓库跟踪的文件，子目录里的独立仓库不会出现在父检出里。本插件按源树相对路径（即原目录名）把子仓库直接检出到父检出里——不用 junction：链接跨卷、权限不足、已存在同名目录都会失败，且多一层间接。目标位置被父仓库跟踪成非空目录、或同一分支已在别处检出时 git 会拒绝。
> 正解：父检出照常保留，失败进 `worktreeResult.failures`；把子项目目录从父仓库跟踪里去掉（或加进 `.gitignore`）后重建。父子目录同时选中直接报 `WORKTREE_OVERLAP`（子仓库已随父检出建出，只选父目录即可）。

> ⚠️ **`set_plugin` 关→开后可能留下多份 runtime，各写各的同一份状态文件**
> 症状：改完 Host 代码 `set_plugin` 关→开（返回 `application: applied`）之后，同一个会话的运行时上下文能看到完整工作组目录表，但 `session_worktree` 报「源目录不在该会话可用的目录里；可用目录：<工作区>」；`GET /workspace-mods/api/profiles` 的快照 `sessions`/`resolved` 正常，但快照 `worktrees` 段缺少刚由工具写进文件的记录（文件里有、快照没有）。多次关→开后症状时好时坏。
> 根因（已实证到「文件与内存分裂」）：启停没有让旧 fiber 全部退场，HTTP 路由与 `tools.register` 落在不同实例上——客户端 POST 绑定写路由实例的 store，工具写工具实例的 store，两边各自 `persistNow()` 覆盖同一文件；因此「绑定在」「工具看不到」可以同时成立。
> 正解：store 读状态前按文件戳跟盘、写操作前强制跟盘（`docs/workgroups.md`「状态文件是多实例共享的真源」，验证在 `tests/state-store.test.mjs`），所以上面的症状只在两个实例几乎同时写、或跟盘读失败时才会出现——跟盘只保证「读得到」，不保证「写不丢」。**不要靠连续 `set_plugin` 快速切换来修复**，那只会叠加实例；彻底退场用 `remove_bundle` + `install_bundle`，或重启桌面；恢复后核对：快照 `sessions` 与 `mainDirs` 覆盖同一批有效绑定，存活目标会话在 `resolved` 有 `profileId`、工具写出的 `worktrees` 记录在快照里可见。核对入口：页面内 `fetch('/workspace-mods/api/profiles')`（直接 HTTP 会被 connection 栅栏回 401）。

> ⚠️ **worktree 的 git 一律异步跑，不同步阻塞 Host**
> 症状：打开 Git 工作树对话框、建检出或归档清理时，整个 Host 卡住一到数秒（所有会话的流式输出一起停）。
> 根因：`execFileSync` 在事件循环上同步等子进程；多仓库目录每条要跑两个 `git`，Windows 上起一个进程就要几十毫秒，十个子仓库的对话框实测同步阻塞约 1.7 秒。
> 正解：`host/worktree.ts` 的 git 调用全部走异步 `execFile`，对话框的目录探测按 8 路并发；新增 git 调用不要用 `*Sync` 版本。

> ⚠️ **设置切换会把侧栏行时间刷成「刚刚」**
> 症状：没发消息，只在会话头部切换模型（或权限预设/沙箱等设置），侧栏行时间跳成此刻并排到最前。
> 根因：宿主每次设置切换都往会话日志追加一条事件（`model/selection` 等），`workspaceSidebarActivity` 投影的簿记黑名单未列入时按事件时间推进 `lastEventAt`，客户端取它与宿主 `updatedAt` 的较大值。
> 正解：翻转为白名单——只有回合执行面事件推进时间（名单与理由见 `docs/sidebar-fork.md`「会话时间」节），未分类的新事件默认不推进；`stateVersion` 升版洗掉旧 checkpoint 的虚高值。验证：`tests/session-recency.test.mjs` 的 settings/whitelist 用例 + 真机锚点「行时间不计设置切换」。

> ⚠️ **行菜单打开态的钩子两版宿主各给一个，缺失那侧首帧抛错静默回退原版**
> 症状：插件显示已启用、`include:workspace-mods` 也是 active，会话行菜单项与 hero chip 都在，但侧栏仍是宿主原版——没有名称筛选框、没有「折叠全部」/「管理项目」按钮。0.3.0 桌面配旧 fork、0.2.2 桌面配只按 0.3.0 适配的新 fork，两种错配都长这样。
> 根因：`sidebar.workspaces` 注入面在 0.2.2 只发 `contextMenuTarget`（当前打开的目标对象）、0.3.0 只发 `contextMenuOpener`（触发元素 id）；分叉拿不存在的那个钩子当函数调用，行渲染首帧抛 `TypeError`，被换组件外层的 error boundary 兜住并**静默回退宿主原件**（只打一条 `console.warn`）。
> 正解：双兼容——运行时看在场的钩子：有 `useContextMenuOpener` 按触发元素 id 判（行手势、`getTriggerProps` 第三参与 `contextMenu.button` 的 `opener` 共用同一个 `useId()`），没有则回退 `useContextMenuTarget` 按目标对象判等；`contextMenu.button` 的 `className` 与 `size: 'row'`/`opener` 双传，两版各取所需、多传的被解构忽略。机制与取舍见 `docs/sidebar-fork.md`「行菜单打开态」；验证：两版桌面上侧栏头部都出现筛选框与三枚动作按钮，控制台没有 `shadow failed`。

## 全局文件（模块之外）

| 文件 | 职责 |
|---|---|
| `src/index.ts` | Host 装配：`inject: ['sessionProjections', 'systemPrompt', 'sandboxPolicy']`；投影注册（失败只打 warning，客户端回退 `updatedAt`）、运行时上下文注入、`agent/created`·`agent/disposed`·`system-prompt/assemble` 刷新钩子（`agent/created` 另标记补全索引陈旧、按登记决定是否挂子代理闸门，assemble 前先处理已消失的 worktree 检出）、`workspace/session-archived` 的检出清理、配置路由注册（`/workspace-mods/api/profiles` 与旧 `/workspace-sidebar/api/profiles` 别名共用一个 handler）、`fileReferences` 的动态 inject 与补全包装、`session/event` 的 `tool/result` 标记索引陈旧、附加目录指令的触碰记账与 `agent/pre-step` 折叠、两个子代理运行时上下文（`workspace-mods:subagent-identity` / `workspace-mods:subagent-profile`，order 取 `getContextOrder('SUBAGENT_DELEGATION')` 后 +1/+2）与闸门注册/撤销、`session_recall` / `session_list` / `session_status` / `session_send` / `session_worktree` / `session_create` / `session_spawn` / `session_read` / `session_stop` / `session_update` 全部会话工具的注册（`tools` 缺失时诊断列出这 10 个名字；`session_send` 的限流器在 `apply` 里创建、配置现取 `runtime.state().messaging`；`session_read` 的默认模式/条数同取 `runtime.state().messaging`；`session_worktree` 与 `session_create` 的 worktree 参数共用 `host/worktree.ts` 的同一例程，git 全部由本包直接跑；`session_spawn` 的登记/回滚接 `runtime` 的子代理登记写入口；`session_status`/`session_stop`/`session_update` 只用注入的 `host.get` 现取可选服务） |
| `package.json` | 包元数据、`dsh.client` 声明、依赖与脚本 |
| `locale/*.json` + `icon.svg` | 插件管理页的展示元数据（`meta.title` / `meta.description` / 图标）；**界面文案不在这里**：fork 自己的少量文案在 `src/client/index.ts` 的 `FILTER_NS` 字典（筛选、折叠全部、草稿、后台/中止状态），工作组面板与标题栏按钮的中文文案直接写在 `src/client/profiles/*.tsx` 与 `rows/WorkspaceBrowser.tsx` 里（只有中文） |
| `build/` | 本地构建 preset：`preset.mjs`（复刻官方产物契约）+ `tsdown.config.mjs`（配置桥）+ `build.mjs`（编排 tsc → tsdown） |
| `src/ambient.d.ts` / `src/css-modules.d.ts` | 宿主包最小类型面（镜像 checkout 形状，未消费的成员不写）与 `*.module.css` 的类名映射类型 |
| `tests/client-artifact.test.mjs` | `lib/client.js` 静态形态：factory 注册、externals 面（五行：react、react/jsx-runtime、react-dom、store、primitives）、CSS-modules 注入器（十一张有类名的表：Picker/Rows/Browser/ArchiveDialog/FilterSelect/HeroWorkgroupChip/MainDirChip/WorktreeChip/ProfilesDialog/WorktreeDialog/ConfigPage；tokens 表由 harness 连它一起断言成十二张）、`dsws-` 类名映射、`configPage*` 类名与 `configSection` 已消失、配置页锚点（`data-config-page`、`data-tab`、`data-dirty`、`data-field`、`display.visibleLimit`、`messaging.readMode`、`worktree.directory`、`subagents.item.`）、客户端只调用新路由与旧配置槽字符串不再出现、换组件/错误边界/nudge/宽度持久化断言；inject/apply 的功能面在 harness.mjs |
| `tests/host-apply.test.mjs` | `src/index.ts` 的 Host 装配面：`apply` 不抛、`fileReferences.list` 包装装上并还原、未绑定会话不受影响、会话创建与工具结果只标记索引陈旧（旧值先答、后台重建）、服务缺失时静默跳过、附加目录指令的 pre-step 接线（折进本步批次、reject 不消费）、会话工具的注册与卸载、子代理上下文与闸门接线（另见 `subagent-integration.test.mjs`）、worktree 的检出消失（主检出没了降级为「只有附加检出」并留提示、附加检出消失只摘记录）与归档清理接线（假 ctx + 临时 `DSH_HOME`） |
| `tests/recall.test.mjs` / `tests/session-list.test.mjs` / `tests/session-send.test.mjs` / `tests/session-create.test.mjs` / `tests/worktree.test.mjs` | 会话工具：召回的作用域/预算/回退，列表的过滤/状态/分页，发送的来源头/mode/限流/拒绝，创建的目标准入、绑定、首轮投递与失败回执，worktree 的源目录选择（单源默认只取会话主目录，内部批量默认每个 Git 仓库一条，同仓去重优先会话主目录；切 cwd 前复核本次源目录仍可用且是主目录）/目标解析（调用方/其他会话/冷会话/运行中拒绝、建检出期间开跑也拒绝）/迁移与切回已有检出/目录编码（中文直留、保留设备名、结尾点）/git 失败摘要/依赖提示/递归子仓库（默认 3 层）/归档清理（含嵌套子仓库、附加检出与同物理检出去重）/检出消失重建/退出源目录（含多检出未提交提示）/主目录才切 cwd（附加检出不动、跨源不同分支、同源换分支拒绝、附加-only 的 exit 不动 cwd、附加检出升为主检出、换主目录后旧主检出降级）/子仓库跟随与重叠拒绝/单行上下文说明/`session_worktree` 工具与 `session_create` 的 worktree 参数（假 ctx + output schema 门禁；创建、退出与清理用真实 git 仓库验证） |
| `tests/host-archive.test.mjs` / `tests/client-archive.test.mjs` | 快速归档：Host 执行面（逐条归档、失败隔离、注册表缺失、路由 `archive` 动作的校验与回包）与客户端阈值判定（纯函数，含置顶排除） |
| `tests/session-read.test.mjs` / `tests/subagent-create.test.mjs` / `tests/subagent-config.test.mjs` / `tests/subagent-options.test.mjs` / `tests/subagent-context.test.mjs` / `tests/subagent-routes.test.mjs` / `tests/runtime-subagents.test.mjs` / `tests/subagent-integration.test.mjs` | 子代理与会话读取：`session_read` 的参数/读取/等待/截断与 output schema，`session_spawn` 的参数/具名配置覆盖/预检/档位/回滚/回执，具名配置与身份模板的重读归一化/严格校验，会话登记有界淘汰与落盘，选项采集与逐类降级，闸门过滤与两个上下文文本，路由 `subagents` 动作与快照字段，`apply` 接线（上下文、闸门、会话工具） |
| `tests/config-page-model.test.mjs` | 「工作台配置」配置页纯逻辑：各页签草稿派生（工作组恒空草稿）、脏判定（归一化比较）、保存载荷与客户端校验、子代理草稿转换、下拉选项与模型路由联动，以及保存/还原/重新读取/快照跟随状态机 |
| `scripts/harness.mjs` | 离线激活：按 loader 方式加载 `lib/client.js`（React 系本地依赖，store/primitives 桩），断言 factory id、inject 列表（含 `contextMenus`）、apply 假 ctx 不抛、十二张样式表按 `CSS_SHEET_ORDER` 注入（末张 `ConfigPage.module.css`）、会话行菜单入口（归属 + worktree 两条）、`sidebar.panellist` 入口（id `workspace-mods`、order 50、label「工作台配置」、图标渲染 SVG）与 `main` 页面（key `workspace-mods`、`presentation: 'panel'`、`closePanel` 调 `selectPanel(null)`）、无 layout 服务时不传 `closePanel` 且页面仍注册、旧 `plugins.bundle.config` / `plugins.row.config` 注册已删除、菜单图标挂到宿主槽位、会话顶部主目录 chip 与 worktree chip、hero 入口注册、两条菜单贡献（工作区行 / 工作组行）的目标族与 order、分叉继承包装到 `sessions.fork` 上且分叉照常返回子会话 id、新会话继承与换区保留归属共用的服务等待面（`uiWorkspace,workspaces,sessions`，桩里服务缺失静默跳过） |

## 已知待优化

- 没有跨模块的未决重构项。未落实的核对项集中在各模块文档「已知限制」「真机核对」里标注「待实测 / 待真机核对」的条目,上游跟进决策在 `upstream.json` 的 `backlog`,不在此重复。

## 文档目录

| 文档 | 记什么 | 何时读 |
|---|---|---|
| `AGENTS.md` | 代理项目指令入口：全局边界、构建/安装/模块表/样式契约、模块索引 | 每次任务先读 |
| `docs/sidebar-fork.md` | 侧栏浏览区 fork 的机制、上游同步、组件锚点与真机口径 | 改浏览区行为、跟进上游时 |
| `docs/workgroups.md` | 工作组的数据模型、绑定/注入/可写根、配置面板与真机口径 | 改工作组任一环节时 |
| `docs/quick-archive.md` | 快速归档：菜单入口（含工作组行的 `workgroup` 目标族与标题栏「管理项目」的整栏入口）、阈值口径、Host 执行与真机口径 | 改归档/菜单条目/批量执行时 |
| `docs/session-tools.md` | 会话工具（`session_recall` / `session_list` / `session_status` / `session_stop` / `session_update` / `session_send` / `session_create` / `session_worktree` / `session_read` / `session_spawn`）的统一状态与 SessionInfo、机制、参数、错误码、安全边界与真机口径 | 改召回/列表/统一状态/状态查询/停止/修改会话/发送/创建会话/读取会话/创建子代理/worktree 迁移时 |
| `docs/subagent-profiles.md` | 子代理：具名配置（描述信息与上下文提示）与默认描述信息、`session_spawn` 覆盖/预检/回滚、会话登记（有界 500）、两个运行时上下文、AGENTS.md 闸门、与 scc `sessionContextProfiles` 档位联动、配置页子代理页签、状态 v4 数据与真机锚点 | 改子代理配置/身份/闸门/登记/档位联动时 |
| `docs/display-config.md` | 「工作台配置」全页配置页（页头/页签/卡片/页脚、草稿与保存/还原/重新读取、`sidebar.panellist` + `main` 注册）、各页签字段、状态 `workspace-mods.json` v4 与迁移、路由与快照/动作、可见行与限流规则、真机口径 | 改配置页版式或页签、默认显示/折叠规则、限流与 `session_read` 默认值、工作树配置、状态迁移时 |
| `README.md` | 面向用户：功能与用法 | 改用户可见行为后同步 |
| `locale/*.json` + `icon.svg` | 插件页展示元数据（标题/描述/图标） | 改插件列表展示时 |

## 本文档维护规则

- **核心判据**：只记代码、git log 里读不出的东西（为什么、坑、硬约束）。**过时的文档比没有更糟**——读到与代码矛盾的断言当场以代码为准修；删留只看记/不记判据，长度不是标尺。
- **记**：设计决策的「为什么」（含被否决的方案）、回归坑、跨模块/上游的同步义务、仓库不可复现的资源。**不记**：方法名与行号、数值与协议标识（归代码常量）、流水账、git log 可查的元数据（完成日期、提交哈希）、进行中的临时状态。
- **坑条目格式**：一句话断言根因（顺手优化高发项用 ⚠️ 块），下写「症状 → 根因 → 正解（+验证指针）」。
- **锚点三性**：新增的组件/类名/路径必须可 grep、唯一、稳定，写进文档前先 grep 验证。
- **知识归属**：跨插件知识（装载/热重载/模块表/设计语言）**必须**在本插件文档里有一份完整副本（本插件单独 checkout 也要能用）；本插件文档自足即可，两边冲突时以代码为准、两侧同修。通用规则留本文档，模块局部的机制/坑/锚点只进模块文档，不双份维护。
- **模块拆分判据**：模块局部内容（该模块的设计要点、坑、流程、组件表）出现即写进对应模块文档，不等根文档膨胀。**必须留根**：所有任务都需要的限制与警告（硬约束、危险区、全局坑）、跨模块契约——代理不知道自己不知道，拆出去就不会被读到。拿不准问一句「不动该模块的任务，踩到这条会不会受伤？」。模块按知识域归组（不按目录硬拆）；增删/改名模块文档时同步本节索引与范围列，索引表后的兜底声明保证「未列出=无模块文档」；模块文档自身膨胀时按同一判据递归拆子模块。
- **质量自检**（结构性改动后）：新会话只读本文档能否 (a) 构建 (b) 找到改动落点与对应模块文档 (c) 说出三个危险区（手改 profile / lib 与 build 顺序 / HMR 与 Host 重载口径） (d) 知道怎么验证；再抽查 3 个反引号锚点能 grep 命中、3 个文档指针目标存在；审查时合规（该不该出现）与事实（说得对不对）分开逐条判定，不写整体印象。
- **用户要求记录时**（「记下这点」「以后不要再犯 X」）：按上判据落位，先查重、优先并入既有条目；❌ 类内容拒记并给出替代落点；落位后回告改了哪份文件、哪一条。
- **注释规范同步**：「约定」节的代码注释规范是本文档规范的一部分，维护时同步更新，不得删弱。
- **拿不准**：先核实（读代码、diff 上游、问用户），核实后仍无代码依据才不记。
- **文档体系**：知识归属判据——任务目标/进度归活计划（若建 PLAN，收尾下放后删除它本身，不留历史任务书），通用机制归本文档，模块特定归 `docs/` 模块文档并在索引留入口，单点约束归代码注释；指针纪律——文档互指不复制，载体删除/改名/归档时 grep 全仓清指针，活文档不指向活计划章节。

### 维护决策表

| 改动类型 | 更新? | 更新什么 |
|---|---|---|
| 改 fork 行为（排序/筛选/空项目过滤/折叠汇总/时间/冻结/草稿/红点/一键已读/滚动/标题栏动作/行菜单） | 要 | `docs/sidebar-fork.md` 对应小节 + 行为改动清单 + 真机锚点 |
| 跟进上游（重 vendor 契约、合并上游修复） | 要 | 先 `pnpm upstream:check`，决策写进 `upstream.json` 的 `backlog`，再同步 `docs/sidebar-fork.md` 与真机口径 |
| 改工作组（绑定/注入/可写根/`@` 补全/附加目录 `AGENTS.md`/面板/路由/数据格式） | 要 | `docs/workgroups.md` + 本文档索引行 + README 用户口径 |
| 改快速归档（阈值口径/菜单贡献/批量执行/弹窗） | 要 | `docs/quick-archive.md` + 本文档索引行 + README 用户口径 |
| 改会话工具（召回/列表/发送/创建、限流口径；含模型可见的描述与参数说明——先过 `docs/session-tools.md`「工具定义描述规范」，改前后量 token） | 要 | `docs/session-tools.md`（限流另见 `docs/display-config.md`）+ 本文档索引行 + README 用户口径 |
| 改样式（几何/token/材质） | 要 | 本文档「样式约定」；纯数值微调不改文档 |
| 改构建 / 安装 / 热重载 / 模块表 | 要 | 本文档对应节 |
| 加、删、改名模块文档 | 要 | 本文档「模块文档」索引与范围列 + 兜底声明 + 文档目录 |
| 修 bug / 发现新坑 | 要 | 按归属进模块坑库或本文档全局坑；坑被修掉即删条目 |
| 改依赖 / 发布 / 展示元数据 | 要 | 构建与验证 / 文档目录对应节 |
| 纯重构（重命名、拆函数），行为不变 | 不要 | 仅当文档锚点失效时修锚点 |
| 读到文档与代码矛盾 | 要 | 当场以代码为准修文档 |
| 拿不准 | 先核实再定 | 读源码 / git log / 问用户；核实后仍无据才不记 |
