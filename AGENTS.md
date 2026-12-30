# AGENTS.md — @jia-tools/dsh-workspace-mods

DSH 侧栏与工作区增强组合包：替换侧栏工作区浏览区（`sidebar.workspaces`）、提供工作组（多目录绑定、可写根、`@` 补全、附加目录 `AGENTS.md` 按需注入、只读 Host 服务 `workspaceGroups`）、快速归档、10 个会话/子代理/worktree 工具（`session_recall` / `session_list` / `session_status` / `session_send` / `session_worktree` / `session_create` / `session_spawn` / `session_read` / `session_stop` / `session_update`）、具名子代理配置与全页配置页「工作台配置」。

- **权限与作用边界**：配置路由 `/workspace-mods/api/profiles`（旧 `/workspace-sidebar/api/profiles` 为别名）先过 connection 信任栅栏（缺服务回退回环校验，POST 要求 `application/json`）；状态落 `$DSH_HOME/workspace-mods.json`（`version: 4`，首次从旧 `workspace-sidebar.json` 迁入并改名 `.migrated`）。崩溃时 error boundary 把侧栏浏览区回退成宿主原件。
- 各模块的完整机制、数据模型、接口参数与真机核对项见下表 `docs/*.md`；用户向说明见 `README.md`。

## 模块文档

| 模块 | 范围 | 文档 | 何时读 |
|---|---|---|---|
| 侧栏浏览区（fork） | `src/client/index.ts`、`src/client/{rows,tree,stores,drafts,aborts,completions,hide-empty,menu-open,contract,vendor}/`、`src/client/width-preference.ts`、`src/client/WorkspacePicker.{tsx,module.css}`、`src/client/path-suffix.ts`、`src/activity.ts`、`src/host/activity.ts`、`upstream.json`、`scripts/upstream-check.mjs`、`tests/{group-status,session-recency}.test.mjs` | `docs/sidebar-fork.md` | 改排序/筛选/空项目过滤/折叠汇总/行时间/悬停冻结/草稿/异常中止/滚动、工作区选择器，或跟进上游 fork 时 |
| 工作组 | `src/host/{profiles,state-store,prompt,runtime,routes,reference-index,reference-completion,instructions}.ts`（含 `src/host/instructions/`）、`src/client/profiles/`、`src/client/ui/`（`FilterSelect`）、`tests/{profiles,profile-runtime,profiles-paths,state-store,reference-completion,fork-inherit,start-inherit,profiles-quiet-refresh,workspace-adopt,worktree-dialog,host-instructions,filter-select}.test.mjs` | `docs/workgroups.md` | 改工作组绑定/提示注入/可写根/`@` 补全/附加目录 `AGENTS.md`/配置面板/HTTP 面/分叉与新会话继承/worktree 界面或 `FilterSelect` 时 |
| 快速归档 | `src/host/archive.ts`、`src/host/routes.ts` 的 `archive` 动作、`src/client/archive/`、`src/client/index.ts` 的菜单贡献、`src/client/rows/WorkspaceBrowser.tsx` 的「管理项目」菜单、`tests/client-archive.test.mjs` | `docs/quick-archive.md` | 改归档阈值口径/菜单条目/批量执行/归档弹窗时 |
| 会话工具 | `src/host/recall/`、`src/host/session-{list,info*,status,stop*,update*,send,create*,read,read-model,host,catalog,worktree}.ts`、`src/host/subagent-create*.ts`、`src/host/send-limiter.ts`、`src/host/profile-catalog.ts`、`src/host/worktree.ts`（含 `src/host/worktree/`）、`src/worktree-config.ts`、`src/host/tool-errors.ts`、`scripts/read-session.mjs`、`tests/{recall,session-list,session-info,session-stop,session-update,session-send,session-create,session-catalog,session-read,subagent-create,worktree,worktree-config}.test.mjs` | `docs/session-tools.md` | 改 10 个会话/子代理/worktree 工具、统一状态 `SessionInfo`、共享目录 guidance、错误码或离线日志脚本时 |
| 子代理 | `src/subagent-config.ts`、`src/host/subagent-{context,options}.ts`、`src/host/runtime.ts` 的子代理登记、`src/client/config/SubagentPanel.tsx`、`tests/{subagent-config,subagent-create}.test.mjs` | `docs/subagent-profiles.md` | 改具名子代理配置、描述信息与上下文提示、登记与淘汰、AGENTS.md 闸门、或与 scc 档位联动时 |
| 「工作台配置」与显示/消息/工作树配置 | `src/{display,messaging,reference-config,worktree-config}.ts`、`src/client/config/`、`src/client/rows/WorkspaceBrowser.tsx` 的水位/时间折叠、`src/host/{profiles,routes,runtime,state-store}.ts` 的配置段、`tests/{display,messaging,worktree-config,profiles,profile-runtime,state-store,config-page-model}.test.mjs` | `docs/display-config.md` | 改配置页版式/页签/草稿保存语义、默认条数与自动折叠、限流与 `session_read` 默认值、工作树配置、状态 v4 迁移时 |

未列出的文件（构建 preset、locale、测试脚本、离线 harness、类型面）没有模块文档，知识都在本文档与 `docs/build-and-styles.md`、`docs/pitfalls.md`。

## 共享基础设施（vendored 副本）

五份**生成文件**由规范源同步生成并随包提交，**勿手改**：`build/preset-kernel.mjs`（稳定内核；`CSS_SHEET_ORDER`、`dsws-` 前缀在本包 `build/preset.mjs`）、`src/host/connection-fence.ts`（栅栏，回退 403）、`src/client/tokens.module.css`（`dsws-` 字号变量块，`CSS_SHEET_ORDER` 首位）、`tests/host-schema.mjs`（仅校验 `definition.output.schema`）、`scripts/test-reporter-quiet.mjs`（安静 reporter）。

配套门禁 `tests/shared-vendored.test.mjs` 校验头行 sha256（LF 归一）、禁 `--dsh-plugin-*` 与裸 `--fs-*` / `--font-boost`、`lib/client.js` 仅带 `dsws-` 前缀。门禁读 `lib/`，`pnpm test` 前先 `pnpm build`。

## 构建与验证

```bash
pnpm build            # tsc（lib/types）→ tsdown（lib/index.js + lib/client.js）
pnpm run typecheck    # tsc --noEmit
node --check lib/index.js && node --check lib/client.js
pnpm test             # 默认层（门禁 + 核心快测，门禁读 lib/，跑前先 build）
pnpm run test:sidebar / test:workgroups / test:archive / test:session-tools / test:subagent / test:config
pnpm run test:all     # 全量：harness + tests/**（含较慢的 worktree.test.mjs 真实 git）
node scripts/harness.mjs
```

- **输出收敛**：`pnpm build`（`--logLevel warn`）与 `pnpm test`（安静 reporter）默认安静；完整日志走 `build:verbose` / `test:verbose` / `test:all:verbose`。
- **测试分层**：默认 `pnpm test` 跑门禁层（`client-artifact` / `host-apply` / `shared-vendored` + harness）与六份核心快测（`profiles`、`profiles-paths`、`subagent-config`、`worktree-config`、`client-archive`、`messaging`）；模块脚本对应上表 6 模块（`worktree.test.mjs` 较慢，走 `test:session-tools` 与 `test:all`）；全仓文件并集须恒等于 `tests/**/*.test.mjs`。
- **基线校验**：构建期 `DSH_SRC` 读 checkout `packages/client/web/src/platform.ts` 与 `PLATFORM_MODULES_BASELINE` 比对，不符即报错。
- **改了 `src/` 必须重新 `pnpm build`**：`lib/` 禁止入 git，安装、`client-artifact` 与 `harness.mjs` 读的都是 `lib/`。

## 装载、安装与热重载

- **禁止手改 profile**：装载、卸载、更新一律走 `plugin_manager` 的 `install_bundle` / `remove_bundle`（profile 装成 `link:`；同版本重装返 `already-installed`，更新先 `remove_bundle` 再 `install_bundle`），**以 `application: applied` 为生效判据**。Windows pnpm junction 拼坏成 `profileDir\D:\...` 时删掉重建。
- **client bundle 自动热更**：桌面每 500ms stat-poll `lib/client.js`（build 后约 1s 重挂），**禁止刷新页面**。
- **Host 代码不自动热更**：用 `plugin_manager` 的 `set_plugin` 对精确 entryId `include:workspace-mods` 关→开（`application: applied` 且 fiber 回 `active`）。注意连续 `set_plugin` 可能导致多份 runtime 分裂（见 [`docs/pitfalls.md`](docs/pitfalls.md)）。
- **client 插件必须导出 `inject`**：崩溃恢复切勿点「禁用第三方插件、备份 profile patch 并重启」。
- **真机核对**：按 `.dsws-` 前缀定位节点，不拿 `window.__DSH_BOOT__.entries` 当装载判据；各模块观察锚点见对应 `docs/*.md`。

## 约定与高危红线

- 全文中文；代码标识符英文。**命名**：`dsh-` + kebab-case，行 id 去前缀；避开宿主词根 `profile` / `preset` / `mode`。`cordis.patch.yml` 的 `name` 写包名 `@jia-tools/dsh-workspace-mods`（不写 `./lib/index.js`）。
- **历史内部标识保留旧前缀**：对外包名/行 id/状态文件/主路由均已改名 `workspace-mods`；仅历史内部标识保留 `workspace-sidebar`（`workspace-sidebar:profiles`、`workspace-sidebar-instructions`、`workspaceSidebarActivity`、locale 命名空间、旧 localStorage 键、旧菜单 id 与 CSS 前缀 `dsws-`）。新建对象用 `workspace-mods:*`。
- **代码注释规范**：类/函数级写「职责 + 为什么这么设计」；行内只写这一处代码读不出的单点约束与取舍；不写逐行翻译与「从哪拆来的/以前怎样」过程记录；过时注释以代码为准当场修或删；行内用中文。单点约束写进注释，跨文件规则写进文档并互留锚点，同一约束不双份维护。
- **界面文案**：按钮/菜单写动作，弹窗标题写对象名；长说明按句分段、句内不手写换行。
- **独立 git 仓库**：阶段成果自验通过时本地提交，不自行 push。
- **高危约束速查**（完整「症状→根因→正解」见 [`docs/pitfalls.md`](docs/pitfalls.md) 与 [`docs/build-and-styles.md`](docs/build-and-styles.md)）：
  - ⚠️ **可选服务禁在 `apply` 同步 `ctx.get`**（启动期取到 `undefined` 不会重试，须用 `ctx.inject(['<service>'], ...)`）。
  - ⚠️ **槽位注册必包 `ctx.slots.inject(slot, () => register)`**；全 type 绑定 import 必写 `import type`。
  - ⚠️ **新增 `*.module.css` 须带域前缀且登记 `CSS_SHEET_ORDER`**（`dsws-[local]` 会跨表坍缩覆盖 fork 样式；`tokens.module.css` 排首位）；对话框统一用 `ui-primitives` `Modal`（禁自绘 header、禁给 footer 按钮设 `size`、加宽用双类名）；`FilterSelect` 浮层必 `createPortal` 到 `document.body`；胶囊/圆点必配 `corner-shape: round`；配置页下拉豁免用原生 `<select>`。
  - ⚠️ **worktree 全部由本包直接异步跑 git**（禁 `*Sync`）；**只有主目录检出才切 cwd**（防宿主重发根 `AGENTS.md`）；父子同选报 `WORKTREE_OVERLAP`；不读上游 `plugin:worktree/created`。
  - ⚠️ **侧栏宽度折叠写 0 勿覆盖存档**；**`workspaceSidebarActivity` 用事件白名单**；**行菜单打开态须双兼容 `useContextMenuOpener` / `useContextMenuTarget`**。
  - ⚠️ **改注释后扫控制字符**（`[\x00-\x08\x0b\x0c\x0e-\x1f]`）；控制台 `duplicate factory registration` 是 throw 非提示。

## 全局文件（模块之外）

| 文件 | 职责 |
|---|---|
| `src/index.ts` | Host 装配：静态 `inject: ['sessionProjections', 'systemPrompt', 'sandboxPolicy']`；投影/上下文/worktree/归档清理/路由/`fileReferences` 包装/子代理闸门与 10 个会话工具（经 `ctx.inject(['tools'], ...)`） |
| `package.json` / `locale/*.json` / `icon.svg` | 包元数据、`dsh.client` 声明、展示元数据（界面文案在源码内，只有中文） |
| `build/` | 本地构建 preset（`preset.mjs`、`tsdown.config.mjs`、`build.mjs`） |
| `src/ambient.d.ts` / `src/css-modules.d.ts` | 最小宿主类型面与 CSS Modules 类型 |
| `tests/client-artifact.test.mjs` / `tests/host-apply.test.mjs` | 静态产物门禁（5 externals、classMap 键排序、跨表冲突）与 Host 装配门禁（含 schema、DSH 0.4 `this` 绑定、闸门、`tools` 晚到） |
| `scripts/harness.mjs` | 离线激活（加载 `lib/client.js`，校验 externals/样式注入/有或无 `layout` 装配） |

已知待优化：无跨模块未决重构项；模块待核对项见各 `docs/*.md`，上游跟进决策见 `upstream.json` 的 `backlog`。

## 文档目录

| 文档 | 记什么 | 何时读 |
|---|---|---|
| `AGENTS.md` | 代理入口：全局边界、模块索引、构建/安装/HMR、高危红线 | 每次任务先读 |
| `docs/sidebar-fork.md` | 侧栏浏览区 fork 机制、上游同步、组件锚点与真机口径 | 改浏览区行为、跟进上游时 |
| `docs/workgroups.md` | 工作组数据模型、绑定/注入/可写根、面板与真机口径 | 改工作组任一环节时 |
| `docs/quick-archive.md` | 快速归档：菜单入口、阈值口径、Host 执行与真机口径 | 改归档/菜单条目/批量执行时 |
| `docs/session-tools.md` | 10 个会话/子代理/worktree 工具的机制、参数、错误码与真机口径 | 改会话工具或 worktree 迁移时 |
| `docs/subagent-profiles.md` | 具名子代理配置、登记（500）、上下文、AGENTS.md 闸门与 scc 联动 | 改子代理配置/身份/闸门/档位联动时 |
| `docs/display-config.md` | 「工作台配置」配置页、各页签字段、状态 v4 与迁移 | 改配置页、显示/限流/工作树配置或迁移时 |
| `docs/build-and-styles.md` | 与官方 preset 偏差、完整样式/Modal/FilterSelect/字号规范、模块表三层 | 改 `build/`、CSS/弹窗/下拉或查 externals 时 |
| `docs/pitfalls.md` | 全局与跨模块坑库（完整症状→根因→正解+验证指针） | 排查注入/多实例/样式/worktree/侧栏兼容坑时 |
| `README.md` | 面向用户：功能与用法 | 改用户可见行为后同步 |
| `locale/*.json` + `icon.svg` | 插件页展示元数据 | 改插件列表展示时 |

## 本文档维护规则

- **核心判据与硬红线**：只记代码、git log 读不出的东西（为什么、坑、硬约束）。**过时比没有更糟**——读到矛盾当场以代码为准修；删留只看判据，长度不是标尺。
- **编辑前预处理**：改哪一节先读现状，同义并入不新开；删条目前确认在别处有权威副本，证伪靠代码不靠印象。
- **记 / 不记**：✅ 设计为什么（含被否决方案）、回归坑、跨模块/上游同步义务、不可复现资源；❌ 方法名与行号、数值与协议标识（归代码常量）、流水账、git log 可查元数据、临时状态。
- **坑条目格式**：高发项用 `⚠️`，写「一句话断言根因 → 症状 → 根因 → 正解（+验证指针）」。**锚点三性**：可 grep、唯一、稳定。
- **知识归属与模块拆分**：跨插件知识必须在本插件文档内保有完整副本（独立 checkout 自足）。模块局部内容出现即进对应 `docs/*.md`；留根判据是「不动该模块的任务踩到会不会受伤」。本仓不留历史任务书；载体变更 grep 全仓清死指针；「模块文档」与「文档目录」双向一致且写清动作触发词。
- **用户要求记录时**：先查重并入原条；❌ 类拒记并给替代落点；落位后回告改了哪份文件哪一条。
- **注释规范**是「约定」节的组成部分，维护文档时不得削弱。
- **质量自检**：交付前过「新会话 5 分钟测试」（构建 / 定位模块文档 / 说出三大危险区 / 知道怎么验证）；抽查 3 个反引号锚点与 3 个文档指针；合规与事实分开逐条判定。

### 维护决策表

| 改动类型 | 更新? | 更新什么 |
|---|---|---|
| 改 fork / 工作组 / 归档 / 会话工具 / 子代理 / 配置页 | 要 | 对应 `docs/*.md` + 必要时 README |
| 跟进上游 fork | 要 | 先 `pnpm upstream:check`，决策写 `upstream.json`，再同步 `docs/sidebar-fork.md` |
| 改样式（几何/token/材质） / 构建 / 安装 / 热重载 / 模块表 | 要 | `docs/build-and-styles.md` 或本文对应节 |
| 加/删/改名模块文档 | 要 | 本文「模块文档」与「文档目录」双向一致，清死指针 |
| 修 bug / 发现新坑 | 要 | 入对应模块文档或 `docs/pitfalls.md`（高危一句话同步本文）；消化即删 |
| 纯重构（行为不变） | 不要 | 仅锚点失效时修锚点 |
| 读到文档与代码矛盾 | 要 | 当场以代码为准修 |
| 拿不准 | 先核实再定 | 读源码 / git log / 问用户；仍无据才不记 |
