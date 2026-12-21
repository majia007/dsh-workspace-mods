# 快速归档（模块文档；界面文案「按时间归档」）

模块内部名与文件名仍是 `quick-archive` / 快速归档；用户可见的菜单项与弹窗标题是「按时间归档」——与宿主自带的「归档所有会话」是两条不同能力的入口，改文案是为了让用户分得清（见「菜单」节）。

范围：`src/host/archive.ts`、`src/host/routes.ts` 的 `archive` 动作、`src/client/archive/`、`src/client/index.ts` 的菜单贡献、`src/client/rows/WorkspaceBrowser.tsx` 的标题栏「管理项目」菜单、`tests/{host-archive,client-archive}.test.mjs`。全局约定、构建与样式契约见 `../AGENTS.md`；侧栏 fork 见 `sidebar-fork.md`，工作组见 `workgroups.md`。

功能：在工作区行与工作组行的「...」菜单里点「按时间归档…」，或在标题栏「管理项目」菜单里对整个侧栏归档；输入一个「x 天」，确认后把该目标（工作区 / 工作组 / 整个侧栏）的成员会话里**最后活动早于 x 天且未置顶**的那些归档（置顶会话除外，见「设计要点」）。归档是宿主的工作区注册表集合（会话不删除，视图选项切到「全部对话（显示已归档）」即可恢复）。

## 设计要点

- **容器与版式取宿主设计语言**：弹窗用 `ui-primitives` 的 `Modal`（标题、关闭钮、`description` 说明段、footer 四个座位都由它提供，不自绘 chrome），输入与按钮用宿主的 `Input` / `Button`；加宽经双类名 `min(440px,100%)`（宿主 `RiskConfirmation` 先例）+ `max-height` + `contentClassName` 滚动。**正文不再套带左右内边距的卡片**——`Modal` 的 body 已给 24px，里面再加内边距就是 34–36px，那是「看起来和宿主弹窗不一样」的来源；候选列表照宿主「停止并归档」确认框：13/20、`padding-left:18px`、允许换行、最高 132px 内滚。完整几何见 `../AGENTS.md`「样式约定」。
- **判定在客户端、执行在 Host**：阈值比的是「行上显示的那个时间」，而行时间由客户端算（`tree.ts` 的 `sessionUpdatedAt`：宿主 `updatedAt` 与本插件活动投影的最新事件时间取较新者）。所以候选会话由浏览区用自己的快照现算（`WorkspaceBrowser` 的 `archiveSessionsOf`），Host 只接收 id 列表逐个执行——Host 不再复制一份「最近活动」推导，界面写的「将归档 N 个」与侧栏的行来自同一份快照。
- **边界是严格小于**：`lastActivityAt < now - days × 一天`。刚好 x 天前有活动的不归档（`tests/client-archive.test.mjs` 钉住）。时间取 `Date.now()`，弹窗打开与改阈值时算一次；确认提交的就是弹窗里列出的那份清单（不在提交瞬间重算，否则「归档 N 个」会与真正提交的名单对不上）。
- **成员口径与单行归档一致**：工作区取宿主注册表里的 `sessionIds`；工作组取 `boundByProfile`（Host 绑定 + 本机认领，与组行成员同一份）。名单是**成员**而不是画出来的行——非当前空白与子代理会话同样计入（很久没动的空白正是要收的旧东西，见「已知限制」）。**已归档的会话先排除**——它们已经不在默认视图里，不该被再数一次，也不该被当作「旧」再提交一遍。**置顶会话同样不归档**——置顶集（`pinnedSessionIds`，注册表全局，与行上置顶标记同一来源）里的会话在候选上带 `pinned` 标记，`selectStaleSessions` 排除；手动置顶就是明确要它留在侧栏，不按时间收走。**列表快照里还没有摘要的会话也先排除**——名单可能先于列表到达，这样的会话在侧栏上画不出行、也就没有「行上的时间」；拿 0 当时间会把它当成最旧的一批归档掉。判据与 `tree.ts` 的行派生同一条（`list.byId[id] === undefined` 就跳过）。
- **整栏归档取三份名单的并集**：标题栏入口的目标是 `{ kind: 'all' }`，候选 = 所有工作区的 `sessionIds` + `boundByProfile` 的绑定成员 + 未分组成员（`ungroupedMemberIds`），`unionSessionIds` 去重（工作组绑定的会话本来就在它所属工作区的名单里，直接拼接会让同一个会话算两次）。排除规则与单行归档同一条：已归档的、列表里还没有摘要的先跳过，置顶的在筛选层排除。
- **逐条执行、部分失败可见**：Host 对每个 id 调 `workspaceRegistry.archiveSession`，一条失败（宿主的 `WorkspaceActivityReport` 拒绝、会话已不存在）不影响其余；失败原文随 200 回包带回面板。全部成功才关弹窗（行自己从侧栏消失就是反馈）；部分失败保留弹窗并显示「已归档 N 个，M 个未能归档：<原文>」。
- **不传 `stopActivity`**：阈值本就意味着会话是静的；真撞上正在跑的会话时让宿主拒绝并报原文，比先停掉用户的工作更符合「按时间归档」的语义。
- **不设条数上限**：路由只挡空清单，提交多少条就逐个归档多少条；整栏归档一次可能提交很多 id，条数闸门没有意义（请求体大小由路由的读取上限兜底）。
- **三个入口共用一个弹窗**：行菜单入口在 `src/client/index.ts`（客户端 apply，拿不到 React 数据），标题栏入口在浏览区自己（`WorkspaceBrowser` 的 `ManageMenu`），弹窗常驻在浏览区（拿得到快照），中间靠 `archive/ui.ts` 的模块状态传「为谁打开」。入口只调 `openArchive(target)`：行菜单传 `{kind:'workspace'|'profile',id,name}`，标题栏传 `{kind:'all'}`。
- **契约依据（DSH 升级后按 checkout 复核）**：菜单贡献、动作与按钮 props 的形状在 `packages/client/ui-context-menu/src/client/types.ts`（`MenuContribution` / `MenuAction` / `ContextMenuButtonProps`；重复 id 的限制只在同一个目标族内，所以两个目标族都用 `archive-stale` 不算重复）；`contextMenu.button` 工厂按 `registeredKinds` 决定画不画按钮；归档入口 `archiveSession(sessionId, options?)` 在 `packages/workspace/workspace/src/index.ts`，不传 `stopActivity` 时正在跑的会话由它拒绝。

## 菜单

- **工作区行**：宿主自己的 `workspace` 目标族，本插件注册一条 `order: 200` 的贡献（重命名 100 / 按时间归档 200 / 宿主「归档所有会话」250 / 删除工作区 300；「归档所有会话」是 0.3.0 才加的条目，0.2.2 上是重命名 / 按时间归档 / 删除工作区。宿主的那几条不动），所以外观、键盘巡回、关闭行为与「在文件夹显示」等同列条目完全一致。目标族是宿主的，行上不用改渲染。
- **与宿主「归档所有会话」并存（0.3.0 起）**：0.3.0 上两条都在同一个菜单里，是**不同能力**，都保留。宿主那条（`order: 250`）一次归档该工作区全部未归档会话、点了即执行，任一会话在跑就整批拒绝；本插件这条按天数阈值筛选、弹窗先列候选、逐条执行且部分失败可见。文案因此写成「按时间归档…」而不是「快速归档…」——「快速」描述的是速度，与「全部」并排时反而分不清哪条按时间筛。改文案时同步 `src/client/index.ts` 的 `FILTER_NS.menu.archive` 与 `ArchiveDialog` 的标题。
- **工作组行**：工作组不是宿主工作区记录，宿主没有它的菜单，所以本插件自注册一个目标族 `workgroup`（declare-merge 在 `contract/slots.ts`，与 `workspace` 并列；该文件是上游契约的 vendored 副本，重 vendor 时这段是本插件独有的增补，要保留）。行上渲染宿主的 `contextMenu.button` 工厂（同一个触发器、同一个覆盖层），条目有「编辑工作组…」（原行内铅笔按钮移进来）与「按时间归档…」（带分隔线）。右键菜单同样打开它（`getTriggerProps`）。
- **标题栏**：`管理项目` 菜单（齿轮图标，动作簇最右）里最后一行是「按时间归档…」（前面有分隔线），打开 `{kind:'all'}` 目标；范围是整个侧栏，说明段以「所有工作区、工作组与未分组会话」开头。这个入口在 `WorkspaceBrowser` 里，不需要经 `contextMenus` 注册。
- **图标**：动作的 `icon.key` 由 `contextMenu.icon` 具名槽解析。本插件用自己的键（`workspace-sidebar:archive`、`workspace-sidebar:edit-workgroup`）注册图标，不借宿主的键（那是一份跨包共享的命名空间，别的包可能按同名键注册别的图标）。
- **菜单触发器只在「该目标族有贡献」时渲染**：`contextMenu.button` 读 `registeredKinds`。贡献在 apply 里注册，客户端插件卸载时一起消失——所以工作组行的菜单按钮生命与插件一致，不需要额外开关。

## 组件锚点

| 文件 | 职责 |
|---|---|
| `src/host/archive.ts` | 逐条归档会话：`workspaceRegistry` 每次现取（apply 时可能还没出现）、保留服务方法调用上下文、一条失败不影响其余、失败带原文；注册表不可用抛错（路由回 500） |
| `src/host/routes.ts` | `POST /workspace-mods/api/profiles`（改名前的 `/workspace-sidebar/api/profiles` 仍作别名保留，同一 handler）的 `action: 'archive'`：校验 `sessionIds`（非空）→ 执行 → `{ ok, archived, failed }`；栅栏与 `application/json` 校验同其它动作 |
| `src/client/archive/select.ts` | 纯函数：`parseDays`（1..999 整数）、`selectStaleSessions`（严格早于 cutoff 且未置顶）、`countStalePinnedSessions`（超阈值的置顶会话计数，供弹窗在无候选时说明原因）、`unionSessionIds`（整栏归档的名单并集去重）、`DAY_MS`/`MAX_ARCHIVE_DAYS` |
| `src/client/archive/api.ts` | 一条 POST 与回包收窄（失败清单逐条带 `sessionId`/`error`） |
| `src/client/archive/ui.ts` | 弹窗模块状态（目标、阈值原文、在途、错误）与 `openArchive`/`closeArchive` 等动作 |
| `src/client/archive/ArchiveDialog.tsx` | 弹窗：宿主 `Modal`（标题/关闭钮/description/footer）+ `Input` 天数 + `Button` 快捷档位（7/30/90/180 天）+ 候选预览（最多 5 条）+ 确认；说明段按目标称呼（工作区「名」/ 工作组「名」/ 所有工作区、工作组与未分组会话）；样式在 `ArchiveDialog.module.css`（类名一律 `archive*` 前缀） |
| `src/client/index.ts` | 菜单贡献：工作区行 `order: 200`、工作组行目标族；`contextMenu.icon` 两个具名图标；`inject` 加 `contextMenus` |
| `src/client/rows/Rows.tsx` | 工作组行：`...` 菜单触发器（`renderFactorySlot('contextMenu.button', …)`）、右键目标、`menuOpen` 高亮也认 `workgroup` 目标；行内编辑按钮已移除 |
| `src/client/rows/WorkspaceBrowser.tsx` | `archiveSessionsOf(target)`：从快照算出成员与最后活动时间（排除已归档与列表里还没有摘要的，置顶会话带 `pinned` 标记交筛选层排除；`all` 取三份名单的并集）；标题栏「管理项目」菜单（`ManageMenu`）的归档入口；挂载 `ArchiveDialog` |
| `tests/host-archive.test.mjs` | 逐条归档/失败隔离/注册表缺失/路由校验与回包 |
| `tests/client-archive.test.mjs` | 阈值解析与候选筛选（边界、无效输入、顺序） |
| `tests/client-artifact.test.mjs` | 产物断言：候选循环对缺摘要的会话跳过 |

## 已知限制

- **只能归档，不能取消**：恢复走宿主的视图选项（「全部对话（显示已归档）」）或会话行菜单的「取消归档」；本弹窗不提供撤销。
- **阈值看「最后活动」，置顶除外**：置顶会话不进候选（见「设计要点」）；空白会话（含非当前空白）与子代理会话仍在候选里——它们是「很久没动」的会话，正是这个功能要收的东西；除置顶外没有额外过滤，避免隐藏规则与行上显示的时间对不上。
- **归档在跑的工作会失败**：宿主的活动检查会拒绝正在跑的会话，失败原文回显在弹窗里（不会先停掉它）。要归档就得等它停下或先手动停止。

## 真机核对

- 工作区行「...」（已实测的做法同宿主的菜单）：0.3.0 上菜单里「重命名」与「归档所有会话」（宿主条目）之间出现「按时间归档…」（0.2.2 没有宿主那条，夹在「重命名」与「删除工作区」之间），带归档图标；点开后弹窗标题「按时间归档」，标题下是说明段（`工作区「<名称>」里最后活动超过 N 天没有变动的会话会被归档…`），正文第一行「归档阈值」+ 输入框 +「天」+ 7/30/90/180 天快捷档位，确认按钮文字随候选数变化（「归档 N 个」，无候选时禁用）。版式对齐宿主对话框：标题栏 58px 高、关闭钮 28×28 贴右、正文左右各 24px 缩进（内部不再有第二层内边距）、输入框 32px 高、档位按钮 28px 高。
- 工作组行（待实测）：行尾「...」按钮（不再有铅笔按钮）打开与工作区行同款的弹窗，「编辑工作组…」打开配置对话框、直接进该组编辑器；「按时间归档…」弹归档弹窗，说明段以「工作组「<名称>」」开头。右键该行也打开同一个菜单；菜单打开时行仍带 `.dsws-menuOpen` 高亮。
- 标题栏「管理项目」（待实测）：宽态动作簇最右是齿轮按钮（`aria-label="管理项目"`），菜单三行——「添加工作区」（行尾带快捷键）、「配置工作组」、分隔线、「按时间归档…」；点「按时间归档…」后弹窗说明段以「所有工作区、工作组与未分组会话」开头，候选数与侧栏里超过阈值的行数一致。图标栏（收起态）里也只有这一枚按钮，菜单同样可用。
- 归档效果（待实测）：选一个含旧会话的工作组，阈值填 1 天并确认——弹窗关闭，那些行从侧栏消失；`POST /workspace-mods/api/profiles`（带 `{"action":"archive","sessionIds":[…]}`）回 200 且 `archived` 非空；把视图选项切到「全部对话（显示已归档）」，被归档的行以灰态回到原位，点它们提示「已归档对话暂时无法查看」。
- 失败路径（待实测）：对正在跑一轮的会话所在工作区归档，弹窗不关、显示「已归档 N 个，M 个未能归档：<宿主原文>」，该行仍在。
- Host 侧改动不会自动热更：先按 `../AGENTS.md`「装载、安装与热重载」对 `include:workspace-mods` 关→开。

## 坑

> ⚠️ **工作组行的菜单按钮只在贡献注册后出现，而贡献依赖 `contextMenus` 服务**
> 症状：工作组行右边只有一个「新建会话」按钮，没有「...」；或菜单点开是空的。
> 根因：`contextMenu.button` 工厂读 `contextMenus.registeredKinds`，目标族没有注册贡献时直接 `return null`；`workgroup` 族是本插件自注册的，贡献注册在客户端 apply 里，而 apply 要等 `inject` 里的 `contextMenus` 服务就绪才跑。
> 正解：客户端 `inject` 必须包含 `contextMenus`（`scripts/harness.mjs` 钉住清单与两条贡献的 id/目标族/order）；目标族在 `contract/slots.ts` 里 declare-merge 一份，漏了这份声明连类型都不认。

> ⚠️ **`contextMenu.icon` 是跨包共享的键空间，图标键要带本插件前缀**
> 症状：菜单项没有图标，或偶尔显示成别的插件的图标。
> 根因：宿主的图标槽按 `icon.key` 解析（`contextMenu.icon` keyed slot），键不带命名空间时与别的包撞键，后注册的覆盖先注册的。
> 正解：用 `workspace-sidebar:archive` / `workspace-sidebar:edit-workgroup` 这类带包名的键，并在 `ctx.slots.inject('contextMenu.icon', …)` 里注册（槽位由宿主声明，裸 `register` 在冷启动会抛）。

> ⚠️ **归档判定与行时间必须同一口径**
> 症状：弹窗说「将归档 12 个会话」，但侧栏里数出来的旧行不是 12 个。
> 根因：判定若只看宿主 `updatedAt`（最近一次用户提示），长回合里行上显示的是插件活动投影的新时间，两边会对不上；反之若看投影但算的是「小于等于」，边界那一行会与行上「刚好 x 天」的显示错开。
> 正解：候选时间只用 `sessionUpdatedAt`（`tree.ts`，行时间唯一口径），边界用严格小于；`tests/client-archive.test.mjs` 钉住筛选口径。

## 维护规则

只记本模块的设计为什么、坑、锚点与真机口径；通用规则在 `../AGENTS.md`。判定口径或阈值范围变更要同步 `ArchiveDialog` 的输入校验与 `select.ts` 的常量（一处定义两处消费是不可能的——面板文案里的「1–999」写死在 JSX，改范围时一起改）。
