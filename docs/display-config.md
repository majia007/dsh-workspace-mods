# 侧栏显示配置（默认条数 / 自动折叠）

侧栏浏览区每个组的默认可见条数与「自动折叠早于 N 小时」是用户可配置项。配置面在
**组合包详情页**（插件页里点开 `@jia-tools/dsh-workspace-mods` 的那一页），由
`plugins.bundle.config` 槽渲染在说明文档与组件行之间。用户口语里的「插件」一般就指
组合包，而「插件详情页」这个叫法会与组件行的**行配置页 / 行详情页**混淆，宿主与本
仓库文档都称它「组合包详情页」。

**折叠不是归档**：被条数或时间阈值挡住的会话仍留在组里，行尾的「展开其余 N 个会话」
把它们作为一批放出；归档是另一条路径（`quick-archive.md`），会从侧栏隐藏并需要视图
过滤恢复。两个配置只影响侧栏画多少行，不改会话、不改绑定、不写事件。

## 数据与接口

配置与工作组共用 `$DSH_HOME/workspace-sidebar.json`（`DSH_HOME` 未设置时
`~/.dsh/workspace-sidebar.json`）的同一份快照，新增字段：

```jsonc
{
  "version": 2,
  "profiles": [],
  "sessions": {},
  "display": {
    "visibleLimit": 5,     // 每组默认非空白会话行数：1..999
    "collapseHours": 0     // 早于 N 小时折叠；0 = 关闭：0..8760（一年）
  }
}
```

- 缺字段、坏值、越界都由 `src/display.ts` 的 `normalizeDisplay` 归一：条数夹到
  `1..999`、小时夹到 `0..8760`，非数字回落默认 `5 / 0`。Host 与客户端各调一次
  （同一份 `normalizeDisplay`）：表单提交前夹一次，Host 不信客户端再夹一次。
- 旧文件没有 `display` 时读入补默认值；`removeProfile` 保留 `display`（写状态时
  `{...state}` 而不是重建对象）。
- GET `/workspace-sidebar/api/profiles` 的快照新增 `display` 字段；POST 新增动作
  `display`，body 至少带 `{ action: 'display', visibleLimit, collapseHours }`，回包是
  完整快照。动作与 `save`/`delete`/`bind`/`archive` 共用 connection 栅栏、
  `application/json` 校验与错误回包；`display` 不改绑定、不触发工作区登记刷新。
- 客户端 `ProfilesSnapshot` 带上 `display`；`profiles/ui.ts` 的模块 store 在保存后换上
  Host 返回的快照，侧栏与详情页表单读同一份。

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

## 组合包详情页表单

- 注册：`src/client/index.ts` 里
  `ctx.slots.inject('plugins.bundle.config', …)`，`key` 是**包名**
  `@jia-tools/dsh-workspace-mods`（不是 loader 行 id `workspace-mods`）。宿主按配置账本
  里的包名决定详情页画不画这个分区。
- 宿主只给 `plugins.bundle.config` 交 `view: 'page'`，**不交 `form`**；表单自己读写
  插件路由（`profiles/ui.ts` 的 `runProfileMutation`），没有走 `configForms`、也不需要
  Host 导出 schemastery `Config`——显示配置只影响客户端渲染，Host 只做持久化与校验。
- 表单在 `src/client/config/ConfigSection.tsx` + `ConfigSection.module.css`，字段：
  - 默认最多显示 `visibleLimit` 个项目（整数，`1..999`）
  - 自动折叠早于 `collapseHours` 小时的项目（整数，`0` = 关闭，`0..8760`）
- 交互与 `dsh-ui-mods` / `dsh-web-extract` 统一：两个按钮「保存 + 还原」；字段只改本地草稿，点保存才走 `display` 动作并生效；无改动时两个按钮都禁用，保存中或配置未加载时保存也禁用，保存中还原也禁用。保存失败保留草稿并显示原文；保存成功后 Host 快照回来，草稿回到已保存值。
- 外观：外层是卡片（0.5px `border-l4` + `bg-layer-2` + `radius-md` + 16px 内距），两个按钮在卡片内**左对齐**（保存在前、还原在后），不靠右；与 `dsh-ui-mods` / `dsh-web-extract` 的内嵌配置一致。**不采用官方 `SettingsForm` / `SettingsValueField`**：官方表单只有保存，逐字段「恢复默认」是清覆盖，不是本表「还原到已保存值」；保持自有卡片 + 两个按钮。
- 保存后 `runProfileMutation({ action: 'display', … })` 换上快照；侧栏的
  `WorkspaceBrowser` 订阅同一个 store，下一帧按新配置重算，不需要重开面板。Host 侧
  不重载、不重启。
- 新注册不会即时刷新配置账本：插件页已开着时，切到别的面板再切回（或重开插件页）才
  出现分区；这与宿主插件页的既有行为一致，不要用刷新页面验证。
- 样式：`ConfigSection.module.css` 已登记进 `build/preset.mjs` 的 `CSS_SHEET_ORDER`
  （最后一张），类名带 `config*` 前缀，字号只用 `--dsws-fs-*`、颜色只用宿主 token。

## 验证

- 单测（直读 `src`）：`tests/display.test.mjs` 覆盖归一化、条数、时间折叠、注意力豁免、
  展开后恢复、两种规则叠加；`tests/profiles.test.mjs` 覆盖旧文件补默认与坏值夹紧；
  `tests/profile-runtime.test.mjs` 覆盖 `saveDisplay` 保留工作组/绑定；
  `tests/host-archive.test.mjs` 覆盖路由 `display` 动作与快照回包。
- 产物：`pnpm build && pnpm test`；`scripts/harness.mjs` 断言八张样式表与
  `plugins.bundle.config` 按包名注册。
- 真机（由用户执行，待实测）：
  1. 打开「插件」页 → 点 `@jia-tools/dsh-workspace-mods` 的组合包详情页，在说明与组件行
     之间应看到「侧栏显示」分区。
  2. 把「默认最多显示」改成 3，保存；侧栏每个工作区/工作组默认只画 3 条会话，行尾
     「展开其余 N 个会话」的数字相应增加。
  3. 把「自动折叠早于」改成 24（小时），保存；最后活动超过 24 小时的行应进入
     「展开其余」；点展开后能看到它们，且再点「收起」回到默认视图。
  4. 把小时改成 0，保存；应不再按时间折叠（条数规则仍生效）。
  5. 重启桌面后配置仍在（`$DSH_HOME/workspace-sidebar.json` 的 `display` 字段）；
     `GET /workspace-sidebar/api/profiles` 无凭据应 401，带浏览器 cookie 的快照里有
     `display`。
  6. 边界：输入 0 / 1000 / 小数 / 空串，保存应拒绝或夹紧（条数最小 1、小时最小 0）；
     运行中/待答/草稿/当前会话即使很老也不应被时间阈值藏起来。

## 文件锚点

| 文件 | 职责 |
|---|---|
| `src/display.ts` | 配置类型、默认值、归一化（Host/Client 共用）与 `visibleSessionRows` |
| `src/host/profiles.ts` | `WorkspaceProfileState.display`、默认状态、读盘归一化、删除时保留 |
| `src/host/runtime.ts` | `saveDisplay`（唯一写入口，`commit` 落盘并通知） |
| `src/host/routes.ts` | 快照 `display` 字段与 POST `display` 动作 |
| `src/client/profiles/api.ts` | 快照类型与 `display` 归一化 |
| `src/client/rows/WorkspaceBrowser.tsx` | 基线水位、时间阈值、展开按钮、配置变更重置 |
| `src/client/config/ConfigSection.tsx` (+ `.module.css`) | 组合包详情页表单 |
| `src/client/index.ts` | `plugins.bundle.config` 注册（key = 包名） |
| `tests/display.test.mjs` | 纯函数规则 |
| `tests/profiles.test.mjs` / `tests/profile-runtime.test.mjs` / `tests/host-archive.test.mjs` | 状态、运行时、路由 |
