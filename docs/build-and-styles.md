# 构建契约、样式约定与 Client bundle 模块表

本文档承接 [`AGENTS.md`](../AGENTS.md) 拆出的 preset 偏差、样式规范完整副本（含 `Modal`、`FilterSelect` 与字号变量块）以及 client bundle 三层模块表；样式与模块表同步自根 `_docs/dsh-web-ui.md`、`_docs/plugin-build.md`、`_docs/client-bundle.md`。改 `build/`、`*.module.css`、公共 UI 控件或排查 `missed the module table` 前读本文。

## 与官方 preset 的偏差

官方 preset（`packages/client/tsdown.client.ts`）依赖 checkout 内部文件不能直接 import，`build/preset.mjs` 复刻其四条产物契约：client 产物调 `window.__ModuleLoader__.load({ id: <包名>, factory })`；externals = 平台基线（`PLATFORM_MODULES`，构建期用 `DSH_SRC` 对照 checkout 校验，漂移即报错）；`*.module.css` 由 lightningcss 编译成类名映射并在 factory 执行时按文件注入带 tag 的 `<style>`；Node 半边输出 `lib/index.js`、tsc 输出 `lib/types/**`。

本包偏差与特有项：

1. **`src/client/rows/` 与上游 1:1 的结构约束**（不拆、不重命名，行为改动只限 [`sidebar-fork.md`](sidebar-fork.md) 的清单），新增行为改动须同步该清单。
2. **CSS Modules 类名模式用 `dsws-[local]`**（官方是 `[hash]_[local]`）：本包类名是局部名（`sessionRow` 等），恒等映射会掉前缀；`dsws-` 前缀让类名映射可预测、选择器与 DOM 类名一一对应。
3. **样式注入经注册表按 `CSS_SHEET_ORDER` 定序**（官方是每文件独立即注）：前缀式类名让跨文件同名类坍缩为同一全局选择器（`renameInput` 在 rows 两文件同属性冲突），冲突属性胜者由 `<style>` 顺序决定——`CSS_SHEET_ORDER` 按 `tokens → Picker → Rows → Browser → ArchiveDialog → FilterSelect → HeroWorkgroupChip → MainDirChip → WorktreeChip → ProfilesDialog → WorktreeDialog → ConfigPage` 排序（tokens 只定义字号变量、必须最先；归档弹窗与带筛选下拉随后，三枚 chip 在配置对话框之前，配置页样式表最后注入）。注册表等十二张表到齐后按清单序注入（同名标签复用，正文变化时原地更新）；新增 `*.module.css` 必须登记进清单，漏登记构建直接报错。注入顺序由 `scripts/harness.mjs` 断言。
4. **构建形态**：client bundle 直接从 `src/client/index.ts` 构建（不走官方两段式 `lib/types` 链，不生成 sourcemap，且把产物注释里的 `\0dsh-css:<绝对路径>` 归一为相对包根路径）；npm 发布面只含 `lib/index.js`、`lib/client.js` 与 `lib/types/**/*.d.ts`（不含 `lib/types/**/*.js` 与 `.map`）；无 assets 路由、无 `require.async` 局部 chunk、无 bundle 纯度门；卸载后样式残留是官方同款取舍；Node 半边 `fixedExtension: false`。
5. **本包特有**：Host 半侧自包含（无 vendor 别名、无 require-shim、无纯函数独立产物）；client bundle 含 fork 源码与 vendored 契约。

## 样式约定（本地完整副本）

- `*.module.css` 构建期由 `build/preset.mjs` 的 lightningcss 插件编译（pattern `dsws-[local]`，`:not()` 内的类同样映射、`:global(...)` 只放元素/属性选择器如 `html[data-input-modality]`、`[data-slot]`）。
- **新增样式表的局部类名必须带域前缀**：不同文件里的同名局部类会坍缩成同一全局选择器，胜者由 `CSS_SHEET_ORDER` 决定（配置类样式表排在最后）。工作组对话框曾用 `root`/`list`/`empty`/`rowActions` 直接改掉侧栏布局；现一律 `profiles*`，标题栏动作按钮从 `iconButton` 改名 `headerButton`。`tests/client-artifact.test.mjs` 的跨表同名断言只放行两处历史同名类（`renameInput`、`title`），新增样式表须登记进 `CSS_SHEET_ORDER` 并跑该断言。
- **对话框一律用宿主 `ui-primitives` 的 `Modal`**：标题、关闭钮、`description`、footer 四个座位都由组件提供，**不要 `headless` 自绘 header/关闭钮**。
  - 几何：卡片 `width: min(380px, 100%)` / `padding: 0 0 24px` / `gap: 20px` / `radius-panel` / `bg-layer-2` / `elevation-prominent`；header `padding: 22px 24px 12px`（高 58px、标题 16/24/500、关闭钮 28×28 `label-secondary`）；description 14/22 `label-primary` + `padding: 0 24px`；body `padding: 0 24px`（紧跟 header 时 `margin-top: 8px`、有 description 时 20）；footer `flex-end / gap: 8px / padding: 0 24px`，卡片底部自带 24px。
  - **footer 槽里的 `Button` 非必要不传 `size`**（用默认档），也不用 `className` 定宽/高——同一弹窗页脚按钮尺寸必须一致，紧凑尺寸只留给行内小按钮。
  - **宿主 Modal 卡片固定 380px 且 `overflow: hidden`**：加宽用双类名规则（如 `.profilesModal.profilesModal`，`width: min(440px, 100%)` + `max-height: 100%` + `overflow: hidden`），滚动交给 `contentClassName`，不要给内容设 `min-width`。
  - **正文不要再套带左右内边距的卡片**；块间距统一 12px、字段内「标签 → 控件」6px；列表 13/20 `label-primary` + `padding-left: 18px` + 允许换行；状态行 12/18 `label-secondary`、错误 12/18 错误色；简单输入用 `Input`（32 高 / 14-22 / `bg-layer-1` / `radius-md`）、数字输入用 `type=text` + `inputMode=numeric`、初始焦点用 `data-modal-autofocus`。
- **唯一来源是宿主设计 token**：新增样式一律 `var(--dsw-*)`，不抄宿主 hex、不写死几何值。
- **需要筛选的长列表/动态目录下拉用 `src/client/ui/FilterSelect.tsx`**：**配置页全部下拉豁免**，统一用原生 `<select>`（`ConfigControls.tsx` 的 `SelectControl` 与 `docs/display-config.md`）。`0.2.2-rc.5` 的 `ui-primitives` 无 Select / Combobox，故卡片壳用 `MenuSurface`、外部点击用 `useDismissOnOutsidePointer`，坐标由 `placeFilterCard` 算成 `position: fixed`，浮层必须 `createPortal` 到 `document.body`（避开 Modal 的 `overflow: hidden`），`z-index` 取 1100（Modal 是 1000）。定位「先量后放 + 同值 bail」防 setState 循环。键盘/ARIA 是 combobox 模式（焦点在筛选框、`aria-activedescendant` 指向高亮行、Escape 只收浮层且 `preventDefault`）。
- **字号响应规则**：11 = 角标/计数/代码/胶囊（最小档）；12 = 辅助说明与元信息；13 = 正文与行标题；14 = 输入框/按钮文字。字号与固定 `line-height` 只写 `var(--dsws-fs-N, Npx)` 与 `calc(Npx + var(--dsws-font-boost, 0px))`；变量块是**生成文件** `src/client/tokens.module.css`（`CSS_SHEET_ORDER` 排首位）。完整变量块：

  ```css
  body {
    --dsws-font-boost: max(0px, calc(var(--dsh-content-font-size, 14px) - 15px));
    --dsws-fs-11: min(var(--dsh-content-font-size, 14px), calc(11px + var(--dsws-font-boost)));
    --dsws-fs-12: min(var(--dsh-content-font-size, 14px), calc(12px + var(--dsws-font-boost)));
    --dsws-fs-13: min(var(--dsh-content-font-size, 14px), calc(13px + var(--dsws-font-boost)));
    --dsws-fs-14: min(var(--dsh-content-font-size, 14px), calc(14px + var(--dsws-font-boost)));
  }
  ```

  `happy-dom` 不解析 `min()`：结构断言测试需把 `--dsws-fs-*` 覆盖成设计值。
- **实心状态色块前景**用 `--dsw-alias-bg-layer-3`（随主题翻转，勿写 `#fff`）；**胶囊与圆点必须配 `corner-shape: round`**（宿主给所有元素套了 `superellipse(1.5)`）。
- **client 注入面**：静态 `export const inject = ['slots', 'uiWorkspace', 'locale', 'contextMenus']`；`layout` 经 `ctx.inject(['layout'], ...)` 动态捕获（无 `layout` 时不传 `closePanel`、页头不渲染关闭钮）；运行时另经 `ctx.inject(['sessions'])` 包分叉入口、`ctx.inject(['uiWorkspace','workspaces','sessions'])` 装两个导航包装。`package.json` 的 `dsh.client.inject` 所列 14 个宿主包只是预取边（informational），不做 cordis 组合。

## Client bundle 模块表（require 面）

client bundle 里 `require` 能拿到什么由三层决定：

1. **平台种子表**（静态，所有 bundle 相同）：`PLATFORM_MODULES`（`packages/client/web/src/platform.ts`，11 项：react / react/jsx-runtime / react-dom / react-dom/client / `@deepseek-ai/cordis` / zod / `@tanstack/react-virtual` / dsh-client-store / ui-slots / **ui-primitives** / dockkit）。`require` 第一跳命中种子表，与插件 `dsh.client` 声明无关。
2. **graph 行**（动态）：声明了 `dsh.client`（`platform: 'web'`）且有 `exports["./client"]` 的包各占一行（`<pkg>` 与 `<pkg>/client` 同键）；跨包 require 须列进 `dsh.client.external`（未到达抛 `missed the module table`）。本插件产物 externals 只有 5 个平台种子（含 `react-dom`，供 `FilterSelect` 的 `createPortal`）。
3. **包内局部 chunk**：`require.async('./client.x.js')`（未用）。

常见排错：宿主包自身依赖（`clsx` 等）不在表内 → 故保留 `vendor/`；声明 `dsh.client` 但未构建 → Host 启动报 `client bundle not found; run pnpm run build before launch`；诊断看 `window.__DSH_BOOT__` 与浏览器页面控制台。
