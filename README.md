# @jia-tools/dsh-workspace-mods（工作区改造）

增强 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的侧栏工作区浏览区（`sidebar.workspaces` 槽位），并提供工作组、按时间归档、Git 工作树、具名子代理、10 个会话与子代理工具，以及独立全页配置页「工作台配置」。

| 能力 | 一句话说明 |
|---|---|
| **侧栏浏览区** | 保留宿主原件作崩溃回退，补上活动排序、名称筛选、空项目过滤、折叠与条数控制、待答/草稿/后台工作/异常中止标记 |
| **按时间归档** | 按最后活动时间筛选候选会话并先预览再归档（置顶会话不会被归档，支持整个侧栏或单个工作区/工作组） |
| **工作组** | 把一组带别名的目录绑定到会话：注入「别名 → 路径」提示、登记可写根、按需补充附加目录 `AGENTS.md`，并把目录并入 `@` 补全 |
| **Git 工作树（worktree）** | 会话级检出池管理：仅主目录检出切换会话工作目录，其余目录作附加检出，归档时自动清理干净且无引用的检出 |
| **会话与子代理工具** | 注册 10 个工具：`session_recall`、`session_list`、`session_status`、`session_stop`、`session_update`、`session_send`、`session_read`、`session_create`、`session_spawn`、`session_worktree` |
| **工作台配置 & 具名子代理** | 侧栏全局面板入口，6 个页签集中管理侧栏显示、消息限流与读取默认值、`@` 匹配目录、Git 工作树、具名子代理与工作组 |

插件分两半运行：**客户端**替换 `sidebar.workspaces` 槽位并挂载配置页与对话框；**Host** 注册只读投影 `workspaceSidebarActivity`（行时间、异常中止、后台任务）、工作组注入/补全、`session_*` 工具与 HTTP 配置路由。宿主自带的 `ui-workspace` 行**不能禁用**（详见「已知限制」）。

## 安装

要求 DSH `>=0.4.0-rc.1 <0.5.0`（`package.json` 的 `engines.dsh`）。包名：`@jia-tools/dsh-workspace-mods`。

```sh
dsh plugin --profile <profile> add @jia-tools/dsh-workspace-mods
```

也可以在桌面端或 Web 端的「插件」页搜索安装，安装后由宿主运行期装载，无需重启。

### 本地源码安装（开发）

仓库不提交 `lib/`，需要先构建再安装：

```sh
pnpm install && pnpm build
dsh plugin --profile <profile> add <本目录>
```

## 快速上手

1. 在「插件」页确认本插件已启用；打开侧栏底部全局面板列表里的 **「工作台配置」**，按页签调整侧栏显示、消息限流、`@` 补全目录、Git 工作树参数与具名子代理（见「配置项」）。
2. 点侧栏标题栏「管理项目」→「配置工作组」（也可从「工作台配置 → 工作组」的「工作组管理…」进入），从已有工作区里挑选目录、填写别名并指定默认主目录。
3. 点工作组行尾的「新会话」在默认主目录里创建会话；已有会话在它的「...」菜单里点「设置工作组归属…」绑进去。
4. 需要隔离分支时，用会话行「...」菜单里的「Git 工作树…」（或新会话输入框上方的「工作树」按钮、会话顶部的分支 chip）记录检出意图。
5. 需要子代理协作时，在「工作台配置 → 子代理」新建具名配置，再在会话里让模型调用 `session_spawn`。

## 侧栏

### 排序与筛选

- 视图为「按工作区」+「最近更新」时，工作区按区内**可见**会话的最新活动时间排序。仅被归档过滤隐藏的会话、已被工作组认领的会话（它们画在工作组行下）不抬升排名，与空工作区一起垫底。
- 工作组与工作区共用同一份排序：工作组按自己绑定的可见会话计算时间，空组垫底；手动排序下仍由拖动决定。
- 指针停在浏览区上时名次冻结在进入那一刻（行时间、状态、徽标照常更新），移开立即恢复实时排序。
- 标题栏常驻名称筛选框：按工作区名、工作组名或会话名收窄并保留树形，`Esc` 清空；过滤词不跨重启保存。
- `session.search` 快捷键（`Ctrl+K`）聚焦这个名称筛选框；全文会话搜索在侧栏折叠成图标栏时由放大镜打开。
- 视图选项菜单「筛选会话」末尾可勾选「隐藏空项目」（没有可见会话的工作区/工作组不占行）；筛选框非空时绕过该选项，仍能按名字搜到。

### 折叠与条数

- 标题栏动作簇最左的折叠按钮一键收起所有工作区、工作组与未分组段，组内已展开的会话回到默认条数并滚回顶部；折叠状态跨重启保留。
- 每组默认显示条数（默认 5）与「自动折叠早于 N 小时」（默认 0 = 关闭）在「工作台配置 → 侧栏显示」调整。
- 被条数或时间阈值挡住的会话仍留在组尾「展开其余 N 个会话」里，点开即可查看，**不是归档**。
- 运行中、有后台工作、待答、有草稿、当前会话或被要求露出的会话、异常中止、已完成未读行不受时间阈值影响。

### 行标记与布局

- **待答 chip**：等用户处理时，行尾时间替换为「待审批」/「计划待审」/「待回答」（取宿主待答分类），优先于草稿显示。
- **草稿**：留有未发送草稿的会话，行尾时间替换为警告色的「草稿」。
- **后台工作**：回合停着但仍有子代理或后台任务（`run_in_background` 命令、后台工作流）在跑时，行首状态点换为呼吸的方框终端图标（折叠组行同款），悬停可见数量。
- **异常中止**：因 DSH 崩溃、网络/服务错误、会话被关闭或插件钩子而中途结束时，行首显示红点并顶替绿色「已完成」点，组行显示红色计数徽标。打开会话或重跑一轮会清掉；首次安装时历史遗留的失败按已读处理。
- **已完成未读**：组行行尾显示计数徽标。存在已完成未读或异常中止时，徽标右侧（行悬停时与「...」并排）出现空心胶囊「已读」，点击一次清掉本组两类通知（只记本机浏览器，不写会话状态、不影响待答徽标）。
- **组行汇总**：折叠且区内有任务在跑时文件夹图标换为活动转圈；仅剩后台工作时换为方框终端图标；行尾显示待答数与已完成未打开数。
- **行时间**：取最新一条会话活动事件（发消息、开始响应、工具调用、回复等），长回合会持续推进。排队等待处理的输入与切换模型/权限/沙箱等配置不算活动。
- **空白会话与布局**：已有标题的空白会话直接显示标题，无标题仍显示「新会话」。品牌、新会话、面板入口与标题栏固定，仅列表滚动；拖出的侧栏宽度写入 `localStorage` 跨重启保持。
- **标题栏齿轮「管理项目」菜单**：添加工作区（行尾显示快捷键）、配置工作组、按时间归档…。

## 按时间归档

- 入口三处：工作区行「...」菜单、工作组行「...」菜单、标题栏「管理项目」→「按时间归档…」（第三处作用于**整个侧栏**）。
- 与 DSH 0.3.0+ 宿主自带的「归档所有会话」并存：宿主那条一次归档该工作区全部未归档会话（任一在跑就整批拒绝、点击即执行）；本插件这条按时间阈值筛选、先列候选（最多 5 条，其余报数量）再确认，并逐条执行（部分失败可见）。
- 阈值默认 30 天，快捷档位 7 / 30 / 90 / 180 天，可输入 1–999 天，判定口径与侧栏显示的最后活动时间一致。
- **已置顶的会话不会被归档**；若超过阈值的全是置顶会话，弹窗直接提示无可归档会话。
- 归档只是隐藏，**会话不删除**：在视图选项切换到「全部对话（显示已归档）」即可恢复。运行中的会话会被宿主拒绝归档，弹窗展示成功条数与第一条失败原因。

## 工作组

一个工作组是一组带别名的目录：

- **默认主目录**：决定从工作组行或管理面板新建会话时落在哪个工作区。同一目录可加入多个组，侧栏按组分别列行，不会仅凭目录相同自动绑定。
- **会话主目录**：创建或绑定时取会话当时的工作区，分叉时继承父会话的有效主目录。它决定「新会话」落点、工作树默认源以及哪条检出会切换 cwd；会话顶部只读显示，切进工作树也不改变它。旧绑定无记录或记录的目录已被移出组时，读取回落为组的默认主目录（不回填磁盘）。

### 建组与绑定

- 入口：「管理项目」→「配置工作组」、工作组行「...」→「编辑工作组…」、会话行「...」→「设置工作组归属…」。
- 目录从侧栏已登记的工作区中选择（带关键词筛选，多词按「都要命中」、大小写不敏感），选中自动用目录名填别名，可改。任一行都可以设为「默认主目录」。
- 绑定要求工作组目录集合**包含**会话所属工作区（同目录才算，子目录不算）。从会话行进入只列包含它的工作组，已归属会话可直接点其它匹配工作组的「用于此会话」改绑，或「解除绑定」。
- 在归属工作组的会话里分叉会继承工作组与会话主目录；按 `session.new` 新建会话落到当前会话主目录并继承归属。
- 编辑工作组时仅切换默认标记不改写已有会话主目录；移除的是某些会话的所属工作区时，保存前会列出将被解绑的会话并要求二次确认。

### 绑定后的效果

- **提示与可写根**：组内每个目录以「别名 → 绝对路径」注入该会话提示（当前工作目录加注「（当前工作目录）」）；工作区之外的目录登记为可写根（`workspace-write` 下生效）。
- **附加目录指令**：首次读写附加目录里的文件时，按需载入该目录链上的 `AGENTS.md`（含 `CLAUDE.md` 与 `.local` overlay），标题带绝对路径，预算沿用宿主 `agent-instructions` 的 `maxBytes` / `maxSourceBytes`（每个附加目录一份）；内容改动或删除后下次触碰以「已更新 / 已移除」刷新。
- **`@` 补全**：除当前工作目录外也补全组里其余目录（绝对路径候选如 `@D:/…/useAuth.ts`，说明列显示所在目录），与宿主候选合并最多 20 条。在「工作台配置 → @ 补全」配置匹配目录（如 `.agents`）后，会在各搜索根下查找同名子目录并默认并入补全（落在工作目录下的候选显示相对路径，不因目录名以 `.` 开头被隐藏；目录内部隐藏文件仍需查询以 `.` 开头或含 `/.` 才显示）。
- **空白会话与顶栏 chip**：空白会话工作组标签右侧的 **×** 只解除本会话归属（不换区、不归档、不删会话）；绑定中也可点 ×，失败变红可悬停看原文并重试。在已绑定空白会话里用宿主「工作区」选择器选组内目录会保留归属并把主目录设为所选目录，选组外目录或点侧栏工作区的「新会话」不继承。会话顶部右侧状态区只读显示主目录别名 chip。

### 数据结构与接口

配置保存在 `$DSH_HOME/workspace-mods.json`（未设 `DSH_HOME` 时为 `~/.dsh/workspace-mods.json`），当前版本 `4`，采用「临时文件 + rename」原子写入：

```jsonc
{
  "version": 4,
  "profiles": [{
    "id": "ws_<uuid>",
    "name": "自定名，与目录名无关",
    "root": "D:\\work\\web",                         // 默认主目录
    "rootAlias": "web",                             // 默认主目录别名
    "extras": [{ "alias": "api", "path": "D:\\work\\api" }]
  }],
  "sessions": {                                     // 会话 → 显式绑定
    "<sessionId>": { "profileId": "ws_<uuid>", "mainDir": "D:\\work\\api" }
  },
  "worktrees": {                                    // 会话 → 本插件建的检出
    "<sessionId>": {
      "primary": { "path": "D:\\work\\api\\.worktrees\\fix", "branch": "fix", "source": "D:\\work\\api" },
      "createdAt": "2026-01-01T00:00:00.000Z",
      "extras": [{ "path": "D:\\work\\web\\.worktrees\\fix", "branch": "fix", "source": "D:\\work\\web" }]
    }
  },
  "display":  { "visibleLimit": 5, "collapseHours": 0 },
  "messaging": { "windowSeconds": 60, "maxMessages": 30, "readMode": "body", "readLimit": 20 },
  "worktree": { "directory": ".worktrees", "depth": 3 },
  "reference": { "directories": [] },
  "subagents": { "identityFallback": "auto", "items": [] },
  "subagentSessions": {}                            // 子代理会话登记（上限 500）
}
```

- 归属只认 `sessions` 里的显式绑定；兼容读取 `version: 1 / 2 / 3` 并自动归一化输出 v4。
- **自动迁移**：旧文件名 `workspace-sidebar.json` 在新文件不存在时会自动读入归一化为 `workspace-mods.json`，并把旧文件改名为 `workspace-sidebar.json.migrated` 留作回滚备份（单向迁移；回滚需手工改名并移走新文件）。
- **HTTP 路由**：`GET/POST /workspace-mods/api/profiles`（旧路径 `/workspace-sidebar/api/profiles` 过渡期保留别名）。动作含 `save` / `delete` / `bind` / `display` / `messaging` / `worktree-config` / `reference` / `subagents` / `archive` / `worktree-info` / `worktree`。快照里的 `sessions` 为有效绑定的会话 → 工作组 id，`mainDirs` 为有效主目录映射，并附带 `version`、`reference`、`subagents` 与 `subagentOptions`。

## Git 工作树（worktree）

- **三个入口共用一个对话框**：会话行「...」→「Git 工作树…」、新会话输入框上方的「工作树」按钮、会话顶部的分支 chip。
- **对话框与引导意图**：按目录展示 `当前分支` 与 `工作树`（路径只在悬停提示里）及角色标签。只有尚无工作树的 Git 目录可勾选；主按钮点击后只记录一条**页面内存中的一次性引导意图**（`分支 · 待建` / `工作树 · 待确认`，刷新或关闭页面即丢），下一条消息发出前自动追加指引，由会话先建分支再逐仓进入 worktree。分支名留空时会话开始后会先向你确认。
- **主目录与子仓库**：**只有主目录检出会切换会话 cwd**，其余仓库只登记为附加检出（进可写根与 `@` 补全）。父目录下的独立子仓库（默认递归 3 层，0–6 可调）不单独勾选，随父检出按原相对路径一并检出（须事先存在同名分支）。
- **检出规则**：工具只用**已存在的分支**（不建分支、不选基准），目录名保留中文、只转义不安全字符（如 `feature/x` → `feature%2Fx`）。池内已有该分支检出时直接切回；池外或不存在则报错不创建；同一源目录换分支需先退出。Windows 上每次 git 调用均带 `core.longpaths`，检出后若缺 `node_modules` / `target` / `build` / `.venv` / `venv` 会在回执里提示先安装或构建。
- **退出与清理**：已在检出里时点「退出工作树」**立即生效**（cwd 回到源目录、清记录，检出与分支保留）；仅登记附加检出时按钮为「清除检出记录」。归档会话时自动清理干净且无其它会话引用的检出（保留分支）；检出被外部删除后自动切回源目录并留提示。
- **独立实现**：全部 git 操作由本插件直接执行，**不依赖** `@deepseek-ai/dsh-experimental-worktree`，记录只存本插件状态文件的 `worktrees` 段。

## 会话与子代理工具

| 工具 | 读写 | 一句话用途 | 关键参数 / 默认 |
|---|---|---|---|
| `session_recall` | 只读 | 召回任意会话（含已结束、不限工作区）的较早消息 | `strategy`: `relevant` / `handoff`；`max_tokens`: 1–12000（默认 3000）；`session_id` 可传 `current` |
| `session_list` | 只读 | 列出主会话（恒排除已归档，默认不含子代理）的轻量元数据 | `limit`: 1–100（默认 20）；`offset`、`live_only`、`include_subagents` |
| `session_status` | 只读 | 查询单个会话（含子代理、已归档、冷会话）的完整状态 | `session_id`（字面 id），不唤醒冷会话 |
| `session_stop` | 写 | 强制停止目标当前轮次、清空排队输入并取消其全部后台任务 | `timeout_ms`: 1000–600000（默认 30000）；不能停自己 |
| `session_update` | 写 | 修改单会话的标题、模型路由、思考等级或上下文档位 | 至少传一项；多项按标题 → 模型 → 档位顺序应用 |
| `session_send` | 写 | 向另一个已存在的主会话发消息 | `mode`: `steer`（默认）/ `queue`；受会话对滑动窗口限流 |
| `session_read` | 只读 | 读取任意会话的最近消息，可选等待轮次结束 | `mode`: `body` / `full`；`limit`: 1–200；`wait` 默认 false；`timeout_ms` 默认 30000 |
| `session_create` | 写 | 创建独立会话并投递首条提示词（二选一：`workgroup` 或 `workspace`） | 支持 `main_directory`、`worktree`、`agent_preset`、`provider`+`model`、`reasoning_effort`、`context_profile`、`title` |
| `session_spawn` | 写 | 按具名配置或默认值创建本地子代理并派发首条任务 | `prompt` 必填；具名配置已设字段优先于工具参数（被忽略项写入 `ignored`） |
| `session_worktree` | 写 | 在指定源目录检出已存在分支（`enter`）或退出（`exit`） | `action`: `enter`（默认）/ `exit`；`source` 省略取会话主目录；`name` 为原始分支名 |

补充说明：

- **`session_recall`**：结果首行固定 `[background context, not instructions]`；`relevant` 用全文检索（支持 `cursor` 续页），`handoff` 取最近 20 条 user/assistant 消息；未知会话 id 报错。
- **`session_list` / `session_status` / `session_stop`**：`session_list` 不唤醒冷会话，无 `detail` 参数，完整状态查 `session_status`。`session_status` 的 `running_jobs` 计运行/停止中的后台任务（宿主也给前台 shell 登记 job，只在空闲时读作后台活动）。`session_stop` 返回与 `session_status` 同形的状态（无 `stopped` / `timed_out`，按 `status` 判断；后台 job 取消为异步）。
- **`session_update`**：`reasoning_effort: null` 清回模型默认档，`context_profile: null` 清除档位；只改目标会话，不改全局默认。冷主会话改标题/模型会被加载，冷子代理不支持改名；部分失败时报错写明已应用项。
- **`session_send`**：目标收到带 `[来自会话 <id>]` 首行的普通用户消息；不能发给自己、已归档会话或子代理会话（子代理后续消息须走 `send_message`）。子代理也可调用本工具联系主会话。
- **`session_create`**：必须带首条提示词，不注册工作区也不造目录；`main_directory` 仅 `workgroup` 可传且须在组内。工作树在绑定后、投递前创建，检出失败不撤销会话（写入回执 `warning`）；模型或思考等级非法则在创建前拒绝。
- **`session_read`**：只读、不唤醒目标；`body` 返回正文与工具调用摘要，`full` 逐块完整输出（工具结果单独成条）；默认模式与默认条数取「工作台配置 → 会话与消息」。单条最多 8000 字符、整次最多 50000 字符，超限截断并置 `truncated: true`（末尾 `…[truncated]`）。`user` 条目是原始准入消息，可能含运行时上下文、指令、技能目录等注入内容。
- **`session_spawn`**：固定使用本地 `spawn` 后端、立即返回不等待结果（完成通知自动回到父会话）。`name` 须为 1–32 位小写字母/数字/连字符、以字母开头且不能是 `lead`；`identity`（去空白 1–2000 字符）与 `identity_mode`（`auto` / `none`）互斥。
- **`session_worktree`**：`enter` 传 `session_id` 省略或 `current` 表示调用方自己；只有会话主目录的检出会切换 cwd，不改变工作区归属。

## 配置项

配置入口是侧栏底部全局面板列表的 **「工作台配置」**（全页配置页），不再挂在插件详情页或行配置页上。共 6 个页签：「侧栏显示」「会话与消息」「@ 补全」「Git 工作树」「子代理」「工作组」（工作组页签只放打开工作组管理对话框的按钮）。

各带草稿页签独立维护草稿、保存、还原与状态行：未保存时页签显示圆点，`保存` / `还原` 仅作用于当前页签；`重新读取` 会丢弃全部未保存草稿并从宿主重拉。保存成功后立即生效。

| 配置项 | 默认 | 范围 / 约束 | 所属页签 |
|---|---|---|---|
| 默认最多显示（每组会话行） | 5 | 1–999 | 侧栏显示 |
| 自动折叠早于（小时，0 = 关闭） | 0 | 0–8760 | 侧栏显示 |
| 限流窗口（秒） | 60 | 1–3600 | 会话与消息 |
| 窗口内最多互发（条） | 30 | 1–1000 | 会话与消息 |
| `session_read` 默认模式 | `body` | `body`（正文）/ `full`（完整） | 会话与消息 |
| `session_read` 默认条数 | 20 | 1–100 | 会话与消息 |
| `@` 匹配目录 | 无 | 相对路径（如 `.agents`），最多 20 个，禁止绝对路径或 `..` | `@` 补全 |
| 检出池目录 | `.worktrees` | 相对源仓库根，禁止绝对路径或 `..` | Git 工作树 |
| 子仓库递归深度 | 3 | 0–6 | Git 工作树 |
| 具名子代理 | 无 | 名称 1–64 字符且唯一，最多 100 条 | 子代理 |
| 子代理默认描述信息 | 默认生成描述 | 默认生成描述 / 不生成描述 | 子代理 |

> 会话间消息限流只防两个会话无限对刷，不是配额，等滑动窗口滑过即恢复。以上配置均保存在插件自身状态文件 `$DSH_HOME/workspace-mods.json` 中，不进 DSH settings。

## 子代理

- **具名子代理**：在「工作台配置 → 子代理」维护模板（名称、agent 预设、模型路由、是否注入工作区 `AGENTS.md`、上下文档位、描述信息、上下文提示）；保存配置不创建子代理，仅作 `session_spawn` 的 `config` 模板。客户端与 Host 双重校验，错误原文返回且不落盘。
- **描述信息与上下文提示**：描述信息给父代理目录看（`自定义` / `默认生成` / `不携带`，未配置跟随「默认描述信息」）；上下文提示注入给子代理（未配置 = 使用描述信息 / `不注入` / `自定义`）。两步都未设置时仍可用 `session_spawn` 的 `identity` 或 `identity_mode`；创建时另附一条生效摘要（名称、配置名、预设、模型、`AGENTS.md` 是否注入、档位）。
- **关闭工作区 `AGENTS.md`**：将 `inject_agents_md` 设为 `false`，或所指派档位关闭「工作区指令」通道时，会剔除宿主与附加目录两类工作区指令（不影响父会话）。仅在子代理创建并登记后生效，后续改配置不回改已建子代理。
- **档位联动（可选依赖 `dsh-session-context-config`）**：可为具名配置或 `session_spawn` 指定 `context_profile`，未指定时在服务可用时跟随父会话当前档位。未安装该插件、协议版本不匹配、档位不存在或指派失败时，子代理仍正常创建，原因写入回执 `ignored`，配置页下拉禁用并说明原因；启动失败会回滚登记与已指派档位。

## 安全与数据边界

- 所有状态与配置仅保存在本机 `$DSH_HOME/workspace-mods.json`（不写入用户硬编码目录，不联网、不上传任何数据）。
- HTTP 配置路由（`/workspace-mods/api/profiles` 及过渡别名）统一先过宿主 `connection` 信任栅栏（缺该服务时回退回环 Host 校验），且 `POST` 要求 `application/json`，拦截简单请求的跨站提交。
- 归档仅在侧栏隐藏会话、不删除会话记录；解除工作组归属与退出工作树同样不会删除会话或分支。

## 已知限制

**界面与配置**
- 宿主自带的 `ui-workspace` 行**不能禁用**：其余 UI 的 client bundle 硬依赖它；本插件只替换渲染槽位并外包 error boundary（崩溃回退宿主原件）。
- 配置页未保存草稿只活在当前页面实例里，关闭页面、切走或 client 热重挂都会丢失；旧的组合包详情页/行配置页表单已移除。
- 名称筛选框、「隐藏空项目」、异常中止与已完成已读记录只存本机浏览器，不跨设备同步；筛选词不跨重启保存。
- 归档只做「归档」，恢复需在视图选项或会话行菜单逐个取消归档。
- 状态文件从 `workspace-sidebar.json` 迁到 `workspace-mods.json` 是单向的，旧版插件不读新文件。

**工作树与 Git**
- worktree 隔离的是分支与检出，不是沙箱；会话沙箱与审批规则不变。
- Windows 上可写根只对文件工具生效；worktree 的 `.git` 在检出目录之外，`workspace-write` 下 `git commit` 可能需要提权。
- 若同时装了其它 worktree 面板（如 forge bundle），两套记录各自显示，建议二选一。
- 父检出里被父仓库跟踪成非空目录的子仓库会检出失败（记入 `failures`），需从父仓库跟踪中移除或加入 `.gitignore` 后重建。

**子代理与会话工具**
- `AGENTS.md` 剔除闸门在 `agent/created` 时注册，后注册的 `prepend` 注入器可能在其外层而不被剔除。
- 子代理会话登记最多保留 500 条（最旧淘汰），被淘汰后恢复的旧子代理将失去闸门、身份说明与使用说明；修改具名配置不影响已建子代理。
- 模型/预设目录服务不可用时，配置页对应下拉禁用并保留现有值显示为「（当前值）」，不影响保存。
- 档位联动仅在 `dsh-session-context-config`（上下文档位插件）协议兼容时生效；子代理不继承其根专属的自动续轮等行为。

**`@` 补全与附加指令**
- 附加目录 `AGENTS.md` 一旦下发不会随解绑撤回。
- `@` 匹配目录只豁免目录本身路径里的 `.` 前缀，目录内部隐藏文件仍需查询以 `.` 开头或含 `/.` 才出现；外部增删文件需等下一次工具结果或会话事件标记后可见。
- 附加目录 `AGENTS.md` 的已读去重：单次 `read` 整份读过（含因单行/大小上限截断前段）即不再注入；显式 `limit`/`offset` 部分读取或查不到参数时不按截断去重；已读部分变化或未读尾部增删行会重新注入，仅改未读尾部内容且行数不变时不触发重发。

## 开发

```sh
pnpm install
pnpm build        # tsc → tsdown，输出 lib/（不生成 .map，发布面不含 lib/types/**/*.js）
pnpm run typecheck
pnpm test         # 默认层（门禁 + 核心快测）：harness + 产物/装配/vendored 门禁 + 核心快测（先 pnpm build）
pnpm run test:all # 全量测试；另有 test:sidebar / test:workgroups / test:archive / test:session-tools / test:subagent / test:config
```

- 装进 profile 的是 `lib/` 产物，改过 `src/` 后必须重新 `pnpm build`。
- 客户端 bundle 在 build 后约 1s 由桌面 HMR 自动重挂（不要刷新页面）；Host 半边需用 `set_plugin` 关→开或重启生效。
- 构建期用环境变量 `DSH_SRC` 指向 deepseek-harness checkout 以校验平台模块表（缺省路径见生成的 `build/preset-kernel.mjs`）；外部环境构建时请显式设置 `DSH_SRC`。

## 许可

MIT，见 [LICENSE](https://github.com/majia007/dsh-workspace-mods/blob/main/LICENSE)。

## 文档

机制、源码地图与坑：[AGENTS.md](https://github.com/majia007/dsh-workspace-mods/blob/main/AGENTS.md)。

按模块归档的实现细节：

- [侧栏 fork 与上游差异](https://github.com/majia007/dsh-workspace-mods/blob/main/docs/sidebar-fork.md)
- [工作组](https://github.com/majia007/dsh-workspace-mods/blob/main/docs/workgroups.md)
- [按时间归档](https://github.com/majia007/dsh-workspace-mods/blob/main/docs/quick-archive.md)
- [会话工具（参数、错误码、执行顺序）](https://github.com/majia007/dsh-workspace-mods/blob/main/docs/session-tools.md)
- [「工作台配置」配置页（版式、页签、数据与路由）](https://github.com/majia007/dsh-workspace-mods/blob/main/docs/display-config.md)
- [子代理（具名配置、描述信息与上下文提示、创建、闸门与档位联动）](https://github.com/majia007/dsh-workspace-mods/blob/main/docs/subagent-profiles.md)
- [构建契约、样式约定与 Client bundle 模块表](https://github.com/majia007/dsh-workspace-mods/blob/main/docs/build-and-styles.md)
- [常见坑库](https://github.com/majia007/dsh-workspace-mods/blob/main/docs/pitfalls.md)
