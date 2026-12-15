# 工作组（模块文档）

范围：`src/host/{profiles,state-store,prompt,runtime,routes,reference-index,reference-completion,instructions}.ts`、`src/client/profiles/`、`tests/{profiles,profile-runtime,profiles-paths,reference-completion,fork-inherit,start-inherit,binding-settle,hero-workgroup-chip,profiles-quiet-refresh,host-instructions}.test.mjs`。全局约定、构建、样式与模块表见 `../AGENTS.md`；浏览区 fork 见 `sidebar-fork.md`。

DSH 的「工作区」记录是一目录一记录（`packages/workspace/workspace/src/types.ts`），没有承载多条目录的字段；会话头也没有插件可写的扩展字段。所以工作组是**插件自有概念**：一份工作组 = 自定名称 + 一组目录（每个目录一个别名，其中一个是主目录 = 「从工作组新建会话」的落地目录），存在 `$DSH_HOME/workspace-sidebar.json`，与会话的关系靠**显式绑定**而不是改宿主记录。绑定的判据是目录集合**包含**会话所属工作区（相等，不是「位于其下」——子目录是独立工作区）；主目录**不再等于**会话的工作目录，会话可以以组里任何一条目录为工作区。界面上一律叫「工作组」，代码里沿用 `profiles` 这套命名（文件、路由、类名）。

## 设计要点

- **工作组是侧栏里独立的一行**（`tree.ts` 的 `ProfileGroupInput`、`profileGroupKey()`，组键 `profile:<id>`）：不借宿主工作区行、不改任何行标题。它排在所有工作区行之前，组间按「最近有活动的在前」排，空工作组照样显示。旧实现把配置名盖在主目录那一行上、同主目录只认一份，正是「建了工作组之后原来的工作区变成了它」与「两个工作组只见到第一个」两条反馈的根因。
- **为什么归属只认绑定**：同一主目录可以有多份工作组（同一仓库带/不带源码各一份），目录匹配必然只能挑一份、另一份永远空着。`resolveProfile()` 因此只看 `state.sessions[sessionId]`；绑定指向已删配置时视为未绑定。绑定写在三处：从工作组新建会话、面板里的「用于此会话」、分叉继承（见下一条）。
- **绑定判据（包含）**：`profiles.ts` 的 `profileContainsDirectory` —— 工作组的目录集合里有一条**等于**会话所属工作区（win32 下大小写不敏感）。能解析到工作区才校验；解析不到（工作区被删、注册表缺失）时信任既有绑定，避免删工作区的瞬间把绑定全判失效。已归属的会话允许直接改绑到其它包含其工作区的工作组：`runtime.bind` 直接覆盖旧绑定（客户端对除当前归属外的其它候选组也显示「用于此会话」），不要求先解除绑定。
- **提示按工作目录渲染**：`runtime.contextFor` 用会话实际工作目录（`workingDirectory` 投影优先、退回会话头）调 `renderProfileContext(profile, cwd)`，列出**组里每一条目录**的「别名 → 绝对路径」，当前工作目录那一条带「（当前工作目录）」标记。**别名表不按可达性过滤**：目录落在工作目录下（相等或在其下）时相对路径可达，但别名是命名信息、不是路径信息——只列「工作目录之外」的目录会让模型不知道自己的目录在组里叫什么（用户反馈：绑定后会话认不出自己工作区的别名）。可达性只决定解析纪律那句：工作目录之外的目录要求按别名展开成绝对路径、引用一律用绝对路径、不猜未列出的路径，相对路径仍以工作目录为基准；没有工作目录之外的目录时这句不下发。不能断言「主目录就是工作目录」——命中的是附加目录时那样写会与沙箱边界互相矛盾。首行固定写「工作组「<名>」的目录」（不写「多个根目录」，也不叫「工作区」——那是宿主的单目录概念）；cwd 判定不到时不标当前目录、也不提相对路径。已绑定就总有文本：别名表本身就是要告诉模型的信息，别名不因相对可达而省略。
- **从工作组新建会话**（工作组行的「+」与对话框列表行的「新建会话」）：浏览区先解析主目录对应的工作区（没有就先 `createWorkspace({path})` 补建），再走宿主 `uiWorkspace.openWorkspace(workspaceId, beforeOpen)`——它与 `startSession` 是同一条「创建或复用空白会话」的路径，但在会话成为主视图**之前**把会话 id 交给 `beforeOpen`。拿到 id 就同时做两件事：写 Host 绑定，并在本机记一条**认领**（`claims.ts`）——行从第一次画出来就归在组下面，不等绑定往返；绑定落进快照后由认领表退休（快照是唯一真源）。不能用「先 `startSession`、等会话成为主视图再补绑定」：那会让行先在原工作区下面画一帧（`startSession` 不交出 id），也不能依赖创建事件——`sessions.create` 会复用宿主已有的空白会话，那条路径没有 `agent/created`（实测：点「新建会话」复用空白会话时 Host 收不到创建事件，声明式绑定落空）。创建期间（还没有 id）按「主目录里的当前空白会话」推断认领，15 秒后作废（会话被复用时它本来就在画，认领让它当场挪进组）；绑定失败撤回认领并显示 Host 原文。
- **分叉继承归属**：归属按会话 id 记，分叉出的子会话拿不到父会话那一条——不补这一步，子会话就落在它从父会话继承来的工作区行下面（现象：「分叉出来的新会话跑回工作组的主目录工作区」）。分叉入口不止一个（会话行菜单、在聊天里按切点分叉、`session.fork` 快捷键），它们都在客户端 `sessions.fork` 上会合，所以客户端只包装这一个方法（`profiles/fork-inherit.ts`）：父会话有归属时先本机认领子会话（预期行首帧就在组下，见「真机核对」；认领表在 `profiles/claims.ts`，与「从工作组建会话」共用），再写 Host 绑定；绑定失败撤回认领、子会话留在它本来的工作区，不弹错误打扰分叉。子会话已有归属（重复包装或另一条链路已先写）时不再写。Host 侧不参与判定：宿主的分叉头只留 `isSeeded`、不记父会话 id，而按目录匹配又会撞上「同一主目录可以有多份工作组」，只有客户端这一侧知道父会话是谁。宿主的 `fork` 在 RPC 返回前已经把子会话 attach 到父会话所在的工作区，所以客户端写绑定时校验拿得到工作区。
- **无参的新会话入口继承归属**：宿主的「新会话」入口（左上角按钮、侧栏头部按钮、`session.new` 快捷键、预设菜单的无草稿调用）都调 `uiWorkspace.startSession`，无显式工作区时它的落点是 `workspaceId ?? 当前主视图会话的工作区 ?? 最近工作区`（checkout `ui-workspace/src/client/navigation.ts` 的 startSession）——当前会话的工作区是组里附加目录时，新会话就落在那个目录的工作区、与工作组无关（归属、可写根、提示全接不上）。客户端因此包这一个方法（`profiles/start-inherit.ts`，包装形态同 `fork-inherit`：`realService` 落真实实例、`live` 标记、还原只撤自己的）：无显式工作区、无草稿初始化需求（`hasDraftInitialization` 与宿主 `initializeDraft` 同一逻辑）、当前主视图会话有归属时，重定向到「从工作组新建会话」同款路径——主目录解析工作区（没有就 `createWorkspace` 补建）、`openWorkspace` 在会话成为主视图之前认领并写绑定，hero 的工作区 chip 因此显示主工作区、工作组 chip 显示工作组名。**当前主视图会话**读宿主的持久化选择键 `dsh.sessions.current`（localStorage、形状 `{ sessionId? }`、宿主 replaceMain/clearMain 同刻写的投影，与内存里的 mainReference 等价）——只读，读不到按无当前会话透传，绝不写它。介入失败口径：补建工作区失败回退原调用（按钮不能没有响应）；`openWorkspace` 失败不回退（宿主已弹「新建会话失败」toast，再建一次是重复动作）只记诊断；绑定失败撤认领只记诊断。带 `prompt` / 草稿替换策略的调用（计划任务 `ui-schedule`、命令会话）透传——宿主的草稿准备在 startSession 内部，重定向会丢；显式选了工作区的调用（hero 的工作区选择器、浏览区行按钮）一律透传。装配在 `ctx.inject(['uiWorkspace','workspaces'])`，服务缺失静默跳过（同分叉继承）。
- **跨页面绑定自愈**：绑定的真源在 Host，但侧栏归属读的是本页内存里的快照。别的页面（远程 web UI、另一个标签页）从工作组新建会话时，绑定是那个页面写的；本页只会因「会话数量变化」重读一次，而那次 GET 可能先于绑定 POST 抵达 Host，快照里没有这条绑定，行被画回工作区行且之后再没有触发点。浏览区因此对「列表里出现、快照里还没绑定」的会话延迟重读快照（`profiles/settle.ts`）：每个会话最多 `BINDING_SETTLE_ATTEMPTS` 次（间隔 `BINDING_SETTLE_MS`，远程页面跨网络时也够），多个会话共用一个定时器，真的未绑定只多两次 GET（页面刚加载时，列表里所有未归属的会话也会各用掉这两次——换来不依赖「会话是何时出现」的推断）。重读走 `profiles/ui.ts` 的后台刷新通道：只更新快照、不占面板的 loading/error 席位（面板正显示一条错误时不会被后台刷新清掉），面板读取在途时让位，面板读取也不与它并发（`tests/profiles-quiet-refresh.test.mjs`）。核对：在远程 web UI 从工作组行「+」新建会话，桌面那页约 1–3s 内把行挪进工作组；`tests/binding-settle.test.mjs` 守判定与记账。
- **新会话 hero 的工作组 chip 是只读标记**：宿主 hero 的「工作区」chip 显示 Workspace 标题、本身是工作区选择器（`ui-conversation` 的 `ConversationContent` 直接渲染，不在槽位里），插件既不能改写也没有理由改写——改工作区会把空白会话挪到另一个工作区。工作组归属只有本插件知道，所以在同一行的 `conversation.hero.options` 槽另挂一枚只读 chip（`HeroWorkgroupChip.tsx`，几何对齐宿主 chip；没有归属就不渲染，绑定在途时用本机认领兜住，快照里该配置已删也不渲染）。判定收在纯函数 `hero-label.ts`，组件只负责渲染。**为什么不放 `conversation.hero.workspace`（否决方案）**：那个槽是 `scope: 'root'` 的 single 槽，owner props 只有 `open`/`anchorRef`/`selectedId`/`onPick`/`onClose`（`EmptyWorkspaceOwnerProps`），拿不到会话 id——而工作组绑定是按会话记的；要塞进去只能 shadow `ui-workspace` 的注册、再从主视图会话反猜归属，hero 在嵌入视图下会同时存在多个，猜错就显示别的会话的工作组。`conversation.hero.options` 是宿主矩阵里为「按会话的紧凑小控件」留的 list 槽（契约原文：right-aligned in the New Session row after the workspace and preset controls），`session-context-config` 的 hero chip 也在这里（留在行尾默认区）。本 chip 的位置与样式：**用 CSS 负区号 `order: −10` 排在工作区 chip 的左侧**（hero 行 order 契约的负区，目前只有本插件占用；区号在根元素自声明，双类名 `.heroChip.heroChip` 只为稳同类规则），底色用宿主通用的交互填充、**不描边**；槽位 `order` 取 11（「只读状态标记」段 10–19）只决定它与其他条目的 DOM 先后。hero 行的摊平（把 `.heroOptions` 摊开）归 `dsh-remote-web-ui` 独占，本插件只在自己根元素上自声明区号（工作组 chip 负区 −10、工作树按钮默认区 30，均只定 hero 槽），不写行级样式——owner 缺席时选项回到宿主默认位置，区号只在盒内生效、不改变相对工作区 chip 的位置。契约见根 `_docs/slot-mount-points.md` 的「hero 行 order 契约」。
- **worktree 迁移不改归属**：会话可以迁进源仓库的 Git worktree（`session_worktree` 或 `session_create` 的 `worktree`）——`workingDirectory.set` 只 append `workspace-root/change`、不改 `session.header.cwd`，所以 Workspace 成员资格与工作组绑定都不漂移，侧栏行位置也不变。**只有主目录（绑定工作组时组主目录，未绑定时会话所属工作区）的检出会把会话 cwd 切进检出**；其余源目录的检出只登记为附加项（`record.primary === null` 或 `extras`），cwd 不动——跨仓库进入因此不触发宿主的 `working-directory` 通知，也不会让根 `AGENTS.md` 被重发（宿主的 baseline identity 只含相对项目根，跨仓库切换时两边都是空串）。迁移后按**有效目录**渲染（可写根、`@` 补全、工作组说明与对外服务 `workspaceGroups.directoriesFor` 同一口径）：已被检出覆盖的源目录换成其检出路径，别名表里标「（当前工作目录；源 `<源目录>`）」/「（源 `<源目录>`）」，按别名展开即落在检出上；被覆盖的源目录退出可写根与补全候选，未覆盖的照常。`enter`/`exit` 写记录经 `commit` 同路触发 `onChange`，消费方随之重扫。另外 `worktree.ts` 的 `renderWorktreeContext` 只并进**一行**：有主检出时给分支与共享 `.git`（多仓库只给额外检出数），只有附加检出时给条数与分支、并说明工作目录未动；不在检出里但工作区有池时给池目录与「编辑、查询绕开」；切换动作留在工具说明里，不重复进上下文。
- **worktree 的三个入口共用一个对话框**：会话行菜单「Git 工作树…」（`sidebar.workspaces.session.menu.item`，order 410）、新会话 hero 的「工作树」按钮（`conversation.hero.options`，order 12）、会话顶部的分支 chip（`conversation.session.header.utilities`，order 40，只在有记录时渲染）。对话框按会话现算 `worktree-info`：绑定工作组时逐条列出工作组的目录并在每行标 `当前 / 可建 / 非 Git 仓库` 与当前分支（仓库根只放在分支名的 `title` 里，分支名右侧一枚复制按钮——点一下复制并填进统一分支名输入框）；可建目录多于一条时是 checkbox 多选，底部填统一分支名（可留空）→ 只记一条**引导意图**（页面内存）：下一条消息发出前把指引追加进该轮，由模型先建好同名分支、再逐个仓库调 `session_worktree` 进入（一次一个目录；分支名留空时指引改为让会话先向用户确认）。三个入口（行菜单 / hero / chip）同走引导，不再预建迁移；「迁回源目录」仍是即时写动作。主目录的检出成为会话 cwd，其余登记为附加检出（有效目录口径进可写根与 `@` 补全，见上一条）；不同源目录可以用各自的分支名。工作组的目录下递归发现的独立仓库（默认 3 层、可配置；如 `dsh-plugins` 下每个插件）只列出来、不单独勾选：它们随父检出一并建出（须事先有同名分支），直接检出到父检出里的同一相对路径（目录名与层级都和源树一致，不用 junction）。已有记录时状态区显示「当前在 <分支>，源 <别名>」与「迁回源目录」。记录落 `workspace-sidebar.json` 的 `worktrees` 段，只认本插件建的检出；池目录默认 `.worktrees`、子仓库递归深度默认 3，均可在插件页的「侧栏与协作」（组合包详情页或行配置页）里改。**未绑定工作组的会话也能建**：可用目录退回它所属的工作区（再退当前目录），对话框列出的就是那条，进入侧走同一个例程——不要额外要求先建工作组。进入统一由 Host 直接跑 git（不经会话沙箱；只用已存在分支）；归档时清理干净且没人引用的检出（分支保留）。
- **`@` 补全把工作目录之外的目录并进来**：宿主的补全服务（`ctx.fileReferences`，协作面见 checkout `docs/subsystems/session-reference.md`）按「一个会话一棵 cwd 索引」工作，没有加根入口，同名服务也不能由第二个插件重新 provide（cordis 对已注册的服务直接抛），所以本插件**包装**它的 `list`：先跑宿主自己的结果，再并上 `runtime.completionRoots` 给出的目录——与提示、可写根同一口径，取目录集合里落在工作目录之外的每一条。候选路径一律**绝对路径**（提及语法里相对路径按工作目录解析，跨目录只能用绝对路径）、分隔符统一 `/`；空查询列每条目录的第一层（按目录均分配额），绝对路径查询列该目录（从工作组的目录行钻进去就是这种形态），带 `/` 的相对查询仍交给宿主（那是工作目录内的钻取），其余裸片段在一棵按补全范围缓存、无 TTL 的索引上模糊排序（绑定同一工作组的多个会话共享这一棵；陈旧只由工具结果、会话结束、会话创建/恢复标记：旧值继续应答、重建放后台，整棵重扫不挡在光标前面；外部程序对工作组的目录所做的改动，要等下一次标记才可见，与宿主对非本会话改动的处理一致；某条目录包含工作目录时，工作目录那一支整棵跳过——同一文件不重复出现）。两批候选合并后统一截到 20 条（只并入工作组的目录候选时才截，未归属会话保持宿主原样）。任一侧抛错只丢那一侧并记诊断——`@` 补全是每敲一个字符跑一次的路径，工作组的目录读不了不能连带工作目录里的补全一起消失。`file-reference-local` 缺失时（精简组合）动态 inject 不触发，静默跳过。
- **提示注入**：`systemPrompt.context`（名字 `workspace-sidebar:profiles`、order 105，夹在 `working-directory:current` 100 与 `sandbox:policy` 110 之间），`interpolate: false`——运行时上下文（durable user-role 快照）而非系统提示段，改配置不会让系统提示前缀缓存失效。文本由 `runtime.contextFor` 渲染（见上一条）。工具参数不可改写（`PreToolDecision` 排除 input rewriting），跨目录引用只能由模型按表展开成绝对路径。
- **可写根**：`sandboxPolicy.registerWritableRoot(session, dir)` 按会话登记（`workspace-write` 下生效；Windows 上只对文件工具生效）。登记的是**目录集合里除会话当前工作目录之外的每一条**（主目录与附加目录同等待遇）——否则会话的工作区是附加目录时，主目录既不是 cwd 也没登记，写它会被沙箱拒绝。登记是 runtime-only、会话恢复/分叉/插件重载后丢失，所以 `attach`（`agent/created`）与 `system-prompt/assemble`（装配前刷新）都会调 `refresh`；`refresh` 按「profileId + 工作目录 + 目录列表」比对，未变化不重登记，变化时先撤旧再登记新的；`agent/disposed` 撤销。与工作目录重叠的目录跳过（沙箱边界本来就是会话工作目录）。
- **对外只读服务 `workspaceGroups`**：`index.ts` 里 `ctx.provide('workspaceGroups', runtime.groups())`，交出两件事——`directoriesFor(sessionId)`（绑定解析结果：`profileId`/`name`/`root`/`dirs`，未绑定或绑定已失效为 `undefined`）与 `onChange(listener)`（`commit` 之后触发；`commit` 是保存/删除/绑定的唯一写入口）。消费方是把工作组其余目录并进自己收集面的插件（skill / command 收集）：它们拿不到本插件的持久化结构，也不该复制绑定解析规则（`resolveProfile` + `bindingHolds`），所以服务只交**解析结果**与通知，不暴露存取；消费方按需 `ctx.inject` 等它出现，服务缺失时各自退化为只扫会话工作目录。`provide` 随插件 fiber 释放，消费方的监听回调也在自己的 fiber 里撤。**为什么不共享配置文件**：绑定失效判定（工作区已不在该组）与目录顺序都是运行时规则，读 `workspace-sidebar.json` 的消费方会把同一规则抄成第二份，两侧一旦漂移就是「面板说有、注入说没有」。
- **数据格式 v2**：`{ version: 2, profiles: [{ id, name, root, rootAlias, extras: [{ alias, path }] }], sessions: { <sessionId>: <profileId> } }`，同一文件另有 `display` / `messaging` / `worktree` 三个配置段（见 `display-config.md`）与 `worktrees`（会话 → 本插件建的检出记录 `{ primary: { path, branch, source } | null, createdAt, extras }`，见 `session-tools.md`；旧格式把主检出写在顶层字段，读入时自动升级）。v1 文件读得懂（缺 `rootAlias` 时按目录尾段补、与已有别名冲突就追加 `-2`；`default` 字段忽略——同主目录的优先权已经不存在），第一次写入即升级为 v2。校验：主目录与每个附加目录都必须是绝对路径，别名非空、不含空白与分隔符、整份配置内唯一，目录不得重复。
- **HTTP 面**：`GET/POST /workspace-sidebar/api/profiles`（快照 = 配置 + 绑定 + 存活会话的解析结果 + `display` / `messaging` / `worktree` 三个配置段 + `worktrees` 检出记录；动作 `save`/`delete`/`bind`，另有 `display`——写每组默认条数与自动折叠小时——与 `messaging`——写会话间消息的限流窗口与条数——与 `worktree-config`——写检出池目录与子仓库递归深度，都见 `display-config.md`——以及 `worktree-info` / `worktree`（Git 工作树对话框的读取与创建/迁回，见 `session-tools.md`）与 `archive`——按会话 id 批量归档，成功/失败清单随 200 回包，不属于配置快照；见 `quick-archive.md`），先过 connection 栅栏、回退只认回环 Host；POST 要求 `application/json`。面板不乐观更新，写失败直接显示 Host 原文。`save` 改目录可能让已绑定会话不再属于该组：Host 先返回 **409 + `conflicts`（会被解绑的会话 id）**，客户端按会话标题列出并二次确认；带 `acknowledgeUnbind: true` 重发才真正保存并删掉这些绑定。`bind` 在会话已归属、或会话工作区不在工作组的目录集合里时返回 400 原文。
- **HTTP 面**：`GET/POST /workspace-sidebar/api/profiles`（快照 = 配置 + 绑定 + 存活会话的解析结果 + `display` / `messaging` / `worktree` 三个配置段 + `worktrees` 检出记录；动作 `save`/`delete`/`bind`，另有 `display`——写每组默认条数与自动折叠小时——与 `messaging`——写会话间消息的限流窗口与条数——与 `worktree-config`——写检出池目录与子仓库递归深度，都见 `display-config.md`——以及 `worktree-info` / `worktree`（Git 工作树对话框的读取与创建/迁回，见 `session-tools.md`）与 `archive`——按会话 id 批量归档，成功/失败清单随 200 回包，不属于配置快照；见 `quick-archive.md`），先过 connection 栅栏、回退只认回环 Host；POST 要求 `application/json`。面板不乐观更新，写失败直接显示 Host 原文。`save` 改目录可能让已绑定会话不再属于该组：Host 先返回 **409 + `conflicts`（会被解绑的会话 id）**，客户端按会话标题列出并二次确认；带 `acknowledgeUnbind: true` 重发才真正保存并删掉这些绑定。`bind` 在会话工作区不在工作组的目录集合里时返回 400 原文（已归属的会话可直接改绑）。
- **状态文件是多实例共享的真源**：`workspace-sidebar.json` 可能被多份插件 runtime 同时读写（`set_plugin` 关→开后旧 fiber 不退场时，HTTP 路由与工具落在不同实例上）。`createProfileStore` 因此不把内存当真源：读 `state` 前按文件戳（mtime + 字节数）跟盘，变了就重新读入（50ms 节流，装配期高频读状态不至于每次都 stat）；runtime 的每个写操作（保存/删除/绑定/配置段/worktree 记录）在「读—改—写」之前强制跟盘一次，收窄覆盖别的实例刚落盘改动的窗口。跟盘读到坏内容或读失败只记诊断、保留内存态（只有启动时的 `load` 才回落默认值）——被动同步把运行中的状态打成默认值，下一次写入就会把磁盘上的配置冲掉。写入用带进程 id 与随机后缀的临时文件再 rename，多实例并发写不共用同一个 `.tmp`，失败时清掉临时文件。跟盘只保证「读得到」，两个实例几乎同时写仍是后者覆盖前者；回归用例在 `tests/state-store.test.mjs`。
- **客户端入口**：标题栏「管理项目」菜单里的「配置工作组」（`openProfiles()`）、会话行菜单 `sidebar.workspaces.session.menu.item` 的条目（带 sessionId 与行标题；对话框顶部显示「此会话：标题 + 当前归属」）、工作组行的「...」菜单（自注册目标族 `workgroup`，条目「编辑工作组…」带 profileId 直接进该配置的编辑器、「按时间归档…」开归档弹窗）与对话框列表的「新建会话」。共用 `src/client/profiles/ui.ts` 的模块状态与 `ProfilesDialog`，对话框挂载在浏览区组件里。菜单条目在 `src/client/index.ts` 注册（该文件主属 fork 模块，改注册时对照 `sidebar-fork.md`）；会话行里的条目必须用 ui-primitives 的 `MenuItemButton` 渲染，不用裸 `<button>`（见坑）。工作组行的旧行内铅笔按钮已移除——编辑入口只在那个菜单里。
- **从会话进入对话框时的三条约束**：① 只列**包含**该会话工作区的工作组，其余隐藏并报「另有 N 个…已隐藏」；② 已归属的会话对当前已绑定的工作组只标「此会话」并提供「解除绑定」，对其它包含该工作区的工作组保留「用于此会话」可直接改绑；③ 「新建工作组」预填该会话工作区（别名按尾段），保存前校验仍包含它。会话不属于任何工作区时不提供绑定入口。
- **保存冲突确认必须跟手**：冲突确认块出现后，任何草稿改动（名称/别名/目录/主目录）都作废待确认清单并让「保存」可用，重新保存时再向 Host 取一份最新冲突——否则会带着旧清单提交被改过的目录表，静默解开没列出的会话。实现在 `ProfilesDialog` 的草稿变更处理里。
- **删除与工作区变化**：删工作组时 `removeProfile` 连带清掉指向它的绑定，会话回到自己的工作区行（工作区也没了就落未分组）；删工作区时绑定保留，会话仍显示在组行下（组行成员只看绑定，不看工作区）；主目录工作区被删时组仍以路径存在，可写根登记会失败并记诊断。
- **目录只能从工作区里选**：编辑器所有目录行同构（别名 + 下拉 + 主目录标记/设为主目录 + 移除），没有单独的主目录槽。选项来自侧栏工作区列表，不接受手输——手输错一个字符不报错、只会静默不命中。选中时按尾段补合法别名（用户填过的不动），组内已用路径不进同一组选项。保存时把标记行写成 `root`/`rootAlias`、其余按界面顺序进 `extras`，所以「切换主目录」= 一次标记 + 一次保存。当前值不在列表里时保留原值并标注「不在工作区列表中」；没有工作区时顶部提示先用标题栏「管理项目」菜单里的「添加工作区」。**这个下拉是带关键词筛选的公共组件**（`client/ui/FilterSelect`）：工作区一多，原生 `<select>` 只能靠键盘逐字跳，选起来很费劲。为什么不用宿主的：运行基线 `0.2.2-rc.5` 的 `ui-primitives` 没有 Select / Combobox，`Menu` 的 `search` 筛选从 `0.2.3-alpha.1` 才有；所以卡片壳借宿主的 `MenuSurface`（菜单材质与 mac 背衬），外部点击关闭借 `useDismissOnOutsidePointer`，定位与键盘自己实现（见 `../AGENTS.md`「样式约定」那条）。选项行的 `title` 带完整路径，长路径被省略号截断也能悬停看清。
- **排序与筛选**：工作组行不参与工作区拖拽排序；「最近更新」下它与工作区**共用一份顺序**（`orderGroupsByRecency()` 把两类组放进同一份名次：工作组算绑定成员、工作区算排除被认领后的行，没有可算行的组一起垫底；`deriveGroups` 的 `groupOrder` 只改组的先后）——只按同类之间排的话，一个绑着旧会话的组会一直占着列表最上面。手动排序下工作区先后是用户拖出来的，工作组仍排在最前；`按目录树` 分组下工作区按注册序排（不参与最近活动排序），工作组同样在前。「最近活动」的取数两类组同一口径（`ranksForRecency`：被归档过滤隐藏的会话、子代理会话、非当前主视图的空白会话都不抬高名次——否则一个只绑了归档会话的工作组会凭看不见的时间排到最前）；组内会话的排序与别的组同一口径（最近更新 / 手动，账目键就是 `profile:<id>`，会进 `retainAccountKeys`）。**工作区一侧反过来要把被认领的会话排除掉**：组间名次走 `newestGroupRecency()`，判据 `countsInWorkspace` = 可见 + 未被工作组认领；名称筛选也用同一判据；被认领的会话不进未分组（`groupByWorkspace` 的 `stray` 显式排除 `claimed`）。名称筛选认工作组名；搜索结果的归属列显示工作组名，按它也能搜到被绑定的会话。
- **装配钩子**：`system-prompt/assemble` 监听器必须 `{prepend:true, global:true}`（scope 过滤派发：监听器与目标 scope 不相干就收不到），且在 `next()` 之前刷新，否则本次请求的沙箱文本与可写根都还是旧目录。
- **附加目录的 `AGENTS.md` 按需补充**：宿主的 `agent-instructions` 把项目指令链定义成「项目根 → 会话工作目录」，触碰发现也只在该目录的后代里展开（`descendantDirsBetween` 对 `..` 返回空），所以工作组里与工作目录**没有包含关系**的目录（跨仓库/跨项目组的常态）原本没有指令。`host/instructions.ts` 补这一块：`read`/`write`/`edit` 第一次碰到某个附加目录下的文件，才扫「该附加目录自己的项目根（从触碰目录向上找 `.git`，不越出附加目录）→ 触碰目录」这条链，以 `<system-reminder>` 上下文在 `agent/pre-step` 折进本步批次（下一步立刻可见），消息 source 是本插件自己的 kind（`workspace-sidebar-instructions`），不进宿主的对账。显示路径用**绝对路径**：附加目录不在工作目录的投影根下，相对路径没有稳定含义。预算**复用宿主配置**——每次注入前从 loader 读 `@deepseek-ai/dsh-agent-instructions` 行的 `maxBytes`/`maxSourceBytes`（`fiber.effectiveConfig`）；读不到配置就完全不裁剪，`maxBytes` 非正数按宿主语义视为禁用。预算只约束**每个附加目录本次要下发的那一段**（内容没变的不重发：比较用去掉首尾空白后的指纹，纯排版改动不产生「已更新」），按渲染后的整条消息计（外壳、标记、段头都算），所以附加目录之间不会互相挤占；裁剪取舍与宿主 `agent-instructions` 的 `renderInstructionContext` 同一套——先从最宽泛的开始逐份整份省略，只剩最具体的一份仍放不下才截断它（二分到刚好放得下，不切断多字节字符），连标题都放不下就只发预算标记。被省略的文件不进记账，下一次触碰放得下就补发；预算标记只在裁剪结果变化时下发一次（内容未变的后续触碰不产生任何消息）。**「已下发」以当前上下文可见为准**：每次结算从 `session.surface.nodes` 按本插件 kind 的消息重建「路径 → 指纹」（`visibleContext`，与宿主 `visibleInstructionChanges` 同一判据），压缩（surface `replace`）把消息移出可见面之后，之后的触碰按「没下发过」重发全文（`set`，不是「已更新」）；读不到会话面（精简组合、假会话）时退回 `seen` 记账。**模型已用 `read` 整份读过同一份内容时不再注入**（判据取自 `tool/result` 事件 `meta` 里的 `read` 结构化窗口：`offset === 1`、行号连续；完整覆盖全部行，或因单行/字节/行数上限只返回前段——后者要求这次调用没显式 `limit` 到部分行，`limit` 与调用名从 `sourceEventSeqs` 引用的 `tool/call` 取（确认是 `read`；结果裁剪器的替换结果会顺链追到原调用，查不到调用参数时上限前段不剪、宁可按未读重发）。行内截断不算没读完：把磁盘正文按同一上限重渲染后比对；上限截断只比已读前段并要求当前文件总行数不变；读完又改过或未读尾部增删行就不算），读取证据同样按可见性取——压缩掉之后照常注入；此项无配置、始终生效。与 `@jia-tools/dsh-session-context-config` 的 `dedupeReadInstructions` 同口径（两个独立仓库各自保有实现，改一侧同步另一侧）。与工作目录有包含关系的一端（工作目录本身、其祖先、其后代）一律跳过，交给宿主——重复处理会让同一文件出现两次。内容变化出 `Updated instructions from:`，文件消失出 `Workspace instructions removed:`。

## 组件锚点

| 文件 | 职责 |
|---|---|
| `src/host/profiles.ts` | 配置纯逻辑：类型（`root`/`rootAlias`/`extras`）、`insideDirectory`/`profileDirectories`/`profileContainsDirectory`、`resolveProfile`（只认绑定）、校验/归一化（v2 兼读 v1）、upsert/remove/bind（无文件与 cordis 依赖，单测直读） |
| `src/host/state-store.ts` | 落盘：`$DSH_HOME/workspace-sidebar.json`、读入归一化、临时文件 + rename、防抖、卸载冲刷 |
| `src/host/prompt.ts` | 注入文本：上下文名/order 常量与 `renderProfileContext(profile, cwd)`（别名表覆盖全部目录、标出当前工作目录；解析纪律只约束工作目录之外的目录） |
| `src/host/instructions.ts` | 附加目录指令补充：触碰记账、按附加目录各自的项目根发现、目录内去重、按本次下发批次做预算裁剪（与宿主同一取舍、整条消息过预算、标记只发一次）、按当前上下文可见性记账（压缩后补发）、变化/移除对账、从 loader 读宿主预算（`readHostInstructionBudget`） |
| `src/host/runtime.ts` | 绑定解析与可写根：绑定判定（含失效与「解析不到时信任既有绑定」）、按会话渲染上下文、可写根登记/撤销、保存（冲突先报 `conflicts`，确认才解绑）/删除/绑定（拒绝有效改绑与不含工作区的组）；对外服务面 `groups()`（`WorkspaceGroupsApi`：`directoriesFor`/`onChange`，写入口提交后通知） |
| `src/host/routes.ts` | 一条 `exact` 路由（GET 快照 / POST 动作）+ 栅栏 + `application/json` 校验；冲突 → 409 + `conflicts` |
| `src/client/profiles/api.ts` | 两条 HTTP 调用与快照类型；`ProfilesRequestError` 携带 `conflicts` |
| `src/client/profiles/ui.ts` | 模块状态与 `openProfiles`/`ensureProfilesLoaded`/`runProfileMutation`（返回 `{ error, conflicts }`，冲突不写全局 error；`quiet` 走法不占面板 loading/error，绑定用它）/`bindProfileSession`/`sessionProfileOf`；`reloadProfiles` 丢掉与写并发的旧快照（`appliedMutations` 计数），避免旧读冲掉刚写下的绑定；两个后台写入（新建会话绑定、分叉继承）与面板写之间不做写-写序号仲裁，靠下一次刷新收敛 |
| `src/client/profiles/paths.ts` | 客户端目录比较（盘符/UNC 判定 Windows 形态、分隔符归一、忽略大小写）与 `profileContainsPath` |
| `src/client/profiles/claims.ts` | 本机认领表（会话 → 工作组）：绑定往返期间兜住行位置，`retireSettledProfileClaims` 在绑定落进快照时退休；从工作组建会话与分叉继承共用这一份 |
| `src/client/profiles/settle.ts` | 跨页面绑定自愈的判定：`takeUnsettledSessions` 找出「列表里出现、快照里还没绑定」的会话并记账，浏览区按 `BINDING_SETTLE_MS` 合并成一次延迟重读（别的页面新建的会话不会永远停在旧快照上） |
| `src/client/profiles/hero-label.ts` + `HeroWorkgroupChip.tsx` + `HeroWorkgroupChip.module.css` | 新会话 hero 行的只读工作组 chip：判定（快照绑定优先、认领兜底、查不到配置返回 null）与渲染分开，样式用独立样式表（`dsws-heroChip*`） |
| `src/client/profiles/fork-inherit.ts` | 包装客户端 `sessions.fork`：分叉成功后认领子会话 + 写绑定，失败撤回认领；还原只撤自己的包装（`sessions` 当前是普通对象、`realService` 解包为空操作；`live` 标记保证卸载后的旧包装只透传） |
| `src/client/profiles/start-inherit.ts` | 包装客户端 `uiWorkspace.startSession`：无参且当前会话有归属时重定向到主工作区（解析/补建 + `openWorkspace` + 认领写绑定）；判定与回退口径、宿主选择键 `dsh.sessions.current` 的只读解析都在这里 |
| `src/client/profiles/ProfilesDialog.tsx` | 对话框：会话模式筛选/已归属只留解除/新建预填/冲突二次确认；列表、目录编辑器、会话归属行；样式在 `ProfilesDialog.module.css` |
| `src/client/ui/FilterSelect.tsx` + `FilterSelect.module.css` + `filter-select.ts` | 带关键词筛选的单选下拉（公共组件）：触发器 + portal 到 `document.body` 的浮层（宿主 `MenuSurface` 当卡片）、关键词筛选、combobox 键盘走位；`filter-select.ts` 是筛选项/高亮走位/浮层定位的纯函数（`tests/filter-select.test.mjs` 直读） |
| `src/client/profiles/WorktreeChip.tsx` + `WorktreeDialog.tsx` + `WorktreeMenuEntry.tsx` + `worktree-ui.ts` | worktree 三个入口与共用对话框：chip 读快照的 `worktrees` 段、hero 按钮、菜单条目；对话框按会话读 `worktree-info`、建/迁回走 `worktree` 动作；状态在模块单例里（不乐观更新）。样式 `WorktreeChip.module.css` / `WorktreeDialog.module.css` |
| `src/client/profiles/SessionMenuEntry.tsx` | 会话行菜单条目（`MenuItemButton` + 双文件夹图标），把 sessionId 与标题交给对话框 |
| `src/host/archive.ts` + `src/client/archive/` | 快速归档（工作区行/工作组行共用的批量归档）：判定在客户端、执行在 Host，机制见 `quick-archive.md` |
| `src/host/reference-index.ts` | 工作组的目录遍历 / 列举 / 排序：绝对路径 + `/` 分隔，跳过排除目录与符号链接，排序语言对齐宿主 `file-reference-local/search`（不 import 那份包，子路径导出已移除） |
| `src/host/reference-completion.ts` | `fileReferences.list` 的包装：范围解析 → 合并候选 → 失败隔离 → 按补全范围共享缓存（同组多会话一棵）、作废只标记（旧值继续应答、后台重建）；真实实例经 `Symbol.for('cordis.original')` 取 |
| `tests/profiles.test.mjs` | 配置纯逻辑：路径包含、目录集合包含判定、只认绑定、校验/归一化（v1→v2）、upsert/remove/bind |
| `tests/profile-runtime.test.mjs` | 运行时：包含校验与拒绝改绑（失效绑定可覆盖）、不可解析时信任绑定、不匹配按未归属、对称登记、按 cwd 渲染、单目录措辞、保存冲突两段式、对外服务的目录集合与通知 |
| `tests/host-instructions.test.mjs` | 附加目录指令：首次触碰才发现、与工作目录有包含关系时跳过、按附加目录自己的项目根发现、预算（先省略宽泛 / 只剩最具体才截断 / 截在字符边界 / 只剩标记 / 不限制 / 禁用、只随结果变化下发一次、省略的下次补发、变更文件被省略不报移除）、压缩后按可见性补发、白空白改动不重发、整份读过同一份内容不注入（长行截断与字节/行数上限前段按已读内容匹配；显式 limit/offset、前段变化、未读尾部增删行、读完又改照常注入；压缩后照常注入）、读不到会话面时退回记账、相对路径解析、变更与删除通知、loader 预算读取 |
| `tests/reference-completion.test.mjs` | `@` 补全包装：空/模糊/绝对/相对查询、越界目录不放行、失败隔离、取消不记诊断、还原与重复安装、按范围共享缓存与作废（作废先答旧值、后台重建，同范围多会话共享一棵）、不重复收录工作目录、合并后统一截取、各目录配额、排除目录、候选上限与缓存淘汰，以及 `runtime.completionRoots` 的口径 |
| `tests/profiles-paths.test.mjs` | 客户端路径比较与「包含」判定（尾分隔符/大小写/分隔符归一） |
| `tests/fork-inherit.test.mjs` | 分叉继承：包装与透传、还原只撤自己的、父会话未归属不写、已有归属不重写、绑定失败（返回错误或直接抛）撤回认领、认领表幂等 |
| `tests/start-inherit.test.mjs` | 新会话继承：判定口径（显式工作区/草稿初始化/无归属透传、`initializeDraft` 同判定直测）、主目录补建、补建失败回退原调用、openWorkspace 失败不回退、绑定失败撤认领、还原与 live 标记、选择键只读解析 |
| `tests/binding-settle.test.mjs` | 跨页面绑定自愈的判定：新出现的未绑定会话被取出、已绑定跳过、每个会话最多重试两次、输入顺序保持、记账不因重复输入漏项 |
| `tests/profiles-quiet-refresh.test.mjs` | 后台重读通道：只更新快照不碰面板的 loading/error、同一时刻只跑一份、面板读取在途时让位、面板读取等后台读取落地后再发、失败静默且不卡死下一次 |
| `tests/hero-workgroup-chip.test.mjs` | hero 工作组 chip 的取名：快照绑定优先、绑定在途用本机认领、配置已删/会话 id 无效/快照未到都不渲染 |

## 已知限制

- **`@` 补全的行带绝对路径**：候选路径必须是绝对路径（相对路径由模型按工作目录解析，跨目录会走错），宿主菜单的说明列显示的就是它的父目录，钻目录时的面包屑也是绝对路径那几段（`D: > work > api > src`）。别名只出现在运行时上下文里、不参与补全展示——两侧是同一份目录，但不会互相改写。文件行的 chip 打开走宿主原来的 file 引用，绝对路径在资源地址里保留原样。
- **合并后整份菜单最多 20 条**：宿主候选与工作组的目录候选一起截取（没有工作组的目录候选时保持宿主原样，宿主自己配置的 `maxResults` 照旧）；空查询按目录均分配额，避免第一条目录吃满第一屏。索引最多收录 2 万条、无 TTL；绑定同一工作组的多个会话共享这一棵。陈旧只由工具结果、会话结束、会话创建/恢复标记：下一次查询先用旧值应答、重建放后台，与宿主 `WorkspaceFileSearch` 同一取舍。
- **附加目录指令只补「与工作目录无包含关系」的目录**：工作目录的祖先与后代仍由宿主的项目链负责（后代由宿主的触碰发现处理），本插件不重复注入；附加目录在仓库子目录时项目根不越过附加目录，因此附加目录之上的祖先目录 `AGENTS.md` 不会被带进来。
- **附加目录指令跟随触碰、没有 watcher**：附加目录里的 `AGENTS.md` 被外部程序改动，要到该附加目录下一次被 `read`/`write`/`edit` 触碰时才可见（已发现目录每次触碰都会重扫）。
- **已读去重只认「一次整份读取」**：模型分两次 `read`（`offset` 1 起后再续读）拼出的全文不算整份读取，仍会注入——宿主 `read` 的 `meta` 只带单次窗口，拼窗口要额外记账，不如宁可重复。单次读取被行内/字节/行数上限截断时按可见前段匹配；只改被截掉的行尾或未读尾部内容（行数不变）看不出来——那部分模型本来也没读到。调用记录追不到时无法排除显式 `limit`，上限前段一律不剪（重复注入总比误剪安全）。`dsh-tool-fs` 的 `meta` 形状变了会静默退化成「不抑制」，不会误删内容。
- **附加目录指令下发后不撤回**：解绑、或把目录从工作组里移除以后，已经下发的附加目录指令不发 `Workspace instructions removed:`（文件还在，只是不再属于工作组），模型上下文里留着旧指令；运行时上下文里的目录表与可写根照常刷新。被截断过的那份在消息仍可见、内容未变之前也不会重发——预算调大不会把截断的部分补全（压缩把它移出可见面之后按未下发重发，正文照旧受当时的预算约束）。
- **附加目录指令的事件接线只有源码依据、未真机实测**：`tools/result` 与 `agent/pre-step` 都按 agent 作用域过滤派发（checkout `packages/core/scope/src/index.ts` 的 `scopeTarget`），本插件的监听挂在根 ctx、没带 `global`。未打 scope 标的监听器会被放行，宿主单测也证明根 ctx 的 `tools/result` 监听收得到 agent 作用域的结果（`packages/core/tools/tests/scoped.spec.ts`）；桌面组合里没有单独取证。
- **可写根宿主强制未单独取证**：单测只证明登记/撤销时机与目录集合（含「会话工作区是附加目录时主目录也登记」），Windows 上另受「仅文件工具生效」限制；按 cwd 渲染的提示文本已在真机看到。
- **工作组里只有空白会话时会「看起来空了」**：宿主只在空白会话是当前主视图时渲染它（上游规则，`sessionVisible` 对 `blank` 的过滤），所以切走以后该工作组显示为空——会话还在、绑定还在，回来就出现。工作组自己的行不受影响，始终显示。
- **工作组行不能拖动排序、也没有宿主的工作区菜单**：它不是宿主工作区记录；与工作区按最近活动合排（见上一条），重命名不走行内输入（工作组是配置对象，编辑在对话框里），行上的操作收在插件自己的「...」菜单里（编辑工作组… / 按时间归档…，目标是自注册的 `workgroup` 目标族，外观与交互同宿主工作区行菜单）。宿主的「新建会话」空状态选择器仍只列宿主工作区——从工作组建会话要走工作组行的「+」或对话框里的「新建会话」。
- **分叉继承只在加载了本插件客户端的界面里生效**：包装的是浏览器端的 `sessions.fork`。任何开着本插件页面、且本页已加载过工作组快照时发起的日常分叉都会继承（每个页面各自装一层包装，绑定写在 Host 上是全局的；快照未到时的第一次分叉按未归属处理）；不经这条路径的入口不会——Host 侧自己的会话控制器调用、headless / ACP / SDK 这类没有浏览器客户端的运行方式。那种分叉出来的子会话要在面板里手动「用于此会话」。
- **新会话继承的边界与分叉继承同款**：只在加载了本插件客户端的页面生效（每个页面各自装一层包装，绑定写在 Host 上是全局的）；快照未到时按未归属透传。带 `prompt` / 草稿替换策略的创建入口（计划任务 `ui-schedule`、命令会话）不经工作组——宿主的草稿准备在 startSession 内部，重定向到 `openWorkspace` 会丢掉那段；headless / ACP / SDK 这类不经浏览器客户端的创建入口也不继承，同样要在面板里手动「用于此会话」。
- **快照未加载时的第一次分叉不继承**：`profileOf` 读本机快照，`ensureProfilesLoaded()` 只发起异步读取、不回填本次结果；页面刚起来、侧栏还没读到快照时分叉按「父会话未归属」处理。
- **认领没有超时兜底**：绑定请求永不结算（标签页挂起、连接卡死）时认领会留到页面重载；行位置随之偏，不自愈。
- **绑定被 Host 拒绝时会看到一次「先进组再弹回」**：分叉继承先认领再写绑定，失败才撤回；属可见位移，不弹错误。
- **从工作组新建会话的绑定在会话显示之前才发出，不是零窗口**：绑定请求在 `beforeOpen`（成为主视图之前）发出，行位置由本机认领保证；若在绑定响应回来之前就发出第一条消息，该请求的提示段与可写根仍可能缺附加目录（绑定写入后自动补登记，后续请求正常）。窗口从「行已经画出来之后」缩到「会话第一次显示前后几毫秒」，但没有归零：会话 id 只能等创建/复用完才拿得到（`sessions.create` 的复用路径没有创建事件）。

## 真机核对

- 工作组行（已实测）：标题栏「管理项目」菜单（`aria-label="管理项目"`）里的「配置工作组」打开对话框；侧栏里工作组是独立行（`[data-row-key="workspace:profile:<id>"]`，首格双文件夹图标），每组一行、空组也在、排在所有工作区行之前；行尾「...」按钮（`[data-context-menu-trigger]`，与工作区行同款）打开插件注册的菜单，「编辑工作组…」点开即进该配置的编辑器。
- 编辑器（已实测）：每行目录是 `.dsws-profilesDirRow`（别名输入 `aria-label="目录 N 的别名"` + 目录下拉按钮 `aria-label="目录 N 的路径"`），主目录行右侧是 `.dsws-profilesMainBadge`，其余行是「设为主目录」按钮；保存后 `GET /workspace-sidebar/api/profiles` 里被标记的行成为 `root`/`rootAlias`、其余进 `extras`。列表行是 `.dsws-profilesRow`（标题 + `主目录：<路径>（<别名>）` + 附加目录别名 + 编辑/新建会话/删除）。工作组动作失败时 `.dsws-profileError` 显示原文；无凭据 GET 应 401（栅栏生效）。
- 目录下拉（待实测）：点按钮 `aria-label="目录 N 的路径"`，浮层挂到 `document.body`（`.dsws-filterSelectCard`，`z-index: 1100` 压过 Modal），顶部筛选框 `role="combobox"`（`aria-label="筛选工作区目录"`）自动获得焦点；敲 `web` 只剩路径含 `web` 的项，敲两组词按 AND、大小写不敏感；选项行是 `[role="option"][data-filter-option]`，行尾勾标当前值，未选中的行也留同宽空位。ArrowUp/ArrowDown 走位（跳过不可选行）、Enter 选中、Escape 只收浮层且对话框不关、点浮层外收起。当前值不在候选里时第一行是灰掉的不可选行（文字带「（不在工作区列表中）」）。窄窗口或靠近底部时会翻到触发器上方，且卡片不越过视口边缘。
- 会话行菜单入口（已实测）：右击会话行后 `[role="menuitem"]` 里含「设置工作组归属」的那行与相邻数据行 class 同为 `_item_<hash>`、几何一致（34px 高、8px 左内边距、12px 圆角，带双文件夹图标），点开即关菜单并弹对话框；对话框顶部 `.dsws-profilesSessionValue` 是会话标题、`.dsws-profilesSessionState` 是「未归属工作组」或所属工作组名。
- 从会话进入的约束（待实测）：只列包含该会话工作区的工作组，其余以 `.dsws-profilesNotice` 报「另有 N 个…已隐藏」；已归属时第三行提示「已归属「…」；可直接改绑…」，当前工作组不显示「用于此会话」、其它候选组保留「用于此会话」；「新建工作组」预填主目录为该会话工作区、别名按尾段；直调 `POST bind` 改绑到包含该工作区的另一工作组返回 200 并直接切换绑定。
- 保存冲突（已实测）：编辑工作组去掉某已绑定会话的目录后保存，Host 返回 409，出现 `.dsws-profilesConfirm`（列出会被解绑的会话标题），此时绑定未变；点「保存并解除绑定」才落盘并提示「已保存；N 个会话已解除绑定」。确认块出现后再改草稿，确认块必须消失、「保存」恢复可用，再保存重新出确认。
- 从工作组新建会话（已实测）：点工作组行的「+」后用 MutationObserver 盯 `[data-row-key^="session:"]` 的落点（归属取最近的 `.dsws-groupSection` 头行 key），新会话行**只**在 `workspace:profile:<id>` 组下出现过一次、没有「先画在原工作区组再挪过去」的记录；同时 `GET /workspace-sidebar/api/profiles` 的 `sessions` 出现该会话 → 对应配置，`resolved` 同步显示归属。空白会话切走后仍按宿主规则隐藏（行消失、绑定还在）。
- 分叉继承（正常路径已实测）：让一个会话归属工作组后对它分叉，子会话留在同一个工作组行下面（真机确认功能正常）；`GET /workspace-sidebar/api/profiles` 的 `sessions` 出现子会话 → 同一配置。**失败回退仍未核对**：把该组的目录改成不含子会话工作区后分叉，子会话应留在原工作区行，控制台只有一条 `[workspace-sidebar] fork inherit …` 诊断，侧栏不弹错误（这条用例允许一次「先进组再弹回」，属预期）。
- 新会话继承（待实测）：激活一个归属工作组、cwd 是组里附加目录的会话，点左上角「新会话」：hero 的工作区 chip 应显示**主工作区**（不是 cwd 对应的工作区），它左侧出现只读的工作组 chip（工作组名）；直接发消息后该会话出现在工作组行下面，`GET /workspace-sidebar/api/profiles` 的 `sessions` 出现它 → 同一配置。无归属会话上点新会话行为与之前完全一致（落当前工作区）。
- 跨页面绑定自愈（待实测）：在远程 web UI 页面里从工作组行「+」新建会话，回到桌面 DSH 页面，约 `BINDING_SETTLE_MS` 内该行应从工作区行挪进工作组行（无需打开面板）；控制台不应有报错。若超过 3s 仍在工作区行，先查 `GET /workspace-sidebar/api/profiles` 的 `sessions` 是否已含该会话（含→本页快照未刷新；不含→绑定没写进 Host，按「从工作组建会话」那条判）。
- 新会话 hero 工作组 chip（待实测）：从工作组行「+」新建会话（或点空白会话回到 hero），**「工作区」chip 左侧**应出现一枚灰底、无边框的只读 chip「<工作组名>」（类名 `.dsws-heroChip`，`SPAN` 不是 button、没有 hover/点击行为，`title` 是「本会话的工作组：<工作组名>」；位置由 `order: −10` 实现）。未归属工作组的空白会话不应出现该 chip；绑定还在途中时由本机认领兜住，chip 不闪没；快照里该配置已删时不显示。chip 只在 hero 行渲染，普通会话（首轮已发出）不应出现。
- `@` 补全（待实测）：绑定工作组后在输入框敲 `@`，菜单的「文件」分组里应出现组里工作目录之外的目录第一层（说明列是绝对父目录）；继续敲片段能命中深层文件；选中后草稿里的 chip 与发出的文本是 `@D:/…` 形式的绝对路径，模型能直接 `read` 到（可写根已登记）。点目录行的钻取箭头/按 Tab 后面包屑按绝对路径展开、再列该目录。索引按补全范围共享、只标记陈旧：同组第二个会话第一次敲片段就直接出候选（不重扫）；会话跑过工具或重新打开之后，新文件要到下一次查询之后才出现（第一次仍答旧值、重建在后台），敲片段的过程中不应有等整棵扫描的空窗。未绑定工作组的会话应完全看不到这些行，行为与安装前一致。Host 侧改动不会自动热更：先按 `../AGENTS.md`「装载、安装与热重载」用 `set_plugin` 对 `include:workspace-mods` 关→开。
- 附加目录 `AGENTS.md` 补充（待实测）：绑定一个含「不在会话工作目录之下的目录」的工作组，让会话 `read` 该目录里的文件；下一步请求的上下文里应出现 `<system-reminder>` 块，标题是 `Additional instructions from: <绝对路径>`，内容是该目录链上 `AGENTS.md` 的原文。删掉其中一份 `AGENTS.md` 再触碰一次，应出现 `Workspace instructions removed:` 而不是静默保留。控制台不应有 `[workspace-sidebar] …` 诊断。把 `agent-instructions` 的 `maxBytes` 临时调到放不下该附加目录的指令链：首次应带 `Workspace instruction budget …` 标记、整条消息不超过该值，之后再读写同一目录，上下文里不应再出现只有标记的消息。
- 对外服务 `workspaceGroups`（无本插件自己的 UI 锚点）：核对走消费方——绑定工作组后，`dsh-skill-mcp-command-manager` 的面板左列**不**出现工作组的目录（启停按各工作区配置），`/` 菜单能选到附加目录的命令（名字带目录后缀）与技能；把本插件关→开（或卸载）后，消费方的附加目录条目应随之消失、回退为只扫会话工作目录（服务随 fiber 释放，消费方的监听 fiber 也跟着撤）；在面板里禁用某工作区的命令后，绑定它的会话里该目录作为附加目录的那条命令也应一并消失。

## 改动流程

1. 先判断改的是纯逻辑（`profiles.ts`，单测直读）、运行时（`runtime.ts` 的绑定/登记/冲突）、分叉继承（`client/profiles/fork-inherit.ts`）、路由还是面板，按本文件锚点找落点。
2. 按 `../AGENTS.md`「构建与验证」跑 typecheck → build → test；Host 不会自动热更，真机前按该文「装载、安装与热重载」用 `set_plugin` 关→开。
3. 数据格式变更要同时处理归一化（v2 兼容 v1）与既有文件；绑定判据或冲突流程变更要补 `tests/profile-runtime.test.mjs` 并更新本文件。
4. 真机按本文件「真机核对」逐项复核；临时组用完删除，确认 `profiles` 与 `sessions` 归零。

## 维护规则

只记本模块的设计为什么、坑、锚点与真机口径；通用规则、构建、样式契约与危险区在 `../AGENTS.md`，不在此复制。新增坑按「症状 → 根因 → 正解（+验证指针）」入本文件；锚点先 grep 验证可命中、唯一、稳定。读到本文件与代码矛盾时以代码为准当场修。

## 坑

> ⚠️ **分叉不继承工作组归属：子会话会「跑回」工作组的主目录工作区**
> 症状：在归属了工作组的会话里分叉，新会话落在主目录对应的**工作区**行下面，而不是留在工作组行里；原会话仍在组里。
> 根因：绑定按会话 id 记，分叉出的子会话是新 id，没有任何路径为它写绑定。Host 侧也无从判定——普通分叉的会话头只留 `isSeeded`、不记父会话 id（`session-controller` 的 fork 不写 `parentSession`），按目录匹配又会撞上「同一主目录可以有多份工作组」，只能由知道父会话是谁的客户端补。
> 正解：客户端包装 `sessions.fork`（`client/profiles/fork-inherit.ts`），成功后按父会话归属认领子会话并写绑定，失败撤回认领且不打扰分叉；核对：分叉归属会话后 `workspace-sidebar.json` 的 `sessions` 出现子会话，行首帧就在组下（不经过工作区行），`tests/fork-inherit.test.mjs` 守着包装/透传/失败撤回三条。

> ⚠️ **复用的空白会话不产生 `agent/created`**
> 症状：点工作组行的「+」或对话框的「新建会话」后，会话确实出现（也可能复用侧栏里已有的空白会话），但 Host 的 `sessions` 里没有绑定，请求也拿不到附加目录的提示与可写根。
> 根因：`ui-workspace` 的 `startSession` 会先在该工作区里找已有的空白会话并复用（`connectBlank` → `createInWorkspace`），这条路径不新建 agent，Host 的 `agent/created` 不触发；把归属写成「创建时按目录自动绑定」的声明式方案必然落空（已实测：POST 声明成功，绑定仍为空）。
> 正解：绑定由客户端显式写——工作组行点击后走 `uiWorkspace.openWorkspace`，在 `beforeOpen`（成为主视图之前）拿到会话 id 并立刻 `bindProfileSession`，同时在本机认领该会话让行首帧就落在组下；Host 不保留「待兑现声明」这类易失状态。核对：点「新建会话」后 `GET /workspace-sidebar/api/profiles` 的 `sessions` 出现该会话、`resolved` 显示归属，且 MutationObserver 记录的新 `session:` 行只在 `workspace:profile:<id>` 组下出现过（没有先落在原工作区组的记录）。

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
> 症状：激活一个归属工作组、工作区（cwd）是组里附加目录的会话，点左上角「新会话」：hero 的工作区 chip 预选的是 cwd 对应的工作区，发消息后新会话落在那个附加目录的工作区下，不继承归属、可写根与提示也接不上。
> 根因：宿主所有「新会话」入口都在 `uiWorkspace.startSession` 会合，无显式工作区时它的落点是「当前主视图会话的工作区」（checkout navigation.ts：`target = workspaceId ?? currentWorkspaceId ?? recent`）——工作组是插件自有概念，宿主无从知晓；插件此前只在自己的入口（工作组行「+」、对话框「新建会话」）写绑定，宿主的通用入口一条也没接。
> 正解：客户端包同一个会合点方法（`client/profiles/start-inherit.ts`，形态同 `fork-inherit`）：无显式工作区、无草稿初始化需求、当前主视图会话有归属时，重定向到「从工作组新建会话」同款路径（主目录解析/补建工作区 → `openWorkspace` + beforeOpen 认领写绑定）；带 prompt/草稿替换与显式选工作区的调用透传。核对：`tests/start-inherit.test.mjs` 全量；真机见「新会话继承」条。
