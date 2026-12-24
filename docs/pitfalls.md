# 全局与跨模块坑库

本文档承接 [`AGENTS.md`](../AGENTS.md) 拆出的完整坑条目（症状 → 根因 → 正解 + 验证指针）；根 `AGENTS.md` 保留高危一句话提醒。

## 注入、装配与运行时多实例

> ⚠️ **不在静态 `inject` 里的服务不能在 `apply` 里同步 `ctx.get`：启动期取到 `undefined` 且不会重试**
> 症状：重启 DSH 后 UI 改动正常生效，但 `session_create` 等 10 个会话工具全部缺失；插件页把 `workspace-mods` 关→开后立刻出现。
> 根因：`tools` 有意不写进 `export const inject`，而 `ctx.get('tools')` 默认 strict、只在 provider fiber 已 `ACTIVE` 时返回值；loader 行并发 import，`ToolsService` 自身也等 `systemPrompt`，重启期本插件可能先跑 `apply` 取到 `undefined` 后不再重试（`notify` 只刷新 inject 含该服务名的 fiber）。
> 正解：可选服务统一经 `ctx.inject(['<service>'], sctx => ...)` 包出子 fiber 等它出现（与 `fileReferences` / `webServer` 同款）。守护：`tests/host-apply.test.mjs` 的「tools 服务晚到」用例。

> ⚠️ **`set_plugin` 关→开后可能留下多份 runtime，各写各的同一份状态文件**
> 症状：改完 Host 代码 `set_plugin` 关→开（返回 `application: applied`）后，同一会话上下文能看到完整工作组目录表，但 `session_worktree` 报「源目录不在该会话可用的目录里」；快照 `worktrees` 段缺少刚由工具写进文件的记录。
> 根因：启停未让旧 fiber 全部退场，HTTP 路由与 `tools.register` 落在不同实例上——两边各自 `persistNow()` 覆盖同一文件。
> 正解：store 读状态前按文件戳跟盘、写操作前强制跟盘（`docs/workgroups.md`「状态文件是多实例共享的真源」，验证在 `tests/state-store.test.mjs`）。**不要靠连续 `set_plugin` 快速切换修复**；彻底退场用 `remove_bundle` + `install_bundle` 或重启桌面。核对入口：页面内 `fetch('/workspace-mods/api/profiles')`。

## 构建、样式与侧栏兼容性

> ⚠️ **内联 type 绑定的 import 会被 rolldown 保留语句**
> 症状：产物残留模块表外的裸 `require("@deepseek-ai/...")`，激活时抛 `missed the module table`。
> 根因：`import { type X } from '...'`（绑定全 type 但语句不是 `import type`）——rolldown 擦除绑定、保留语句本身。
> 正解：全 type 绑定的 import 一律写 `import type { ... }`；`tests/client-artifact.test.mjs` 的纯度断言是守护。

> ⚠️ **新样式表的裸局部类名会跨表覆盖 fork 的宿主类**
> 症状：装上工作组后，工作区间距变大、标题栏按钮消失、列表高度被砍且只能单向滚动。
> 根因：类名映射是 `dsws-[local]`，新表的 `root`/`list`/`empty`/`rowActions` 与 fork 同名局部类坍缩成同一全局选择器，本表最后注入胜出。
> 正解：局部类一律带域前缀（`profiles*`），对话框用双类名加宽 Modal；`tests/client-artifact.test.mjs` 只放行 `renameInput`/`title`。

> ⚠️ **同名类跨表共享时，后注入的表只覆盖它自己写了的属性**
> 症状：标题栏动作簇第一个按钮图标只剩右半。
> 根因：标题栏与行内按钮共用 `dsws-iconButton`；行内带 `margin: -4px`，标题栏表后注入只改宽高没重置边距；动作簇 `max-width` 仍停在两按钮时代的 60px。
> 正解：标题栏按钮独立命名 `headerButton`，动作簇 `max-width` = `calc(3 * 28px)`；核对 `.dsws-headerActions` 的 `clientWidth === scrollWidth === 84`。

> ⚠️ **类名映射不排序会破坏可重复构建**
> 症状：同一份 `src` 连续 build，`lib/client.js` 哈希每次不同，diff 只有 classMap 键序。
> 根因：lightningcss 的 `exports` 迭代序进程间不稳定。
> 正解：`build/preset.mjs` 内核按键排序；`tests/client-artifact.test.mjs` 断言各张表键升序。

> ⚠️ **注释里的控制字符会静默混入源码**
> 症状：以 `\a` 开头的文本被写成单个反斜杠加 a（BEL 不可见）。
> 根因：誊写转义时把 `\a` 当成合法转义。
> 正解：改注释后全仓扫 `[\x00-\x08\x0b\x0c\x0e-\x1f]`；注释只写普通文本。

> ⚠️ **控制台的 `duplicate factory registration` 是 throw，不是提示**
> 症状：连续 build 时页面控制台出现 `client-modules: duplicate factory registration for "@jia-tools/dsh-workspace-mods"`。
> 根因：同 id 已注册时的直接 `throw`（`packages/client/modules/src/client/system.ts`），第二次执行不会再注册新 factory。
> 正解：先确认 reload 是否先 invalidate，再判新行为是否生效（需真机复验）。

> ⚠️ **宿主的折叠/重开会把侧栏宽度写回契约默认值**
> 症状：把侧栏拖宽后折叠再展开，宽度掉回默认值并覆盖存档。
> 根因：layout store 折叠时把宽度写成 0、重开写回 `SIDEBAR_DEFAULT`；持久化若把所有正向变化当用户拖拽就会覆盖存档。
> 正解：宽度 0 只记「关着」，重开后第一个正向宽度换回记住的宽度（`persistSidebarWidth`）；核对 `dsh-workspace-sidebar:sidebar-width`。

> ⚠️ **设置切换会把侧栏行时间刷成「刚刚」**
> 症状：没发消息，只在会话头部切换模型/权限预设，侧栏行时间跳成此刻并排到最前。
> 根因：`workspaceSidebarActivity` 投影旧黑名单漏列新设置事件，按事件时间推进 `lastEventAt`。
> 正解：翻转为白名单——只有回合执行面事件推进时间（见 `docs/sidebar-fork.md`「会话时间」）；`stateVersion` 升版洗掉虚高值。验证：`tests/session-recency.test.mjs`。

> ⚠️ **行菜单打开态的钩子两版宿主各给一个，缺失那侧首帧抛错静默回退原版**
> 症状：插件已启用、菜单项与 hero chip 都在，但侧栏仍是宿主原版（无筛选框与三枚动作按钮）。
> 根因：0.2.2 只发 `contextMenuTarget`，0.3.0 只发 `contextMenuOpener`；直接调用缺失钩子首帧抛 `TypeError`，被外层 error boundary 静默回退宿主原件。
> 正解：双兼容——有 `useContextMenuOpener` 按触发元素 id 判，否则回退 `useContextMenuTarget`；`className` 与 `size: 'row'`/`opener` 双传（见 `docs/sidebar-fork.md`「行菜单打开态」）。

## Worktree（Git 检出）

> ⚠️ **worktree 全部由本包自己跑 git，不依赖上游 worktree 包**
> 症状：担心卸载 `@deepseek-ai/dsh-experimental-worktree` 会让功能失效，或会话迁进 worktree 后 `git commit` 被沙箱拒绝。
> 根因：创建/切换/清理都由 `host/worktree.ts` 直接跑 git；提交仍走工具沙箱，worktree 的 `.git` 在检出目录外。
> 正解：无需安装上游包；需要提交时由用户提权；别改回 `ctx.worktrees.create`。

- **worktree 记录只认本插件建的检出**：状态来自 `workspace-mods.json` 的 `worktrees` 段，不读上游 `plugin:worktree/created`；两套记录各自显示，迁回以记录的 `source` 为准。

> ⚠️ **跨仓库进 worktree 会让宿主重发根 AGENTS.md：只有主目录检出才许切 cwd**
> 症状：会话本来在 web 工作区，给 server 仓库进了 worktree 后，上下文里的客户端 `AGENTS.md` 被换成服务端版并多一条 `working-directory` 通知。
> 根因：宿主 baseline identity 只含 `path.relative(cwd, projectRoot)`，跨仓库两边都是空串，宿主误判为同一项目的 `AGENTS.md` 内容变了。
> 正解：只有**主目录**（绑定记录 `mainDir`，未绑定取所属工作区、再退 `header.cwd`，不取可变投影）的检出才 `workingDirectory.set`，其余源目录只登记为附加检出（cwd 不动）。详见 `docs/session-tools.md`「`session_worktree`」。

> ⚠️ **子仓库检出直接落在父检出里，目标位置已有内容就只记失败**
> 症状：多仓库项目建检出后，父检出里的子项目目录为空或进失败明细。
> 根因：`git worktree` 只检出自己跟踪的文件；本插件按相对路径直接检出子仓库到父检出里（不用 junction）。目标非空或分支已在别处检出时 git 拒绝。
> 正解：父检出保留，失败进 `worktreeResult.failures`；移除父仓跟踪或加 `.gitignore` 后重建；父子同选直接报 `WORKTREE_OVERLAP`。

> ⚠️ **worktree 的 git 一律异步跑，不同步阻塞 Host**
> 症状：打开工作树对话框、建检出或归档清理时整个 Host 卡住一到数秒。
> 根因：`execFileSync` 在事件循环上同步等子进程（Windows 单次 git 几十 ms，十个子仓阻塞 ~1.7s）。
> 正解：`host/worktree.ts` 全部走异步 `execFile`，对话框探测 8 路并发；新增 git 调用禁用 `*Sync`。
