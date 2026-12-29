# 侧栏浏览区 fork（模块文档）

范围：`src/client/index.ts`、`src/client/{rows,tree,stores,drafts,aborts,contract,vendor}/`、`src/client/width-preference.ts`、`src/client/WorkspacePicker.tsx`、`src/client/WorkspacePicker.module.css`、`src/client/path-suffix.ts`、`src/activity.ts`、`src/host/activity.ts`、`upstream.json`、`scripts/upstream-check.mjs`、`tests/{group-status,session-recency}.test.mjs`。全局约定、构建与危险区见 `../AGENTS.md`，样式与模块表见 `build-and-styles.md`；工作组见 `workgroups.md`。

把宿主 `sidebar.workspaces` 槽的注册项**就地替换**成上游 `ui-workspace` 浏览区的 fork，并补下面的有意行为改动。`rows/` 五文件必须与上游保持 1:1 结构（方便 diff 与跟进），不按域重拆、不重命名；任何新增行为改动要同步下面的清单。

## 行为相对上游的有意改动

（`src/client/index.ts` 头注释列明，同源清单）

1. `按工作区`+`最近更新` 下工作区按区内**它自己的**会话最新时间排序（被工作组认领的会话已经画在工作组那一行下面，不抬升原工作区；只被归档过滤隐藏的会话同样不抬升；没有可见会话的工作区垫底）。
2. 标题栏常驻工作区/会话名称筛选（保留树形、隐藏非匹配工作区）。
3. 工作区行汇总区内成员状态（见「工作区行的成员状态汇总」）。
4. 活动标记区分「本会话在跑」与「后台工作仍在跑」：子代理在跑、或还有未结算的后台任务，都算后台（同一枚方框终端图标）。
5. 指针停在浏览区上时冻结「最近更新」排序（见「指针悬停期间冻结排序」）。
6. 有未发送草稿的会话行把更新时间换成「草稿」标记。
7. 异常中止的会话行首红点与工作区红色计数徽标。
8. 工作组作为独立的一组行（双文件夹图标、行尾「+」与「...」菜单），并接管被绑定会话的归属；`按工作区`+`最近更新` 下它与工作区**合排**（`orderGroupsByRecency` 给两类组同一份名次：工作组算绑定成员、工作区算排除被认领后的行，没有可算行的组垫底；`deriveGroups` 的 `groupOrder` 只改组的先后），手动排序下工作组仍排在工作区之前。从组行新建或在空白会话中换到同组目录时，先认领再画行；复用已有空白会话时，新认领优先于旧组快照，行不在两组重复。机制见 `workgroups.md`。
9. 滚动只发生在浏览区（见「滚动归属：只有列表滚」）。
10. 标题栏不再常驻搜索按钮：全文本会话搜索只由折叠成图标栏时的放大镜打开；宿主的 `session.search` 快捷键（Ctrl+K）改为聚焦常驻名称筛选框（宽态直接聚焦，图标栏/收起态先展开再聚焦，不一并打开搜索）。动作簇按钮之间不再留 gap，各自保留 28px 命中框。
11. 动作簇最左新增「折叠全部」按钮：一键把全部工作区、工作组与未分组组收成行（`groupExpansion` 逐键写显式 false，折叠意图跨重载保留），并清掉各组抬高的会话水位——与点工作区行折叠同口径，重新展开回到基础条数（注意力必显项仍会自己抬高）；折叠后把浏览区列表滚回顶部（组多时折叠完列表仍可能高于一屏，停在原处会看到收起后的中间一段）。
12. 空白会话若已有钉住的标题（插件在空白会话里钉的名字，如「运行 /xxx」），占位行直接显示该标题，不再等第一个 turn 才露出名字；`blank` 位本身仍只由 `turn/start` 清除，这一条只改显示。
13. 工作组行有了与工作区行同款的「...」菜单（宿主 `contextMenu.button` 触发器 + 共享覆盖层，自注册目标族 `workgroup`）：「编辑工作组…」把原来的行内铅笔按钮收进菜单，另加「按时间归档…」；工作区行菜单里也多一条同款「按时间归档…」（宿主 `workspace` 目标族 `order: 200`，0.3.0 起夹在重命名与宿主「归档所有会话」250 之间、两条并存是不同能力（0.2.2 没有宿主那条，夹在重命名与删除工作区之间）：宿主那条一次归档全部、点了即执行且任一在跑就整批拒绝，本插件这条按天数阈值筛选、先列候选再逐条执行）。归档判定在客户端（行时间同一口径）、执行在 Host，机制见 `quick-archive.md`。
14. 标题栏把「添加工作区」「配置工作组」与整栏「按时间归档…」收进一个「管理项目」菜单（齿轮图标，动作簇最右；图标栏里也只有这一枚）：菜单三行依次是添加工作区（有目录选择流程时才出现，行尾带快捷键）、配置工作组、分隔线后的按时间归档…。按时间归档的范围是整个侧栏——所有工作区、工作组绑定与未分组成员（判定口径与行菜单一致，不设条数上限），机制见 `quick-archive.md`。
15. 每组默认画出的会话条数与「自动折叠早于 N 小时」改为可在「工作台配置」配置页的「侧栏显示」页签配置（独立配置页，入口在侧栏「全局面板」列表；配置读写同一份 `$DSH_HOME/workspace-mods.json` 快照，保存走 `action: 'display'`）：超出条数、或行时间早于阈值且没有注意力标记的行，都收进同一个「展开其余 N 个会话」；点开后按同一条水位放出，不是归档。默认 5 条、不按时间折叠，与上游一致；运行中/等用户/有草稿/当前/被要求露出/异常中止/未读完成的行不受时间阈值影响。机制、数据、状态文件与真机核对见 `display-config.md`。
16. 组行（工作区/工作组/未分组）有未读完成或异常中止徽标时多一枚「已读」文本按钮（徽标同款空心胶囊：灰边灰字，悬停填底；排在行操作最前，随行悬停与「...」、新建会话一起出现），点一次清掉本组两类通知：异常中止进第 7 条的本机已读记录，已完成未读另有一份按行时间记的本机已读记录（同一会话下次跑完行时间推进后重新亮起）。待答不算通知，不在清除范围；不写宿主阅读状态，与第 7 条同为「只记本机浏览器」。机制见「组行一键已读」。
17. 视图选项菜单的「筛选会话」段多一枚可勾选的「隐藏空项目」（插件自己的浏览器存储键）：勾上后画不出任何会话行的项目行（工作区/工作组）不再列出；名称筛选框一有词就绕过它，空项目仍要能按名字被搜到。判据、取舍与真机核对见「空项目过滤（隐藏空项目）」。
18. 目录选择器错误对话框的页脚按钮不再带上游的 `modalAction` `min-width` 下限：Modal 页脚动作统一用 `Button` 默认尺寸（约定见 `build-and-styles.md`「样式约定」），宽度随文案与内距走。

## 换组件机制

`sidebar.workspaces` single 槽（整个浏览区：标题、搜索、树、对话框）由 `ui-sidebar` 声明（声明即占有），`ui-workspace` 注册占用它、并在同一注册里声明该区域的 5 个子槽位——二次注册无法遮蔽：重声明子槽位直接 throw（一个槽一个声明者），不重声明则丢掉所有子席位。因此只能替换注册项的 component：

- 找 priority 0 的宿主注册项，把 `entry.component` 换成 fork；fork 外包 error boundary，**崩溃自动回退宿主原件**（`componentDidCatch` 打 console 警告）。
- 换完必须「nudge」：注册一个瞬时 priority 1 的空条目再调用——单纯换引用不通知槽位，renderer 不会重读该注册的 component。
- 宿主注册可能晚于本插件 apply 落地：`ctx.slots.subscribe(SLOT, install)` 兜住晚到安装（注册变化本身会触发重渲染）。
- **不能禁用宿主 `ui-workspace` 行**：它的 client bundle 是其余 UI（conversation/sidebar/settings 及第三方插件）的硬依赖。

## 行菜单打开态：双版本兼容（opener id 与目标对象）

宿主把「哪一行的菜单开着」在 0.3.0 从「打开的目标对象」改成「打开它的元素实例 id」：`ctx.contextMenus.opener` 是 `string | null`，`sidebar.workspaces` 注入面的钩子因此叫 `contextMenuOpener`（0.3.0 前是 `contextMenuTarget`，那个钩子现在只剩右侧标签页槽位）。注入面只填其中一个，fork 按在场的那个判：

- 有 `useContextMenuOpener`（0.3.0）：两种行各用一个 `useId()` 作 opener——行手势 `getTriggerProps(target, handlers, menuOpener)` 与行上的 `contextMenu.button`（owner props `{ size: 'row', opener: menuOpener }`）共用它，`menuOpen = useContextMenuOpener(opener => opener === menuOpener)`。判据是「本行开的那一个」，不再按目标对象比：同一目标的菜单从别处（会话标题的「...」、右键另一行）打开时不点亮本行，与上游 0.3.0 同口径。`getTriggerProps` 的第三个参数旧宿主没有、传了也被忽略。
- 没有它（0.2.2）：回退 `useContextMenuTarget` 按目标对象判等——会话行比 `kind==='session'` 且 sessionId 为本行，组行比 workspace id / 工作组 profileId。同一目标从别处打开会点亮本行，这是旧宿主上游的原口径。
- `contextMenu.button` 的 owner props 双传 `{ className, size: 'row', opener }`：0.3.0 只认 size/opener（几何由 `size` 定，`row` = 24px 命中框 / 16px 布局足迹，与 `Rows.module.css` 的 `.iconButton` 同值），0.2.2 只认 className（size 留着不碍事，它只判 `'sm'`）；多传的入参被两版结构解构忽略。fork 的 `.iconButton` 服务旧宿主按钮与自绘按钮（新建会话等）。
- **拿错钩子的后果是「插件像没生效」**（双向）：注入面里没有的那个钩子被当函数调用，分叉在行渲染首帧抛 `TypeError`，被换组件外层的 error boundary 兜住并静默回退宿主原件——侧栏照旧，只有浏览器控制台一条 `workspace-sidebar: shadow failed…`。锚点：`src/client/rows/Rows.tsx` 的 `menuOpener`（两处）与 `src/client/contract/slots.ts` 的 `contextMenuOpener`/`contextMenuTarget`。
- 旧宿主的目标判据是纯函数 `src/client/menu-open.ts`（`projectMenuOpen` / `sessionMenuOpen`）。两版钩子都缺席时（将来宿主再改）判定恒为「未打开」，行照常渲染——宁可菜单打开态不亮，也不许抛错把整块侧栏顶回宿主原版。

## 工作区行的成员状态汇总

折叠组不渲染任何会话行（`deriveGroups` 折叠时 `sessions` 为 `[]`），组内状态因此落到工作区行上：

- **转圈图标（主会话在跑，优先）**：折叠且组内有成员自身回合在跑时，首格文件夹图标换成 `StateDot state="ongoing"`（14px 转圈；屏幕上补一条 `visuallyHidden` 的「进行中」给读屏）。它仍在 `.folder` 容器里，所以行 hover 时照常让位给展开箭头。**展开时不停换图标**——那时会话行自己会显示。
- **后台图标（主会话停、后台工作仍在跑）**：折叠组内只有「自身已停但 `runningSubagentCount > 0` 或 `runningJobCount > 0`」的成员时，首格换成自绘终端图标 `BackgroundTerminalIcon`（宿主 sprite 无 terminal glyph、`PluginArtworkTerminal` 是品牌蓝插画，故自绘灰阶；24 viewBox + stroke 2）+ `.backgroundGlyph` 呼吸脉动，不旋转——与 spinner 形状、动效双区分；读屏文案走插件自有命名空间（向别人的命名空间补键会 throw）。`groupStatusSummary` 分 `running` / `backgroundRunning` 计数，折叠组图标按「主会话在跑 > 后台」取其一。会话行/搜索行同规则：`sessionStatuses` 只在主会话非 running 时给后台条目（子代理、后台任务）带 `background`；该会话有未读完成时图标右上加绿点角标（`.backgroundGlyphBadge`，6px done 色，自带读屏与「已完成」悬浮文案），异常中止时同位置的角标换成红点。宿主在会话转跑时清 `completionUnread`，角标只出现在后台状态上，且只挂在首个后台条目（状态席位只画主状态）。
- **计数徽标**：待答数量（实心 warn 胶囊，沿用原有）与已完成数量（10% success 底 + success 文字）两个徽标折叠/展开都显示，顺带覆盖「自动水位 50 之外」的隐藏行。
- **数据来源**：`tree.ts` 的 `groupStatusSummary()`；`deriveGroups` 对每组的**全部成员**（不只看已渲染行）汇总，成员集随名称过滤与归档过滤一致。归档成员恒不计入：归档行不可打开，徽标点不开就是死路。
- 宿主 pending interaction 计入 waiting；`running` 只认成员自身的回合，`backgroundRunning` 认「子代理在跑」与「还有未结算的后台任务」两种后台工作。

## 会话时间：最新活动时间（Host 投影）

宿主会话列表的 `updatedAt` 是**最后一次人类 prompt**（turn 开始，`sessionListMetadata.lastPromptAt`），长 turn 里换成多个 step 也不会动，侧栏就会把正在干活的任务显示成「20 分钟前」。因此 Host 半边注册 `workspaceSidebarActivity` 单元（最新一次真实活动的事件时间），客户端 `sessionUpdatedAt()` 取它与 `updatedAt` 的较大值——行上的相对时间、悬浮卡时间、`最近更新` 排序、工作区按最近会话排名全走这一个函数。

- **为什么用投影而不是新 RPC/事件**：投影值随现有的 list 摘要块（`projections.values`，含冷会话的缓存块）和全局 control 帧到达客户端，`session-controller` 客户端把它并进 `summary.projectionValues` 与 `list.projectionsBySession`；侧栏本来就在订阅 `list`，无需新增鉴权面与请求。
- **折叠口径**：`foldActivity` 取 `max(state, event.time)`，不是「后到者覆盖」——fork/重放的尾部不得把时间往回调；未更新的状态必须返回同一引用（框架按 `Object.is` 抑制发布）。
- **活动事件白名单**：`foldActivity` 只让 turn 执行面事件推进 `lastEventAt`——用户发送（`user/message`，发送即计：空闲发送时回合立即打开，`step/start` 甚至先于它落盘）、开始响应（`step/start`）、回复（`assistant/message`）、工具调用与结果、turn/step 边界、job 登记/结算、compaction、llm 重试、hook、审批、请求头、todo、图片下放、子代理/团队消息、产物呈现等回合内事件。判据是写入点在不在 turn 执行路径上；名单外的一切（设置切换、队列记账、目录恢复补记、反馈编辑、遥测回执、宿主以后新增的未分类类型）默认不推进。此前为黑名单（v5 只堵队列记账、v6 堵设置切换），宿主每新增一类类型就漏一类；翻白名单后漏判的代价只是行时间不跟进，不再误亮。以下是被挡在名单外的主要事件与各自的实测触发：
  - `session/end-seed`（宿主冷恢复存量会话时 Session 构造器补写的种子边界标记，fork 子会话是 `inherited: true` 拼写）：宿主批量冷恢复会给存量会话补写它，若按事件时间计，无关会话的行时间会同时被推到恢复时刻、整排「刚刚」。fork 的 `inherited: true` 标记还负责清掉继承来的中止事实与上一进程的任务登记（见「异常中止的红色标记」「后台任务」）。
  - `agent/inbox/spliced`（待处理输入排进/移出 inbox）：用户排队消息与插件投递的告知都写它，而会话还没做任何事。典型触发是 `dsh-skill-mcp-command-manager` 在 `workspaceGroups` 服务重建（关停/启用本插件）时给每个绑定会话注入一条「命令命名已按工作组重新锚定」——按事件时间计，工作组里已聊过的会话行时间会在插件重载后同时刷成「刚刚」。真实活动由 turn/step/tool/user 消息记；用户发消息那一刻宿主 `updatedAt` 已经更新，排队的告知要等会话真的开始处理才有活动。
  - 设置与恢复补记（`model/selection`、`agent-preset/selected`、`permission/preset`、`sandbox/mode`、`approval/policy`、`plan/mode`、`team/mode`、`session/title`、`subagent/model-selection-policy`、`goal/change`、`schedule/change`、`workspace-root/change`、`working-directory/change`）：只改下一回合的配置（或冷恢复时补记当前目录），用户没发消息、会话也没跑回合。实测触发：用户在聊完的会话上不发消息连点切换模型（每一击写一条 `model/selection`，`agent.model.select` 即 `session.append`），行时间被刷成「刚刚」并排到列表最前，与真有新消息的行混在一起无从分辨。目录真实切换仍会推进时间——宿主 `commit` 在 `workspace-root/change` 之后还会写一条 `working-directory` 来源的 user 消息，那条照常计数；被排除的只是冷恢复 `ensure` 的补记与切换本身。

  fold 语义变更时按投影契约升 `stateVersion`，让口径不符的持久化 checkpoint 失效重折。`agent/inbox/spliced` 这一版（v5）同理：旧 checkpoint 的 `lastEventAt` 可能已被通知投递时刻抬高，只有整份重折才能洗掉。v6（设置类事件入黑名单）同理：旧 checkpoint 可能已被「切换模型时刻」抬高，整份重折后回落到最后一条真实事件。v7（翻白名单）同理：旧 checkpoint 里被设置类与杂散簿记事件抬高的值一并洗掉。
- **schema 取舍**：宿主投影框架对两个 schema 只调用 `parse`（`packages/session/session-projection/src/index.ts` 的所有调用点都只调 `.parse`），所以本包**不引 zod**：`src/host/activity.ts` 自带最小校验（校验失败时 `stateSchema` 会让缓存行被丢弃、`viewSchema` 会让这次发布失败）。升级 DSH 后复核这条「只消费 parse」的断言。
- **回退**：Host 半边没装载、值缺失或畸形 → `sessionUpdatedAt` 直接用 `updatedAt`，行不会消失也不会报错。

## 后台任务：登记未结算的集合

「这个会话还有后台任务在跑」也由同一个投影回答：宿主给每个 job 写一对 `job/registered` / `job/settled` 日志事件，`foldActivity` 维护「登记了、还没结算」的 id 集合（`runningJobs`），侧栏据此把会话行、搜索行、折叠组行画成同一枚方框终端图标。

- **为什么按事件折叠，而不是问 job 花名册**：客户端 `ctx.jobs` 的花名册只服务「正在被观察的会话」（每个会话一条 `job.list` 流），侧栏要的是全表每一行；投影值本来随 list 摘要块与全局 control 帧到达客户端，零新增流、零新增鉴权面。
- **集合非空 ≠ 有后台任务**：宿主对每次 shell 调用都登记 job（前台调用的进程同样在册，等待超时后还会被提升成后台任务）。所以侧栏只在**会话自身回合停着**时才把集合读成后台活动——那时不可能有前台调用在跑；`sessionStatuses` 的 `background` 分支与子代理共用同一判据。
- **回合结束不清集合**：后台任务本来就是回合结束后还在跑的东西；只有 `session/end-seed`（冷恢复边界、fork 的 `inherited` 切点）清空它——那是「上一个进程生命周期到此为止」的凭据。
- **残留窗口**：进程被硬杀时不写 `job/settled`，冷会话的缓存 checkpoint 里仍留着「在跑」，该行会画成后台工作，直到有人打开这个会话（构造器补写 `session/end-seed` 时清掉）。`stateVersion` 因此再升一版，旧 checkpoint 失效重折（期间冷会话的投影值为空，行时间回退 `updatedAt`）。
- **文案**：上游 `workspace` 字典不认识 job，「N 个后台任务运行中」走插件自己的 `workspace-sidebar` 命名空间（`status.jobsRunning.*`），与折叠组行的 `status.backgroundRunning` 同一口径。

## 指针悬停期间冻结排序

「最近更新」的排序键是 `sessionUpdatedAt()`，长任务每提交一个事件就会推进；`AnimatedRows` 又给重排加 200ms 位移动画，正在瞄准的行会被滑走、点击落空。用户开着多个任务时这几乎必然发生，所以浏览区自己兜住：

- 指针在浏览区（`WorkspaceBrowser` 的 `.dsws-root`）内时，`pointerenter` 把**进入那一刻的名次**快照下来（`snapshotRecencyRanks()`），`frozenRankLookup()` 用它替代实时 `sessionUpdatedAt()`；`pointerleave` 清空、立即回到实时排序。
- 冻结的只有名次：行时间、运行/子代理状态、待答与已完成徽标都照常实时更新；快照之后才出现的会话不在快照里，按实时 recency 落位（`frozenRankLookup` 的 fallback），不会因为被冻结而丢掉行。
- 四个「最近更新」派生入口共用同一个 `rankOf`：工作区组顺序（`orderedWorkspaceGroups`）、组内会话、未分组会话、flat 列表；搜索结果是即时查询，不冻结。手动排序本来就不会自动变，`pointerenter` 不建快照。
- 根元素带 `data-sort-frozen="true"` 标记冻结态，既是真机验证的观察锚点，也是「冻结有没有在生效」的自报告。
- 为什么冻名次而不是暂停列表更新：行时间、状态、徽标必须继续更新，要冻的只是排序键；冻结整份渲染会让在跑的任务僵在侧栏上。

## 有草稿的会话显示「草稿」标记

用户常在多个会话里写一半就切走，草稿散落在各自的 composer 里；行上只有「最近活动时间」，看不出哪个会话还留着没发的东西。

- **数据来源**：宿主 composer 把每个会话的草稿持久化在 localStorage 的 `dsh.conversation.<sessionId>`（`{ draft, view, viewRequest }`；`draft` 有两种形态：纯字符串与 `{ text, references, … }` 快照）。Host 与会话投影都不知道草稿，侧栏只能读这个浏览器键——`src/client/drafts.ts` 只读，不写不清理。
- **判定**：只看文本（引用 chip 的剪贴板投影已在 `text` 里），去首尾空白后非空才算「有草稿」。附件是 runtime-only、不持久化，纯附件草稿重载后本来就不存在，无从标记。
- **显示**：行尾时间位换成「草稿」，颜色用宿主已有的 `--dsw-alias-state-warn-label`；只换文字色与字重 500、不加胶囊——时间列宽度固定，加底会挤压标题。宿主 pending interaction（待审批/待回答）仍优先：待答比草稿更急，取 `waitingLabel ?? draftLabel ?? 时间`。
- **刷新**：草稿写入不产生任何跨模块事件（宿主 store 只写 localStorage），两个渲染体各自 `useDraftSessionIds()` 每 `DRAFT_POLL_MS`（500ms）对账一次；集合不变时返回同一 Set，不触发重渲染（响应 ≤1.4s）。
- **可见性**：草稿会话计入组内 watermark 的 attention 集合（与 running / 待答 / 未读完成同待遇），自动露出到可见行——否则标记会藏在「展开其余 N 个会话」后面，等于没标。
- **文案**：走本插件自己的 locale 命名空间 `workspace-sidebar`（`row.draft`），不复用宿主 `workspace` 字典——那份由上游 bundle 注册，插件不能往别人的命名空间里补 key。
- **同步义务**：键前缀抄自 `ui-conversation` 的 `CONVERSATION_STORE_KEY`；宿主改前缀时标记静默失效。

## 异常中止的红色标记

任务因 DSH 崩溃、网络/服务错误、会话被关闭或插件钩子而中途结束时，会话行首显示红点、工作区行显示红色计数徽标。它和「已完成」绿点抢同一个位置，所以失败那一轮**顶替**绿点——绿色在侧栏里一直读作「跑完了」，把失败画成绿色等于报了个假消息。

- **判据（白名单）**：`turn/end` 的 reason 为 `error`、`interrupted`（崩溃后补写）、或 `aborted` 且原因为 `hook` / `disposed`。`completed` / `blocked` / `max-tokens` / `forked`、`aborted` 的 `user` / `parent` / `legacy` 都不算。`TurnEndReasonMap` 可扩展，新原因默认按正常结束处理；要亮红点必须补 `abortFromTurnEnd`。
- **崩溃为什么需要第二个信号**：进程被杀不写任何事件，日志停在 `turn/start` 之后、closer 之前。所以投影同时记 `openTurn`（有 `turn/start` 无 `turn/end`）：会话不在跑且回合未闭合 = 崩溃。这依赖宿主节流 checkpoint 在崩溃前写过一次（跑过几秒的回合几乎必然有）；会话重新打开时 resume 会补写 `turn/end {interrupted}`，同一回合号，标记不丢不重。
- **fork 继承**：fork 子会话在继承前缀切点上有一条 `session/end-seed { inherited: true }`，`foldActivity` 在这里清掉 `failure`/`openTurn`——父会话失败的那一轮不记在子会话账上。
- **已读为什么必须落盘**：投影是纯折叠、不知道看没看过，而红点要在重启后仍有效，所以记录只能留在浏览器：`src/client/aborts.ts` 写 `dsh-workspace-sidebar:seen-aborts`（`{ v: 1, seen: { <sessionId>: 回合号 } }`）；回合号单调递增，「已读 ≥ 该回合」即算看过，fork/重放尾部不会回退。
- **清除时机**：会话成为主视图即记已读；重跑一轮时投影清掉 `failure`、`openTurn` 换新回合，标记自然消失。**首次运行**（键缺失或坏值）把现存异常全部基线为已读——一装上就满屏红点等于没有标记；即使没有异常也要写空记录，否则下次启动又被当首次运行、把之后的崩溃基线掉。
- **显示**：行首 `StateDot state="error"`（6px 红核，与待答黄点同尺寸同位）；该行已经有后台终端图标时，红点降为图标右上角的角标（与绿点同位置同尺寸，红点优先）。工作区行是实心错误红底的计数胶囊（`.abortedBadge`，18px，与待答徽标同形状），排在待答之后、已完成之前。归档行不画（行不可打开，点了也是死路），但悬浮卡仍列出该状态。
- **计数口径**：同一成员不会同时进 `aborted` 与 `completed`——行上红点顶替绿点，汇总同口径。
- **可见性**：带红点的会话计入组内 watermark 的 attention 集合，自动露出到可见行，不会被「展开其余 N 个会话」藏住。
- **缓存版本失效**：`stateVersion` 不符的持久化缓存行会被丢弃，冷会话要等下一次被读到/写回才有投影值——这段时间它们的行时间回退 `updatedAt`、也不显示红点，属正常过渡态。

## 组行一键已读

组行（工作区/工作组/未分组）有未读完成或异常中止徽标时，徽标右侧、「...」之前有一枚「已读」文本按钮（徽标同款空心胶囊：灰边灰字，悬停时填底并加深描边与文字；悬停提示是短句「一键清除本组通知」，读屏名以可见文字「已读」开头（`已读：一键清除本组通知（{组名}）`，Label-in-Name 要求可访问名包含可见文字）），位置在行操作（「...」与新建会话）之前；它就在 `rowActions` 里排最前，与「...」、新建会话同组，随行悬停一起出现、一起隐藏（菜单打开时保持可见，触屏折叠行上与行操作一同隐藏）。点一次把本组全部通知清掉：

- **范围**：`GroupStatusSummary` 的两份条目——已完成未读 `[会话 id, 行时间]` 与异常中止 `[会话 id, 回合号]`。计数上同一成员只进一类，条目两类各带一份（失败的那轮同时有未读完成，两边都要清，只清红边会留下绿徽标）。待答徽标不算通知：不因它出现、也点不掉它（那是等你处理的会话，不是看没看过的问题）。归档成员与汇总同口径不计入。
- **已完成已读与异常中止同口径只落本机**：宿主的 `completionUnread` 只有打开会话才清，侧栏没有「不打开就标已读」的宿主面（已核对基线版宿主接口），所以已读记浏览器本地（`completions.ts`，键 `dsh-workspace-sidebar:seen-completions`，会话 id → 已读时的行时间），不写宿主阅读状态。判据是 `unreadCompleted`：已读行时间 ≥ 本次行时间即看过；同一会话再次跑完行时间必然推进，通知自动重现。搜索行与树行同一判据（`deriveSearchResults`），组内会话行的绿点/红点随之同步消失。
- **没有首次运行基线**（与异常中止相反）：已完成徽标在加这个记录之前就按宿主口径显示，装上新版时把存量未读全部标已读等于吞信号。缺记录按全部未读，只有用户点过按钮才有记录。
- **已知噪音**：行时间取最新活动事件，回合结束后的杂散事件（如后台 job 结算）也推进它——已读后冒出这类事件绿徽标会回来，再点一次即可。这个方向（宁可重现）是刻意的：认领键若取更稳的时间源，可能把用户没看过的新完成误判为已读。
- **点击读最新汇总**：条目带行时间，`SessionTree` 把派生结果经 ref 保持即时（`groupsRef`），点击时按组键现查——派生与点击之间若有新事件推进了行时间，用渲染闭包里的旧条目记已读会立刻过期、徽标回弹。两份已读表同理在事件回调里读 ref 上的即时值，写盘不放进 `setState` 的更新器（更新器按纯函数对待，StrictMode 下会调两次）。

## 空项目过滤（隐藏空项目）

视图选项菜单（标题栏的滑杆按钮）里「筛选会话」段最后一行是可勾选的「隐藏空项目」：勾上后侧栏不再列出画不出任何会话行的项目行。

- **状态**：本机 localStorage 键 `dsh-workspace-sidebar:hide-empty-projects`（`src/client/hide-empty.ts`，值是 `'1'`；缺键、坏值、删键都读作关闭），组件用 `useState` 与它对齐、关闭时删键。**不能放进查看 store**：那份 store 属于宿主 `ui-workspace` 的注册项——本 fork 换的是组件，store 的 spec 与 actions 在实例创建时烘焙成固定方法表，插件加字段或动作运行时无效（否决过的写法就是加进查看 store：点菜单项毫无反应，因为 `actions.setHideEmptyProjects` 不存在，事件里直接抛错）。菜单行用 `Menu` 的 `selectedIds` 画勾（勾选即开关，与归档过滤同在一段但互不排斥）。
- **判据是「画不画得出行」，不是「有没有会话」**：工作区用 `countsInWorkspace`（当前归档过滤下可见、非子代理、非「非当前空白会话」、且没被工作组认领），工作组用 `ranksForRecency`——与组间名次、行派生同一份可见性。所以只剩归档会话的工作区（默认「隐藏已归档」下的空壳行）、成员全被工作组认领的工作区、没有绑定成员的工作组都会消失：被藏掉的那一行本来只是一段标题。仅显示已归档时这条过滤是空操作（没归档成员的项目已由 `deriveGroups` 剔掉）。
- **名称筛选有词时整体绕过**：`filterView` 非空时走筛选分支（项目名命中，或有命中的会话），不调用 `dropEmptyProjectGroups`。空项目必须还能按名字搜出来，否则勾上开关后就再也找不到它去开会话。
- **未分组不受影响**：它只在有可见散会话时由 `deriveGroups` 建出来，从来不会是空组。
- **切过滤值同时换 `AnimatedRows` 的 `resetKey`**（`viewResetKey`）：整行消失不该播位移动画，与归档过滤切换同口径。

## 侧栏宽度：两个存档的取值顺序

侧栏拖出来的宽度有两个存档：宿主 0.3.0 自己写 `dsh.layout.widths`（`ui-layout` 的 `saveLayoutWidths`，形状 `{ sidebar, rightbar }`，store 创建时恢复），本插件写 `dsh-workspace-sidebar:sidebar-width`（0.2.2 没有官方持久化，它是唯一真源）。挂载恢复时按 `width-preference.ts` 的顺序取值：**官方键优先、插件键兜底**，两处都没有合法正数就不动。

- **为什么官方优先**：插件被禁用/卸载期间用户拖过宽度时只有官方键在前进，此时拿旧插件键写回 store 会把用户更新的宽度覆盖掉。官方键不是正数（0.3.0 折叠会把它写成 0，宿主恢复时按默认宽度处理）或 JSON 坏掉时按「没有」处理，回落插件键。
- **为什么插件键照写、挂载时还对齐一次**：折叠后官方键是 0，下一次启动只能靠插件键恢复宽度；挂载时把最终采用的正数宽度（`setSidebar` 被 clamp 之后的读数）同步写回插件键，插件键才不会停在「禁用前的旧值」。
- **两版都保留折叠/重开的拦截**：0.3.0 虽然持久化宽度，`toggleSidebar` 重开仍写回契约默认值（checkout 的 `packages/client/ui-layout/src/client/stores.ts`），所以「收起只记关着、重开后第一个正向宽度换回记住的宽度」这段逻辑两版都需要，不能因为「官方已经持久化」而删掉。
- 取值是纯函数（`src/client/width-preference.ts`）；宿主改存档键或形状时按 checkout 复核。

## 滚动归属：只有列表滚

宿主的侧栏导航区（`.scrollArea`，`overflow-y: auto` + `container-type: scroll-state`）是**整列**的滚动体：品牌、新会话、面板入口（插件/自动化任务/…）、工作区标题都在它的内容里。上游的交接设计是「导航先滚、滚到底再让列表滚」——列表用 `@container scroll-state(scrollable: bottom)` 在导航还能滚时把 `overflow-y` 关掉，滚到底再交还。这套在长列表上有两个可见问题：整条侧栏跟着上下移动；`overflow-y` 翻转时 `scrollTop` 被夹回 0，往回滚的瞬间跳回顶部。

本 fork 不交接：`useAvailableHeight`（`rows/WorkspaceBrowser.tsx`）量出「导航视口底端 − 浏览区顶端」的真实可用高度，用 `useLayoutEffect` 写成根元素的行内 `max-height`（首帧即生效，不会先画一帧未限高的布局）。于是导航内容正好排满自己的视口、`scrollArea` 不再可滚，列表成为唯一滚动体，`overflow-y` 不再翻转；`@container scroll-state(...)` 的交接规则已删除。

- **为什么不是纯 CSS**：尺寸容器只给「一屏高」（`100cqh`），而浏览区上面还有导航内容（面板入口高度随插件增减变化），`100cqh` 比真实可用高度多出那段，正是导航被撑出滚动的原因；CSS 拿不到「自身在视口里的偏移」，只能量。
- **量法与更新**：偏移用内容坐标（`rect.top − viewport.top + scrollTop`），导航滚过时两端同时平移、结果不变；`ResizeObserver` 盯导航视口与其前面的兄弟节点，窗口 `resize` 兜底，回调统一进 rAF。
- **兜底**：找不到可滚祖先（老壳或 rail）时不写 `max-height`，退回 `flex: 1 1 0` / `max-height: 100cqh`；可用高度小于 `MIN_SECTION_HEIGHT`（160px）时取下限——宁可让导航滚，也别把列表压没。
- **rail**：折叠态（`wide: false`）清掉行内 `max-height`，rail 有自己的高度规则，且不参与导航滚动。

## 为什么不能改成插槽形式（上游 0.2.2-rc.3 的槽位清单）

上游 `ui-workspace` 的扩展点只有：三个 directoryFlow 洞、行 `leading`/`trailing`/`hover` 装饰、行 hover 按钮、会话菜单项；`ui-sidebar` 另有 brand / panellist / footer / `sidebar.session.action`。**没有**槽位能改排序、筛选、行时间、行首状态、折叠组汇总或标题栏按钮；`sidebar.workspaces` 是 single 槽且被 ui-workspace 占用，再注册不能并列。所以这些行为只能就地替换组件；唯一能走插槽的只有工作区入口（当前已是会话行菜单项）。上游若新增排序/行装饰/标题栏动作槽位，再评估收敛。0.3.0-rc.3 起上游只新增了 `sidebar.workspaces.header.action`（标题栏追加一个添加工作区方式的一枚按钮）、`workspace.picker` Factory 的目录流洞和编辑工作区对话框的目录流洞，没有排序/筛选/组行/头部工具槽位，结论不变。

## 上游同步（fork 基线）

`src/client/` 是 `@deepseek-ai/dsh-client-ui-workspace` 在 0.2.2-rc.1 时期 master 段的 fork，`contract/slots.ts` 与 `vendor/*` 是同期副本。上游不是某个 tag 而是 master 上的一段，所以基线提交与日期、已复核到哪、文件映射、fork 独有文件与已记录缺口全部落在仓库根的 `upstream.json`——换机器或过几周再查，都从同一份清单继续，不靠记忆。

- **为什么用清单而不是直接 `diff -r`**：fork 有上列有意行为改动、fork 独有路径（含 `src/client/profiles/` 与 `src/client/contract/workspace.ts`）与裁剪过的 vendor 副本，裸 diff 每条都是噪音。清单固定「fork 文件 ↔ 上游路径」与「哪些是 fork 独有」，检查只报**上游自基线改过**的文件。
- **命令**：`pnpm upstream:check`（= `node scripts/upstream-check.mjs`）。`--drift` 连纯本地差异一起列；`--json` 机读；`--fail-on-drift` 有未复核提交时退出 1（可挂定时任务/CI）；`--update` 复核完成后把 `reviewedThrough` 推进到 checkout HEAD。
- **复核流程**：`pnpm upstream:check` 看新提交 → `git -C <checkout> show <sha> -- <watch 路径>` 读逐条 diff → 决定「补 / 不补 / 观察」写进 `upstream.json` 的 `backlog`（`decision`: `adopted` / `rejected` / `observe`，`note` 写取舍与依赖）→ 跑 `--update`。
- **checkout 解析**：`--checkout` > `DSH_SRC` > 清单的 `defaultCheckout`，与 `build/preset.mjs` 的基线校验同一约定；基线提交不在 checkout 里时脚本直接报错并提示 `git fetch --tags` 或改 `baselineCommit`。
- **backlog 是唯一缺口清单**：Host 阅读状态、模糊搜索、picker Factory、session-status 拆分都在 `upstream.json` 里；不要在文档或会话里另抄一份，避免两边漂移。
- **升级 DSH 后**：确认 checkout 已更新再跑检查；「文件落后表」里上游有改动、`fork↔HEAD` 同时变大的文件就是要人工合并的文件。合并时保持 `src/client/rows/` 与上游 1:1 结构，fork 行为改动仍只允许清单里列出的那些。
- **不持有未接线的实现副本**：菜单、会话操作对话框、toast、快捷键命令都在宿主 `ui-workspace` 里运行，本 fork 只留 `contract/` 的类型面（`contract/workspace.ts` 是上游 `navigation.ts`/`shortcuts.ts` 的裁剪版；本地实现副本已删）。要自己接其中一块时，从 checkout 重新 vendor **当时**的版本（`git -C <checkout> show <sha>:packages/client/ui-workspace/src/client/session-actions/context-menus.tsx` 等），不要恢复历史副本——旧副本既落后于上游、又会被 grep 当成活代码；这些上游文件不参与对账，但它们的变动仍会出现在 `upstream:check` 的未复核提交列表里。界面文案同理：本 fork 的字典是 `src/client/index.ts` 里的 `FILTER_NS`（只做 zh/en，其余语言回退 en），上游 `workspace` namespace 的多语言字典不再持有。

### 0.3.0–0.4.0-alpha.1 合并记录

- 上游侧栏相关改动（`39163dd30f..dsh-v0.4.0-alpha.1`）已按取舍并入 fork：`tree.ts` 跟 `currentRowSessionId`（子代理/side 会话落到父行）、`sessionVisible` 排除 `origin='side'`、`sessionNode.cwd` 改用 `listedWorkingDirectory`（`vendor/workspace-path.ts` 同步新增该工具）；`WorkspaceBrowser` 三处主行判定同口径，`searchRoot.contains(event.target as Node)` 去掉跨 realm 的 `instanceof Node`。
- 拖拽协议跟上游：会话行 `draggable` 不再要求可重排，`dataTransfer` 带 `application/x-dsh-session`，可重排行 `effectAllowed='copyMove'` 且保留 `text/plain` + `drag.start()`，其余只 copy 拖出；`RowDragProps.end(claimed)` 在投放目标按副本接收时丢弃插入标记。fork 的手动排序提交逻辑不变。`Rows.module.css` 的标题右边距 12px、`.rowActions` 12px + `.sessionRow .rowActions` 左 1px、`.iconButton > svg` 14px 与 touch 显隐规则同步。
- 标题栏动作槽位 `sidebar.workspaces.header.action`（0.3.0-rc.3+）：契约补槽位与 `headerActionCount`，`WorkspaceBrowser` 按占用数渲染 `.headerActionList`（无注册项不占位、rail 不渲染、搜索展开时收起）；`WorkspacePickFlow` 增 `WorkspacePickFlowHandle.adopt`（外部目录走同一创建/错误弹窗，冲突与失败返回 false）、`errorRetryable`（外部传入目录失败不提供「重新选择」）与 `menuIsEmpty` 修正；旧宿主没有 `useHeaderActionCount` 钩子时按 `typeof` 兜底。`dsh.client.inject` 补 `@deepseek-ai/dsh-client-ui-session-status`。
- 上游 `ui-workspace` 自身新增的编辑工作区对话框、环境模型与 `workspace.edit` 菜单不复制进 fork（独立 overlay/服务）；0.4 的 rename 请求改由上游接管，fork 的 `WorkspaceDialogs` 只留旧宿主兼容分支。
- 暂未跟（见 `upstream.json` backlog）：选择器搜索（需 vendor `TextSearchIndex`，含 `fuzzysort`）、共享 `MarqueeText`/`useHoverMarquee`（0.2.2 宿主无此导出）、useCallback/react-perf lint、delete 弹窗视觉。
- `engines.dsh` 已更新为 `>=0.4.0-rc.1 <0.5.0`（0.4.0-alpha.2 起 `session/search` 单次端点移除并改为 `searchStream`，目标基线对齐 `0.4.0-rc.1`）。

## 组件锚点

| 文件 | 职责 |
|---|---|
| `src/client/index.ts` | 换组件 + nudge + 错误边界回退 + locale 命名空间 `workspace-sidebar`（`ctx.locale.bind` 活翻译）+ 侧栏宽度持久化（经 `root` 槽 entry 的 layout store 读写；取值官方存档 `dsh.layout.widths` 优先、插件键兜底，见 `width-preference.ts` 与「侧栏宽度」条；宽度 0=折叠不持久化，收起后重开来回记住的宽度——宿主重开会把宽度写回契约默认值，不能当普通变化记录）+ `ctx.inject(['sessions'])` 装分叉继承（`profiles/fork-inherit.ts`，机制见 `workgroups.md`）+ 菜单贡献（工作区行 `order: 200` 的「按时间归档…」、自注册目标族 `workgroup` 的编辑/归档两条）与两个菜单图标键 |
| `src/client/width-preference.ts` | 侧栏宽度取值顺序（纯函数）：0.3.0 官方存档优先、插件键兜底（插件被禁用期间只有官方键在前进） |
| `src/client/rows/WorkspaceBrowser.tsx` | fork 主组件（浏览区）；视图选项菜单（`ViewOptionsMenu`：分组/排序/归档过滤/空项目过滤）与「隐藏空项目」在派生前的项目过滤（`dropEmptyProjectGroups`）；悬停冻结排序；异常中止与已完成两份本机已读记录的写入口（组行一键已读）；`useAvailableHeight` 让列表成为唯一滚动体；会话模式传 `sessionWorkspace`/`sessionTitleOf` 给工作组对话框；`archiveSessionsOf` 给快速归档算成员与最后活动时间（排除已归档；`all` 取三份名单的并集）；标题栏「管理项目」菜单（`ManageMenu`）；挂载 `ArchiveDialog` |
| `src/client/rows/Rows.tsx` | 工作区行/会话行（待答 chip「待回答/待审批/计划待审」、折叠组转圈/后台图标与计数徽标、行首异常中止红点与角标、工作组行图标、「...」菜单触发器/右键目标、组行「已读」文本按钮（空心灰边胶囊）） |
| `src/client/tree.ts` | 树派生（分组/排序/搜索，含工作组组 `profileGroupKey()`/`owningGroupKeyWithProfiles()`）+ `sessionUpdatedAt()`（行时间唯一口径）+ `sessionAbortOf()` 与已读过滤 + `newestGroupRecency()`（组间名次只按本组自己的行）+ `dropEmptyProjectGroups()`（空项目过滤，调用方给行可见性）+ 悬停冻结快照 + `GroupStatusSummary`（含两类已读条目） |
| `src/client/archive/` + `src/host/archive.ts` | 按时间归档（菜单入口的目标族、阈值判定、执行面）——机制与坑见 `quick-archive.md` |
| `src/client/stores.ts` | 查看状态 store（persist 键 `dsh.workspace.view.v5`：分组/排序/展开/归档过滤）；**导出工厂而非模块级句柄**（防插件重载钉住 store 身份） |
| `src/client/contract/slots.ts` | 宿主 ui-workspace 契约的 **vendored 副本**（SlotMap、directoryFlow、行席位、菜单项、注入面类型）——与上游有同步义务 |
| `src/client/contract/workspace.ts` | 宿主导航/快捷键契约的**裁剪副本**（只留 `openWorkspace`、`StartSessionOptions`、`WorkspaceShortcutState`）；实现副本（navigation/shortcuts/session-actions/toast）未接线、已删，接线时从 checkout 重 vendor |
| `src/client/contract/toast.ts` | 宿主 toast 契约的 **vendored 副本**（与上游逐字节一致；`slots.ts` type-only 引用）——与上游有同步义务 |
| `src/client/drafts.ts` | 草稿标记的只读来源：解析 `dsh.conversation.<sessionId>` 的两种草稿形态、空判定、集合对账 |
| `src/client/aborts.ts` | 异常中止已读记录（localStorage `dsh-workspace-sidebar:seen-aborts`） |
| `src/client/completions.ts` | 已完成通知已读记录（localStorage `dsh-workspace-sidebar:seen-completions`，会话 id → 行时间）；与 aborts 同为「只记本机」口径，但没有首次运行基线 |
| `src/client/hide-empty.ts` | 「隐藏空项目」开关的本机记录（localStorage `dsh-workspace-sidebar:hide-empty-projects`，值为 `'1'`，关闭时删键）；为什么不能放进宿主的查看 store 见「空项目过滤」 |
| `src/client/WorkspacePicker.tsx` + `WorkspacePicker.module.css` | 工作区的添加/选择流程（菜单 + 路径错误对话框）：可复用的 `WorkspacePickFlow` 给浏览区用，外层入口填宿主会话空态的选择槽；同名工作区靠 `path-suffix.ts` 的区分性后缀辨认 |
| `src/client/path-suffix.ts` | 同名工作区的最短区分路径后缀（纯函数，选择器菜单里用） |
| `src/activity.ts` / `src/host/activity.ts` | 投影面（键名、`{ lastEventAt, failure, openTurn, runningJobs }`、收窄器 `activityOf`/`runningJobCount`）与投影定义（`foldActivity`/`abortFromTurnEnd`/`parseActivity`/`stateVersion`） |
| `src/client/vendor/` | 表外依赖复刻件（`cx`、`workspace-path`、`default-workspace`、`values`） |
| `upstream.json` + `scripts/upstream-check.mjs` | fork 基线清单与对账脚本 |
| `tests/group-status.test.mjs` | 工作区行状态汇总（running/后台/waiting/已完成/异常中止/归档排除/折叠形状） |
| `tests/session-recency.test.mjs` | `foldActivity`/`parseActivity`/`abortFromTurnEnd` 与 `sessionUpdatedAt`/`sessionAbortOf`/`deriveGroups`/`orderByRecency`/`newestGroupRecency`（组间名次与未分组归属都不认被工作组认领的会话）/`dropEmptyProjectGroups`（空项目过滤）+ 冻结快照 |

## 已知限制

- **待答 chip 与后台图标切换已实测，计数徽标仍未核对**：行尾等待胶囊（警告色底 + 脉动圆点）、「回合结束、后台任务/子代理还在跑」那一帧的后台图标（`.dsws-backgroundGlyphWrap` + 呼吸动画）都已在真机出现；折叠组行上的待答/已完成计数徽标（`.dsws-pendingBadge` 等）与已完成计数仍只有 `tests/group-status.test.mjs` 的纯函数行为，位置与数字待真机核对。
- **异常中止标记的渲染层**（行首红点、后台图标角标、`.abortedBadge`）只有纯函数与产物断言，尚无真机核对；核对时按上面的锚点复查。
- **崩溃信号依赖宿主的节流 checkpoint**：崩溃本身不写事件，`openTurn` 只能来自崩溃前最后一次缓存行；回合刚开始就崩、或缓存写失败时，冷会话没有痕迹，要等该会话被打开、resume 补写 `turn/end {interrupted}` 后才有红点。
- 三份 vendored 契约（`contract/slots.ts`、`contract/toast.ts`、`vendor/*`）与上游 `packages/client/ui-workspace` 有同步义务；宿主升级后观感或行为不对，先 diff 上游再决定是否跟进。`rows/` 五文件保持与上游 1:1 结构，当前已对齐 `dsh-v0.4.0-alpha.1` 的侧栏改动（见上「0.3.0–0.4.0-alpha.1 合并记录」）；`WorkspaceDialogs.tsx` **不是**上游逐字节副本——它保留旧宿主 rename 对话框（0.4 改名走上游 `EditProjectDialog`），删除弹窗的 `tone="warning"` 与 `t("delete")` 文案未跟（兼容旧宿主字典）。未跟进的项记在 `upstream.json` 的 backlog。一处签名联动点要留意——`WorkspaceBrowser.tsx` 对 `useSectionScroller` 的防御式调用（宿主壳不发布该钩子时也不报错）。

## 改动流程

1. 读本文件与本模块组件锚点；行为改动先确认是否属于清单列出的有意改动（不属于就要同步 `src/client/index.ts` 头注释与本文清单）。
2. 按 `../AGENTS.md`「构建与验证」跑 typecheck → build → test → harness；测试与 harness 读 `lib/`，不 build 测的是旧产物。
3. 真机按本文件「真机核对」的锚点验行为；Host 侧改动先按 `../AGENTS.md`「装载、安装与热重载」用 `set_plugin` 关→开。
4. 上游有更新时按「上游同步」复核，决策写 `upstream.json` 的 `backlog`，不另抄缺口清单。

## 维护规则

只记本模块的设计为什么、坑、锚点与上游同步义务；通用规则、构建与危险区在 `../AGENTS.md`，样式契约与模块表在 `build-and-styles.md`，不在此复制。新增坑按「症状 → 根因 → 正解（+验证指针）」入本文件；锚点先 grep 验证可命中、唯一、稳定。读到本文件与代码矛盾时以代码为准当场修。

## 真机核对

- 行为核对要点：筛选按工作区名/会话名收窄且保留树形、非匹配工作区隐藏；`按工作区`+`最近更新` 下工作区按区内可见会话最新时间排序，只被归档过滤隐藏的会话不抬升工作区排名，这类工作区与真正空工作区一起垫底。**被工作组认领的会话同样不抬升原工作区**：核对方法是把组顺序与每组「最新一行的相对时间」对齐比较（认领会话画在工作组行下面，原工作区只按它自己剩下的行排）；再按被认领会话的标题做名称筛选，应只剩工作组行——原工作区不得留下一个没有可见行的空行，未分组也不得为它开组。**工作组行也进这份顺序**：核对比「工作组行与相邻工作区行的相对时间」——一个只绑着旧会话的组要落到与它最新一行相当的工作区旁边（例：最新一行 11 小时的工作组排在「39 分钟」的工作区之后、更新一档的工作区之前），空组与找不到可见行的组在列表末尾。侧栏宽度写入 localStorage 的 `dsh-workspace-sidebar:sidebar-width` 并在启动时恢复（无存档时首次挂载即记录当前宽度）。
- 渲染锚点：折叠运行中工作区 `.dsws-folder` 内的 `[data-state="ongoing"]`（展开后消失）；后台子代理行的 `.dsws-backgroundGlyphWrap` 与呼吸动画 `dsws-workspace-background-pulse`（CSS Modules 连 keyframes 名一起按 `dsws-[local]` 改名，源码里的 `workspace-background-pulse` 不是 DOM 名）；异常中止的 `[data-state="error"]`、`.dsws-abortedBadge`、`.dsws-backgroundGlyphAbortBadge` 与 `dsh-workspace-sidebar:seen-aborts`；草稿行的 `.dsws-draftChip`；悬停冻结的 `.dsws-root[data-sort-frozen="true"]`。
- 待答 chip（已实测）：会话在等用户（待审批/计划待审/待回答）时，行尾时间位换成警告色胶囊（`.dsws-pendingChip`），文案取宿主 compact 三词，左侧 6px 圆点做 `.dsws-workspace-pending-pulse` 脉动（1.4s）；草稿标签与时间让位。核对：`[data-row-key^="session:"]` 行尾的 `[class*="pendingChip"]` 与 `[class*="pendingPulse"]`，文案与待答类型对应，无待答时回到时间/草稿。
- 后台任务标记（已实测）：会话跑前台 `pwsh` 时，该调用的 job 登记事件进投影，会话行的 `.dsws-visuallyHidden` 里出现「进行中」+「1 个后台任务运行中」，首格仍是转圈；回合结束后后台任务仍在跑时，首格切成 `.dsws-backgroundGlyphWrap`（方框终端图标 + `.dsws-workspace-background-pulse` 呼吸动画，1.5s），命令结束后标签与图标消失。判据与子代理后台图标共用 `sessionStatuses` 的 `background: !node.running`。核对：读 `[data-row-key^="session:"]` 的读屏标签与 `[class*="backgroundGlyphWrap"]`。
- 标题栏（布局已实测；「管理项目」菜单待真机核对）：宽态非 flat 时 `.dsws-headerActions` 三个按钮（折叠全部 / 视图选项 / 管理项目），`gap` 为 0、按钮中心距 28、`clientWidth === scrollWidth === 84`；「管理项目」按钮 `aria-label="管理项目"`，菜单三行见 `quick-archive.md`「真机核对」；不在搜索态时 DOM 里没有 `.dsws-searchSlot`；「折叠全部」按钮的 `aria-label` 取自 FILTER_NS 的 `header.collapseAll`，点后会话行全收、`dsh.workspace.view.v5` 的 `groupExpansion` 全为 false。
- 折叠全部 + 会话水位（已实测）：先点某组的「展开其余 N 个会话」把水位抬高，再点「折叠全部」，重新展开该组应回到默认条数（默认 5）+ 同一个「展开其余 N 个会话」（抬高的水位随折叠一起丢，与点行折叠一致）；折叠前把列表滚到中段再点，`[data-sidebar-list-area]` 的 `scrollTop` 应回到 0。
- `session.search`（已实测，直接调 `requestSearch` 座位）：请求后焦点落到 `.dsws-filterInput`，`.dsws-searchSlot` 不出现、动作簇不收起；若当时全文本搜索开着，先收起搜索并清空查询（列表回到工作区树），再聚焦筛选框——请求只驱动聚焦，不打开全文本搜索。
- 图标栏搜索（已实测）：收起侧栏后点 rail 的放大镜，侧栏展开、搜索框挂载并接住焦点（这条入口走组件本地状态，不经过 `session.search`）。
- 侧栏宽度（已实测）：拖宽后折叠→展开回到记住的宽度，`dsh-workspace-sidebar:sidebar-width` 不被默认值覆盖；重载/重启按存档恢复。0.3.0 上以官方存档 `dsh.layout.widths` 为准（插件禁用期间拖拽后的新值不被旧插件键覆盖），挂载时把最终采用的正数宽度同步写回插件键，防止随后未拖拽直接折叠重启时丢失。
- 滚动归属（已实测）：`.dsws-root` 的行内 `max-height` 是量出来的可用高度（例：871px），宿主导航滚区 `.scrollArea` 的 `scrollHeight === clientHeight`（强行写 `scrollTop` 会被夹回 0），`[data-sidebar-list-area]` 的 `overflow-y` 恒为 `auto`，`scrollTop` 可停在任意位置且回顶不重置。
- 空白会话已钉标题（待真机核对）：插件在空白会话上钉标题后，占位行标题文本应为该标题而不是「新会话」，行上仍没有时间与操作条（`blank` 位未变）。`dsh-skill-mcp-command-manager` 现在会补一对空 turn，触发命令后会话不再空白，不能用它验这条；宿主内置命令不钉标题，行仍显示「新会话」。
- 行时间不计 inbox 排队（待真机核对）：在绑定了工作组、已聊过的会话上，用 `set_plugin` 把本插件关→开（`application: applied`），侧栏行的相对时间不得变成「刚刚」。`dsh-skill-mcp-command-manager` 会在这时往会话里注入一条「命令命名已按工作组重新锚定」——日志尾部出现 `agent/inbox/spliced`（`data.inserted[0].source.kind === 'smcm-command-anchors'`），投影跳过该事件。宿主侧升到 v5 后旧 checkpoint 失效：重载后热会话按新口径重折，冷会话在被读到前回退 `updatedAt`（宿主最后一次人类 prompt 时间，不是此刻）。
- 行时间不计设置切换（待真机核对）：打开一个聊完的旧会话，不发消息切换模型、权限预设或沙箱模式，行时间与排序不得变，更不得刷成「刚刚」。重载本插件 Host 行（`set_plugin` 关→开，`application: applied`）后旧 checkpoint 按 v7 重折，行时间应回落到最后一条真实事件（如 `turn/end`）的时刻；连点切换几次再看，行时间仍停在该时刻；在该会话发送一条消息，行时间应立即变（不等回复落盘）。
- 组行「已读」按钮（待真机核对）：有未读完成/异常中止徽标的组行，徽标右侧出现「已读」文本按钮（空心灰边胶囊，悬停填底并加深；`aria-label` 以可见文字「已读」开头（后接「一键清除本组通知」），只在行悬停或菜单打开时出现，和「...」、新建会话同组）；点一次两类徽标同时消失、组内会话行的绿点/红点同步消失，`dsh-workspace-sidebar:seen-completions` 出现该组会话条目、异常中止同时进 `dsh-workspace-sidebar:seen-aborts`；只有待答徽标时没有这枚按钮；该会话再跑完一轮，徽标按新行时间重现。
- 工作组行的「...」菜单与按时间归档（待真机核对）：工作组行右侧与工作区行同款的省略号按钮，菜单含「编辑工作组…」「按时间归档…」；右键该行打开同一个菜单。打开时该行带 `.dsws-menuOpen`（opener 命中本行），同类目标的另一行不亮。0.3.0 上工作区行菜单里另有一条宿主自带的「归档所有会话」，两条并存是不同能力（见 `quick-archive.md`「菜单」节）。归档弹窗与判定口径的核对步骤见 `quick-archive.md`「真机核对」。
- 空项目过滤（待真机核对）：勾上视图选项 →「隐藏空项目」后，没有可见会话的工作区/工作组行从树里消失（`.dsws-root` 里 `.dsws-groupSection` 数量下降），菜单里该行右侧出现勾；在筛选框输入这个项目的名字（或它唯一的归档会话名），该行以同一形态重新出现（按名字命中时整行带出，不再被过滤）；清空筛选后它又消失。`localStorage['dsh-workspace-sidebar:hide-empty-projects']` 为 `'1'`，重载后仍保持；取消勾选时该键被删除。
