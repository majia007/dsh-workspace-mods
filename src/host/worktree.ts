/**
 * 会话级 Git worktree：把已存在的分支在池内建成检出并迁入会话，退出与清理。
 *
 * 全部由本插件自己跑 `git`（见 `host/worktree/checkout.ts` 的 `checkoutAt`），**不依赖**
 * `@deepseek-ai/dsh-experimental-worktree`；池目录与子仓库深度来自本插件配置（默认
 * `.worktrees` / 3 层，见 `src/worktree-config.ts`）。git 一律异步执行：这里是 Host 进程，
 * 同步等子进程会把所有会话的流式输出一起卡住（多仓库目录探测一次要起几十个 `git`）。
 *
 * **工具只用已建分支**：分支名由调用方原样传入（工具内统一编码、不建分支、不选基准）；
 * 预检（名字格式、分支存在、池内位置）全过才建，失败整体抛错、零副作用。
 * 已有检出不在池内预期位置的按非本工具创建处理，不切换、不新建。
 *
 * **一次一目录、只有主目录切 cwd**：模型工具一次只进入一条源目录。会话主目录（未绑定
 * 时取所属工作区，再退会话头 cwd）的检出成为主检出并把会话 cwd 切进去；
 * 其余源目录的检出只登记为附加检出（可写根 + `@` 补全 + 有效目录说明），cwd 不动——
 * 跨仓库进入不再触发宿主的 `working-directory` 通知，也不会让根 `AGENTS.md` 被重发。
 * HTTP 创建动作与 `session_create` 的内部批量先全量预检再逐条进入。对话框多选则
 * 随下一条消息交给模型逐个调用单源工具。
 *
 * **子仓库自动跟随**：工作组的目录是仓库时，它下面最多 N 层（插件配置，默认 3）的独立仓库
 * （多仓库项目，如 `dsh-plugins` 下每个插件各是一个 git）不单独选，随父检出一并建出，
 * 并直接检出到父检出里的同一相对路径——目录名与层级结构都和源树一致。不用 junction：
 * 链接跨卷、权限、已存在同名目录都会失败，直接检出没有这个失败面。子仓须事先有同名
 * 分支；缺分支或检出失败只记带定位的 `failures`，父检出不回滚。
 *
 * **检出目录名 = 分支名按「中文直留、只转义不安全字符」编码**：单段、可逆，`feature/x`
 * 不会变成目录嵌套，中文分支名也不再膨胀成 `%E5%B0%8F%E5%85%83` 那样的长目录。
 *
 * **迁移不改会话归属**：`workingDirectory.set` 只 append `workspace-root/change`，不动
 * `session.header.cwd`；宿主 Workspace 的成员资格按 header.cwd 判定，所以会话仍属于
 * 源工作区、工作组绑定与侧栏行位置都不漂移。工作组说明按有效目录渲染（见 runtime）：
 * 已被检出覆盖的源目录指向其检出，源目录本身退出可写根与补全候选。
 *
 * **上下文说明**：{@link renderWorktreeContext} 只补一行（在检出里给分支与共享 `.git`；
 * 不在检出里时给检出池的「编辑、查询绕开」提醒，工作组只说各目录各自池名的通则）；
 * 切换动作只写在工具说明里，不重复进上下文。
 *
 * **配置**：池目录与子仓库递归层数来自 `$DSH_HOME/workspace-mods.json` 的 `worktree`
 * 段，在插件页的「工作台配置」里改；创建、清理与对话框说明文字都现取同一份值。
 *
 * **新会话指引（客户端）**：hero 与其它入口选定后只记引导意图，发送第一条消息前
 * 在该轮追加一行指引，由模型先建分支再调 `session_worktree` 进入，不再预建迁移。
 *
 * **状态自洽**：主检出目录被外部删掉时，装配钩子切回源目录（保留仍存活的附加检出，否则清记录）
 * 并在上下文留一行提示，附加检出被删只从记录摘掉；要再进就重新 `session_worktree`（分支须仍存在）；会话
 * 归档时 {@link worktreeReclaim} 只删干净、没人引用的检出，分支保留。
 *
 * **隔离边界**：worktree 隔离的是分支与检出，不是沙箱。被检出覆盖的源目录
 * 退出可写根；检出里 `git commit` 写共享 `.git`（源目录下）仍受沙箱约束。
 *
 * 实现按职责拆在 `host/worktree/`：git 进程与失败摘要（`git.ts`）、目录名编码
 * （`naming.ts`）、仓库树发现（`repo-tree.ts`）、分支校验与只读预检（`plan.ts`）、
 * 目标与源目录解析（`sources.ts`）、检出创建与单源进入（`checkout.ts`）、进入编排
 * （`enter.ts`）、状态与清理（`status.ts`）、退出（`exit.ts`）、归档回收（`reclaim.ts`）、
 * 对话框数据（`info.ts`）与上下文（`context.ts`）。本文件是对外公开面的稳定入口。
 * @module host/worktree
 */
export { checkoutDirectoryName } from './worktree/naming.ts'
export { describeGitFailure } from './worktree/git.ts'
export { resolveWorktreeTarget } from './worktree/sources.ts'
export { worktreeInto, worktreeIntoMany, worktreeIntoManyTarget } from './worktree/enter.ts'
export { worktreeRestore, worktreeExit } from './worktree/exit.ts'
export { worktreeReclaim } from './worktree/reclaim.ts'
export { renderWorktreeContext } from './worktree/context.ts'
export { worktreeInfo } from './worktree/info.ts'
export type {
  CreatedWorktree,
  WorktreeDirBuilt,
  WorktreeDirCheckout,
  WorktreeDirInfo,
  WorktreeExitResult,
  WorktreeHost,
  WorktreeInfo,
  WorktreeIntoRequest,
  WorktreeIntoResult,
  WorktreeManyRequest,
  WorktreeManyResult,
  WorktreeReclaimResult,
  WorktreeTarget,
} from './worktree/types.ts'
