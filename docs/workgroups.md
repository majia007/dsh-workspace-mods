# 工作组（模块文档）

范围：`src/host/{profiles,state-store,prompt,runtime,routes,reference-index,reference-completion,instructions}.ts`、`src/client/profiles/`、`tests/{profiles,profile-runtime,profiles-paths,state-store,reference-completion,fork-inherit,start-inherit,workspace-adopt,profiles-quiet-refresh,worktree-dialog,host-instructions,filter-select}.test.mjs`。全局约定、构建与危险区见 `../AGENTS.md`，样式与模块表见 `build-and-styles.md`；浏览区 fork 见 `sidebar-fork.md`；配置页页签与子代理机制见 `display-config.md` 与 [subagent-profiles.md](subagent-profiles.md)。

DSH 的工作区是一目录一记录（`packages/workspace/workspace/src/types.ts`），会话头没有供插件保存多目录归属的扩展字段。**工作组由本插件管理**：自定组名、每条目录一个别名，状态存 `$DSH_HOME/workspace-mods.json`（当前 v4；首次加载时新文件不存在而旧 `workspace-sidebar.json` 存在，读入归一化后写新文件并把旧文件改名 `.migrated` 留作回滚备份，见下）。界面叫「工作组」，代码沿用 `profiles` 命名。

| 概念 | 由谁决定 | 用在哪里 |
|---|---|---|
| 工作区 | 宿主登记的会话成员关系，依据不可变的 `header.cwd` | 判断会话能否绑定该组；不能用工作目录投影代替 |
| 默认主目录 `root` | 编辑器中标记的一行 | 从组行或面板新建会话的落点、缺省或失效的会话主目录的兜底 |
| 会话主目录 `mainDir` | 创建或绑定时的工作区；分叉复制父会话的有效值；创建工具可指定组内落点 | 无参新建、工作树默认源、主检出与会话头只读标签；没有事后改选入口 |
| 当前工作目录 | 宿主 `workingDirectory` 投影，缺省取会话头 | 相对路径、当前目录标记、可写根与补全；进入主检出时可变化 |

## 设计要点

- **工作组在侧栏独立成行**（`tree.ts` 的 `ProfileGroupInput`、`profileGroupKey()`，组键 `profile:<id>`）：不借宿主工作区行、不改任何行标题。与工作区按可见会话最近活动合排；手动排序下工作组在前。「隐藏空项目」也适用于工作组。
- **归属只认显式绑定**：同一目录可以出现在多份工作组，按路径反查必然只能挑一份。`resolveProfile()` 只认 `sessions` 中的记录，配置已删则视为未绑定。组行或面板新建、面板绑定或改绑、分叉、无参新建、主视图换区和 `session_create` 都经同一 Host 写入口。
- **绑定判据（包含）**：`profiles.ts` 的 `profileContainsDirectory` —— 工作组的目录集合里有一条**等于**会话所属工作区（win32 下大小写不敏感）。能解析到工作区才校验；解析不到（工作区被删、注册表缺失）时信任既有绑定，避免删工作区的瞬间把绑定全判失效。已归属的会话允许直接改绑到其它包含其工作区的工作组：`runtime.bind` 直接覆盖旧绑定（客户端对除当前归属外的其它候选组也显示「用于此会话」），不要求先解除绑定。
- **提示按工作目录渲染**：`runtime.contextFor` 用会话实际工作目录（`workingDirectory` 投影优先、退回会话头）调 `renderProfileContext(profile, cwd)`，列出**组里每一条目录**的「别名 → 绝对路径」，当前工作目录那一条带「（当前工作目录）」标记。**别名表不按可达性过滤**：目录落在工作目录下（相等或在其下）时相对路径可达，但别名是命名信息、不是路径信息——只列「工作目录之外」的目录会让模型不知道自己的目录在组里叫什么（用户反馈：绑定后会话认不出自己工作区的别名）。可达性只决定解析纪律那句：工作目录之外的目录要求按别名展开成绝对路径、引用一律用绝对路径、不猜未列出的路径，相对路径仍以工作目录为基准；没有工作目录之外的目录时这句不下发。不能断言「主目录就是工作目录」——命中的是附加目录时那样写会与沙箱边界互相矛盾。首行固定写「工作组「<名>」的目录」（不写「多个根目录」，也不叫「工作区」——那是宿主的单目录概念）；cwd 判定不到时不标当前目录、也不提相对路径。已绑定就总有文本：别名表本身就是要告诉模型的信息，别名不因相对可达而省略。
- **写入和回落**：先检查工作区是否仍在组内。新绑定取显式给出的有效目录（分叉或创建工具），否则按工作区；两者都拿不到时省略 `mainDir`。目录判等后写配置里的路径原形。同一组重复绑定不改已有记录，也不补写旧数据。读取时若只有 `mainDir` 缺失或失效，回落 `root`，**不反写**。删掉会话所属工作区则是绑定失效，要按保存冲突流程确认解绑。`session_create` 已在选定目录创建会话，绑定时若该目录被移除则报错并停止首轮投递，不回退到另一目录。
- **从工作组新建会话**：组行「+」与对话框「新建会话」先找默认主目录的工作区，缺失时用 `createWorkspace({path})` 补建；若目录位于 Host 安装目录内（0.4.1），先弹安装目录确认对话框，确认后带 `acceptInstallationDirectory: true` 重试，取消则不补建。只有 `uiWorkspace.openWorkspace` 的 `beforeOpen` 能在选入主视图前交出 id；先 `startSession` 再补绑定会让会话行跳动，依赖 `agent/created` 又会漏掉复用的空白会话。拿到 id 前只短暂推断当前同目录空白会话的归属，以 `PROFILE_START_TIMEOUT_MS` 为限；拿到后认领准确 id，绑定失败撤回并显示 Host 原文。
- **认领与写入**：`claims.ts` 先在本页认领，`ui.ts` 的 `bindProfileSession` 再将写入按会话排队。复用空白会话时新认领优先于旧组快照；只有同组绑定落进快照才退休，失败只撤本次认领。前一笔失败不阻断后一笔，不同会话可并发；重叠的绑定回包只合入本会话的归属、主目录和存活状态。面板和 hero 的解绑都在入队时标记、撤认领，成功失败都结束本次标记。显式工作组或绑定写盘失败时回到旧内存状态，不发布成功快照。
- **主视图判定**：两个导航包装一起等 `ctx.inject(['uiWorkspace','workspaces','sessions'])`，服务不全静默跳过。与 `ui-workspace/src/client/shortcuts.ts` 一样读本页 `sessions.list` 的 `retainedBy.mainView`，不用跨标签共享的 `dsh.sessions.current` 决定写到哪个组。三个方法的包装都落在 Cordis 真实实例，卸载后旧包装只透传，只还原自己仍占用的方法。
- **换工作区**：只有主视图 hero 选择器传来的 `uiWorkspace.openWorkspace` 才介入。当前会话须为空白、已有归属或本机认领、未解绑中，目标必须等于该组里的一条目录，不过滤宿主列表。宿主连接结束、交出 id 时复查原会话与目标；先认领并排队，再原样调用宿主搬草稿回调。回调抛错时撤认领、取消尚未发出的绑定，原异常交回宿主中止打开。组外目录、侧栏工作区行、草稿初始化及嵌入视图都不继承当前组；组行与面板显式新建、无参继承各自只写一次。
- **hero 工作组 chip**：首次加载先占位，首次读取失败仅提供重读。绑定中可点 ×，解绑中保留点击对象、转圈并禁用 ×；失败变红并在 `title` 给出原文，可点 × 重试。只解除此会话的归属，不改工作区、不删会话、不归档。解绑后不留加回入口。宿主「工作区」chip 本身是选择器，不能通过替换它的 `conversation.hero.workspace` 槽获得会话 id：那是 root 作用域的 single 槽，多个会话视图同时存在时不能反猜。另用 session 作用域的 `conversation.hero.options`。
- **主目录 chip**：会话头 `conversation.session.header.actions` 的只读标记（order -20，排在宿主「模式」标签 -10 之前的最左位；工作树 chip 仍在 `conversation.session.header.utilities`，order 40），只认本槽会话 id 和有效绑定，不借用另一视图的选择。切会话时静默补读，复用工作树标记的在途请求。显示目录别名（查不到退路径末段），`title` 给别名、完整路径与工作组名。
- **分叉继承**：行菜单、聊天切点和快捷键都走客户端 `sessions.fork`，子会话没有已有归属时，复制父会话的组和有效主目录。普通分叉不在会话头记录父 id（`session-controller/src/commands.ts` 只给 `origin: 'side'` 填 `parentSession`），不能按目录推断。宿主 `onCreated` 早于标题递增，改名失败仍有孩子；工作区附着失败也会触发回调，不能据此直接绑定。保留宿主原返回值和异常；继承失败只撤认领、记诊断。
- **无参新会话**：左上角按钮、侧栏头部、「新会话」快捷键及无草稿预设入口都调 `uiWorkspace.startSession`。没有显式工作区、也没有草稿初始化需求时，按当前会话主目录找工作区，沿用 `openWorkspace` 的认领和绑定流程。补建期间由宿主导航信号取消过期请求；补建遇安装目录拒绝时经浏览区挂载的确认对话框询问，确认后带 `acceptInstallationDirectory: true` 重试，取消直接中止（抛出 `InstallationDirectoryDeclinedError`，不回退原调用以免在其它目录建出无归属会话）；查询或其它补建失败回退原调用，已交给 `openWorkspace` 后失败不再建一次。显式工作区或有 `prompt` / 草稿替换策略时透传，不能绕过宿主的草稿准备。
- **跨页面绑定自愈**：绑定的真源在 Host，但侧栏归属读的是本页内存里的快照。别的页面（远程 web UI、另一个标签页）从工作组新建会话时，绑定是那个页面写的；本页只会因「会话数量变化」重读一次，而那次 GET 可能先于绑定 POST 抵达 Host，快照里没有这条绑定，行被画回工作区行且之后再没有触发点。浏览区因此对「列表里出现、快照里还没绑定」的会话延迟重读快照（`profiles/settle.ts`）：每个会话最多 `BINDING_SETTLE_ATTEMPTS` 次（间隔 `BINDING_SETTLE_MS`，远程页面跨网络时也够），多个会话共用一个定时器，真的未绑定只多两次 GET（页面刚加载时，列表里所有未归属的会话也会各用掉这两次——换来不依赖「会话是何时出现」的推断）。重读走 `profiles/ui.ts` 的后台刷新通道：只更新快照、不占面板的 loading/error 席位（面板正显示一条错误时不会被后台刷新清掉），面板读取在途时让位，面板读取也不与它并发（`tests/profiles-quiet-refresh.test.mjs`）。核对：在远程 web UI 从工作组行「+」新建会话，桌面那页约 1–3s 内把行挪进工作组。
- **worktree 迁移不改归属**：`workingDirectory.set` 只追加 `workspace-root/change`，不改 `header.cwd`，所以工作区成员资格、会话主目录与组行位置都不变。默认源与主检出按「有效会话主目录 → 所属工作区 → 会话头 cwd」，不能取目录数组首项。同仓去重也优先留会话主目录。检出完成时复查可用源和主目录，只有仍为主目录才切 cwd；其余只登记到 `extras`，不触发目录切换通知。既有记录不随改绑或编辑自动搬迁。可写根、`@` 补全、工作组说明和 `workspaceGroups.directoriesFor` 读**有效目录**：已检出的源换成检出路径，顺序不变，别名表标明源路径；`enter`/`exit` 同路通知消费者重扫。上下文只追加一行工作树状态（主分支与共享 `.git`、附加检出数，或不在检出里且任一目录已有检出池时的绕开提示：绑定工作组时只说池在各目录各自的配置池名下，不单列某一条的绝对路径；未绑定时给出工作区池的绝对路径），操作说明留在工具定义。
- **worktree 的三个入口共用一个对话框**：会话行菜单「Git 工作树…」（`sidebar.workspaces.session.menu.item`，order 410）、新会话 hero 的「工作树」按钮（`conversation.hero.options`，order 12）、会话顶部的分支 chip（`conversation.session.header.utilities`，order 40，只在有记录时渲染）。对话框按会话现算 `worktree-info`：绑定工作组时逐条列出工作组的目录，每行直接给「当前分支」（源目录自己的分支）+「工作树」（本会话该目录检出的分支；未创建写「未创建」；不显示长路径，路径放悬停提示；复制按钮只挂在工作树分支上），右侧标 `当前工作目录 / 附加检出 / 可创建工作树 / 子仓库 / 非 Git 仓库`；只有还没有工作树的 Git 目录有 checkbox（已有工作树的不能重复创建，换分支先退出），默认不预选；底部填统一分支名（可留空）→ 只记一条**引导意图**（页面内存）：下一条消息发出前把指引追加进该轮，由模型先建好同名分支、再逐个仓库调 `session_worktree` 进入（一次一个目录；分支名留空时指引改为让会话先向用户确认）；列表下方按勾选提示本次会不会切换会话工作目录。三个入口（行菜单 / hero / chip）同走引导，不再预建迁移；入口 chip 在没有记录但有待建意图时显示 `<分支> · 待建` / `工作树 · 待确认`。顶部摘要是即时写动作（`退出工作树` / `清除检出记录`，走 `restore`，不发送消息）：有主检出时显示「会话正在 <目录> 的工作树 <分支> 中」+「退出工作树」，只有附加检出时显示已登记条数 +「清除检出记录」，没有记录时只留一行「尚未进入工作树」。主目录的检出成为会话 cwd，其余登记为附加检出（有效目录口径进可写根与 `@` 补全，见上一条）；不同源目录可以用各自的分支名。工作组的目录下递归发现的独立仓库（默认 3 层、可配置；如 `dsh-plugins` 下每个插件）只列出来、不单独勾选（跟在父目录下面，工作树列显示「<分支>（随 <父别名> 检出）」/「未创建（随 <父别名>）」）：它们随父检出一并建出（须事先有同名分支），直接检出到父检出里的同一相对路径（目录名与层级都和源树一致，不用 junction）。记录落 `workspace-mods.json` 的 `worktrees` 段，只认本插件建的检出；池目录默认 `.worktrees`、子仓库递归深度默认 3，均在「工作台配置」全页配置页的「Git 工作树」页签里改（入口见下）。**未绑定工作组的会话也能建**：可用目录退回它所属的工作区（再退当前目录），对话框列出的就是那条，进入侧走同一个例程——不要额外要求先建工作组。进入统一由 Host 直接跑 git（不经会话沙箱；只用已存在分支）；归档时清理干净且没人引用的检出（分支保留）。
- **`@` 补全把工作目录之外的目录、配置的匹配目录并进来**：宿主的补全服务（`ctx.fileReferences`，协作面见 checkout `docs/subsystems/session-reference.md`）按「一个会话一棵 cwd 索引」工作，没有加根入口，同名服务也不能由第二个插件重新 provide（cordis 对已注册的服务直接抛），所以本插件**包装**它的 `list`：先跑宿主自己的结果，再并上 `runtime.completionRoots` 给出的范围——与提示、可写根同一口径，普通根取目录集合里落在工作目录之外的每一条，另加「工作台配置 → @ 补全」里配置的匹配目录（`reference.directories`，如 `.agents`，逐条解析到 cwd 与工作组各条有效目录下、去重；见 `display-config.md`）。普通根候选一律**绝对路径**、分隔符统一 `/`；匹配目录候选可以落在工作目录内——落在 cwd 下的显示成相对 cwd 的路径（与宿主 cwd 候选同形，合并时按路径去重），其余为绝对路径。隐藏规则只看**搜索根之内**的相对段：根路径自身以 `.` 开头的段（配置的 `.agents` 或工作树 `.worktrees` 检出路径）不算隐藏，否则整棵子树会被默认过滤掉；根内以 `.` 开头的条目仍只在查询以 `.` 开头或含 `/.` 时出现。空查询列每个有内容的搜索根的第一层（按根均分配额），绝对路径查询列该目录（从工作组的目录行或匹配目录钻进去就是这种形态；按查询写法展示，与宿主结果同形可去重），其余裸片段在一棵按补全范围缓存、无 TTL 的索引上模糊排序；扫描是广度优先（BFS，队列 + 游标），索引对每个搜索根分别应用 `reference.maxEntries` 预算（默认 5 万、配置页可调；各根独立计数、互不挤占，合并总数可以超过该预算），再按路径去重（缓存键含 cwd、普通根、匹配目录、索引预算与搜索行为开关，绑定同一工作组的多个会话共享这一棵；陈旧只由工具结果、会话结束、会话创建/恢复标记：旧值继续应答、重建放后台，整棵重扫不挡在光标前面；外部程序对工作组目录或匹配目录所做的改动，要等下一次标记才可见，与宿主对非本会话改动的处理一致；普通根包含工作目录时，工作目录那一支整棵跳过——同一文件不重复出现；普通根与匹配目录重叠的同一路径合并为一条，可见性取并集）。两批候选合并后统一截到 20 条（只并入额外候选时才截，未归属且无匹配目录的会话保持宿主原样）。受限索引零结果、本轮索引确实被单目录预算截断且 `reference.unlimitedOnEmpty` 打开时，忽略每目录预算继续按广度优先扫（跳过普通根的 cwd 子树规则仍生效），收满一屏匹配或真正穷尽即停，避免大仓库/多目录把文件漏掉；完整索引本来就没匹配时不会走兜底。`reference.slashAsSeparator` 打开时，含 `/` 的相对查询不再只交宿主目录钻取：按 `/` 拆成多段，每段只在单个路径段内做精确/前缀/包含/子序列模糊匹配（不能跨目录拼字），各段按路径顺序允许跳过中间目录（`aaa/vvv` 可匹配 `aaa111/ccc/22vvvv22`）；为此 cwd 本身也纳入索引（相对 cwd 展示），未归属工作组的会话在含 `/` 的相对查询上同样生效；关掉开关后含 `/` 的相对查询恢复只交宿主。任一侧抛错只丢那一侧并记诊断——`@` 补全是每敲一个字符跑一次的路径，工作组的目录读不了不能连带工作目录里的补全一起消失。`file-reference-local` 缺失时（精简组合）动态 inject 不触发，静默跳过。
- **提示注入**：`systemPrompt.context`（名字 `workspace-sidebar:profiles`、order 105，夹在 `working-directory:current` 100 与 `sandbox:policy` 110 之间），`interpolate: false`——运行时上下文（durable user-role 快照）而非系统提示段，改配置不会让系统提示前缀缓存失效。文本由 `runtime.contextFor` 渲染（见上一条）。工具参数不可改写（`PreToolDecision` 排除 input rewriting），跨目录引用只能由模型按表展开成绝对路径。
- **可写根**：`sandboxPolicy.registerWritableRoot(session, dir)` 按会话登记（`workspace-write` 下生效；Windows 上只对文件工具生效）。登记的是**目录集合里除会话当前工作目录之外的每一条**（主目录与附加目录同等待遇）——否则会话的工作区是附加目录时，主目录既不是 cwd 也没登记，写它会被沙箱拒绝。登记是 runtime-only、会话恢复/分叉/插件重载后丢失，所以 `attach`（`agent/created`）与 `system-prompt/assemble`（装配前刷新）都会调 `refresh`；`refresh` 按「profileId + 工作目录 + 目录列表」比对，未变化不重登记，变化时先撤旧再登记新的；`agent/disposed` 撤销。与工作目录重叠的目录跳过（沙箱边界本来就是会话工作目录）。
- **对外只读服务 `workspaceGroups`**：`index.ts` 里 `ctx.provide('workspaceGroups', runtime.groups())`，交出两件事——`directoriesFor(sessionId)`（绑定解析结果：`profileId`/`name`/`root`/`dirs`，未绑定或绑定已失效为 `undefined`）与 `onChange(listener)`（`commit` 之后触发；`commit` 是保存/删除/绑定的唯一写入口）。消费方是把工作组其余目录并进自己收集面的插件（skill / command 收集）：它们拿不到本插件的持久化结构，也不该复制绑定解析规则（`resolveProfile` + `bindingHolds`），所以服务只交**解析结果**与通知，不暴露存取；消费方按需 `ctx.inject` 等它出现，服务缺失时各自退化为只扫会话工作目录。`provide` 随插件 fiber 释放，消费方的监听回调也在自己的 fiber 里撤。**为什么不共享配置文件**：绑定失效判定（工作区已不在该组）与目录顺序都是运行时规则，读 `workspace-mods.json` 的消费方会把同一规则抄成第二份，两侧一旦漂移就是「面板说有、注入说没有」。
- **数据格式 v4**：`{ version: 4, profiles: [{ id, name, root, rootAlias, extras: [{ alias, path }] }], sessions: { <sessionId>: { profileId, mainDir? } } }`，同一文件另有 `display` / `messaging` / `worktree` / `reference` 四个配置段（见 `display-config.md`）、`worktrees`（会话 → 本插件建的检出记录 `{ primary: { path, branch, source } | null, createdAt, extras }`，见 `session-tools.md`；旧格式把主检出写在顶层字段，读入时自动升级）、`subagents`（具名子代理配置与默认描述信息）与 `subagentSessions`（子代理会话登记，有界）两段（见 [subagent-profiles.md](subagent-profiles.md)）。`mainDir` 只收绝对路径，缺失/非法就不写（读取方回落默认主目录）。读入接受 v1–v4（不按 `version` 分支，缺字段补默认、未知字段丢弃）：v1 缺 `rootAlias` 时按目录尾段补、与已有别名冲突就追加 `-2`，`default` 字段忽略（同主目录的优先权已经不存在）；v2 绑定是字符串，读成 `{ profileId }`；v3 起是 `{ profileId, mainDir? }` 且有配置段；缺 `reference` / `subagents` / `subagentSessions` 的旧文件补空段、不改任何既有值。输出恒为 v4，第一次写入即升级为当前版本。校验：主目录与每个附加目录都必须是绝对路径，别名非空、不含空白与分隔符、整份配置内唯一，目录不得重复。
- **HTTP 面**：`GET/POST /workspace-mods/api/profiles`；旧 `/workspace-sidebar/api/profiles` 保留为同 handler 的别名（一个过渡周期，客户端只认新路由）。快照 = `version` + 配置 + 有效绑定（`sessions`：会话 → profileId）+ 会话主目录（`mainDirs`：同一批会话 → 有效主目录，Host 已校验并回落默认主目录）+ 存活会话的解析结果（`resolved` 不覆盖冷会话，面板改读 `sessions` 兜底） + `display` / `messaging` / `worktree` / `reference` 四个配置段 + `worktrees` 检出记录 + `subagents` 子代理配置段与 `subagentOptions` 选项目录（`presets` / `models` / `profiles` 三类各自给出 `available`、失败原因 `reason` 与 `items`，`profiles` 另带 `protocolVersion`；机制见 [subagent-profiles.md](subagent-profiles.md)）；动作 `save`/`delete`/`bind`（可带 `mainDir`；非字符串拒绝，`profileId: null` 即解绑），另有五个配置动作：`display`——写每组默认条数与自动折叠小时；`messaging`——写会话间消息的限流窗口与条数，并接受 `session_read` 的默认读取模式 `readMode` 与默认条数 `readLimit`；`worktree-config`——写检出池目录与子仓库递归深度（前三者与下一项见 `display-config.md`）；`reference`——整段保存 `@` 补全匹配目录（`directories`），Host 严格校验、非法返回 400 原文且不落盘；`subagents`——整段保存子代理具名配置与默认描述信息，Host 严格校验，失败返回 400 原文且不落盘、其余配置段不受影响（见 [subagent-profiles.md](subagent-profiles.md)）；以及 `worktree-info` / `worktree`（Git 工作树对话框的读取与创建/迁回，见 `session-tools.md`）与 `archive`——按会话 id 批量归档，成功/失败清单随 200 回包，不属于配置快照；见 `quick-archive.md`），先过 connection 栅栏、回退只认回环 Host；POST 要求 `application/json`。面板不乐观更新，写失败直接显示 Host 原文。`save` 改目录可能让已绑定会话不再属于该组：Host 先返回 **409 + `conflicts`（会被解绑的会话 id）**，客户端按会话标题列出并二次确认；带 `acknowledgeUnbind: true` 重发才真正保存并删掉这些绑定。`bind` 在会话工作区不在工作组的目录集合里时返回 400 原文（已归属的会话可直接改绑）；显式 `mainDir` 失效时记诊断并退回会话工作区，不阻断绑定。
- **状态文件是多实例共享的真源**：`workspace-mods.json` 可能被多份插件 runtime 同时读写（`set_plugin` 关→开后旧 fiber 不退场时，HTTP 路由与工具落在不同实例上）。`createProfileStore` 因此不把内存当真源：读 `state` 前按文件戳（mtime + 字节数）跟盘，变了就重新读入（50ms 节流，装配期高频读状态不至于每次都 stat）；runtime 的每个写操作（保存/删除/绑定/配置段/worktree 记录）在「读—改—写」之前强制跟盘一次，收窄覆盖别的实例刚落盘改动的窗口。跟盘读到坏内容或读失败只记诊断、保留内存态（只有启动时的 `load` 才回落默认值）——被动同步把运行中的状态打成默认值，下一次写入就会把磁盘上的配置冲掉。写入用带进程 id 与随机后缀的临时文件再 rename，多实例并发写不共用同一个 `.tmp`，失败时清掉临时文件。跟盘只保证「读得到」，两个实例几乎同时写仍是后者覆盖前者；回归用例在 `tests/state-store.test.mjs`。
- **状态文件自动迁移与旧标识保留**：状态文件自 v4 起为 `$DSH_HOME/workspace-mods.json`（`DSH_HOME` 未设置时 `~/.dsh/workspace-mods.json`）。首次加载时新文件存在就直接读它；不存在才读旧 `workspace-sidebar.json`（v1–v4 均接受），归一化成 v4 后写新文件，并把旧文件改名 `workspace-sidebar.json.migrated`（保留原内容作回滚备份）；回滚时把 `.migrated` 改回原名并移走新文件。旧文件损坏只记诊断并回落默认，不覆盖旧文件。改名只覆盖 HTTP 路由与状态文件（旧路由保留为别名、旧状态文件仅迁移读取）；运行时上下文名 `workspace-sidebar:profiles`、指令 source kind `workspace-sidebar-instructions`、会话投影键 `workspaceSidebarActivity`、locale 命名空间 `workspace-sidebar`、历史 localStorage 键、CSS 前缀 `dsws-`、菜单/槽位/图标键旧 id（如 `workspace-sidebar:main-dir`、`workspace-sidebar:worktree`、`workspace-sidebar:multi-root`、`workspace-sidebar:archive`、`workspace-sidebar:edit-workgroup`）仍保留旧名——它们有历史快照/存档兼容代价，不是漏改。
- **配置入口（「工作台配置」全页配置页）**：配置表单不再注册 `plugins.bundle.config` / `plugins.row.config`（旧内嵌表单 `ConfigSection` 已删除），改由侧栏「全局面板」入口「工作台配置」（`sidebar.panellist`，id `workspace-mods`，order 50，label 与页面标题同字）与 `main` 页（`key: workspace-mods`，`presentation: 'panel'`）承载，页签含「侧栏显示 / 会话与消息 / Git 工作树 / 子代理 / 工作组」。带草稿的页签独立草稿、脏判定、保存/还原与状态行（工作组页签无草稿，只放打开工作组管理对话框的按钮）；保存只提交当前页签的动作（`display` / `messaging` / `worktree-config` / `subagents`）；「重新读取」重拉快照并丢弃全部未保存草稿；保存成功时非脏页签跟随新基线、脏页签保留草稿。页头关闭钮只在拿得到可选 `layout` 服务时渲染（`closePanel` 调 `selectPanel(null)` 回到会话），拿不到 `layout` 时不传 `closePanel`、页头不渲染关闭钮。各带草稿页签的字段、校验与页面骨架见 `display-config.md`，「子代理」页签的具名配置、描述信息/上下文提示与「工作组管理…」入口见 [subagent-profiles.md](subagent-profiles.md)；工作组自己的目录、别名与绑定仍在独立的「工作组管理」对话框里维护，「工作组」页签只放一枚「工作组管理…」按钮（`openProfiles()`）打开同一对话框。
- **客户端入口**：标题栏「管理项目」菜单里的「配置工作组」（`openProfiles()`）、会话行菜单 `sidebar.workspaces.session.menu.item` 的条目（带 sessionId 与行标题；对话框顶部显示「此会话：标题 + 当前归属」）、工作组行的「...」菜单（自注册目标族 `workgroup`，条目「编辑工作组…」带 profileId 直接进该配置的编辑器、「按时间归档…」开归档弹窗）与对话框列表的「新建会话」。共用 `src/client/profiles/ui.ts` 的模块状态与 `ProfilesDialog`，对话框挂载在浏览区组件里。菜单条目在 `src/client/index.ts` 注册（该文件主属 fork 模块，改注册时对照 `sidebar-fork.md`）；会话行里的条目必须用 ui-primitives 的 `MenuItemButton` 渲染，不用裸 `<button>`（见坑）。工作组行的旧行内铅笔按钮已移除——编辑入口只在那个菜单里。
- **从会话进入对话框时的三条约束**：① 只列**包含**该会话工作区的工作组，其余隐藏并报「另有 N 个…已隐藏」；② 已归属的会话对当前已绑定的工作组只标「此会话」并提供「解除绑定」，对其它包含该工作区的工作组保留「用于此会话」可直接改绑；③ 「新建工作组」预填该会话工作区（别名按尾段），保存前校验仍包含它。会话不属于任何工作区时不提供绑定入口。
- **保存冲突确认必须跟手**：冲突确认块出现后，任何草稿改动（名称/别名/目录/主目录）都作废待确认清单并让「保存」可用，重新保存时再向 Host 取一份最新冲突——否则会带着旧清单提交被改过的目录表，静默解开没列出的会话。实现在 `ProfilesDialog` 的草稿变更处理里。
- **删除与工作区变化**：删工作组时 `removeProfile` 连带清掉指向它的绑定，会话回到自己的工作区行（工作区也没了就落未分组）；删工作区时绑定保留，会话仍显示在组行下（组行成员只看绑定，不看工作区）；主目录工作区被删时组仍以路径存在，可写根登记会失败并记诊断。
- **目录只能从工作区里选**：编辑器所有目录行同构（别名 + 下拉 + 「默认主目录」标记或「设为默认主目录」按钮 + 移除），没有单独的目录槽。选项来自侧栏工作区列表，不接受手输——手输错一个字符不报错、只会静默不命中。选中时按尾段补合法别名（用户填过的不动），组内已用路径不进同一组选项。保存时把标记行写成 `root`/`rootAlias`、其余按界面顺序进 `extras`，所以「切换默认主目录」= 一次标记 + 一次保存。旧配置路径与登记路径等价时按实际选项值标勾；当前值不在列表里时保留原值并标注「不在工作区列表中」；没有工作区时顶部提示先用标题栏「管理项目」菜单里的「添加工作区」。**这个下拉是带关键词筛选的公共组件**（`client/ui/FilterSelect`）：工作区一多，原生 `<select>` 只能靠键盘逐字跳，选起来很费劲。为什么不用宿主的：运行基线 `0.2.2-rc.5` 的 `ui-primitives` 没有 Select / Combobox，`Menu` 的 `search` 筛选从 `0.2.3-alpha.1` 才有；所以卡片壳借宿主的 `MenuSurface`（菜单材质与 mac 背衬），外部点击关闭借 `useDismissOnOutsidePointer`，定位与键盘自己实现（见 `build-and-styles.md`「样式约定」那条）。选项行的 `title` 带完整路径，长路径被省略号截断也能悬停看清。
- **排序与筛选**：工作组行不参与工作区拖拽排序；「最近更新」下它与工作区**共用一份顺序**（`orderGroupsByRecency()` 把两类组放进同一份名次：工作组算绑定成员、工作区算排除被认领后的行，没有可算行的组一起垫底；`deriveGroups` 的 `groupOrder` 只改组的先后）——只按同类之间排的话，一个绑着旧会话的组会一直占着列表最上面。手动排序下工作区先后是用户拖出来的，工作组仍排在最前；`按目录树` 分组下工作区按注册序排（不参与最近活动排序），工作组同样在前。「最近活动」的取数两类组同一口径（`ranksForRecency`：被归档过滤隐藏的会话、子代理会话、非当前主视图的空白会话都不抬高名次——否则一个只绑了归档会话的工作组会凭看不见的时间排到最前）；组内会话的排序与别的组同一口径（最近更新 / 手动，账目键就是 `profile:<id>`，会进 `retainAccountKeys`）。**工作区一侧反过来要把被认领的会话排除掉**：组间名次走 `newestGroupRecency()`，判据 `countsInWorkspace` = 可见 + 未被工作组认领；名称筛选也用同一判据；被认领的会话不进未分组（`groupByWorkspace` 的 `stray` 显式排除 `claimed`）。名称筛选认工作组名；搜索结果的归属列显示工作组名，按它也能搜到被绑定的会话。
- **装配钩子**：`system-prompt/assemble` 监听器必须 `{prepend:true, global:true}`（scope 过滤派发：监听器与目标 scope 不相干就收不到），且在 `next()` 之前刷新，否则本次请求的沙箱文本与可写根都还是旧目录。
- **附加目录的 `AGENTS.md` 按需补充**：宿主的 `agent-instructions` 把项目指令链定义成「项目根 → 会话工作目录」，触碰发现也只在该目录的后代里展开（`descendantDirsBetween` 对 `..` 返回空），所以工作组里与工作目录**没有包含关系**的目录（跨仓库/跨项目组的常态）原本没有指令。`host/instructions.ts` 补这一块：`read`/`write`/`edit` 第一次碰到某个附加目录下的文件，才扫「该附加目录自己的项目根（从触碰目录向上找 `.git`，不越出附加目录）→ 触碰目录」这条链，以 `<system-reminder>` 上下文在 `agent/pre-step` 折进本步批次（下一步立刻可见），消息 source 是本插件自己的 kind（`workspace-sidebar-instructions`），不进宿主的对账。显示路径用**绝对路径**：附加目录不在工作目录的投影根下，相对路径没有稳定含义。预算**复用宿主配置**——每次注入前从 loader 读 `@deepseek-ai/dsh-agent-instructions` 行的 `maxBytes`/`maxSourceBytes`（`fiber.effectiveConfig`）；读不到配置就完全不裁剪，`maxBytes` 非正数按宿主语义视为禁用。预算只约束**每个附加目录本次要下发的那一段**（内容没变的不重发：比较用去掉首尾空白后的指纹，纯排版改动不产生「已更新」），按渲染后的整条消息计（外壳、标记、段头都算），所以附加目录之间不会互相挤占；裁剪取舍与宿主 `agent-instructions` 的 `renderInstructionContext` 同一套——先从最宽泛的开始逐份整份省略，只剩最具体的一份仍放不下才截断它（二分到刚好放得下，不切断多字节字符），连标题都放不下就只发预算标记。被省略的文件不进记账，下一次触碰放得下就补发；预算标记只在裁剪结果变化时下发一次（内容未变的后续触碰不产生任何消息）。**「已下发」以当前上下文可见为准**：每次结算从 `session.surface.nodes` 按本插件 kind 的消息重建「路径 → 指纹」（`visibleContext`，与宿主 `visibleInstructionChanges` 同一判据），压缩（surface `replace`）把消息移出可见面之后，之后的触碰按「没下发过」重发全文（`set`，不是「已更新」）；读不到会话面（精简组合、假会话）时退回 `seen` 记账。**模型已用 `read` 整份读过同一份内容时不再注入**（判据取自 `tool/result` 事件 `meta` 里的 `read` 结构化窗口：`offset === 1`、行号连续；完整覆盖全部行，或因单行/字节/行数上限只返回前段——后者要求这次调用没显式 `limit` 到部分行，`limit` 与调用名从 `sourceEventSeqs` 引用的 `tool/call` 取（确认是 `read`；结果裁剪器的替换结果会顺链追到原调用，查不到调用参数时上限前段不剪、宁可按未读重发）。行内截断不算没读完：把磁盘正文按同一上限重渲染后比对；上限截断只比已读前段并要求当前文件总行数不变；读完又改过或未读尾部增删行就不算），读取证据同样按可见性取——压缩掉之后照常注入；此项无配置、始终生效。与 `@jia-tools/dsh-session-context-config` 的 `dedupeReadInstructions` 同口径（两个独立仓库各自保有实现，改一侧同步另一侧）。与工作目录有包含关系的一端（工作目录本身、其祖先、其后代）一律跳过，交给宿主——重复处理会让同一文件出现两次。内容变化出 `Updated instructions from:`，文件消失出 `Workspace instructions removed:`。

### hero 行 order 契约

同步自根 `_docs/slot-mount-points.md`。`conversation.hero.options` 是 session 作用域的 list；`ctx.slots.inject` 等声明，`register` 传唯一 `id`，注册项 `inject` 的首参是当前会话 id。没有会话时宿主不画这一组。`conversation.session.header.utilities` 的注册形态相同，位于会话头「...」左侧。

- 槽内按 priority、order、注册序排序。0–9 留给创建/选择入口，10–19 给会话状态与紧凑操作（档位 10、工作组 11、工作树 12），20–29 给其它插件选项，30 起预留。
- 跨区位置由条目在自己的根元素上声明。工作组和占位共用 `.heroChip.heroChip, .heroChipSkeleton.heroChipSkeleton { order: -10; }`；工作树控件也用于会话头，限定为 `[data-slot="conversation.hero.options"] .worktreeChip { order: 30; }`。工作区 chip 在 0，选目录入口在 10，模式选择器在 20，其余在 30。槽位顺序只决定同区内先后。
- 只有 `dsh-remote-web-ui` 摊平 `.heroOptions` 并给模式选择器定区号。不要选择父层、写行级 `:has()`、覆盖别的条目或给 `[data-slot] > *` 发默认区号（会落到没有盒子的 `[data-slot-item]` 包装）。未装该插件时，选项留在宿主盒内，负区也不会跨到工作区 chip 左边。

## 组件锚点

| 文件 | 职责 |
|---|---|
| `src/host/profiles.ts` | 配置纯逻辑：类型（`SessionBinding` = `{ profileId, mainDir? }`；`root`/`rootAlias`/`extras`）、`insideDirectory`/`profileDirectories`/`profileContainsDirectory`、`resolveProfile`（只认绑定）、校验/归一化（v4 输出兼读 v1–v3：v2 字符串绑定、v1 缺 `rootAlias`、旧文件缺子代理两段补空段）、upsert/remove/bind（带可选 `mainDir`；无文件与 cordis 依赖，单测直读） |
| `src/host/state-store.ts` | 落盘：`$DSH_HOME/workspace-mods.json`、读入归一化、首次加载自动迁移旧 `workspace-sidebar.json`（读入归一化为 v4 后写新文件，旧文件改名 `.migrated` 作回滚备份）、临时文件 + rename、防抖、卸载冲刷 |
| `src/host/prompt.ts` | 注入文本：上下文名/order 常量与 `renderProfileContext(profile, cwd)`（别名表覆盖全部目录、标出当前工作目录；解析纪律只约束工作目录之外的目录） |
| `src/host/instructions.ts` | 附加目录指令补充（实现拆在 `src/host/instructions/`：文件发现/预算、`read` 窗口判据、可见上下文、状态机、触碰工具与宿主预算）：触碰记账、按附加目录各自的项目根发现、目录内去重、按本次下发批次做预算裁剪（与宿主同一取舍、整条消息过预算、标记只发一次）、按当前上下文可见性记账（压缩后补发）、变化/移除对账、从 loader 读宿主预算（`readHostInstructionBudget`） |
| `src/host/runtime.ts` | 绑定解析与可写根：`mainDirOf`/`mainDirsForSnapshot` 只读回落；同组幂等、允许改绑到包含工作区的另一组；工作组编辑冲突须确认；配置段写入口 `saveDisplay`/`saveMessaging`/`saveWorktree`/`saveSubagents`（`subagents` 严格校验失败返回错误、不落盘）。按会话渲染上下文和登记/撤销可写根，对外提供 `directoriesFor`/`onChange` |
| `src/host/routes.ts` | 新路径 `/workspace-mods/api/profiles` 与旧别名 `/workspace-sidebar/api/profiles` 共用一个 `exact` handler（GET 快照 / POST 动作）+ 栅栏 + `application/json` 校验；快照带 `version`、`subagents`、`subagentOptions`（三类选项各自 `available`/`reason`/`items`，`profiles.protocolVersion`），并把绑定拆成 `sessions`（profileId 表）与 `mainDirs`（有效主目录表）；`bind` 接受可选 `mainDir`，`profileId: null` 即解绑；`messaging` 接受 `readMode`/`readLimit`；`subagents` 动作严格校验失败 400 不落盘；冲突 → 409 + `conflicts` |
| `src/client/profiles/api.ts` | 只认新路由 `/workspace-mods/api/profiles` 的两条 HTTP 调用与快照类型（含 `mainDirs`、`version`、`subagents`、`subagentOptions`）；`ProfilesRequestError` 携带 `conflicts` |
| `src/client/profiles/ui.ts` | 面板与快照状态；`bindProfileSession` 按会话排队，解绑意图和认领统一收尾。`appliedMutations` 防旧读覆盖刚落定的写操作，并发绑定按 id 合入。后台绑定不占面板的 loading/error，错误原文交还发起者 |
| `src/client/profiles/paths.ts` | 客户端目录比较（盘符/UNC 判定 Windows 形态、分隔符归一、忽略大小写）与 `profileContainsPath` |
| `src/client/profiles/claims.ts` | 本机认领表（会话 → 工作组）：新认领优先，按组匹配退休，失败按认领凭据撤回；继承与换区共用 `claimAndBind` |
| `src/client/profiles/settle.ts` | 跨页面绑定自愈的判定：`takeUnsettledSessions` 找出「列表里出现、快照里还没绑定」的会话并记账，浏览区按 `BINDING_SETTLE_MS` 合并成一次延迟重读（别的页面新建的会话不会永远停在旧快照上） |
| `src/client/profiles/hero-label.ts` + `HeroWorkgroupChip.tsx` + `HeroWorkgroupChip.module.css` | hero 取名按新认领、当前会话解绑对象、已确认绑定的顺序。占位骨架、绑定/解绑转圈、首次读取或移出失败红态，右侧 × 只解除归属 |
| `src/client/profiles/fork-inherit.ts` | 包装 `sessions.fork`，复制父会话的有效主目录；区分子会话创建后改名失败与工作区附着失败 |
| `src/client/profiles/start-inherit.ts` | 包装 `uiWorkspace.startSession`，解析本页主视图、草稿初始化条件、会话主目录落点与缺失工作区的补建/取消 |
| `src/client/profiles/workspace-adopt.ts` + `adopt.ts` | 包装 `uiWorkspace.openWorkspace`，按实际调用方和原会话过滤；`beforeOpen` 内同步认领、绑定入队、透传宿主回调和异常 |
| `src/client/profiles/unbinding.ts` | 同一会话的在途解绑意图：各视图共享忙态，旧请求不能提前清掉下一次标记 |
| `src/client/profiles/main-dir.ts` + `MainDirChip.tsx` + `MainDirChip.module.css` | 会话顶部的只读主目录 chip：`mainDirView` 从快照的 `mainDirs` 取名（别名反查失败退路径末段），只在绑定会话渲染；样式独立（`dsws-mainDirChip*`），注册在 `conversation.session.header.actions`（order -20） |
| `src/client/profiles/ProfilesDialog.tsx` + `profiles-dialog-model.ts` | 对话框：会话模式筛选/已归属只留解除/新建预填/冲突二次确认；列表、目录编辑器、会话归属行；样式在 `ProfilesDialog.module.css`。纯草稿模型（建草稿、目录增删、保存载荷）在 `profiles-dialog-model.ts` |
| `src/client/ui/FilterSelect.tsx` + `FilterSelect.module.css` + `filter-select.ts` | 带关键词筛选的单选下拉（公共组件）：触发器 + portal 到 `document.body` 的浮层（宿主 `MenuSurface` 当卡片）、关键词筛选、combobox 键盘走位；`filter-select.ts` 是筛选项/高亮走位/浮层定位的纯函数（`tests/filter-select.test.mjs` 直读） |
| `src/client/profiles/WorktreeChip.tsx` + `WorktreeDialog.tsx` + `WorktreeMenuEntry.tsx` + `worktree-ui.ts` + `worktree-dialog-model.ts` | worktree 三个入口与共用对话框：chip 读快照的 `worktrees` 段、hero 按钮、菜单条目；对话框按会话读 `worktree-info`、建/迁回走 `worktree` 动作；状态在模块单例里（不乐观更新）。纯展示模型（目录分组、展示名、动态提示与主按钮文案）在 `worktree-dialog-model.ts`，供 `tests/worktree-dialog.test.mjs` 直读。样式 `WorktreeChip.module.css` / `WorktreeDialog.module.css` |
| `src/client/profiles/SessionMenuEntry.tsx` | 会话行菜单条目（`MenuItemButton` + 双文件夹图标），把 sessionId 与标题交给对话框 |
| `src/host/archive.ts` + `src/client/archive/` | 快速归档（工作区行/工作组行共用的批量归档）：判定在客户端、执行在 Host，机制见 `quick-archive.md` |
| `src/host/reference-index.ts` | 额外搜索根（工作组目录 + 配置的匹配目录）的遍历 / 列举 / 排序：普通根跳过 cwd 子树、匹配目录不跳；隐藏规则只看搜索根内相对段（根路径的点前缀不算隐藏）；cwd 下的匹配目录候选显示相对 cwd；跳过排除目录与符号链接，排序语言对齐宿主 `file-reference-local/search`（不 import 那份包，子路径导出已移除）；`scanRoots` 的 `maxEntries` 按每个搜索根独立应用、各根互不挤占 |
| `src/host/reference-completion.ts` | `fileReferences.list` 的包装：范围解析（cwd + 普通根 + 匹配目录）→ 合并候选 → 失败隔离 → 按补全范围共享缓存（键含匹配目录与索引预算，同组多会话一棵）、作废只标记（旧值继续应答、后台重建）；真实实例经 `Symbol.for('cordis.original')` 取 |
| `tests/profiles.test.mjs` | 配置纯逻辑：路径包含、目录集合包含判定、只认绑定、校验/归一化（v1 兼容、v2 字符串绑定、`mainDir` 合法性、空状态是带默认配置段的 v4）、upsert/remove/bind（含 `mainDir`） |
| `tests/profile-runtime.test.mjs` + `tests/state-store.test.mjs` | 运行时：包含校验、同组幂等与异组改绑、解析不到工作区时信任绑定、不匹配按未归属、对称登记、按 cwd 渲染、保存冲突与变更通知；主目录回落不反写、旧文件首写升级、落盘失败保留原绑定；旧状态文件自动迁移（读 `workspace-sidebar.json`、写 `workspace-mods.json`、改名 `.migrated` 备份，坏旧文件记诊断回落默认且不覆盖） |
| `tests/host-instructions.test.mjs` | 附加目录指令：首次触碰才发现、与工作目录有包含关系时跳过、按附加目录自己的项目根发现、预算（先省略宽泛 / 只剩最具体才截断 / 截在字符边界 / 只剩标记 / 不限制 / 禁用、只随结果变化下发一次、省略的下次补发、变更文件被省略不报移除）、压缩后按可见性补发、白空白改动不重发、整份读过同一份内容不注入（长行截断与字节/行数上限前段按已读内容匹配；显式 limit/offset、前段变化、未读尾部增删行、读完又改照常注入；压缩后照常注入）、读不到会话面时退回记账、相对路径解析、变更与删除通知、loader 预算读取 |
| `tests/reference-completion.test.mjs` | `@` 补全包装：空/模糊/绝对/相对查询、越界目录不放行、失败隔离、取消不记诊断、还原与重复安装、按范围共享缓存与作废（作废先答旧值、后台重建，同范围多会话共享一棵）、不重复收录工作目录、合并后统一截取、各目录配额、排除目录、候选上限与缓存淘汰、配置匹配目录（`.agents` 默认命中、cwd 相对展示、隐藏规则与宿主候选去重）、每搜索根独立条目预算与预算进缓存键、搜索根点前缀豁免（`.worktrees`），以及 `runtime.completionRoots` 的口径（含匹配目录解析与预算） |
| `tests/profiles-paths.test.mjs` | 客户端路径比较与「包含」判定（尾分隔符/大小写/分隔符归一） |
| `tests/worktree-dialog.test.mjs` | 工作树对话框纯模型：子仓库归属最深包含组目录与当前未检出源目录选择 |
| `tests/fork-inherit.test.mjs` | 分叉继承：`onCreated` 改名失败仍继承 vs `workspace-attach-failed` 不继承、绑定失败撤认领与 `claims` 代际令牌防旧请求/旧快照误撤 |
| `tests/start-inherit.test.mjs` | 新会话继承：无参落当前会话主目录、显式工作区/草稿透传、补建失败回退 vs `openWorkspace` 失败不回退、在途卸载或导航取消 |
| `tests/profiles-quiet-refresh.test.mjs` | 后台重读通道与并发保存竞态：并发重读去重、面板读取与后台重读互斥排序、失败不卡死下一次、乱序分段保存合入不回滚 |
| `tests/workspace-adopt.test.mjs` | 换工作区保留归属与绑定写入串行化：`beforeOpen` 抛错回滚、异步打开期间状态变化取消、同会话严格串行与跨会话并发乱序回包保护 |

## 已知限制

- **`@` 补全的行带绝对路径**：候选路径必须是绝对路径（相对路径由模型按工作目录解析，跨目录会走错），宿主菜单的说明列显示的就是它的父目录，钻目录时的面包屑也是绝对路径那几段（`D: > work > api > src`）。别名只出现在运行时上下文里、不参与补全展示——两侧是同一份目录，但不会互相改写。文件行的 chip 打开走宿主原来的 file 引用，绝对路径在资源地址里保留原样。
- **合并后整份菜单最多 20 条**：宿主候选与额外候选一起截取（没有额外候选时保持宿主原样，宿主自己配置的 `maxResults` 照旧）；空查询按有内容的搜索根均分配额，避免第一条目录吃满第一屏。索引对每个搜索根分别应用 `reference.maxEntries` 预算（默认 5 万、配置页可调；各根独立计数、互不挤占，合并总数可超过该值）、无 TTL；绑定同一工作组的多个会话共享这一棵，匹配目录、索引预算或搜索行为开关变化会换缓存键。受限索引零结果时默认走无预算兜底搜索（`reference.unlimitedOnEmpty`，默认开）；含 `/` 的相对查询默认按路径段拆段模糊匹配并搜索 cwd（`reference.slashAsSeparator`，默认开），关掉则回落到只交宿主目录钻取。陈旧只由工具结果、会话结束、会话创建/恢复标记：下一次查询先用旧值应答、重建放后台，与宿主 `WorkspaceFileSearch` 同一取舍。
- **`@` 匹配目录只豁免目录本身的点前缀**：配置的目录（如 `.agents`）解析到 cwd 与工作组各条目录下、可以落在 cwd 里（宿主默认不列这些隐藏目录）；根路径自身以 `.` 开头的段不再算隐藏（工作树 `.worktrees` 检出路径同理），但目录内部以 `.` 开头的文件仍只在查询以 `.` 开头或含 `/.` 时出现。落在 cwd 下的匹配目录候选显示为相对 cwd 的路径（与宿主 cwd 候选同形、合并去重），其余为绝对路径；配置变更即时生效（补全范围缓存键包含匹配目录与索引预算，新配置落到新缓存项）。
- **附加目录指令只补「与工作目录无包含关系」的目录**：工作目录的祖先与后代仍由宿主的项目链负责（后代由宿主的触碰发现处理），本插件不重复注入；附加目录在仓库子目录时项目根不越过附加目录，因此附加目录之上的祖先目录 `AGENTS.md` 不会被带进来。
- **附加目录指令跟随触碰、没有 watcher**：附加目录里的 `AGENTS.md` 被外部程序改动，要到该附加目录下一次被 `read`/`write`/`edit` 触碰时才可见（已发现目录每次触碰都会重扫）。
- **已读去重只认「一次整份读取」**：模型分两次 `read`（`offset` 1 起后再续读）拼出的全文不算整份读取，仍会注入——宿主 `read` 的 `meta` 只带单次窗口，拼窗口要额外记账，不如宁可重复。单次读取被行内/字节/行数上限截断时按可见前段匹配；只改被截掉的行尾或未读尾部内容（行数不变）看不出来——那部分模型本来也没读到。调用记录追不到时无法排除显式 `limit`，上限前段一律不剪（重复注入总比误剪安全）。`dsh-tool-fs` 的 `meta` 形状变了会静默退化成「不抑制」，不会误删内容。
- **附加目录指令下发后不撤回**：解绑、或把目录从工作组里移除以后，已经下发的附加目录指令不发 `Workspace instructions removed:`（文件还在，只是不再属于工作组），模型上下文里留着旧指令；运行时上下文里的目录表与可写根照常刷新。被截断过的那份在消息仍可见、内容未变之前也不会重发——预算调大不会把截断的部分补全（压缩把它移出可见面之后按未下发重发，正文照旧受当时的预算约束）。
- **附加目录指令的事件接线只有源码依据、未真机实测**：`tools/result` 与 `agent/pre-step` 都按 agent 作用域过滤派发（checkout `packages/core/scope/src/index.ts` 的 `scopeTarget`），本插件的监听挂在根 ctx、没带 `global`。未打 scope 标的监听器会被放行，宿主单测也证明根 ctx 的 `tools/result` 监听收得到 agent 作用域的结果（`packages/core/tools/tests/scoped.spec.ts`）；桌面组合里没有单独取证。
- **可写根宿主强制未单独取证**：单测只证明登记/撤销时机与目录集合（含「会话工作区是附加目录时主目录也登记」），Windows 上另受「仅文件工具生效」限制；按 cwd 渲染的提示文本已在真机看到。
- **工作组里只有空白会话时会「看起来空了」**：宿主只在空白会话是当前主视图时渲染它（上游规则，`sessionVisible` 对 `blank` 的过滤），所以切走以后该工作组显示为空——会话还在、绑定还在，回来就出现。开启「隐藏空项目」还会隐藏没有可见会话的组行；按名称筛选时可找回组行。
- **工作组行不能拖动排序、也没有宿主的工作区菜单**：它不是宿主工作区记录；与工作区按最近活动合排（见上一条），重命名不走行内输入（工作组是配置对象，编辑在对话框里），行上的操作收在插件自己的「...」菜单里（编辑工作组… / 按时间归档…，目标是自注册的 `workgroup` 目标族，外观与交互同宿主工作区行菜单）。宿主的「新建会话」空状态选择器仍只列宿主工作区——从工作组建会话要走工作组行的「+」或对话框里的「新建会话」。
- **分叉继承只在加载了本插件客户端的界面里生效**：包装的是浏览器端的 `sessions.fork`。任何开着本插件页面、且本页已加载过工作组快照时发起的日常分叉都会继承（每个页面各自装一层包装，绑定写在 Host 上是全局的；快照未到时的第一次分叉按未归属处理）；不经这条路径的入口不会——Host 侧自己的会话控制器调用、headless / ACP / SDK 这类没有浏览器客户端的运行方式。那种分叉出来的子会话要在面板里手动「用于此会话」。
- **新会话继承的边界与分叉继承同款**：只在加载了本插件客户端的页面生效（每个页面各自装一层包装，绑定写在 Host 上是全局的）；快照未到时按未归属透传。带 `prompt` / 草稿替换策略的创建入口（计划任务 `ui-schedule`、命令会话）不经工作组——宿主的草稿准备在 startSession 内部，重定向到 `openWorkspace` 会丢掉那段；headless / ACP / SDK 这类不经浏览器客户端的创建入口也不继承，同样要在面板里手动「用于此会话」。
- **认领没有超时兜底**：绑定请求永不结算（标签页挂起、连接卡死）时认领会留到页面重载；行位置随之偏，不自愈。
- **绑定被 Host 拒绝时会看到一次「先进组再弹回」**：分叉继承先认领再写绑定，失败才撤回；属可见位移，不弹错误。
- **认领不等于已落盘**：`beforeOpen` 内完成认领并将绑定排队，HTTP 请求最早在下一个微任务发出。若首条消息早于 Host 处理绑定，首轮仍可能缺少附加目录的提示与可写根；待转圈结束再发送。`session_create` 直接在 Host 创建，绑定成功才投递首轮。
- **会话主目录不能事后搬**：改绑、解绑或编辑组都不自动迁移已有工作树记录。进入新主目录的检出时才由它接管 cwd、旧主检出降为附加项；直接退出则切回记录里的原主检出源目录，只有附加项时不动 cwd。
- **换工作区会新建/复用一个空白会话**：宿主 `connectBlank` 在目标工作区里复用已有空白、没有就新建，来源空白会话保留旧绑定。宿主只在空白会话是当前主视图时渲染它，所以侧栏不会多一行；回到那个工作区建会话时宿主可能复用它，工作组标签会自然回来——不自动清理（清理反而会让「回去」时组消失）。
- **hero 解绑失败只有 chip 红态**：hero 空间不放宿主 toast，失败时 chip 变红、`title` 给 Host 原文、控制台一条 `[workspace-sidebar] 移出工作组失败` 诊断；重试或改走面板都行。
- **主目录 chip 与宿主「工作区」不是同一个东西**：会话主目录可能与它的工作区目录不同（如存量绑定或分叉继承），chip 的 `title` 同时给出完整路径与工作组名，避免与侧栏工作区行混淆。
- **首次读快照时 hero chip 有一次占位**：未归属工作组的空白会话在页面第一次加载快照时会短暂看到占位骨架（有归属的会直接换成真 chip）。这是「加载中反馈」的代价，只在页面首次读快照时发生。

## 真机核对

**会话主目录与换区验收（待用户实测）**

1. 前置：client 构建后等待自动热更，不刷新页面。Host 用 `plugin_manager` 的 `set_plugin` 对 `include:workspace-mods` 关→开，确认 `application: applied` 与 `fiberPhase: active`。选择三个没有重要草稿的测试工作区 A、B、C，避免复用业务会话。
2. 入口：侧栏「管理项目 → 配置工作组」，把 A、B 放入临时组，设 A 为「默认主目录」。保存后点组行「+」，确认宿主工作区是 A、工作组标签可见。
3. 操作与预期：在空白会话的宿主工作区列表选 B，组名不变、会话头显示 B 的别名，悬停可见完整路径；首次发言后分叉或无参新建都继承 B。另从组行「+」回 A，选组外 C 不继承。侧栏工作区行「+」也不写当前组绑定。复用已有空白时先核对它原有的归属。
4. 解绑：对归属该组的空白会话点 ×，转圈期间按钮禁用。成功后组名和主目录标记消失，工作区和会话保留，没有加回入口。失败时保留红态与原文，可重试。用会话菜单绑定或改绑，确认主目录取该会话工作区，已建工作树记录不自动迁移。
5. 失败取证：记录来源与目标会话 id、选择的工作区、页面控制台 `[workspace-sidebar]` 原文及网络面板 `/workspace-mods/api/profiles` 的 `bind` 请求、响应状态和 `sessions` / `mainDirs`。一次换区应至多一笔绑定；不要复制凭据。
6. 收尾：先退出本次测试的检出，归档本次新建的测试会话，移除临时工作组；若复用了已有会话则还原其原归属，不归档原会话。

**逐项观察锚点**

- 工作组行（已实测）：标题栏「管理项目」菜单（`aria-label="管理项目"`）里的「配置工作组」打开对话框；侧栏里工作组是独立行（`[data-row-key="workspace:profile:<id>"]`，首格双文件夹图标），每组一行，未勾选「隐藏空项目」时空组也在，手动排序时工作组排在工作区之前；行尾「...」按钮（`[data-context-menu-trigger]`，与工作区行同款）打开插件注册的菜单，「编辑工作组…」点开即进该配置的编辑器。
- 「工作台配置」配置页的工作组管理入口（待真机核对）：侧栏「全局面板」的「工作台配置」入口（`sidebar.panellist`，id `workspace-mods`，order 50）打开 `main` 页 `[data-config-page="workspace-mods"]`；切到「子代理」页签（`[role="tab"][data-tab="subagents"]`），底部一行说明 + 按钮「工作组管理…」，点开出现标题「工作组管理」的独立对话框（与标题栏「管理项目 → 配置工作组」、工作组行「编辑工作组…」、会话行菜单打开的是同一个 `ProfilesDialog`）。配置页其余入口、页签与字段锚点见 `display-config.md` 与 [subagent-profiles.md](subagent-profiles.md)。
- 编辑器（默认主目录文案待实测）：每行目录是 `.dsws-profilesDirRow`（别名输入 `aria-label="目录 N 的别名"` + 目录下拉按钮 `aria-label="目录 N 的路径"`），默认主目录行右侧是 `.dsws-profilesMainBadge`，其余行是「设为默认主目录」按钮；保存后 `GET /workspace-mods/api/profiles` 里被标记的行成为 `root`/`rootAlias`、其余进 `extras`。列表行是 `.dsws-profilesRow`（标题 + `默认主目录：<路径>（<别名>）` + 附加目录别名 + 编辑/新建会话/删除）。工作组动作失败时 `.dsws-profileError` 显示原文；无凭据 GET 应 401（栅栏生效）。
- 目录下拉（待实测）：点按钮 `aria-label="目录 N 的路径"`，浮层挂到 `document.body`（`.dsws-filterSelectCard`，`z-index: 1100` 压过 Modal），顶部筛选框 `role="combobox"`（`aria-label="筛选工作区目录"`）自动获得焦点；敲 `web` 只剩路径含 `web` 的项，敲两组词按 AND、大小写不敏感；选项行是 `[role="option"][data-filter-option]`，行尾勾标当前值，未选中的行也留同宽空位。ArrowUp/ArrowDown 走位（跳过不可选行）、Enter 选中、Escape 只收浮层且对话框不关、点浮层外收起。当前值不在候选里时第一行是灰掉的不可选行（文字带「（不在工作区列表中）」）。窄窗口或靠近底部时会翻到触发器上方，且卡片不越过视口边缘。
- 会话行菜单入口（已实测）：右击会话行后 `[role="menuitem"]` 里含「设置工作组归属」的那行与相邻数据行 class 同为 `_item_<hash>`、几何一致（34px 高、8px 左内边距、12px 圆角，带双文件夹图标），点开即关菜单并弹对话框；对话框顶部 `.dsws-profilesSessionValue` 是会话标题、`.dsws-profilesSessionState` 是「未归属工作组」或所属工作组名。
- 从会话进入的约束（待实测）：只列包含该会话工作区的工作组，其余以 `.dsws-profilesNotice` 报「另有 N 个…已隐藏」；已归属时第三行提示「已归属「…」；可直接改绑…」，当前工作组不显示「用于此会话」、其它候选组保留「用于此会话」；「新建工作组」预填主目录为该会话工作区、别名按尾段；直调 `POST bind` 改绑到包含该工作区的另一工作组返回 200 并直接切换绑定。
- 保存冲突（已实测）：编辑工作组去掉某已绑定会话的目录后保存，Host 返回 409，出现 `.dsws-profilesConfirm`（列出会被解绑的会话标题），此时绑定未变；点「保存并解除绑定」才落盘并提示「已保存；N 个会话已解除绑定」。确认块出现后再改草稿，确认块必须消失、「保存」恢复可用，再保存重新出确认。
- 从工作组新建会话（已实测）：点工作组行的「+」后用 MutationObserver 盯 `[data-row-key^="session:"]` 的落点（归属取最近的 `.dsws-groupSection` 头行 key），新会话行**只**在 `workspace:profile:<id>` 组下出现过一次、没有「先画在原工作区组再挪过去」的记录；同时 `GET /workspace-mods/api/profiles` 的 `sessions` 出现该会话 → 对应配置，`resolved` 同步显示归属。空白会话切走后仍按宿主规则隐藏（行消失、绑定还在）。
- 分叉继承（正常路径已实测）：让一个会话归属工作组后对它分叉，子会话留在同一个工作组行下面（真机确认功能正常）；`GET /workspace-mods/api/profiles` 的 `sessions` 出现子会话 → 同一配置。**失败回退仍未核对**：把该组的目录改成不含子会话工作区后分叉，子会话应留在原工作区行，控制台只有一条 `[workspace-sidebar] fork inherit …` 诊断，侧栏不弹错误（这条用例允许一次「先进组再弹回」，属预期）。
- 新会话继承（待实测）：有效主目录不是组默认值时点左上角「新会话」，工作区应为**会话主目录**对应的工作区，仍有工作组标签。未绑定时走宿主原有的新建流程。
- 跨页面绑定自愈（待实测）：在远程 web UI 页面里从工作组行「+」新建会话，回到桌面 DSH 页面，约 `BINDING_SETTLE_MS` 内该行应从工作区行挪进工作组行（无需打开面板）；控制台不应有报错。若超过 3s 仍在工作区行，先查 `GET /workspace-mods/api/profiles` 的 `sessions` 是否已含该会话（含→本页快照未刷新；不含→绑定没写进 Host，按「从工作组建会话」那条判）。
- 新会话 hero 工作组 chip（待实测）：`.dsws-heroChip` 是工作组名 + 右侧 ×，`title` 为「本会话的工作组：<工作组名>」，跨区位置见「hero 行 order 契约」。首次读取给占位骨架；失败只重读快照。绑定/解绑中带 `aria-busy="true"`，只有解绑中禁用 ×。减少动态效果时不播放动画。移出失败变红，`title` 带 Host 原文；成功后 `sessions`、`mainDirs` 都不含此会话。首轮发出后不再画 hero 标签。
- 换工作区保留归属（待实测）：在归属工作组的空白会话里点「工作区」chip 换成**同一工作组里另一条目录**：新空白会话仍在该组行下（只出现一次，不先画进工作区行），`GET /workspace-mods/api/profiles` 的 `sessions` 出现新会话 → 同一配置、`mainDirs` 是该目录；顶部主目录 chip 显示该目录的别名。换成组外目录不继承当前组；若宿主复用带其它绑定的空白会话，则保留其原归属。
- 顶部主目录 chip（待实测）：进入一个已归属工作组的会话，会话名右侧状态区应出现一枚灰底 chip（类名 `.dsws-mainDirChip`，`title` 分三行显示「会话主目录：<别名>」、完整路径与「工作组：<名>」）；未归属会话不出现。从会话行菜单「设置工作组归属」绑定后，chip 应立即出现并显示该会话工作区所在目录的别名；面板「解除绑定」后消失。
- `@` 补全（待实测）：绑定工作组后在输入框敲 `@`，菜单的「文件」分组里应出现组里工作目录之外的目录第一层（说明列是绝对父目录）；继续敲片段能命中深层文件；选中后草稿里的 chip 与发出的文本是 `@D:/…` 形式的绝对路径，模型能直接 `read` 到（可写根已登记）。点目录行的钻取箭头/按 Tab 后面包屑按绝对路径展开、再列该目录。索引按补全范围共享、只标记陈旧：同组第二个会话第一次敲片段就直接出候选（不重扫）；会话跑过工具或重新打开之后，新文件要到下一次查询之后才出现（第一次仍答旧值、重建在后台），敲片段的过程中不应有等整棵扫描的空窗。未绑定工作组的会话应完全看不到这些行，行为与安装前一致。在「工作台配置 → @ 补全」配置 .agents 后，敲 @ 或裸片段应能直接命中各搜索根下 .agents 里的文件（不因 . 前缀被隐藏），工作目录下的候选显示为相对路径。该页签还可调「每个目录最多收录」（默认 50000），每个搜索根独立应用预算，保存后下一次查询按新预算重建索引；两个默认开启的搜索行为开关分别控制「空结果时忽略单目录上限继续搜索」与「把 / 当作路径分隔符匹配」（`@aaa/vvv` 应能匹配 `aaa111/ccc/22vvvv22` 下的条目）。Host 侧改动不会自动热更：先按 `../AGENTS.md`「装载、安装与热重载」用 `set_plugin` 对 `include:workspace-mods` 关→开。
- 附加目录 `AGENTS.md` 补充（待实测）：绑定一个含「不在会话工作目录之下的目录」的工作组，让会话 `read` 该目录里的文件；下一步请求的上下文里应出现 `<system-reminder>` 块，标题是 `Additional instructions from: <绝对路径>`，内容是该目录链上 `AGENTS.md` 的原文。删掉其中一份 `AGENTS.md` 再触碰一次，应出现 `Workspace instructions removed:` 而不是静默保留。控制台不应有 `[workspace-sidebar] …` 诊断。把 `agent-instructions` 的 `maxBytes` 临时调到放不下该附加目录的指令链：首次应带 `Workspace instruction budget …` 标记、整条消息不超过该值，之后再读写同一目录，上下文里不应再出现只有标记的消息。
- 对外服务 `workspaceGroups`（无本插件自己的 UI 锚点）：核对走消费方——绑定工作组后，`dsh-skill-mcp-command-manager` 的面板左列**不**出现工作组的目录（启停按各工作区配置），`/` 菜单能选到附加目录的命令（名字带目录后缀）与技能；把本插件关→开（或卸载）后，消费方的附加目录条目应随之消失、回退为只扫会话工作目录（服务随 fiber 释放，消费方的监听 fiber 也跟着撤）；在面板里禁用某工作区的命令后，绑定它的会话里该目录作为附加目录的那条命令也应一并消失。

## 改动流程

1. 先判断改的是纯逻辑（`profiles.ts`，单测直读）、运行时（`runtime.ts` 的绑定/登记/冲突）、分叉继承（`client/profiles/fork-inherit.ts`）、路由还是面板，按本文件锚点找落点。
2. 按 `../AGENTS.md`「构建与验证」跑 typecheck → build → test；Host 不会自动热更，真机前按该文「装载、安装与热重载」用 `set_plugin` 关→开。
3. 数据格式变更要同时处理归一化（当前 v4 兼容 v1–v3：v2 字符串绑定、v1 缺 `rootAlias`、缺 `subagents`/`subagentSessions` 的旧文件补空段）与既有文件；状态文件改名/迁移补 `tests/state-store.test.mjs`，运行时与绑定判据、主目录口径或冲突流程变更补 `tests/profile-runtime.test.mjs` / `tests/profiles.test.mjs` / `tests/workspace-adopt.test.mjs` 并更新本文件。
4. 真机按本文件「真机核对」逐项复核，只清理测试时新增的数据，保留原有工作组与绑定。

## 维护规则

只记本模块的设计为什么、坑、锚点与真机口径；通用规则、构建与危险区在 `../AGENTS.md`，样式契约与模块表在 `build-and-styles.md`，不在此复制。新增坑按「症状 → 根因 → 正解（+验证指针）」入本文件；锚点先 grep 验证可命中、唯一、稳定。读到本文件与代码矛盾时以代码为准当场修。

## 坑

> ⚠️ **空白会话并不能区分工作区选择器与其它新建入口**
> 症状：点侧栏工作区「+」也带上了当前组；选另一个组时写两次；搬草稿失败仍打开目标会话。
> 根因：`ui-workspace` 的 `startSession` 会转调 `this.openWorkspace`，草稿初始化也带回调；`ui-subagent` 的嵌入视图与主视图同样传两参。宿主 `navigation.ts` 的 `replaceMain` 依靠准备回调抛错来释放引用。
> 正解：方法装在 `cordis.original`，来源在实际 receiver 的 `cordis.caller` 上取，只认 `ui-conversation` 主视图入口。宿主交回 id 时再次检查生命周期与原会话；插件失败不打断导航，宿主失败则取消队列项并原样抛回。验证：`tests/workspace-adopt.test.mjs` 的双包装、同步异常和在途卸载用例。

> **旧快照和旧请求都不能替新意图结算**
> 症状：换区复用空白时仍看到旧组；创建后立即移出又被绑回；写盘失败后页面却显示成功。
> 根因：宿主可复用别组空白；网络返回的是整表，回包顺序不代表意图顺序。只按会话 id 撤认领或只记录磁盘错误都会误报成功。
> 正解：按凭据撤本次认领，按会话排队，解绑从入队起到该请求结算都可见，写盘失败保留原归属。验证：`tests/fork-inherit.test.mjs`、`tests/workspace-adopt.test.mjs`、`tests/state-store.test.mjs`。

> **组内第一条目录不是会话主目录**
> 症状：会话在 B，省略 `source` 却检出 A；同仓去重也可能丢掉 B，最终没有主检出。
> 根因：配置顺序服务于组编辑和对外目录表，不记录会话落点；Git 操作在途时归属也可能改变。
> 正解：单源默认、批量同仓去重和切换工作目录都按会话主目录判断，检出完成再复核一次。验证：`tests/worktree.test.mjs` 的省略来源、同仓去重与建检出期间改组用例。

> ⚠️ **分叉不继承工作组归属：子会话会「跑回」工作组的主目录工作区**
> 症状：在归属了工作组的会话里分叉，新会话落在主目录对应的**工作区**行下面，而不是留在工作组行里；原会话仍在组里。
> 根因：绑定按会话 id 记，分叉出的子会话是新 id，没有任何路径为它写绑定。Host 侧也无从判定——普通分叉不在会话头记父会话 id（`session-controller` 只有 `origin: 'side'` 分支显式写 `parentSession`），按目录匹配又会撞上「同一主目录可以有多份工作组」，只能由知道父会话是谁的客户端补。
> 正解：客户端包装 `sessions.fork`（`client/profiles/fork-inherit.ts`），成功后按父会话归属认领子会话并写绑定，失败撤回认领且不打扰分叉；核对：分叉归属会话后 `workspace-mods.json` 的 `sessions` 出现子会话，行首帧就在组下（不经过工作区行），`tests/fork-inherit.test.mjs` 守着包装/透传/失败撤回三条。

> ⚠️ **复用的空白会话不产生 `agent/created`**
> 症状：点工作组行的「+」或对话框的「新建会话」后，会话确实出现（也可能复用侧栏里已有的空白会话），但 Host 的 `sessions` 里没有绑定，请求也拿不到附加目录的提示与可写根。
> 根因：`ui-workspace` 的 `startSession` 会先在该工作区里找已有的空白会话并复用（`connectBlank` → `createInWorkspace`），这条路径不新建 agent，Host 的 `agent/created` 不触发；把归属写成「创建时按目录自动绑定」的声明式方案必然落空（已实测：POST 声明成功，绑定仍为空）。
> 正解：绑定由客户端显式写——工作组行点击后走 `uiWorkspace.openWorkspace`，在 `beforeOpen`（成为主视图之前）拿到会话 id 并立刻 `bindProfileSession`，同时在本机认领该会话让行首帧就落在组下；Host 不保留「待兑现声明」这类易失状态。核对：点「新建会话」后 `GET /workspace-mods/api/profiles` 的 `sessions` 出现该会话、`resolved` 显示归属，且 MutationObserver 记录的新 `session:` 行只在 `workspace:profile:<id>` 组下出现过（没有先落在原工作区组的记录）。

> ⚠️ **组的「成员表」不等于「画出来的行」：新增归属维度后要逐处换口径**
> 症状：把会话绑进工作组后，原工作区仍排在最近活动的前列（它自己的会话停在 4 天前，却盖过 8 小时前的那一组）；按被认领会话的标题做名称筛选时，还会冒出一个没有任何行的工作区行。
> 根因：工作组归属只落在「谁画哪一行」（`deriveGroups` 的 `claimed`）上，组间名次、名称筛选、未分组归属三处仍读宿主工作区的原始 `sessionIds`；同一份归属事实在两条展示路径上各算一次，只改一处就剩下一半。
> 正解：组间名次走 `newestGroupRecency()` + `countsInWorkspace`（可见 + 未被认领），名称筛选用同一判据；`groupByWorkspace` 的 `stray` 显式排除 `claimed`（名称筛选会把归属工作区整行收掉，只认 `accounted` 会让被认领会话在未分组里多画一行）。组间还多一层先后：工作组与工作区走 `orderGroupsByRecency()` 合排，只按同类之间排会让绑着旧会话的组恒占最上面。核对：把组顺序与每组最新一行的相对时间对齐比较，再按被认领会话的标题筛选——只剩工作组行。

> **会话行菜单条目必须用 ui-primitives 的 `MenuItemButton`，裸 `<button>` 拿不到菜单行样式**
> 症状：会话行菜单里本插件那一行自带一圈默认边框、左缩进与相邻项不同、hover 底色也缺，夹在一列有图标、带快捷键的菜单里格外突兀。
> 根因：`sidebar.workspaces.session.menu.item` 契约只要求条目渲染 `role="menuitem"` 的 button，行样式在宿主 `Menu` 的组件式行 `MenuItemButton`（`.item` 类、图标列、快捷键列、hover/disabled 态）上；裸 `<button>` 虽然在同一个列表容器里，却没有这个类，套的是全局 button 基础样式。
> 正解：条目一律用 ui-primitives 的 `MenuItemButton`（传 `icon` / `children` / `onSelect`），与数据行共用 markup、样式与键盘巡回。核对：真机菜单里该行 class 与相邻数据行同为 `_item_<hash>`，高度/左内边距/圆角一致（实测 34px / 8px / 12px）。

> ⚠️ **补全索引作废不能丢旧值，缓存键不能按会话**
> 症状：会话每跑完一次工具，下一次敲 `@` 片段就卡住，等工作组的目录整棵重扫完才出候选；绑定同一工作组的会话越多，同一棵树被扫的遍数越多。
> 根因：作废（`tool/result`）把已结算条目清掉，下一次查询只能阻塞等重建——每个工具结果之后都要付一次全量扫描；索引按会话 id 缓存，同范围的会话各扫各的。宿主 `WorkspaceFileSearch` 的作废只加计数、旧值继续应答，就是为了避开这笔代价。
> 正解：缓存键取「工作目录 + 工作组的目录集合」（`scopeKeyOf`），作废只递增代数；查询先答旧值、陈旧时后台重建，没有 TTL（外部改动等下一次标记，与宿主一致）。核对：`tests/reference-completion.test.mjs` 的「作废只标记」「多会话共享一棵」两条，与 `tests/host-apply.test.mjs` 里会话创建、工具结果触发刷新的断言。

> **服务实例是 cordis 的 traceable proxy：方法必须写到它背后的真实实例上**
> 症状：要扩展某个宿主服务的方法时，`ctx.get(name) === ctx.get(name)` 为 false，说不清该往哪个对象上写；包装装上后不确定下一次调用还走不走它。
> 根因：带 tracker 的 `Service` 实例经 `getTraceable` 包一层 proxy（checkout `vendor/cordis/src/utils.ts`），`ctx` 与拦截元数据由 proxy 转发，每次访问新建一个。离线探针对 cordis 4.1.0 实测：往 proxy 上赋值会落到真实实例、后续 `ctx.get` 也读得到，但那是 proxy 的 `set` 语义，不是契约。
> 正解：用 `Symbol.for('cordis.original')`（cordis 的 `symbols.original`）取真实实例，在它上面读写 `list`；还原时先比对「现在装的还是不是我们的包装」再写回，别把别人换上去的实现覆盖掉。核对：`tests/reference-completion.test.mjs` 的还原用例（外部换掉实现后还原不覆盖）与重复安装用例（两层包装结果不变、逐层还原回原方法）；插件关→开后仍只有一层包装。

> ⚠️ **附加目录指令的预算要作用于「本次要下发的文件」，标记不能每次结算都附带**
> 症状：附加目录的指令链超过 `maxBytes` 之后，模型每触碰一次该附加目录，下一步的上下文里就多一条只有 `Workspace instruction budget …` 的消息，内容明明没变；段头放不下、正文放得下时还报 `truncated … from 400 to 400 bytes`，实际输出超出预算。
> 根因：结算时对整条已发现的链做裁剪，再把裁剪诊断无条件拼进消息——内容没变时诊断还在，消息就照样发出；截断又只拿正文去扣剩余预算，段头与外壳没算进去。
> 正解：预算只约束本次要下发的文件（新出现的、内容变了的），已下发的不重发、也不因预算报「已移除」；整条消息（外壳 + 标记 + 段头 + 正文）一起过预算，裁剪取舍与宿主 `agent-instructions` 的 `renderInstructionContext` 同一套；标记只在裁剪结果变化时下发一次。核对：`tests/host-instructions.test.mjs` 的「预算裁剪只随结果变化下发一次」「只剩最具体的一份仍放不下才截断」两条。

> ⚠️ **「已下发」不能只记在内存里：压缩之后消息没了，记账还在**
> 症状：会话压缩前读过附加目录的文件、拿到过补充的 `AGENTS.md`；压缩后同一附加目录再读一遍，什么都不再注入，模型按「没读到该仓库约定」的状态继续改代码。
> 根因：`seen` 记的是「历史上发过」。压缩是 surface `replace`，注入消息被移出 `session.surface.nodes`，模型上下文里已经没有它；而 `seen` 里的指纹没变，差集永远为空。
> 正解：记账口径改成「当前可见」——每次结算从 `surface.nodes` 按本插件 kind 的消息重建「路径 → 指纹」（`visibleContext`），压缩后自然落回未下发并按 `set` 重发全文；`seen` 只在读不到会话面时兜底（宁可少发，也不能每步重发）。核对：`tests/host-instructions.test.mjs` 的「压缩后重新触碰」「读不到会话面时退回记账」两条；判据与宿主 `agent-instructions` 的 `visibleInstructionChanges` 一致。

> **变化判定用去掉首尾空白的指纹：纯排版改动不该产生一条「已更新」**
> 症状：编辑器保存时补了空行或尾随空格、格式化工具重排文件末尾，下一次触碰就把整份 `AGENTS.md` 当新内容重发一遍，白占上下文。
> 根因：差集直接比全文摘要，首尾空白也算内容。
> 正解：指纹取 `digestOf(content.trim())`，`changes.digest` 与 `seen` 同口径（正文仍原样下发）；目录内候选去重也复用它。核对：`tests/host-instructions.test.mjs` 的「比较口径忽略首尾空白」。

> ⚠️ **别名表不能只列「工作目录之外」的目录：会话认不出自己工作区的别名**
> 症状：会话绑定工作组后，上下文里只有别的目录的「别名 → 路径」，自己所在的目录（主目录或命中的附加目录）整条不出现；用户让模型按别名引用「自己这个项目」时，模型只能读工作目录路径、答不上别名。
> 根因：注入文本把「相对路径可达」（目录在 cwd 之下，不必给绝对路径）与「要不要告诉别名」（命名信息）压在同一个过滤上（`insideDirectory(dir, cwd)`），落在 cwd 下的目录被整条丢掉，别名随之丢失。
> 正解：别名表覆盖组里每一条目录，与 cwd 相等的用 `sameDirectory`（`insideDirectory` 双向成立）识别并标「（当前工作目录）」；解析纪律那句只约束 cwd 之外的目录，没有 cwd 之外的目录时不下发。核对：`tests/profile-runtime.test.mjs` 的「别名表覆盖每条目录、只标注当前工作目录」与单目录的工作组 / cwd 未知两条用例；真机看上下文里出现自己目录那一行。

> ⚠️ **无参的新会话入口不知道工作组：新会话落出工作组**
> 症状：从已绑定会话点左上角「新会话」，新会话只沿用宿主工作区，缺少工作组归属、可写根与目录提示。
> 根因：宿主所有「新会话」入口都在 `uiWorkspace.startSession` 会合，无显式工作区时它的落点是「当前主视图会话的工作区」（checkout navigation.ts：`target = workspaceId ?? currentWorkspaceId ?? recent`）——工作组是插件自有概念，宿主无从知晓；插件此前只在自己的入口（工作组行「+」、对话框「新建会话」）写绑定，宿主的通用入口一条也没接。
> 正解：客户端包同一个会合点方法（`client/profiles/start-inherit.ts`，形态同 `fork-inherit`）：无显式工作区、无草稿初始化需求、当前主视图会话有归属时，重定向到「从工作组新建会话」同款路径（主目录解析/补建工作区 → `openWorkspace` + beforeOpen 认领写绑定）；带 prompt/草稿替换与显式选工作区的调用透传。核对：`tests/start-inherit.test.mjs` 与 `tests/workspace-adopt.test.mjs`；真机见「新会话继承」条。
