# 侧栏显示、会话间消息与 Git 工作树配置

侧栏浏览区每个组的默认可见条数与「自动折叠早于 N 小时」是用户可配置项；会话间消息
（`session_send`）的限流窗口与条数上限、Git 工作树的检出池目录与子仓库递归深度也在同一个
表单里。表单挂在宿主「插件」页的两个槽：**组合包详情页**里、说明文档与组件行之间的内嵌
表单（`plugins.bundle.config`，key = 包名），以及**行配置页**（`plugins.row.config`，key =
`<包名>#workspace-mods`，组件行上的「配置」控件）。用户口语里的「插件」一般就指组合包，
而「插件详情页」这个叫法会与组件行的**行配置页 / 行详情页**混淆，宿主与本仓库文档都称它
「组合包详情页」。

**折叠不是归档**：被条数或时间阈值挡住的会话仍留在组里，行尾的「展开其余 N 个会话」
把它们作为一批放出；归档是另一条路径（`quick-archive.md`），会从侧栏隐藏并需要视图
过滤恢复。显示配置只影响侧栏画多少行，不改会话、不改绑定、不写事件。

**限流不是配额**：会话间消息的窗口只防两个会话互相回信时的死循环。拒绝一次后等窗口
滑过即恢复，不写会话事件，也不改变任何绑定。

## 数据与接口

配置与工作组共用 `$DSH_HOME/workspace-sidebar.json`（`DSH_HOME` 未设置时
`~/.dsh/workspace-sidebar.json`）的同一份快照，新增字段：

```jsonc
{
  "version": 3,
  "profiles": [],
  "sessions": {},
  "display": {
    "visibleLimit": 5,     // 每组默认非空白会话行数：1..999
    "collapseHours": 0     // 早于 N 小时折叠；0 = 关闭：0..8760（一年）
  },
  "messaging": {
    "windowSeconds": 60,   // 限流窗口：1..3600 秒
    "maxMessages": 30      // 窗口内同一对会话最多互发：1..1000 条
  },
  "worktree": {
    "directory": ".worktrees", // 检出池目录（相对源仓库根，不能是绝对路径或含 ..）
    "depth": 3                // 子仓库递归层数：0..6，0 = 不自动检出子仓库
  }
}
```

- 缺字段、坏值、越界都由 `src/display.ts` 的 `normalizeDisplay`、`src/messaging.ts`
  的 `normalizeMessaging` 与 `src/worktree-config.ts` 的 `normalizeWorktree` 归一：条数夹到
  `1..999`、小时夹到 `0..8760`、窗口夹到 `1..3600`、条数夹到 `1..1000`，非数字回落默认
  `5 / 0` 与 `60 / 30`；工作树目录非法（绝对路径、`..`、空段）回落 `.worktrees`，深度夹到
  `0..6`、坏值回落 3。Host 与客户端各调一次（同一份 normalize）：表单提交前校验一次，
  Host 不信客户端再归一一次。
- 旧文件没有 `display` / `messaging` / `worktree` 时读入补默认值；`removeProfile` 保留
  三个配置段（写状态时 `{...state}` 而不是重建对象）。
- GET `/workspace-sidebar/api/profiles` 的快照新增 `display`、`messaging` 与 `worktree`
  字段；POST 新增动作 `display`（body `{ action: 'display', visibleLimit, collapseHours }`）、
  `messaging`（body `{ action: 'messaging', windowSeconds, maxMessages }`）与
  `worktree-config`（body `{ action: 'worktree-config', directory, depth }`），回包都是
  完整快照。三个动作与 `save`/`delete`/`bind`/`archive` 共用 connection 栅栏、
  `application/json` 校验与错误回包；都不改绑定、不触发工作区登记刷新。
- 客户端 `ProfilesSnapshot` 带上三个配置段；`profiles/ui.ts` 的模块 store 在保存后换上
  Host 返回的快照，侧栏、详情页表单、worktree 对话框与 `session_send` 的限流器读同一份。

## 可见行规则

`src/display.ts` 的 `visibleSessionRows` 同时管条数与时间：

- 空白行不计数、始终可见；非空白行按显示顺序计数。
- **默认条数**：每组水位（watermark）的基线 = `max(visibleLimit, requiredWatermark)`。
  `requiredWatermark` 是上游的「注意力必显」逻辑（运行中、子代理/后台任务、等用户、
  未读完成、异常中止、当前、草稿、reveal），所以一个正在跑的长任务即使创建得早也会
  被自动抬到可见区。
- **自动折叠**：`collapseHours > 0` 且该组**尚未展开**时，行时间
  （`SessionNode.updatedAt`，即行上显示的最后活动时间）早于 `now - N 小时` 的非空白行
  默认收起。`SessionNode.updatedAt` 来自会话投影的最新事件时间，不是 turn 开始时间。
- **展开后不再按时间折叠**：用户点过「展开其余」后水位高于基线，时间阈值失效，老行按
  水位逐批放出——否则「展开」永远看不到老会话，与折叠语义相反。时间阈值只作用于
  默认视图。
- 计数与展示一致：`hiddenCount = 总行数 - 可见行数`；「展开其余 N」的数字就是它。
- 时间阈值只作用于**按工作区/工作组分组的树**（有「展开其余」行的视图）。「一个列表」
  扁平静态视图没有折叠行，不套用这条规则。
- 修改 `visibleLimit` / `collapseHours` 后，各组已抬高的水位在下一帧重置到新基线
  （`WorkspaceBrowser` 里按两个字段做 effect），不会出现「配置改成 3 条、界面还停在
  旧配置展开后的 10 条」。
- 注意力判据与 `requiredWatermark` 同一批（见上），阈值折叠必须放行它们；`README`
  的「自动折叠」一节用用户语言重述。

## 会话间消息限流规则

`src/host/send-limiter.ts` 的 `createSendLimiter` 按「发送方 → 目标」方向记时间戳：

- 每次 `session_send` 前清理早于 `windowSeconds` 的记录；剩余条数达到 `maxMessages`
  就拒绝本次发送（错误码 `SESSION_SEND_LOOP_SUSPECTED`），消息不投递。
- 窗口滑过后最早的记录逐条过期，名额逐条恢复；不需要重置。
- 状态只在本进程内存里，插件重载即清零；不是跨重启配额，也没有持久化。
- 配置在每次判定时现取（`runtime.state().messaging`），表单保存后下一次发送立即
  按新值计算。
- 拒绝文案会带出当前窗口与上限，提示「协作结束就停止互发」。

## 组合包详情页表单

- 注册：`src/client/index.ts` 里注册两个槽——`plugins.bundle.config`（key 是**包名**
  `@jia-tools/dsh-workspace-mods`）与 `plugins.row.config`（key 是
  `<包名>#workspace-mods`，行 id 与 `cordis.patch.yml` 对齐）。宿主按配置账本决定详情页
  画不画分区、组件行给不给「配置」控件。
- 宿主只给 `plugins.bundle.config` 交 `view: 'page'`，**不交 `form`**；表单自己读写
  插件路由（`profiles/ui.ts` 的 `runProfileMutation`），没有走 `configForms`、也不需要
  Host 导出 schemastery `Config`——三个配置段都只影响本插件行为，Host 只做持久化与校验。
  行配置页与详情页共用同一个组件，`inject` 传 `variant: 'row'`，组件据此不加卡片（宿主
  页面自带版式）。
- 表单在 `src/client/config/ConfigSection.tsx` + `ConfigSection.module.css`，一个卡片
  三组字段：
  - 「侧栏显示」：默认最多显示 `visibleLimit` 个项目（整数，`1..999`）；自动折叠早于
    `collapseHours` 小时的项目（整数，`0` = 关闭，`0..8760`）。
  - 「会话间消息」：限流窗口 `windowSeconds` 秒（整数，`1..3600`）；窗口内最多互发
    `maxMessages` 条（整数，`1..1000`）。
  - 「Git 工作树」：检出池目录 `directory`（相对源仓库根，默认 `.worktrees`，不能是绝对
    路径或含 `..`）；子仓库递归深度 `depth`（整数，`0..6`，默认 3，0 = 不自动检出）。
- 交互与 `dsh-ui-mods` / `dsh-web-extract` 统一：两个按钮「保存 + 还原」；字段只改本地
  草稿，点保存才走对应动作并生效；无改动时两个按钮都禁用，保存中或配置未加载时保存也
  禁用，保存中还原也禁用。保存失败保留草稿并显示原文；保存成功后 Host 快照回来，草稿
  回到已保存值。多组都有改动时按 `display` → `messaging` → `worktree-config` 顺序各提交
  一次；只改一组时不会把另一组按旧值重写。
- 外观：外层是卡片（0.5px `border-l4` + `bg-layer-2` + `radius-md` + 16px 内距），后两
  组（`.configGroup`）各用一条细分隔线与前一组分开、不另起卡片；两个按钮在卡片内**左对齐**（保存在前、
  还原在后），不靠右；与 `dsh-ui-mods` / `dsh-web-extract` 的内嵌配置一致。**不采用
  官方 `SettingsForm` / `SettingsValueField`**：官方表单只有保存，逐字段「恢复默认」
  是清覆盖，不是本表「还原到已保存值」；保持自有卡片 + 两个按钮。
- 保存后 `runProfileMutation` 换上快照；侧栏的 `WorkspaceBrowser` 订阅同一个 store，
  下一帧按新配置重算，不需要重开面板。Host 侧不重载、不重启。
- 新注册不会即时刷新配置账本：插件页已开着时，切到别的面板再切回（或重开插件页）才
  出现分区；这与宿主插件页的既有行为一致，不要用刷新页面验证。
- 样式：`ConfigSection.module.css` 已登记进 `build/preset.mjs` 的 `CSS_SHEET_ORDER`
  （最后一张），类名带 `config*` 前缀，字号只用 `--dsws-fs-*`、颜色只用宿主 token。

## 验证

- 单测（直读 `src`）：`tests/display.test.mjs` 覆盖显示配置归一化、条数、时间折叠、
  注意力豁免、展开后恢复、两种规则叠加；`tests/messaging.test.mjs` 覆盖限流配置归一化、
  表单脏检查、滑动窗口的放行/拒绝/逐条过期/方向独立/配置热更新；`tests/worktree-config.test.mjs`
  覆盖工作树配置默认值、目录归一化与深度夹取；`tests/worktree-pending.test.mjs` 覆盖客户端
  待引导意图在下一条 prompt 前追加指引、只消费一次；`tests/profiles.test.mjs`
  覆盖三个配置段的旧文件补默认与坏值夹紧；`tests/profile-runtime.test.mjs` 覆盖
  `saveDisplay` / `saveMessaging` / `saveWorktree` 保留工作组/绑定；`tests/host-archive.test.mjs`
  覆盖路由 `display` / `messaging` / `worktree-config` 动作与快照回包。
- 产物：`pnpm build && pnpm test`；`scripts/harness.mjs` 断言 `CSS_SHEET_ORDER` 中的样式表按序注入，以及
  `plugins.bundle.config` / `plugins.row.config` 两个配置槽的注册键。
- 真机（由用户执行，待实测）：
  1. 打开「插件」页 → 点 `@jia-tools/dsh-workspace-mods` 的组合包详情页，在说明与组件行
     之间应看到「侧栏与协作」分区；同一页组件行上的「配置」控件打开的**行配置页**也应
     出现同一张表单（无卡片边框）。两者都包含「侧栏显示」「会话间消息」「Git 工作树」三组。
  2. 把「默认最多显示」改成 3，保存；侧栏每个工作区/工作组默认只画 3 条会话，行尾
     「展开其余 N 个会话」的数字相应增加。
  3. 把「自动折叠早于」改成 24（小时），保存；最后活动超过 24 小时的行应进入
     「展开其余」；点展开后能看到它们，且再点「收起」回到默认视图。
  4. 把小时改成 0，保存；应不再按时间折叠（条数规则仍生效）。
  5. 把限流窗口改成 10 秒、条数改成 2，保存；在两个会话之间连续发 3 条消息，第 3 条应
     被拒绝并提示窗口与上限；等 10 秒后再发应恢复。
  6. 在「Git 工作树」里把池目录改成 `.wt`、深度改成 2，保存；新建一个 worktree，检出
     应落在 `<源仓库>/.wt/<编码分支>`（默认池目录是 `.worktrees`），父仓库下第 3 层的子仓库不再自动检出。
  7. 重启桌面后配置仍在（`$DSH_HOME/workspace-sidebar.json` 的 `display` / `messaging` /
     `worktree` 字段）；`GET /workspace-sidebar/api/profiles` 无凭据应 401，带浏览器 cookie
     的快照里有这三个字段。
  8. 边界：输入 0 / 1000 / 小数 / 空串，保存应拒绝或夹紧（条数最小 1、小时最小 0、
     窗口最小 1 秒、消息条数最小 1）；工作树目录填绝对路径或 `..` 应拒绝，深度超出 0–6
     应拒绝；运行中/待答/草稿/当前会话即使很老也不应被时间阈值藏起来。

## 文件锚点

| 文件 | 职责 |
|---|---|
| `src/display.ts` | 显示配置类型、默认值、归一化（Host/Client 共用）与 `visibleSessionRows` |
| `src/messaging.ts` | 限流配置类型、默认值、归一化与表单脏检查（Host/Client 共用） |
| `src/worktree-config.ts` | 工作树配置类型、默认值（`.worktrees` / 3）、目录校验与归一化（Host/Client 共用） |
| `src/host/send-limiter.ts` | 滑动窗口限流（纯逻辑，内存态） |
| `src/host/profiles.ts` | `WorkspaceProfileState.display` / `.messaging` / `.worktree`、默认状态、读盘归一化、删除时保留 |
| `src/host/runtime.ts` | `saveDisplay` / `saveMessaging` / `saveWorktree`（唯一写入口，`commit` 落盘并通知） |
| `src/host/routes.ts` | 快照 `display` / `messaging` / `worktree` 字段与 POST `display` / `messaging` / `worktree-config` 动作 |
| `src/client/profiles/api.ts` | 快照类型与三个配置段的归一化、worktree 对话框数据面 |
| `src/client/rows/WorkspaceBrowser.tsx` | 基线水位、时间阈值、展开按钮、配置变更重置 |
| `src/client/config/ConfigSection.tsx` (+ `.module.css`) | 组合包详情页与行配置页共用的表单（三组字段） |
| `src/client/index.ts` | `plugins.bundle.config`（key = 包名）与 `plugins.row.config`（key = `<包名>#workspace-mods`）注册 |
| `tests/display.test.mjs` / `tests/messaging.test.mjs` | 纯函数规则 |
| `tests/profiles.test.mjs` / `tests/profile-runtime.test.mjs` / `tests/host-archive.test.mjs` | 状态、运行时、路由 |
