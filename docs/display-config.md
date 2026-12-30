# 「工作台配置」配置页：侧栏显示、会话与消息、@ 补全、Git 工作树、子代理、工作组

本插件的用户配置统一收在一张**独立全页配置页**「工作台配置」里：侧栏全局面板列表有一个入口，
主区域打开多页签配置页——**侧栏显示**、**会话与消息**、**@ 补全**、**Git 工作树**、**子代理**、**工作组**。它取代了旧的
「组合包详情页内嵌表单 + 行配置页表单」两处入口（`plugins.bundle.config` / `plugins.row.config`
与 `ConfigSection` 组件已删除）。

**折叠不是归档**：被条数或时间阈值挡住的会话仍留在组里，行尾的「展开其余 N 个会话」把它们作为
一批放出；归档是另一条路径（[quick-archive.md](quick-archive.md)），会从侧栏隐藏并需要视图过滤恢复。
显示配置只影响侧栏画多少行，不改会话、不改绑定、不写事件。

**限流不是配额**：会话间消息的窗口只防两个会话互相回信时的死循环。拒绝一次后等窗口滑过即恢复，
不写会话事件，也不改变任何绑定。

子代理相关的字段语义、`session_spawn`、描述信息与上下文提示、AGENTS.md 闸门与 scc 档位联动见
[subagent-profiles.md](subagent-profiles.md)；本文只记配置页版式、各页签的字段与数据/接口。

## 数据与接口

配置与工作组共用 `$DSH_HOME/workspace-mods.json`（`DSH_HOME` 未设置时
`~/.dsh/workspace-mods.json`），当前 `version: 4`：

```jsonc
{
  "version": 4,
  "profiles": [],          // 工作组配置（见 workgroups.md）
  "sessions": {},          // 会话 → 显式绑定
  "worktrees": {},         // 会话 → 本插件建的检出
  "display": {
    "visibleLimit": 5,     // 每组默认非空白会话行数：1..999
    "collapseHours": 0     // 早于 N 小时折叠；0 = 关闭：0..8760（一年）
  },
  "messaging": {
    "windowSeconds": 60,   // 限流窗口：1..3600 秒
    "maxMessages": 30,     // 窗口内同一对会话最多互发：1..1000 条
    "readMode": "body",    // session_read 默认模式：body | full
    "readLimit": 20        // session_read 默认条数：1..100（工具参数上限单独为 1..200）
  },
  "worktree": {
    "directory": ".worktrees", // 检出池目录（相对源仓库根，不能是绝对路径或含 ..）
    "depth": 3                // 子仓库递归层数：0..6，0 = 不自动检出子仓库
  },
  "reference": {
    "directories": [],       // @ 补全匹配目录（相对搜索根，如 ".agents"，最多 20 条）
    "maxEntries": 50000,     // 每个搜索根最多收录条目数：100..1000000，各根独立计数，合并总数可超过此值
    "unlimitedOnEmpty": true, // 受限索引零结果时忽略每目录预算继续搜索（默认开）
    "slashAsSeparator": true  // 把相对查询里的 / 当路径分隔符拆段模糊匹配（默认开）
  },
  "subagents": {            // 具名子代理配置（描述信息/上下文提示）+ 默认描述信息（见 subagent-profiles.md）
    "identityFallback": "auto",
    "items": []
  },
  "subagentSessions": {}    // 子代理会话登记（有界 500，创建时写，见 subagent-profiles.md）
}
```

### 状态文件改名与自动迁移

- 新路径是 `$DSH_HOME/workspace-mods.json`。首次加载时：新文件存在就读它；否则读旧
  `$DSH_HOME/workspace-sidebar.json`（v1–v4 任意版本），归一化成 v4 后写新文件，并把旧文件改名
  `workspace-sidebar.json.migrated`（保留原内容作回滚备份）。
- 迁移顺序保证中途失败最坏只留下旧文件、不丢既有配置；旧文件损坏时记诊断并回落默认，不覆盖新文件。
  要回滚旧版本，把 `.migrated` 改回原名即可（新文件需要自行移走）。
- 读入接受 v1–v4（不按 `version` 分支，缺字段补默认、未知字段丢弃），输出恒为 `version: 4`。
- 缺字段、坏值、越界由 `src/display.ts` 的 `normalizeDisplay`、`src/messaging.ts` 的
  `normalizeMessaging`、`src/worktree-config.ts` 的 `normalizeWorktree`、`src/reference-config.ts` 的
  `normalizeReference` 归一：条数夹到 `1..999`、
  小时夹到 `0..8760`、窗口夹到 `1..3600`、条数夹到 `1..1000`、`readMode` 非 `full` 一律 `body`、
  `readLimit` 夹到 `1..100`（非数字回落默认 `5 / 0`、`60 / 30`、`body / 20`）；工作树目录非法
  （绝对路径、`..`、空段）回落 `.worktrees`，深度夹到 `0..6`、坏值回落 3；`reference.directories`
  逐条按 `normalizeReferenceDirectory` 校验（坏项丢弃、去重、最多 20 条），`reference.maxEntries`
  夹到 `100..1000000`、坏值回落默认 `50000`（每个搜索根的条目预算，不是整棵索引总上限）；
  `reference.unlimitedOnEmpty` / `reference.slashAsSeparator` 非布尔值回落默认 `true`。`subagents` 读入用宽松
  归一化（坏字段丢弃）；保存时用严格校验（非法值返回 400、不落盘）。
- Host 与客户端各调一次（同一份 normalize / validate）：客户端提交前校验一次，Host 不信客户端再
  归一或校验一次。
- 旧文件没有 `display` / `messaging` / `worktree` / `reference` / `subagents` / `subagentSessions` 时读入补默认值；
  `removeProfile` 等写操作保留这些配置段（写状态时 `{...state}` 而不是重建对象）。

### HTTP 路由与快照

- 路由：`/workspace-mods/api/profiles`（`GET` 读快照、`POST` 写一次变更并回完整快照）。旧路径
  `/workspace-sidebar/api/profiles` **仍作为别名保留**（同一 handler，一个过渡周期；外部旧脚本与
  热更交错窗口可用）；客户端两处路由常量（`src/client/profiles/api.ts`、`src/client/archive/api.ts`）
  只认新路径。
- 快照字段：`ok`、`version`、`profiles`、`sessions`（会话 → 有效绑定的工作组 id）、`mainDirs`
  （同一批会话 → 有效主目录）、`worktrees`、`display`、`messaging`、`worktree`、`reference`、`subagents`、
  `subagentOptions`（`presets` / `models` / `profiles` 三类，各自 `available` / `reason` / `items`；
  `profiles.protocolVersion`）、`resolved`。客户端 `toSnapshot` 容忍旧 Host 缺 `version` 与新字段
  （缺省时页面显示不可用/默认，不崩）。
- `POST` 动作：`save` / `delete` / `bind` / `display` / `messaging` / `worktree-config` / `reference` / `subagents` /
  `archive` / `worktree-info` / `worktree`。本文相关的五个配置动作：
  - `display`：`{ action: 'display', visibleLimit, collapseHours }`；
  - `messaging`：`{ action: 'messaging', windowSeconds, maxMessages, readMode, readLimit }`；
  - `worktree-config`：`{ action: 'worktree-config', directory, depth }`；
  - `reference`：`{ action: 'reference', directories: string[], maxEntries: number, unlimitedOnEmpty: boolean,
    slashAsSeparator: boolean }`，严格校验（含预算 `100..1000000` 整数与两个布尔开关），失败 400 且不写状态；
  - `subagents`：`{ action: 'subagents', subagents: <严格校验后的配置> }`，校验失败 400 且不写状态。
- 全部动作共用 connection 信任栅栏（`admit` / 回退 `requestRejection`，失败 401/403 由栅栏决定）、
  POST 要求 `application/json`（否则 415）、非法 body 400；配置动作都不改绑定、不触发工作区登记刷新。
- 客户端 `ProfilesSnapshot` 带上新字段；`profiles/ui.ts` 的模块 store 在保存后换上 Host 返回的快照，
  侧栏、配置页、worktree 对话框、`session_send` 的限流器与 `session_read` 的默认值读同一份。

## 配置页版式与注册

**注册**（`src/client/index.ts`）：

- 侧栏入口：`ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist',
  id: 'workspace-mods', order: 50, label: () => '工作台配置' }, ConfigSidebarGlyph))`。`order: 50` 排在
  同区已有的全局面板之后；`label` 与页面标题同字；图标 `ConfigSidebarGlyph` 接受宿主给的
  `{ size, active }` 并渲染 SVG（`active` 时协作节点填实，未选中只描边）。
- 主面板页：`ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'workspace-mods',
  inject: () => ({ presentation: 'panel', ...(layout() === undefined ? {} : { closePanel: closeConfigPanel }) }) },
  ConfigPage))`。`main` 按 `key` 与入口 id 配对；`inject` 返回的 face 带 `presentation: 'panel'`。
- 关闭动作：客户端的静态 `inject` 名单不动（仍为 `['slots', 'uiWorkspace', 'locale', 'contextMenus']`），
  `layout` 是可选服务——`apply` 里动态 `ctx.inject(['layout'], ...)` 捕获，`closeConfigPanel` 调
  `layout()?.selectPanel?.(null)` 关闭面板。**没有 layout 服务时不传 `closePanel`，页头不渲染关闭钮**；
  侧栏入口仍可切换页面。侧栏入口点击由布局层自己完成（入口只给图标与名称）。
- **旧槽已删除**：不再注册 `plugins.bundle.config` / `plugins.row.config`，`ConfigSection.tsx/.module.css`
  已删除；组合包详情页与行配置页不再出现本插件的配置表单。

**页面骨架**（自上而下，`ConfigPage.tsx` + `ConfigPage.module.css`，类名带 `configPage` 前缀）：

| 区段 | 几何 / 规则 |
|---|---|
| 页头 | 34×34 图标（`radius-sm`、`bg-layer-2`）+ 标题「工作台配置」16/24 600 + 说明 12/18 `label-secondary`；内距 `14px 22px 12px`，底部分隔线 0.5px `border-l4`；关闭钮 30×30 `radius-sm` 贴右（仅 `closePanel` 存在时渲染，`aria-label="关闭"`） |
| 固定页签行 | 页头分隔线之下、滚动区之上，内距 `12px 22px 10px`；轨道抄宿主 `SegmentedTabs` `sm` 档：padding 2px、圆角 `md+2`、底色 `bg-module-platform`；页签高 30px、`0 16px`、13/20、未选 500/`label-secondary`；选中 `bg-layer-3` + 0.5px `border-l3`、600；未保存时页签右侧一枚 6px 圆点（`corner-shape: round`），`title` 注明「（有未保存的改动）」。页签按钮是 `role="tab"`，带 `id="workspace-mods-tab-<id>"`、`aria-controls`、`aria-selected`、`data-tab`、`data-dirty="1"` |
| 可滚动正文 | `.configPageScroll`：`padding: 12px 22px 26px`、卡片间 gap 14px；所有页签面板**常挂载**、用 `hidden` 隐藏（样式显式 `.configPagePanel[hidden] { display: none }`，切页签不丢草稿）。面板是 `role="tabpanel"`、`id="workspace-mods-panel-<id>"`、`aria-labelledby` |
| 卡片 | 0.5px `border-l4` + `bg-layer-1` + `radius-lg`、本体内距 0；卡头（`padding: 12px 16px`，标题 13/20 600 + 可选描述 12/18 `label-tertiary`，允许换行）与正文之间 0.5px `border-l4` 分隔线；正文（`padding: 10px 16px 14px`、gap 12px） |
| 字段 | 标签在上（13/20 `label-secondary`）、控件在下（gap 6px）；数字输入用 `type="text"` + `inputMode="numeric"`、32px 高、宽 104px；下拉 `width:100%; max-width:360px; height:32px`（子代理条目内的多列网格例外：控件叠满宽变体 `.configPageSubagentFill` 覆盖限宽、填满列宽，`SelectControl` 有 `className` 叠加位；名称输入框同样满宽，不用数字字段的 104px 定宽）；文本域 `max-width:560px; min-height:96px`（子代理自定义描述/上下文提示文本域同理满宽）；输入框右侧单位 12/18 |
| 页签动作行 | 卡片流下方一行：`保存`（primary）+ `还原`（outline）左对齐，右侧状态行（12/18；`data-kind` 为 `info` / `ok` / `error`，错误时 `role="alert"`，否则 `role="status"`）。未保存、无消息时写「有未保存的改动」；已保存写「已保存」；校验或 Host 错误显示原文 |
| 底部页脚 | 固定页底（`padding: 12px 22px`，顶部分隔线 0.5px，`bg-layer-1`）：左侧「重新读取」按钮（`aria-label="重新读取配置（丢弃所有未保存草稿）"`），右侧全局状态（`data-kind`、`role`）。常驻提示初始为「各页签的草稿互相独立；保存只提交当前页签，「重新读取」会丢弃全部未保存草稿。」；重新读取成功写「已重新读取配置，全部未保存草稿已丢弃」，失败写「重新读取失败：<原因>」 |
| 加载 / 错误态 | 页头与页签常显；快照未到时正文显示「正在读取配置快照…」（`role="status"`）；首读失败时正文挂错误卡（`data-state="load-error"`：标题「读取配置失败」、Host 原文 `role="alert"`、`重试` 按钮），不把整页替换成一行提示 |

**草稿与保存语义**（纯逻辑在 `src/client/config/page-model.ts`，页面只渲染与交互）：

- 每页签持有自己的草稿（数字保持输入框文本，下拉保持原始值；提交时才校验/转换）。基线是最近一份
  宿主快照；脏判定按页签比较归一化后的值（子代理条目去文本首尾空白、下拉值原样、`custom` 之外忽略
  `descriptionText` / `contextPromptText`；@ 匹配目录按项去首尾空白比较，索引预算按数字文本去空白比较，搜索行为两个开关按布尔值原样比较），所以「改过又还原」能判回干净。页签圆点、`保存` 与 `还原` 的禁用都看本页签脏判定。
- `保存` 只提交**当前页签**的动作（`display` / `messaging` / `reference` / `worktree-config` / `subagents`）；提交前
  客户端先校验（`buildSaveAction`），非法输入不发请求、错误写进本页签状态行。保存中该页签两个按钮
  都禁用（保存按钮文字「保存中…」），其余页签互不阻塞。
- 保存成功：用返回快照更新基线——已保存页签草稿回到宿主值（保存期间该页签又被改过时保留更新的
  草稿），**非脏页签跟随新基线，脏页签保留草稿**；本页签状态行写「已保存」。保存失败：保留草稿并
  显示 Host 原文。
- `还原`：只把当前页签草稿重置为基线，其余页签不动，并清掉本页签状态行。
- 「重新读取」：重拉快照并**丢弃所有带草稿页签的全部未保存草稿**（`dispatch({ type: 'reset', ... })`），清空
  所有页签状态行；重新读取中或任一页签保存中时按钮禁用（文案「读取中…」）。失败保留草稿，只在页脚
  提示。挂载时仅在 store 为空时读一次快照（`ensureProfilesLoaded()`），其余刷新由「重新读取」与保存
  回包负责。
- 页面外的快照更新（侧栏绑定变化、别的页签保存回包等）经模块 store 触发：干净页签跟随新基线、脏
  页签保留用户输入。
- 保存成功后侧栏的 `WorkspaceBrowser` 与 `session_send` 限流器、`session_read` 默认值立即按新快照
  生效，不需要重开页面；Host 侧不重载、不重启。
- **宿主版本守卫**：快照 `version` 必须严格为 4（`isHostSnapshotCompatible`）；旧 Host 缺 `version`
  或版本不符时禁用带草稿页签的保存按钮（工作组页签无草稿、无保存按钮，不受影响），页脚与点击保存都提示 `HOST_OUTDATED_HINT`（先重载插件或
  重启桌面），避免新 client 把新字段（如 `messaging.readMode/readLimit`）提交给旧 Host 被静默
  归一成默认值。还原与重新读取仍可用。
- **跨页签并发保存**：写回包晚于另一次写落地时（`appliedAtStart !== appliedMutations`），只把本次
  动作对应的配置段（`display` / `messaging` / `worktree` / `subagents`）合入当前快照，不用旧回包
  整份覆盖另一页签刚保存的新值；绑定动作仍按会话 id 合并绑定字段。
- **可访问性**：页签为 roving tabindex（仅选中项 `tabIndex=0`），←/→/Home/End 切换并移动焦点；
  脏页签的 `aria-label` 附「（有未保存的改动）」，不只依赖圆点与 `title`。「重新读取」用 ref
  防同 tick 重入；保存成功但未带回快照时按错误提示处理，不谎报已保存。
- **下拉控件**：配置页所有下拉（含子代理的预设/提供方/模型/思考等级/档位目录）统一用原生
  `<select>`，本页不需要搜索；需要筛选的长列表/动态目录下拉才用公共 `FilterSelect`（工作组对话框）。

## 页签与字段

### 1. 侧栏显示（`display`）

- 卡片「侧栏默认显示」：默认最多显示（`data-field="display.visibleLimit"`，`aria-label="默认最多显示的项目数"`，
  单位「个项目」）；自动折叠早于（`data-field="display.collapseHours"`，`aria-label="自动折叠的小时数"`，
  单位「小时的项目」）。说明写条数范围 `1–999`、小时范围 `0–8760`（0 关闭自动折叠），以及运行中、
  等用户、异常、草稿、当前会话等需要留意的行不受时间阈值影响。
- 提交动作：`{ action: 'display', visibleLimit, collapseHours }`；校验：`visibleLimit` 1–999 整数、
  `collapseHours` 0–8760 整数。

### 2. 会话与消息（`messaging`）

- 卡片「会话间消息」：限流窗口（`messaging.windowSeconds`，`aria-label="限流窗口的秒数"`，单位「秒」）；
  窗口内最多互发（`messaging.maxMessages`，`aria-label="窗口内允许互发的条数"`，单位「条」）；
  `session_read` 默认模式（`messaging.readMode`，原生 select，`aria-label="session_read 默认读取模式"`，
  选项 `body`「正文（正文与工具调用摘要）」/ `full`「完整（保留全部内容块）」）；默认读取条数
  （`messaging.readLimit`，`aria-label="session_read 默认读取条数"`，单位「条」）。
- 说明：窗口 `1–3600` 秒、窗口内条数 `1–1000` 条、默认条数 `1–100` 条；限流只防死循环、不是配额，
  超限时单次发送被拒、等窗口滑过恢复；默认模式与条数只在 `session_read` 未显式传参时生效。
- 提交动作：`{ action: 'messaging', windowSeconds, maxMessages, readMode, readLimit }`；校验四项整数
  区间且 `readMode` 只能 `body`/`full`。

### 3. @ 补全（`reference`）

- 卡片「@ 匹配目录」：目录列表（每行一个宽输入框，`aria-label="第 N 个 @ 匹配目录"`、
  `data-field="reference.directory.N"`，右侧「删除」按钮 `data-action="remove-reference-directory"`；
  底部「添加目录」按钮，最多 20 条）。说明写：每条填相对路径，会在每个搜索根（会话当前工作目录与
  工作组各条目录）下查找同名子目录并并进 `@` 补全；目录名以 `.` 开头也能默认命中（不被隐藏规则过滤），
  目录内部的隐藏文件仍按原规则（片段以 `.` 开头才显示）；不配置时行为与之前一致。
- 卡片「补全索引」：每个目录最多收录（`data-field="reference.maxEntries"`、
  `aria-label="每个目录最多收录的索引条目数"`，单位「条」）。说明写范围 `100–1000000`、默认 `50000`；
  每个搜索根（工作组各条目录与配置的匹配目录）各自独立应用这个预算、互不挤占，合并后的索引总条目
  可以超过这个值；保存后下一次查询按新预算重建索引。
- 卡片「搜索行为」：两个 `role="switch"` 按钮整行可点（`aria-checked` 同步选中态）：
  「空结果时忽略单目录上限继续搜索」（`data-field="reference.unlimitedOnEmpty"`）：受限索引零结果时
  忽略每目录预算继续向下搜索，直到收满一屏匹配或确认没有结果；「把 / 当作路径分隔符匹配」
  （`data-field="reference.slashAsSeparator"`）：含 `/` 的相对查询拆成多段，每段只在一个路径段内
  模糊匹配（不能跨目录拼字），各段按路径顺序允许跳过中间目录；例如 `aaa/vvv` 可匹配
  `aaa111/ccc/22vvvv22`，并同时搜索当前工作目录与工作组各目录。两个开关默认都开。
- 校验与归一化：`src/reference-config.ts` 的 `normalizeReferenceDirectory` 去首尾空白、反斜杠转 `/`、
  去尾 `/` 与开头 `./`；空项、绝对路径、含空段/`.`/`..`、超 200 字符都拒绝，重复项报错。最多 20 条。
  `maxEntries` 必须是 `100–1000000` 的整数（读盘归一越界夹紧、坏值回落 `50000`）；两个开关必须是布尔值
  （读盘归一坏值回落 `true`）。
- 提交动作：`{ action: 'reference', directories: [...], maxEntries, unlimitedOnEmpty, slashAsSeparator }`；
  客户端先校验（`validateReferenceDraft`），非法不发请求并把错误写进页签状态行；Host 再调
  `validateReferenceInput` 严格校验（非法 400、不落盘）。
- 生效：Host 每次 `@` 补全查询时从 `runtime.state().reference` 现解析匹配目录（cwd + 工作组各条目录
  下的相对路径，去重、不要求目录已存在）、每个搜索根的条目预算与两个搜索行为开关；补全范围缓存键包含
  匹配目录、索引预算与开关，保存后下一次查询自动换用新索引。扫描是广度优先（BFS，队列 + 游标），
  受限索引零结果、本轮索引确实被单目录预算截断且开关打开时，无预算兜底搜索同样按广度优先继续、
  收满一屏匹配或穷尽即停（完整索引本来就没有匹配时不会绕过陈旧缓存重扫磁盘）。

### 4. Git 工作树（`worktree`）

- 卡片「Git 工作树」：检出池目录（`worktree.directory`，`aria-label="检出池目录（相对源仓库根）"`，
  宽输入框 `min(320px,100%)`）；子仓库递归深度（`worktree.depth`，`aria-label="子仓库递归层数"`，
  单位「层」）。说明目录相对源仓库根（默认 `.worktrees`）、不能是绝对路径或含 `..`；深度 `0–6`
  层（默认 3，0 表示不自动检出子仓库）；子仓库按源树相对路径跟随父检出建在同一检出目录里。
- 提交动作：`{ action: 'worktree-config', directory, depth }`；校验目录（`isValidWorktreeDirectory`：
  相对路径、无空段/`.`/`..`）与深度 0–6 整数，提交前用 `normalizeWorktreeDirectory` 归一。

### 5. 子代理（`subagents`）

- 卡片「默认描述信息」：`subagents.identityFallback`（`aria-label="默认描述信息"`），选项
  「默认生成描述」（`auto`）/「不生成描述」（`none`）；说明具名子代理的「描述信息」选「跟随默认」时使用这里的设置，上下文提示选「使用描述信息」时注入也按同一设置渲染。
- 卡片「具名子代理」：说明保存的是具名配置、不会创建子代理，`session_spawn` 的 `config` 参数按名称
  引用；空列表有引导文案与「添加子代理」；每条编辑块自上而下为名称、描述信息与上下文提示（同款标签在左的行内布局，各自带类型下拉；自定义时文本框落在控件列下一行、模式说明随选中项显示在下拉右侧且 option 带同文 title，名称输入框与两个下拉同宽、文本域占满控件列）、模型路由（提供方/模型/思考等级）、agent 预设、注入 AGENTS.md、档位（后几项用紧凑网格）；「删除」按钮按 `data-action="remove-subagent"` 定位。
  每条默认折叠：点标题或标题行右侧「编辑」展开、点「收起」折叠（`aria-expanded` 同步），只有本次
  新建（基线里不存在同名条目）的条目默认展开；折叠只隐藏字段区，草稿不丢，删除时展开记录同步重映射。
- 提交动作：`{ action: 'subagents', subagents }`，配置先由客户端 `validateSubagentsForSave` 校验；
  字段细节、选项维度与降级、`ignored` 回执、闸门与档位联动见 [subagent-profiles.md](subagent-profiles.md)。

### 6. 工作组（`workgroups`）

- 卡片「工作组」：说明目录、别名与绑定都在独立的工作组管理对话框里维护，卡片正文只有一个
  「工作组管理…」按钮（`openProfiles()` 打开现有对话框）。本页签无草稿、无保存/还原，页签不显示
  未保存圆点；对话框的保存走现有工作组 mutation，与本页面的草稿状态机无关。入口原先在子代理
  页签底部，现已移至本页签。

## 可见行规则

`src/display.ts` 的 `visibleSessionRows` 同时管条数与时间：

- 空白行不计数、始终可见；非空白行按显示顺序计数。
- **默认条数**：每组水位（watermark）的基线 = `max(visibleLimit, requiredWatermark)`。
  `requiredWatermark` 是上游的「注意力必显」逻辑（运行中、子代理/后台任务、等用户、未读完成、
  异常中止、当前、草稿、reveal），所以一个正在跑的长任务即使创建得早也会被自动抬到可见区。
- **自动折叠**：`collapseHours > 0` 且该组**尚未展开**时，行时间
  （`SessionNode.updatedAt`，即行上显示的最后活动时间）早于 `now - N 小时` 的非空白行默认收起。
  `SessionNode.updatedAt` 来自会话投影的最新事件时间，不是 turn 开始时间。
- **展开后不再按时间折叠**：用户点过「展开其余」后水位高于基线，时间阈值失效，老行按水位逐批放出
  ——否则「展开」永远看不到老会话，与折叠语义相反。时间阈值只作用于默认视图。
- 计数与展示一致：`hiddenCount = 总行数 - 可见行数`；「展开其余 N」的数字就是它。
- 时间阈值只作用于**按工作区/工作组分组的树**（有「展开其余」行的视图）。「一个列表」扁平静态
  视图没有折叠行，不套用这条规则。
- 修改 `visibleLimit` / `collapseHours` 后，各组已抬高的水位在下一帧重置到新基线
  （`WorkspaceBrowser` 里按两个字段做 effect），不会出现「配置改成 3 条、界面还停在旧配置展开后的
  10 条」。
- 注意力判据与 `requiredWatermark` 同一批（见上），阈值折叠必须放行它们；`README` 的「折叠与条数」
  一节用用户语言重述。

## 会话间消息限流规则

`src/host/send-limiter.ts` 的 `createSendLimiter` 按「发送方 → 目标」方向记时间戳：

- 每次 `session_send` 前清理早于 `windowSeconds` 的记录；剩余条数达到 `maxMessages` 就拒绝本次发送
  （错误码 `SESSION_SEND_LOOP_SUSPECTED`），消息不投递。
- 窗口滑过后最早的记录逐条过期，名额逐条恢复；不需要重置。
- 状态只在本进程内存里，插件重载即清零；不是跨重启配额，也没有持久化。
- 配置在每次判定时现取（`runtime.state().messaging`），保存后下一次发送立即按新值计算。
- 拒绝文案会带出当前窗口与上限，提示「协作结束就停止互发」。

`session_read` 的 `readMode` / `readLimit` 同样是每次执行时从 `runtime.state().messaging` 现取；
省略 `mode` / `limit` 才用，显式传参优先（`limit` 工具参数上限 200，比配置页上限 100 更宽）。

## 验证

- 单测（直读 `src`）：
  - `tests/display.test.mjs`：显示条数、时间折叠、7 种注意力豁免与两种规则叠加；
  - `tests/messaging.test.mjs`：滑动窗口限流的放行/拒绝/逐条过期/方向独立/配置热更新；
  - `tests/worktree-config.test.mjs`：工作树配置默认值、目录归一化与深度夹取；
  - `tests/profiles.test.mjs`：v4 空状态、旧文件补默认与归一化、@ 匹配目录归一化、子代理段/会话登记；
  - `tests/state-store.test.mjs`：旧 `workspace-sidebar.json` 自动迁移、`.migrated` 改名、损坏保护、
    跨实例跟盘；
  - `tests/profile-runtime.test.mjs`：运行时绑定、可写根、冲突解绑、@ 匹配目录严格校验与对外服务；
  - `tests/config-page-model.test.mjs`：版本守卫、脏判定、多页签草稿状态机（保存/还原/重新读取/快照跟随）、
    @ 补全页签草稿/脏判定/校验/动作与 `reference-config.ts` 归一化、模型路由联动；
  - `tests/profiles-quiet-refresh.test.mjs`：后台重读与并发保存回包乱序时只合入本次配置段。
- 产物与离线激活：`pnpm build && pnpm test`（默认层：门禁 + 核心快测；本模块测试跑 `pnpm run test:config`）；`tests/client-artifact.test.mjs` 与 `scripts/harness.mjs` 守 loader factory、5 外部模块表、样式表注入与有/无 `layout` 装配。
- 真机（由用户执行，**以下均为待真机核对，未实测**）：
  1. 侧栏全局面板列表出现「工作台配置」入口；点击后主区域打开配置页（页头 + 页签行 + 卡片流 +
     页脚），关闭钮可用；若宿主没有 layout 服务则页头无关闭钮、入口仍可切换。
  2. 逐个页签修改一个值：对应页签出现未保存圆点与「有未保存的改动」；点 `保存` 只提交当前页签，
     其他页签的草稿仍在；点 `还原` 只还原当前页签；页签之间互不阻塞。
  3. 制造跨页签的脏草稿后点 `重新读取`：未保存草稿全部丢弃并显示「已重新读取配置，全部未保存草稿已丢弃」；
     模拟读取失败（停掉 Host 路由）时草稿保留、页脚报错。
  4. 把「默认最多显示」改成 3，保存；侧栏每个工作区/工作组默认只画 3 条会话，行尾「展开其余 N 个
     会话」的数字相应增加。把「自动折叠早于」改成 24（小时），保存；最后活动超过 24 小时的非豁免行
     进入「展开其余」；点展开后能看到，再点「收起」回到默认视图；改回 0 不再按时间折叠。
  5. 把限流窗口改成 10 秒、条数改成 2，保存；在两个会话间连续发 3 条消息，第 3 条应被拒绝并提示窗口
     与上限；等 10 秒后再发恢复。把 `session_read` 默认模式改成「完整」、默认条数改成 5，保存；在
     未显式传 `mode`/`limit` 的 `session_read` 调用里确认按新默认读取。切到「@ 补全」页签，添加 `.agents`
     并保存；回到会话输入 `@`，菜单应出现工作目录与工作组各目录下 `.agents` 里的文件（不因目录名以 `.`
     开头被隐藏），裸片段也能命中；目录内部的 `.` 开头文件仍要输入 `.` 才出现；
     `GET /workspace-mods/api/profiles` 的 `reference` 字段为
     `{ "directories": [".agents"], "maxEntries": 50000, "unlimitedOnEmpty": true, "slashAsSeparator": true }`。
     把「每个目录最多收录」改成 `100000` 保存，`reference.maxEntries` 应变为 `100000`，下一次查询按新预算重建索引；
     在输入框敲 `@aaa/vvv`（相对查询含 `/`）应出现各目录里按路径段模糊匹配的候选（如 `aaa111/ccc/22vvvv22` 下的条目）；
     关掉「把 / 当作路径分隔符匹配」保存后再敲 `@src/`，含 `/` 的相对查询回到只交宿主钻取。
  6. 在「Git 工作树」里把池目录改成 `.wt`、深度改成 2，保存；新建一个 worktree，检出应落在
     `<源仓库>/.wt/<编码分支>`（默认池目录是 `.worktrees`），父仓库下第 3 层的子仓库不再自动检出。
  7. 重启桌面后配置仍在（`$DSH_HOME/workspace-mods.json` 的 `version: 4` 与五段配置字段）。若机器上只有
     旧 `workspace-sidebar.json`：首次启动后应生成 `workspace-mods.json`、旧文件改名
     `workspace-sidebar.json.migrated`，配置值不丢。
  8. `GET /workspace-mods/api/profiles` 无凭据应被栅栏拒绝（401 或 403，以栅栏判定为准），带浏览器
     cookie 的快照里有 `version`、`reference`、`subagents`、`subagentOptions` 与四个配置段；旧别名
     `/workspace-sidebar/api/profiles` 在过渡周期内同样可达。
  9. 边界：输入 0 / 1000 / 小数 / 空串，保存应拒绝或夹紧（条数最小 1、小时最小 0、窗口最小 1 秒、
     消息条数最小 1、默认条数 1–100）；工作树目录填绝对路径或 `..` 应拒绝，深度超出 0–6 应拒绝；
     @ 匹配目录填绝对路径、`..`、空项或重复项应被客户端拦下（Host 也返回 400 且不落盘），填 `.agents`
     应归一化保存；「每个目录最多收录」填 0 / 99 / 1000001 / 小数 / 空串应被拦下（Host 也返回 400）；
     两个搜索行为开关前端只能切布尔值，Host 收非布尔值返回 400；
     子代理页签的空名称/重名/路由不成对/自定义描述信息或上下文提示为空应被客户端拦下或 Host 返回 400；运行中/待答/
     草稿/当前会话即使很老也不应被时间阈值藏起来。
  10. 旧入口已消失：插件页里本组合包详情页不再有「工作台配置」配置分区，组件行不再有「配置」控件。

## 文件锚点

| 文件 | 职责 |
|---|---|
| `src/display.ts` | 显示配置类型、默认值、归一化（Host/Client 共用）与 `visibleSessionRows` |
| `src/messaging.ts` | 限流与 `session_read` 默认值（`readMode` / `readLimit`）配置类型、默认值、归一化、脏检查（Host/Client 共用）与相关常量 |
| `src/worktree-config.ts` | 工作树配置类型、默认值（`.worktrees` / 3）、目录校验与归一化（Host/Client 共用） |
| `src/reference-config.ts` | @ 补全匹配目录与每目录条目预算配置类型、默认值（空列表 / 50000）、目录与预算归一化/严格校验/脏检查（Host/Client 共用） |
| `src/subagent-config.ts` | 具名子代理配置、描述信息与上下文提示、会话登记、选项结构的归一化/校验（Host/Client 共用） |
| `src/host/send-limiter.ts` | 滑动窗口限流（纯逻辑，内存态） |
| `src/host/profiles.ts` | `WorkspaceProfileState`（v4）的 `display` / `messaging` / `worktree` / `subagents` / `subagentSessions`、默认状态、读盘归一化、删除时保留 |
| `src/host/state-store.ts` | `workspace-mods.json` 读写、旧 `workspace-sidebar.json` 迁移与 `.migrated` 改名 |
| `src/host/runtime.ts` | `saveDisplay` / `saveMessaging` / `saveWorktree` / `saveSubagents` 与子代理登记写入口（唯一写入口，`commit` 落盘并通知） |
| `src/host/routes.ts` | 新路由与旧别名、快照 `version` / `subagents` / `subagentOptions` 与 POST 配置动作 |
| `src/host/subagent-options.ts` | `subagentOptions` 三类目录采集与逐类降级 |
| `src/client/profiles/api.ts` | 新路由常量、快照类型、配置段归一化、旧 Host 缺字段兜底 |
| `src/client/config/ConfigPage.tsx` + `ConfigPage.module.css` + `page-model.ts` | 全页配置页：渲染、样式、草稿/校验/保存/状态机/选项联动 |
| `src/client/index.ts` | `sidebar.panellist`（`workspace-mods` / order 50 / 「工作台配置」）与 `main`（key `workspace-mods`）注册、可选 layout 与 `closePanel` |
| `src/client/rows/WorkspaceBrowser.tsx` | 基线水位、时间阈值、展开按钮、配置变更重置 |
| `tests/display.test.mjs` / `tests/messaging.test.mjs` / `tests/worktree-config.test.mjs` | 纯函数规则 |
| `tests/profiles.test.mjs` / `tests/profile-runtime.test.mjs` / `tests/state-store.test.mjs` | 状态、迁移与运行时 |
| `tests/config-page-model.test.mjs` | 配置页多页签状态机与模型路由联动 |

## 已知限制

- 数值输入框是 `type="text"` + `inputMode="numeric"`，不靠浏览器原生 min/max 拦截；越界/小数/空串
  由客户端校验拦下并显示中文错误（不发请求），Host 另有归一/校验兜底。
- 配置页只读客户端共享的模块 store；跨页面/跨进程的配置变化需重新打开页面或点「重新读取」，没有
  轮询。
- 带草稿页签的草稿只活在当前页面实例里（工作组页签无草稿）；关闭页面（含 client HMR 重挂）即丢，不会自动保存。
- 子代理页签的选项在每次拉快照时现取，快照不落盘缓存；`agentPresets` / `llm` / scc 任一类不可用时
  只禁用对应下拉，其余字段照常保存。
- 状态文件迁移是单向的：迁移后旧文件名带 `.migrated`，回滚需手工改名并移走新文件；旧版本插件
  不会读 `workspace-mods.json`。
- 旧路由别名只为过渡周期保留；新集成一律使用 `/workspace-mods/api/profiles`。
- 子代理相关限制（闸门、登记淘汰、档位降级等）见 [subagent-profiles.md](subagent-profiles.md)。
