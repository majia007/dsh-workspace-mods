/**
 * 会话级 Git worktree：把已存在的分支在池内建成检出并迁入会话，退出与清理。
 *
 * 全部由本插件自己跑 `git`（{@link checkoutAt}），**不依赖**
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
 * 普通会话里给池目录与「编辑、查询绕开」）；切换动作只写在工具说明里，不重复进上下文。
 *
 * **配置**：池目录与子仓库递归层数来自 `$DSH_HOME/workspace-sidebar.json` 的 `worktree`
 * 段，在插件页的「侧栏与协作」里改；创建、清理与对话框说明文字都现取同一份值。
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
 * @module host/worktree
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fail } from './tool-errors.ts'
import type { SessionLike, ToolExecution } from './recall/types.ts'
import { insideDirectory, isAbsolutePath, type WorkspaceWorktreeCheckout, type WorkspaceWorktreeRecord } from './profiles.ts'

/** 子进程输出上限：`git status` 在又大又脏的检出里可能很长，默认的 1MB 不够。 */
const GIT_MAX_BUFFER = 64 * 1024 * 1024

/** 对话框探测目录时的并发数：够把几十个 `git` 的等待叠起来，又不会一次起一大堆进程。 */
const PROBE_CONCURRENCY = 8

/** 一条已建检出的最小记录：路径、分支、基准提交与源仓库根。 */
export interface CreatedWorktree {
  readonly path: string
  readonly branch: string
  readonly baseCommit: string
  readonly repositoryRoot: string
}

interface AgentsLike {
  get?(id: string): { session?: SessionLike | null; status?: string } | undefined
  list?(): Array<{ session?: SessionLike | null }>
}

interface SessionControllerLike {
  resolveAgent?(sessionId: string): Promise<unknown>
}

interface WorkingDirectoryLike {
  get?(session: unknown): string
  set?(agent: unknown, path: string, signal?: AbortSignal): Promise<string>
}

/**
 * 装配处注入的宿主面：服务一律现取（可选服务缺失时给明确错误），会话视图与刷新动作
 * 由本插件运行时提供——worktree 模块不自己抄一份绑定解析规则。
 */
export interface WorktreeHost {
  /** 宿主服务现取；缺失返回 undefined。 */
  get(service: string): unknown
  /** 该会话绑定工作组的目录集合；未绑定为 undefined。 */
  groupDirsOf(sessionId: string): readonly string[] | undefined
  /** 该会话绑定工作组的目录（别名 + 路径）；未绑定为 undefined。 */
  groupEntriesOf(sessionId: string): readonly { readonly alias: string; readonly path: string }[] | undefined
  /** 该会话绑定工作组的名称；未绑定为 undefined。 */
  groupNameOf(sessionId: string): string | undefined
  /** 会话当前工作目录（`workingDirectory` 投影优先、退回会话头）。 */
  cwdOf(session: SessionLike): string | undefined
  /** 迁移后按新 cwd 刷新可写根与提示（幂等）。 */
  refresh(session: SessionLike): void
  /** 该会话的 worktree 记录（本插件写入；别处建的检出不在内）。 */
  worktreeOf(sessionId: string): WorkspaceWorktreeRecord | undefined
  /** 记录里指向该检出路径的会话（含其它会话），用于「共享检出」提示。 */
  worktreeOwnersOf(path: string): readonly string[]
  /**
   * 该会话的主目录：绑定工作组时是绑定记录里的会话主目录（缺失/失效回落组默认主目录），
   * 未绑定时是会话所属工作区（再退会话头 cwd）。只有主目录的检出会把会话 cwd 切进
   * 检出；其余目录的检出只登记为附加项。
   */
  primaryDirOf(sessionId: string, session?: SessionLike): string | undefined
  /** 写入该会话的 worktree 记录（供状态标记与回源）。 */
  recordWorktree(sessionId: string, record: WorkspaceWorktreeRecord): void
  /** 清除该会话的 worktree 记录（回源后）。 */
  forgetWorktree(sessionId: string): void
  /** 插件配置的检出池目录（相对源仓库根）。 */
  worktreeDirectoryOf(): string
  /** 插件配置的子仓库递归层数（0 = 不自动检出子仓库）。 */
  worktreeDepthOf(): number
}

/** 一次迁移请求：源目录与原始分支名（分支须事先存在，工具不建分支、不选基准）。 */
export interface WorktreeIntoRequest {
  /** 可用目录的绝对路径（绑定工作组时取工作组的目录，未绑定时取工作区目录）；省略时取会话主目录。 */
  readonly source?: string
  /** 原始分支名（工具内统一编码成检出目录名，不要预编码）。 */
  readonly name: string
}

/** 批量迁移请求（HTTP 创建动作与 `session_create` 共用，`session_worktree` 只用单源）。 */
export interface WorktreeManyRequest {
  /** 选中的源目录，空数组表示按工作组取各仓库；顺序不影响主检出。 */
  readonly sources: readonly string[]
  /** 原始分支名；分支须事先在每个目标仓库中存在。 */
  readonly name: string
}

/** 迁移结果。 */
export interface WorktreeIntoResult {
  /** worktree 检出目录。 */
  readonly path: string
  /** 已存在的分支名。 */
  readonly branch: string
  /** 基准提交。 */
  readonly baseCommit: string
  /** 源仓库根（worktree 的父检出）。 */
  readonly repositoryRoot: string
  /** 实际使用的源目录（工作组的目录里与 repositoryRoot 对应的那一条）。 */
  readonly source: string
}

/** 多选迁移结果。 */
export interface WorktreeManyResult {
  /** 主检出：没有主检出时为 null；只追加附加检出不会清掉已有主检出。 */
  readonly primary: WorktreeIntoResult | null
  /** 本次进入的那条检出（批量时是第一条成功的）；回执用它说清进了哪里。 */
  readonly entered: WorktreeIntoResult
  /** 记录里的附加检出（本次进入的是附加检出时含它）。 */
  readonly extras: readonly WorktreeDirBuilt[]
  /** 建失败的仓库（部分成功时随结果带回，不抛出）。 */
  readonly failures: readonly { readonly source: string; readonly message: string }[]
  /** 非失败但需要提示的情况（如检出席位被其它会话共享）。 */
  readonly warnings: readonly string[]
  /**
   * 本次进入是否动了会话 cwd（源目录是主目录）：回执据此区分「已迁移」与「已登记为附加检出」。
   */
  readonly becamePrimary?: boolean
}

/** 一条已建成的附加检出（多选时除主检出之外的仓库在池里各自一条）。 */
export interface WorktreeDirBuilt {
  readonly path: string
  readonly branch: string
  readonly source: string
}

/** 解析好的迁移目标：会话 id、活着的 Agent、会话对象。 */
export interface WorktreeTarget {
  readonly sessionId: string
  readonly agent: unknown
  readonly session: SessionLike
  /** 目标就是调用方自己：它本来就处在自己的轮次里，不算「正在运行」。 */
  readonly self: boolean
}

/** 两个路径是否同一个目录（win32 大小写与分隔符归一）。 */
function samePath(left: string, right: string): boolean {
  return insideDirectory(left, right) && insideDirectory(right, left)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 运行中的会话拒绝迁移：换目录会让在跑轮次的相对路径假设失效。 */
function assertIdle(status: string | undefined): void {
  if (status === 'running') {
    throw fail('目标会话正在运行；等它空闲后再迁移（或先让它结束当前轮次）', 'WORKTREE_TARGET_BUSY')
  }
}

/** 路径比较键：分隔符归一、win32 忽略大小写。 */
function normalizeKey(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * win32 下每次 git 调用都带 `core.longpaths`：检出池目录叠上深层包路径很容易越过
 * Windows 的 260 字符上限，而 `core.longpaths` 是 git 自己的开关，不能指望用户机器
 * 的全局配置已经打开。
 */
const LONG_PATH_ARGS: readonly string[] = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []

/** 一条 git 错误的原因归类：`error: unable to create file X: Filename too long` → `Filename too long`。 */
function gitFailureReason(line: string): string {
  const reason = line.slice(line.lastIndexOf(': ') < 0 ? 0 : line.lastIndexOf(': ') + 2).trim()
  return reason === '' ? line.replace(/^error:\s*/, '') : reason
}

/** 常见失败对应的下一步；只说用户能做的动作。 */
function gitFailureHint(output: string): string | undefined {
  if (/Filename too long/i.test(output)) {
    return 'Windows 路径超 260：本插件已带 core.longpaths=true，仍失败就把检出池目录改短（配置里的工作树池目录）或缩短分支名'
  }
  if (/Could not reset index file/i.test(output)) return '检出不完整，已回滚'
  if (/Access is denied|Permission denied|being used by another process/i.test(output)) {
    return '目标文件被占用（IDE、杀毒或另一个进程），关掉占用后重试'
  }
  if (/already exists/i.test(output)) return '检出目录已被占用，先处理该目录再重试'
  if (/not a git repository/i.test(output)) return '目录不是 Git 仓库，检查源目录路径'
  return undefined
}

/**
 * 把 git 的失败输出压成一段可读摘要：进度行与 `warning:` 丢掉，保留 `fatal:`、首个
 * `error:` 原文与同类错误计数，并按常见原因附一句修复动作。
 *
 * `reset --hard` 在大仓库上失败时 stderr 可能有几百行（每个超长文件一条 error、外加
 * 满屏 `Updating files: x%`），原样透传既淹没有用信息，也白占上下文。
 * @param error - execFile 的失败对象（message 含完整 stderr）。
 * @returns 摘要文本；不是 git 输出形状的错误原样返回。
 */
export function describeGitFailure(error: unknown): string {
  const raw = messageOf(error)
  if (!/^Command failed:/m.test(raw) && !/^(?:fatal|error):/m.test(raw)) return raw
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(line => line !== '')
  const fatal = lines.filter(line => line.startsWith('fatal:'))
  const errors = lines.filter(line => line.startsWith('error:'))
  // 超时被杀时 stderr 往往只有半截进度行：不说明原因，模型只会看到一句「Command failed」。
  const killedNote = typeof error === 'object' && error !== null && (error as { killed?: unknown }).killed === true
    ? 'git 进程被终止（超时或被杀）；大仓库首次检出可能更久，可重试'
    : undefined
  if (fatal.length === 0 && errors.length === 0) {
    const head = raw.length > 240 ? `${raw.slice(0, 240)}…` : raw
    return killedNote === undefined ? head : `${head}；${killedNote}`
  }
  const parts: string[] = []
  if (fatal.length > 0) parts.push(fatal[fatal.length - 1]!)
  if (errors.length > 0) {
    const reasons = new Map<string, number>()
    for (const line of errors) {
      const reason = gitFailureReason(line)
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1)
    }
    const ranked = [...reasons.entries()].sort((left, right) => right[1] - left[1]).slice(0, 3)
    parts.push(`error ${errors.length} 处：${ranked.map(([reason, count]) => count === 1 ? reason : `${reason}（${count} 处）`).join('；')}`)
    const first = errors[0]!
    parts.push(`首个：${first.length > 160 ? `${first.slice(0, 160)}…` : first}`)
  }
  const hint = gitFailureHint(`${fatal.join('\n')}\n${errors.join('\n')}`)
  if (hint !== undefined) parts.push(hint)
  if (killedNote !== undefined) parts.push(killedNote)
  return parts.join('；')
}

/** 跑一条 git 命令并取完整 stdout；失败时 reject（message 是过滤后的摘要，不是 stderr 原文）。 */
function git(
  directory: string,
  args: readonly string[],
  options: { readonly timeout?: number; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', directory, ...LONG_PATH_ARGS, ...args], {
      encoding: 'utf8',
      timeout: options.timeout ?? 10_000,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      ...options.env === undefined ? {} : { env: { ...process.env, ...options.env } },
    }, (error, stdout) => {
      if (error !== null) reject(new Error(describeGitFailure(error)))
      else resolve(stdout)
    })
  })
}

/** 跑一条只读 git 命令并去掉行尾；失败返回 undefined（目录不是仓库等）。 */
async function gitLine(directory: string, args: readonly string[]): Promise<string | undefined> {
  try {
    const line = (await git(directory, args, { timeout: 3_000 })).split(/\r?\n/)[0]?.trim() ?? ''
    return line === '' ? undefined : line
  } catch {
    return undefined
  }
}

/** 跑一条只读 git 命令取完整 stdout；失败返回 undefined。 */
async function gitOutput(directory: string, args: readonly string[]): Promise<string | undefined> {
  try {
    return await git(directory, args, { timeout: 5_000 })
  } catch {
    return undefined
  }
}

/**
 * 跑一条会改变状态的 git 命令；失败抛错（调用方按单仓库失败收集）。
 * hooks 与 fsmonitor 一律禁用：建检出、清检出是本插件的机械动作，不该触发用户的钩子。
 */
function gitChange(directory: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return git(directory, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    // 大仓库首次检出可能很久；单条命令给 5 分钟。
    timeout: 300_000,
    env,
  })
}

/**
 * 有限并发地跑一批异步任务，结果顺序与输入一致。
 * @param items - 输入。
 * @param limit - 同时在途的上限。
 * @param task - 单项任务。
 */
async function mapLimited<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await task(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return results
}

/** 目录所在仓库根；不是仓库时为 undefined。 */
async function repositoryRootOf(directory: string): Promise<string | undefined> {
  return await gitLine(directory, ['rev-parse', '--show-toplevel'])
}

/** 目录当前的 git 分支；游离 HEAD 时返回提交短号，不是仓库时为 undefined。 */
async function currentBranchOf(directory: string): Promise<string | undefined> {
  const branch = await gitLine(directory, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch === undefined) return undefined
  return branch === 'HEAD' ? gitLine(directory, ['rev-parse', '--short', 'HEAD']) : branch
}

/** 本地是否已有该分支（`rev-parse --verify` 有输出即存在）。 */
async function localBranchExists(directory: string, branch: string): Promise<boolean> {
  return await gitLine(directory, ['rev-parse', '--verify', `refs/heads/${branch}`]) !== undefined
}

/** 一条目录的仓库探测结果；不是仓库时两项都为 undefined。 */
interface RepoProbe {
  readonly repositoryRoot: string | undefined
  readonly branch: string | undefined
}

async function probeRepo(directory: string): Promise<RepoProbe> {
  const [repositoryRoot, branch] = await Promise.all([repositoryRootOf(directory), currentBranchOf(directory)])
  return { repositoryRoot, branch }
}

/**
 * 读仓库里配置的 filter 驱动并在本命令里全部禁用：不让 clean/smudge/process 在检出时
 * 跑起来，慢或失败都不该拖住迁移。
 * @param repositoryRoot - 仓库根目录。
 * @returns `GIT_CONFIG_*` 环境变量。
 */
async function filterOverrides(repositoryRoot: string): Promise<NodeJS.ProcessEnv> {
  const configured = await gitOutput(repositoryRoot, ['config', '--null', '--name-only', '--get-regexp', '^filter\\.'])
  const drivers = new Set<string>()
  for (const key of configured?.split('\0') ?? []) {
    if (!key.startsWith('filter.')) continue
    const separator = key.lastIndexOf('.')
    const attribute = key.slice(separator + 1)
    if (separator > 'filter.'.length && ['clean', 'smudge', 'process', 'required'].includes(attribute)) {
      drivers.add(key.slice('filter.'.length, separator))
    }
  }
  const overrides: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: String(drivers.size * 4) }
  let index = 0
  for (const driver of drivers) {
    for (const attribute of ['clean', 'smudge', 'process', 'required']) {
      overrides[`GIT_CONFIG_KEY_${index}`] = `filter.${driver}.${attribute}`
      overrides[`GIT_CONFIG_VALUE_${index}`] = attribute === 'required' ? 'false' : ''
      index += 1
    }
  }
  return overrides
}

/**
 * 分支名格式校验（与仓库无关）：`git check-ref-format` 为权威判据，另拒以 `-` 开头、
 * 单独的 `@`、形似已 URL 编码的 `%XX` 序列（防外部预编码导致双重编码）。
 * @param name - 原始分支名（由调用方原样传入，工具内统一编码）。
 */
async function assertValidBranchName(name: string): Promise<void> {
  const invalid = (reason: string): never => {
    throw fail(`分支名不合法：${name}（${reason}）；请传原始分支名，不要预先 URL 编码`, 'WORKTREE_INVALID_BRANCH')
  }
  if (name === '' || name.trim() !== name) invalid('分支名为空或含首尾空白')
  if (name.startsWith('-')) invalid('以 - 开头会被 git 当作选项')
  if (name === '@') invalid('@ 是保留引用，不能作分支名')
  if (/%[0-9a-fA-F]{2}/.test(name)) invalid('疑似已 URL 编码（%XX 序列），请传原始分支名')
  // 校验与任何仓库、任何会话工作目录都无关：给一个必然存在的临时目录当 cwd，
  // 别让 Host 进程的当前目录（可能已被删/不可用）影响判定。
  const valid = await gitLine(tmpdir(), ['check-ref-format', '--branch', name]) !== undefined
  if (!valid) invalid('不符合 git 分支名规则')
  if (checkoutDirectoryName(name).length > 180) invalid('编码后的检出目录名过长')
}

/**
 * 该分支已被工作树检出的全部位置（池内预期路径的判定在调用方）。
 *
 * 一个分支同时只能在一个工作树里被检出。源仓库根自己检出该分支不算工作树检出、
 * 也不在此列（调用方按「分支已存在且无池内检出 → 建新检出」处理，见预检）。
 * @param repositoryRoot - 源仓库根。
 * @param branch - 分支名。
 * @returns 检出目录列表（可能为空）。
 */
async function checkoutsOfBranch(repositoryRoot: string, branch: string): Promise<string[]> {
  // `-z`：每条记录以 NUL 结尾、路径原样输出，不靠换行切分（路径含换行时按行解析会把一条
  // 记录劈开）。条目之间是一个空的 NUL 字段，解析到它就结算上一条。
  const output = await gitOutput(repositoryRoot, ['worktree', 'list', '--porcelain', '-z'])
  if (output === undefined) return []
  const found: string[] = []
  let path: string | undefined
  let currentBranch: string | undefined
  const flush = (): void => {
    if (path !== undefined && currentBranch === `refs/heads/${branch}`
      && !samePath(path, repositoryRoot) && existsSync(path)) {
      found.push(path)
    }
    path = undefined
    currentBranch = undefined
  }
  for (const field of output.split('\0')) {
    if (field === '') {
      flush()
      continue
    }
    const line = field.endsWith('\r') ? field.slice(0, -1) : field
    if (line.startsWith('worktree ')) {
      // 万一某版 git 省掉条目间的空字段，下一条 `worktree ` 行到来时也要先结算上一条。
      if (path !== undefined) flush()
      path = line.slice('worktree '.length)
    } else if (line.startsWith('branch ')) {
      currentBranch = line.slice('branch '.length).trim()
    }
  }
  flush()
  return found
}

/**
 * 源仓库的检出池目录：按插件配置的相对路径取，不存在就建，并写一条自忽略。
 * @param host - 宿主面（读池目录配置）。
 * @param repositoryRoot - 源仓库根。
 * @returns 池目录绝对路径。
 */
function poolFor(host: WorktreeHost, repositoryRoot: string): string {
  const pool = join(repositoryRoot, host.worktreeDirectoryOf())
  mkdirSync(pool, { recursive: true })
  // 池自忽略：worktree 目录不污染源仓库的 git status。
  const ignore = join(pool, '.gitignore')
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n', 'utf8')
  return pool
}

/** 某分支在源仓库池内预期的检出路径（只拼路径、不建目录；预检与建检出共用同一口径）。 */
function poolTargetFor(host: WorktreeHost, repositoryRoot: string, branch: string): string {
  return join(repositoryRoot, host.worktreeDirectoryOf(), checkoutDirectoryName(branch))
}

/**
 * 在指定目录检出一条已存在的分支（工具不建分支、不选基准）。
 *
 * 目标目录由调用方定：主检出落进池、子仓库落进父检出的同一相对路径。hooks 与 filter
 * 一律禁用（检出时不跑 clean/smudge/process）。
 * @param source - 源仓库里的任意目录。
 * @param target - 检出目录（必须不存在）。
 * @param branch - 分支名（须事先存在）。
 * @returns 检出的路径、分支、基准与仓库根。
 */
async function checkoutAt(source: string, target: string, branch: string): Promise<CreatedWorktree> {
  const repositoryRoot = await repositoryRootOf(source)
  if (repositoryRoot === undefined) throw new Error(`源目录不是 Git 仓库：${source}`)
  // 目标位于父检出里时父目录已在（父检出就是它）；git 只要求目标本身不存在或为空目录。
  mkdirSync(dirname(target), { recursive: true })
  if (existsSync(target)) throw new Error(`检出目录已存在：${target}`)
  const baseCommit = await gitLine(source, ['rev-parse', `refs/heads/${branch}^{commit}`])
  if (baseCommit === undefined) throw new Error(`读不到分支 ${branch} 的提交`)
  const env = await filterOverrides(repositoryRoot)
  const addArgs = ['--work-tree', repositoryRoot, 'worktree', 'add', '--no-checkout', '--', target, branch]
  try {
    await gitChange(repositoryRoot, addArgs, env)
  } catch (first) {
    // 检出目录被外部删掉后，git 里可能还留着悬空登记；prune 一次再重试，仍失败报最初那条。
    await gitChange(repositoryRoot, ['worktree', 'prune'], env).catch(() => undefined)
    try {
      await gitChange(repositoryRoot, addArgs, env)
    } catch {
      throw first
    }
  }
  try {
    await gitChange(target, ['--work-tree', target, 'reset', '--hard', '--no-recurse-submodules', baseCommit], env)
  } catch (error) {
    // 检出一半（worktree 已登记、文件不全）是最坏的状态：下一次 enter 会把它当成
    // 「已有检出」直接切回，模型在一个缺文件的目录里工作。尝试移除这次的检出，
    // 回滚失败时保留原始错误并提示手工清理路径。
    let rolledBack = true
    await gitChange(repositoryRoot, ['worktree', 'remove', '--force', '--', target], env)
      .catch(() => { rolledBack = false })
    await gitChange(repositoryRoot, ['worktree', 'prune'], env).catch(() => undefined)
    if (!rolledBack) {
      throw new Error(`${messageOf(error)}；且回滚失败，请手动删除 ${target} 后重试`)
    }
    throw error
  }
  return { path: target, branch, baseCommit, repositoryRoot }
}

/**
 * 目录名里必须转义的字符：路径分隔符、Windows 保留字符、控制字符，以及 `%` 本身
 * （不转义就与转义序列的写法混淆，目录名不可逆）。中文与其余 Unicode 原样保留：
 * 一个汉字只占一个字符，编成 `%E5%B0%8F` 那种反而让路径更长、更难读。
 * @param char - 单个字符（非代理对）。
 */
function mustEscapeDirectoryChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  if (code < 0x20 || code === 0x7f) return true
  return char === '/' || char === '\\' || char === '%' || char === ':'
    || char === '*' || char === '?' || char === '"' || char === '<' || char === '>' || char === '|'
}

/**
 * 单个待转义 ASCII 字符 → `%XX`：不能直接用 `encodeURIComponent`，它不转义 `*` 和 `.`，
 * 在 Windows 上这两类字符（含末尾点）做不了合法目录名。
 */
function escapeDirectoryChar(char: string): string {
  const code = char.codePointAt(0) ?? 0
  return `%${code.toString(16).toUpperCase().padStart(2, '0')}`
}

/**
 * 分支名 → 池里的检出目录名（单段、可逆）。
 *
 * 分支名里的 `/` 是层级分隔符：直接当目录会嵌套，还可能和同名父分支抢位置（git 自己
 * 也不允许同时存在 `feature` 与 `feature/x` 两个分支）。所以对分隔符与 Windows 非法
 * 字符做百分号转义、其余字符（含中文）保留，整个分支名落成一个目录段。
 * Windows 的保留设备名（CON/NUL/COM1…）不是非法字符但做不了目录，加 `~` 前缀避开
 * （`~` 不允许出现在分支名里，不会与别的分支撞名）。
 *
 * 已知限制：win32 文件系统不区分大小写，`Feature/x` 与 `feature/x` 会落到同一个目录。
 * @param branch - 分支名。
 * @returns 能直接做目录名的单段字符串。
 */
export function checkoutDirectoryName(branch: string): string {
  const encoded = [...branch]
    .map(char => mustEscapeDirectoryChar(char) ? escapeDirectoryChar(char) : char)
    .join('')
  // 结尾的点与空格在 Windows 上是不可用的目录名；分支名本身被 git 规则禁掉，
  // 统一转义一次做兜底（正常分支不会走到这里）。
  const trimmed = encoded.replace(/[. ]+$/, match => match.replaceAll('.', '%2E').replaceAll(' ', '%20'))
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(trimmed) ? `~${trimmed}` : trimmed
}

/** 预检通过的一条迁移计划（只读探查产物；执行阶段不再探查）。 */
interface WorktreePlan {
  /** 工作组里被选中的那条源目录。 */
  readonly source: string
  /** 源仓库根。 */
  readonly repositoryRoot: string
  /** 检出将落入的目录（池内预期路径）；已有池内检出时不用它。 */
  readonly targetPath: string
  /** 实际使用的检出路径：已有池内检出时是它的实际路径（可能是历史命名规则的目录名）。 */
  readonly path: string
  /** 池内是否已有该分支的检出（有则直接切回，不再建）。 */
  readonly existing: boolean
}

/**
 * 对一条源目录做迁移前预检（全部只读，不建池、不写任何文件）：
 * 分支须在该仓已存在；已有工作树检出必须直接位于池目录下（目录名按当前或历史命名规则都认）；
 * 无检出时校验池内目标未被占用。任一不过抛带错误码的错，消息给出定位。
 * @param host - 宿主面（池目录口径）。
 * @param source - 选中的源目录。
 * @param branch - 原始分支名。
 */
async function planCheckout(
  host: WorktreeHost,
  source: string,
  branch: string,
): Promise<WorktreePlan> {
  const repositoryRoot = await repositoryRootOf(source)
  if (repositoryRoot === undefined) {
    throw fail(`源目录不是 Git 仓库：${source}`, 'WORKTREE_INVALID_BRANCH')
  }
  const targetPath = poolTargetFor(host, repositoryRoot, branch)
  if (!(await localBranchExists(source, branch))) {
    throw fail(
      `仓库 ${repositoryRoot} 里没有分支 ${branch}；请先在该仓库建好同名分支再调用（工具不建分支、不选基准）`,
      'WORKTREE_BRANCH_NOT_FOUND',
    )
  }
  const pool = join(repositoryRoot, host.worktreeDirectoryOf())
  const checkouts = await checkoutsOfBranch(repositoryRoot, branch)
  // 池内 = 直接位于池目录下。目录名可能是旧版本命名规则算出来的（历史检出），
  // 所以按「父目录就是池」判定，而不是要求它等于当前规则算出的 targetPath。
  const inPool = checkouts.find(path => samePath(dirname(path), pool))
  if (checkouts.length > 0 && inPool === undefined) {
    throw fail(
      `分支 ${branch} 的检出在池外位置 ${checkouts.join('、')}，不在本工具的池目录 ${pool}；按非本工具创建处理，不切换、不新建（请先处理那个检出，或改用它的路径开发）`,
      'WORKTREE_CHECKOUT_OUTSIDE_POOL',
    )
  }
  if (inPool === undefined && existsSync(targetPath)) {
    throw fail(
      `池内目标路径已被占用：${targetPath}（不是该分支的检出）；请先处理那个目录`,
      'WORKTREE_INVALID_BRANCH',
    )
  }
  return { source, repositoryRoot, targetPath, path: inPool ?? targetPath, existing: inPool !== undefined }
}

/**
 * 按计划建/切回一条检出。`existing` 为真时检出已在池内，只取提交；
 * 为假时在池内新建（建池目录与自忽略一并在此完成）。
 * @param host - 宿主面（池目录口径）。
 * @param plan - 预检计划。
 * @param branch - 分支名。
 */
async function buildFromPlan(
  host: WorktreeHost,
  plan: WorktreePlan,
  branch: string,
): Promise<CreatedWorktree> {
  if (plan.existing) {
    const baseCommit = await gitLine(plan.path, ['rev-parse', 'HEAD']) ?? ''
    return { path: plan.path, branch, baseCommit, repositoryRoot: plan.repositoryRoot }
  }
  poolFor(host, plan.repositoryRoot)
  return await checkoutAt(plan.source, plan.path, branch)
}

/**
 * 解析迁移目标。调用方会话直接用 `exec.agent`；其他会话先看宿主内存里的 Agent，
 * 冷会话再经 `sessionController.resolveAgent` 恢复（与 `session_send` 同一路径）。
 * @param host - 装配注入的宿主面。
 * @param sessionId - 目标会话。
 * @param exec - 工具执行上下文（可能是调用方自己）。
 * @returns 会话、Agent 与会话对象。
 */
export async function resolveWorktreeTarget(
  host: WorktreeHost,
  sessionId: string,
  exec?: ToolExecution,
): Promise<WorktreeTarget> {
  const caller = exec?.agent
  if (caller?.session !== undefined && caller?.session !== null && caller.session.id === sessionId) {
    return { sessionId, agent: caller, session: caller.session, self: true }
  }
  const agents = host.get('agents') as AgentsLike | undefined
  const live = agents?.get?.(sessionId)
  if (live?.session !== undefined && live?.session !== null) {
    assertIdle(live.status)
    return { sessionId, agent: live, session: live.session, self: false }
  }
  const controller = host.get('sessionController') as SessionControllerLike | undefined
  const resolved = await controller?.resolveAgent?.(sessionId) as
    | { agent?: { session?: SessionLike | null; status?: string } | null; error?: { message?: string } }
    | undefined
  const agent = resolved?.agent
  if (agent?.session === undefined || agent?.session === null) {
    const reason = resolved?.error?.message
    throw fail(
      `会话不存在或无法恢复：${sessionId}${reason === undefined ? '' : `（${reason}）`}`,
      'WORKTREE_SESSION_NOT_FOUND',
    )
  }
  assertIdle(agent.status)
  return { sessionId, agent, session: agent.session, self: false }
}

/**
 * 该会话可用的源目录：绑定工作组时是工作组的目录；未绑定时是会话所属工作区（主目录）。
 *
 * 候选集合与「会话当前工作目录」无关：这个工具按目录工作，cwd 只是工具读写相对路径的
 * 基准，不参与「这次要动哪个仓库」的判定。未绑定、读不到工作区且会话头没有 cwd
 * 时返回空表，不允许用任意路径补入候选。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param session - 会话对象（读会话头 cwd 兜底）。
 * @returns 可选的源目录（未绑定且判定不到时为空）。
 */
function candidateDirs(host: WorktreeHost, sessionId: string, session: SessionLike | undefined): readonly string[] {
  const dirs = host.groupDirsOf(sessionId)
  if (dirs !== undefined && dirs.length > 0) return dirs
  const primary = host.primaryDirOf(sessionId, session)
  return primary === undefined ? [] : [primary]
}

/** 单源与批量都只接收候选中的绝对目录，不能让 samePath 把相对输入按 Host 进程的 cwd 补全。 */
function matchSource(dirs: readonly string[], requested: string): string {
  const match = isAbsolutePath(requested) ? dirs.find(dir => samePath(dir, requested)) : undefined
  if (match === undefined) {
    throw fail(
      `源目录不在该会话可用的目录里：${requested}；可用目录：${dirs.join('、')}`,
      'WORKTREE_SOURCE_NOT_IN_GROUP',
    )
  }
  return match
}

/**
 * 单源工具的源目录解析（一次负责一个目录）：
 * 显式 `source` 必须落在候选目录集合里；省略时取**主目录**（绑定工作组时是绑定记录里
 * 的会话主目录，未绑定时是会话工作区）。
 *
 * 省略时不再按「cwd 落在哪条目录下」推断：那样会让同一个调用随会话当前目录漂移，
 * 而这个工具的目标只由目录集合与主目录决定。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param session - 会话对象（主目录兜底）。
 * @param requested - 调用方给的源目录绝对路径；省略为 undefined。
 * @returns 选中的源目录（候选集合里的一条原样路径）。
 */
function resolveSingleSource(
  host: WorktreeHost,
  sessionId: string,
  session: SessionLike | undefined,
  requested: string | undefined,
): string {
  const dirs = candidateDirs(host, sessionId, session)
  const source = requested ?? host.primaryDirOf(sessionId, session)
  if (source === undefined) {
    throw fail('判定不到会话主目录，请检查工作组绑定、所属工作区与会话头目录', 'WORKTREE_INVALID_ARGS')
  }
  return matchSource(dirs, source)
}

/**
 * 省略 `source` 时的默认源目录。
 *
 * 绑定工作组：**组里每个 Git 仓库目录都建一条**（同一个分支），子仓库随各自父检出自动
 * 跟随，非 Git 目录跳过；未绑定：会话主目录（所属工作区，再退会话头 cwd）。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param session - 会话对象（读会话头 cwd 兜底）。
 * @param dirs - 该会话可用的目录集合。
 * @returns 默认源目录（未绑定且判定不到时为空）。
 */
async function defaultSources(
  host: WorktreeHost,
  sessionId: string,
  session: SessionLike | undefined,
  dirs: readonly string[],
): Promise<readonly string[]> {
  const entries = host.groupEntriesOf(sessionId)
  if (entries === undefined || entries.length === 0) {
    const primary = host.primaryDirOf(sessionId, session)
    return primary === undefined ? [] : [primary]
  }
  const isRepo = await mapLimited(dirs, PROBE_CONCURRENCY, async dir => await repositoryRootOf(dir) !== undefined)
  const repos = dirs.filter((_, index) => isRepo[index] === true)
  if (repos.length === 0) {
    throw fail(`工作组里没有 Git 仓库目录：${dirs.join('、')}`, 'WORKTREE_NO_REPO')
  }
  return repos
}

/**
 * 校验一次建检出请求的源目录（还没有任何 git 写动作）：必须落在候选目录里，同一仓库只留
 * 一条，不同仓库的父子目录不能同时选，主目录优先排前。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param session - 会话对象（主目录兜底）。
 * @param requested - 请求里的源目录（空数组表示取默认源目录）。
 * @returns 排好序、去重后的源目录。
 */
async function pickSources(
  host: WorktreeHost,
  sessionId: string,
  session: SessionLike | undefined,
  requested: readonly string[],
): Promise<string[]> {
  const dirs = candidateDirs(host, sessionId, session)
  const rootPath = host.primaryDirOf(sessionId, session)
  const wanted = requested.length === 0 ? await defaultSources(host, sessionId, session, dirs) : [...requested]
  const sources: string[] = []
  for (const source of wanted) {
    const match = matchSource(dirs, source)
    if (!sources.some(existing => samePath(existing, match))) sources.push(match)
  }
  // 配置首项只是默认值；会话主目录可能排在后面，同仓去重也必须优先留它。
  sources.sort((left, right) => {
    const leftRoot = rootPath !== undefined && samePath(left, rootPath) ? 0 : 1
    const rightRoot = rootPath !== undefined && samePath(right, rootPath) ? 0 : 1
    return leftRoot - rightRoot
  })
  // 同一仓库的多条目录（主目录与它的子目录各登记了别名）只建一条：一个分支只能被一个
  // 工作树检出。留主目录那条（它的检出才会切 cwd），否则留排序后的第一条。
  // 必须排在重叠检查之前：同一仓库的「父目录 + 子目录」不是两个仓库，不该报重叠。
  const keeper = new Map<string, string>()
  for (const source of sources) {
    const root = await repositoryRootOf(source)
    const key = root === undefined ? `dir:${normalizeKey(source)}` : normalizeKey(root)
    const current = keeper.get(key)
    const sourceIsRoot = rootPath !== undefined && samePath(source, rootPath)
    if (current === undefined || (sourceIsRoot && !(rootPath !== undefined && samePath(current, rootPath)))) {
      keeper.set(key, source)
    }
  }
  const unique = sources.filter(source => [...keeper.values()].some(one => samePath(one, source)))

  // 不同仓库的父子目录同时选中：子仓库会随父检出一并建出，两条重叠检出会争同一个相对路径。
  for (const outer of unique) {
    for (const inner of unique) {
      if (samePath(inner, outer) || !insideDirectory(inner, outer)) continue
      throw fail(
        `${inner} 位于 ${outer} 之下：子仓库会随父检出一并检出，只选父目录即可`,
        'WORKTREE_OVERLAP',
      )
    }
  }
  return unique
}

/**
 * 解析并预检一次批量请求（HTTP 创建动作与 `session_create` 的内部批量）：先把所选源
 * 目录全部预检完（名字、分支存在、池内位置），任一不过整体抛错、不建一半。
 * @param host - 宿主面。
 * @param target - 会话与它的 Agent。
 * @param request - 选中的源目录与原始分支名（`sources` 为空表示组内全部 Git 仓库）。
 * @returns 准备好的参数（含逐源计划）。
 */
async function prepareWorktree(
  host: WorktreeHost,
  target: WorktreeTarget,
  request: WorktreeManyRequest,
): Promise<{ readonly sources: readonly string[]; readonly plans: readonly WorktreePlan[] }> {
  await assertValidBranchName(request.name)
  const sources = await pickSources(host, target.sessionId, target.session, request.sources)
  if (sources.length === 0) {
    throw fail('判定不到可用源目录，请检查工作组绑定、所属工作区与会话头目录', 'WORKTREE_INVALID_ARGS')
  }
  const plans: WorktreePlan[] = []
  for (const source of sources) {
    plans.push(await planCheckout(host, source, request.name))
  }
  return { sources, plans }
}

/**
 * 子仓库跟随失败的定位句：说清哪个仓、哪个父源、哪个分支、哪个阶段。
 * @param childPath - 子仓库绝对目录。
 * @param parentSource - 父源目录。
 * @param branch - 父检出的分支名。
 * @param stage - 失败阶段（分支不存在 / 检出失败等）。
 * @param detail - git 原文或附加说明。
 */
function childFailureMessage(childPath: string, parentSource: string, branch: string, stage: string, detail: string): string {
  return `子仓库未建：${childPath}（父 ${parentSource}，分支 ${branch}）——${stage}；${detail}`
}

/** 一条进入结果（单源 enter 与批量内部循环共用）。 */
interface WorktreeEnterOutcome {
  /** 本次进入的那条检出（主检出或附加检出）。 */
  readonly entered: WorktreeIntoResult
  /** 本次是否把会话 cwd 切进了检出（只有源目录是主目录时才为 true）。 */
  readonly becamePrimary: boolean
  readonly failures: Array<{ readonly source: string; readonly message: string }>
  readonly warnings: readonly string[]
}

/**
 * 同一个源目录已有别的分支的检出时拒绝：同一目录换分支须先 exit。
 *
 * 不同源目录允许各自的分支名（多仓库项目里 server 用 `dev/…`、admin 用 `feature/…`
 * 是常态），它们的检出分开登记，互不覆盖；只有主目录那条决定会话 cwd。
 *
 * 必须在任何 git 写动作之前调用——建完再拒会留下一个没人认领的池内检出。
 * @param prior - 该会话已有的 worktree 记录。
 * @param source - 本次要进入的源目录。
 * @param branch - 本次要进入的分支。
 */
function assertBranchMatches(prior: WorkspaceWorktreeRecord | undefined, source: string, branch: string): void {
  if (prior === undefined) return
  const existing = [
    ...prior.primary === null ? [] : [prior.primary],
    ...prior.extras,
  ].find(entry => samePath(entry.source, source))
  if (existing === undefined || existing.branch === branch) return
  throw fail(
    `源目录 ${source} 已有分支 ${existing.branch} 的检出 ${existing.path}；同一目录换分支须先 exit 切回源目录再 enter`,
    'WORKTREE_ALREADY_IN',
  )
}

/**
 * 把一条已建/已切回的检出并进会话记录：主目录的检出成为主检出（决定会话 cwd），
 * 其余源目录的检出进附加项（进可写根与 `@` 补全，不动 cwd）。
 * 主目录换了之后再进入，新主检出接管 cwd，旧主检出降为附加项（它的检出目录还在）。
 *
 * 分支一致性由 {@link assertBranchMatches} 在写动作前保证，这里不再重复判定。
 * @param host - 宿主面（记录读写）。
 * @param target - 迁移目标。
 * @param entry - 本次进入的检出（源目录 + 检出路径 + 分支）。
 * @param primary - 本次进入的是否主目录（决定它成为主检出还是附加项）。
 */
function recordEnter(
  host: WorktreeHost,
  target: WorktreeTarget,
  entry: { readonly source: string; readonly path: string; readonly branch: string },
  primary: boolean,
): void {
  const existing = host.worktreeOf(target.sessionId)
  const checkout = { path: entry.path, branch: entry.branch, source: entry.source }
  if (existing === undefined) {
    host.recordWorktree(target.sessionId, {
      primary: primary ? checkout : null,
      createdAt: new Date().toISOString(),
      extras: primary ? [] : [checkout],
    })
    return
  }
  const others = existing.extras.filter(extra => !samePath(extra.source, entry.source))
  if (!primary) {
    // 同源同检出已在记录里：幂等，不重写。
    const all = [...existing.primary === null ? [] : [existing.primary], ...existing.extras]
    if (all.some(item => samePath(item.source, entry.source) && samePath(item.path, entry.path))) return
    host.recordWorktree(target.sessionId, { ...existing, extras: [...others, checkout] })
    return
  }
  // 同源同检出已是主检出、也没有要并进来的同源附加项：幂等，不重写。
  if (existing.primary !== null && samePath(existing.primary.source, entry.source)
    && samePath(existing.primary.path, entry.path) && others.length === existing.extras.length) return
  // 新主检出顶替旧主检出。旧主检出只会和本次的源目录不同（主目录被改过、或改绑了工作组），
  // 它的检出目录还在：降为附加项——丢了记录它就既不进可写根、归档时也没人清。
  const demoted = existing.primary === null || samePath(existing.primary.source, entry.source)
    ? []
    : [existing.primary]
  host.recordWorktree(target.sessionId, { ...existing, primary: checkout, extras: [...demoted, ...others] })
}

/**
 * 新建检出的构建依赖提示：检出只带 git 跟踪的文件，`node_modules`/`target` 这类
 * 产物不会跟过来。只提示一次（新建时），不替用户安装。
 * @param checkout - 检出目录。
 * @returns 提示句（没有可提示的内容时为空数组）。
 */
function dependencyHints(checkout: string): string[] {
  const hints: string[] = []
  if (existsSync(join(checkout, 'package.json')) && !existsSync(join(checkout, 'node_modules'))) {
    hints.push('检出里没有 node_modules（首次构建前先安装依赖）')
  }
  const buildFile = existsSync(join(checkout, 'pom.xml')) || existsSync(join(checkout, 'build.gradle'))
  if (buildFile && !existsSync(join(checkout, 'target')) && !existsSync(join(checkout, 'build'))) {
    hints.push('检出里没有构建产物（target/build，首次编译前先构建）')
  }
  if (existsSync(join(checkout, 'requirements.txt')) && !existsSync(join(checkout, '.venv')) && !existsSync(join(checkout, 'venv'))) {
    hints.push('检出里没有虚拟环境（.venv/venv，首次运行前先建一个）')
  }
  return hints
}

/**
 * 进入一条已预检的源目录（单源与批量共用）：按计划建/切回检出、补子仓库、
 * 并进记录；只有主目录的检出会切 cwd，其余源目录只登记附加项、不动 cwd。
 * @param host - 宿主面。
 * @param target - 迁移目标。
 * @param plan - 预检计划。
 * @param branch - 原始分支名。
 * @param skipChildren - 已单独建过检出的源目录键集合（子仓库跟随跳过）。
 * @param signal - 取消。
 */
async function enterOne(
  host: WorktreeHost,
  target: WorktreeTarget,
  plan: WorktreePlan,
  branch: string,
  skipChildren: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<WorktreeEnterOutcome> {
  signal?.throwIfAborted()
  const failures: Array<{ source: string; message: string }> = []
  const warnings: string[] = []
  // 同一源目录已有别的分支时先拒（建检出前判，避免留下一个没人认领的池内检出）。
  const prior = host.worktreeOf(target.sessionId)
  assertBranchMatches(prior, plan.source, branch)
  const created = await buildFromPlan(host, plan, branch)
  const entry: WorktreeIntoResult = { ...created, source: plan.source }
  // 共享同一份检出时提示而不是硬拒绝（恢复旧会话、临时接手都是合理用法）。
  const owners = host.worktreeOwnersOf(created.path).filter(owner => owner !== target.sessionId)
  if (owners.length > 0) {
    warnings.push(`检出 ${created.path} 同时被会话 ${owners.join('、')} 使用（共享同一份工作区文件）`)
  }
  // 子仓库与依赖提示只在这次新建检出时处理：既有检出首次创建时已补过子仓库
  // （否则会报「目录已存在」），依赖状态也不是每次进入都值得再说一遍。
  if (!plan.existing) {
    await checkoutChildren(plan.source, created.path, branch, skipChildren, host.worktreeDepthOf(), failures)
    warnings.push(...dependencyHints(created.path))
  }
  // 等 git 时可能改绑或删掉目录。切 cwd 前按最新归属复查，不能用预检时的主目录
  // 把会话带进已移除或降为附加项的仓库；拒绝时保留磁盘检出，不改会话记录。
  matchSource(candidateDirs(host, target.sessionId, target.session), plan.source)
  const primaryDir = host.primaryDirOf(target.sessionId, target.session)
  const becomesPrimary = primaryDir !== undefined && samePath(primaryDir, plan.source)
  // 空闲复查与 cwd 切换都排在写记录之前：中途抛错时记录与 cwd 保持一致（不会出现
  // 「记录说在检出里、cwd 还在源目录」）。建检出要花时间，解析目标时还空闲不代表现在
  // 还空闲；调用方自己除外（它本来就处在自己的轮次里）。已建出的检出不回滚——同名再进
  // 会直接切回它。附加检出不需要工作目录服务。
  if (becomesPrimary) {
    const workingDirectory = host.get('workingDirectory') as WorkingDirectoryLike | undefined
    if (typeof workingDirectory?.set !== 'function') {
      throw fail('这个 Host 不能移动会话工作目录（workingDirectory 缺失）', 'WORKTREE_UNAVAILABLE')
    }
    if (!target.self) assertIdle((target.agent as { status?: string } | null)?.status)
    await workingDirectory.set(target.agent, created.path, signal)
  }
  recordEnter(host, target, entry, becomesPrimary)
  host.refresh(target.session)
  return { entered: entry, becamePrimary: becomesPrimary, failures, warnings }
}

/**
 * 按会话 id 进入一条源目录的已存在分支（单源）：名字校验 → 源解析 → 预检 →
 * 建/切回池内检出 → 并进记录（主目录定主检出并切 cwd，其余登记附加项）。子仓库失败
 * 只随结果带回 `failures`，不整体失败。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param request - 源目录（省略取会话主目录）与原始分支名。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 */
export async function worktreeInto(
  host: WorktreeHost,
  sessionId: string,
  request: WorktreeIntoRequest,
  exec?: ToolExecution,
): Promise<WorktreeManyResult> {
  exec?.signal?.throwIfAborted()
  const target = await resolveWorktreeTarget(host, sessionId, exec)
  await assertValidBranchName(request.name)
  const source = resolveSingleSource(host, target.sessionId, target.session, request.source)
  const plan = await planCheckout(host, source, request.name)
  const outcome = await enterOne(host, target, plan, request.name, new Set<string>(), exec?.signal)
  const record = host.worktreeOf(target.sessionId)
  return {
    primary: await resolvePrimary(record?.primary ?? null, outcome.entered),
    entered: outcome.entered,
    extras: record === undefined ? [] : record.extras,
    failures: outcome.failures,
    warnings: outcome.warnings,
    becamePrimary: outcome.becamePrimary,
  }
}

/**
 * 主检出的完整结果：本次进入的那条直接用它的结果，否则补读一次 HEAD 与仓库根
 * （记录里只有路径/分支/源目录）。
 * @param primary - 记录里的主检出。
 * @param entered - 本次进入的检出。
 * @returns 主检出结果；没有主检出时为 null。
 */
async function resolvePrimary(
  primary: WorkspaceWorktreeCheckout | null,
  entered: WorktreeIntoResult,
): Promise<WorktreeIntoResult | null> {
  if (primary === null) return null
  if (samePath(primary.path, entered.path)) return entered
  const baseCommit = await gitLine(primary.path, ['rev-parse', 'HEAD']) ?? ''
  const repositoryRoot = await repositoryRootOf(primary.source) ?? primary.source
  return { path: primary.path, branch: primary.branch, baseCommit, repositoryRoot, source: primary.source }
}

/**
 * 为校验好的源目录各建一个同分支检出，并把会话迁进主检出（内部批量：
 * HTTP 创建动作与 `session_create`）。全部预检先行（见 prepareWorktree），
 * 任一预检失败整体抛错、不建一半；执行阶段失败走 `failures`。
 * @param host - 宿主面。
 * @param target - 已解析的目标。
 * @param plans - 逐源预检计划。
 * @param branch - 原始分支名。
 * @param signal - 取消。
 */
async function buildMany(
  host: WorktreeHost,
  target: WorktreeTarget,
  plans: readonly WorktreePlan[],
  branch: string,
  signal?: AbortSignal,
): Promise<WorktreeManyResult> {
  signal?.throwIfAborted()
  const failures: Array<{ source: string; message: string }> = []
  const warnings: string[] = []
  const skipChildren = new Set(plans.map(plan => normalizeKey(plan.source)))
  let entered: WorktreeIntoResult | undefined
  let becamePrimary = false
  const extras: WorktreeDirBuilt[] = []
  for (const plan of plans) {
    signal?.throwIfAborted()
    let outcome: WorktreeEnterOutcome
    try {
      outcome = await enterOne(host, target, plan, branch, skipChildren, signal)
    } catch (error) {
      // 会话/宿主级故障整批上抛（没有工作目录服务、目标在跑）；其余（磁盘、git 拒绝等）
      // 是单仓库失败，记明细后继续下一个仓库。
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code === 'WORKTREE_UNAVAILABLE' || code === 'WORKTREE_TARGET_BUSY') throw error
      failures.push({ source: plan.source, message: messageOf(error) })
      continue
    }
    failures.push(...outcome.failures)
    warnings.push(...outcome.warnings)
    if (entered === undefined) entered = outcome.entered
    if (outcome.becamePrimary) becamePrimary = true
    else extras.push({ path: outcome.entered.path, branch: outcome.entered.branch, source: outcome.entered.source })
  }
  if (entered === undefined) {
    const detail = failures.map(failure => `${failure.source}：${failure.message}`).join('；')
    throw fail(`没有建成任何 worktree：${detail}`, 'WORKTREE_FAILED')
  }
  const record = host.worktreeOf(target.sessionId)
  return {
    primary: await resolvePrimary(record?.primary ?? null, entered),
    entered,
    extras: record === undefined ? extras : record.extras,
    failures,
    warnings,
    becamePrimary,
  }
}

/**
 * 内部批量进入：HTTP 创建动作与 `session_create` 走这一条（`session_worktree` 只用
 * {@link worktreeInto} 单源）。先解析目标（必要时恢复冷会话），全部预检，
 * 再逐条进入（只有主目录那条定为主检出并切 cwd，其余登记附加项）。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param request - 选中的源目录与原始分支名（`sources` 为空表示取默认）。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 主检出、附加检出、失败明细与提示。
 */
export async function worktreeIntoMany(
  host: WorktreeHost,
  sessionId: string,
  request: WorktreeManyRequest,
  exec?: ToolExecution,
): Promise<WorktreeManyResult> {
  exec?.signal?.throwIfAborted()
  const target = await resolveWorktreeTarget(host, sessionId, exec)
  return await worktreeIntoManyTarget(host, target, request, exec?.signal)
}

/**
 * 在已解析的目标上批量进入（不再解析/恢复会话）。
 * @param host - 宿主面。
 * @param target - 会话与它的 Agent。
 * @param request - 选中的源目录与原始分支名。
 * @param signal - 取消。
 * @returns 主检出、附加检出、失败明细与提示。
 */
export async function worktreeIntoManyTarget(
  host: WorktreeHost,
  target: WorktreeTarget,
  request: WorktreeManyRequest,
  signal?: AbortSignal,
): Promise<WorktreeManyResult> {
  const prepared = await prepareWorktree(host, target, request)
  return await buildMany(host, target, prepared.plans, request.name, signal)
}

/**
 * 给一条已建检出补齐它下面的独立仓库：检出直接落在父检出里的同一相对路径
 * （目录名与层级都和源树一致），分支名跟着父检出——子仓须事先有同名分支，
 * 工具不建分支；缺分支或检出失败只记带定位的 `failures`，父检出不回滚。
 * 递归层数取插件配置。
 * @param source - 工作组的目录（源树）。
 * @param checkoutPath - 父仓库的检出目录。
 * @param branch - 父检出的分支名。
 * @param skip - 已经单独建过检出的源目录（不重复建，同一个分支不能检出两次）。
 * @param depth - 向下查找的层数。
 * @param failures - 失败明细收集（父检出已建成，子仓库失败不整体回滚）。
 */
async function checkoutChildren(
  source: string,
  checkoutPath: string,
  branch: string,
  skip: ReadonlySet<string>,
  depth: number,
  failures: Array<{ source: string; message: string }>,
): Promise<void> {
  for (const child of descendantRepos(source, skip, depth)) {
    const targetPath = join(checkoutPath, ...child.relative)
    if (!(await localBranchExists(child.path, branch))) {
      failures.push({
        source: child.path,
        message: childFailureMessage(
          child.path, source, branch, '该仓没有同名分支',
          '请先在该目录建好同名分支后重试单源进入，或忽略其跟随检出',
        ),
      })
      continue
    }
    try {
      await checkoutAt(child.path, targetPath, branch)
    } catch (error) {
      failures.push({
        source: child.path,
        message: childFailureMessage(
          child.path, source, branch, '检出失败',
          `（${messageOf(error)}）请检查该目录与分支 ${branch} 的检出状态后重试`,
        ),
      })
    }
  }
}

/**
 * 退出工作树模式：只清记录（以及主检出存在时把 cwd 切回源目录），不删检出、不动分支。
 *
 * 只登记了附加检出（`primary === null`）时 cwd 本来就没动过，这里不碰工作目录。
 * 宿主 Stable 版没有 `exit_worktree`，这一半由本插件用 `workingDirectory.set` 完成。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 会话 id、回源后的目录（cwd 未动时为 undefined）、是否动了 cwd 与清掉几条附加检出。
 */
export async function worktreeRestore(
  host: WorktreeHost,
  sessionId: string,
  exec?: ToolExecution,
): Promise<{ readonly sessionId: string; readonly path?: string; readonly moved: boolean; readonly attached: number }> {
  const record = host.worktreeOf(sessionId)
  if (record === undefined) {
    throw fail('该会话没有 worktree 记录（可能已经从源目录重新开始）', 'WORKTREE_NOT_IN')
  }
  const target = await resolveWorktreeTarget(host, sessionId, exec)
  const attached = record.extras.length
  let path: string | undefined
  if (record.primary !== null) {
    const workingDirectory = host.get('workingDirectory') as WorkingDirectoryLike | undefined
    if (typeof workingDirectory?.set !== 'function') {
      throw fail('这个 Host 不能移动会话工作目录（workingDirectory 缺失）', 'WORKTREE_UNAVAILABLE')
    }
    try {
      await workingDirectory.set(target.agent, record.primary.source, exec?.signal)
    } catch (error) {
      throw fail(`退出工作树失败：${messageOf(error)}`, 'WORKTREE_RESTORE_FAILED')
    }
    path = record.primary.source
  }
  host.forgetWorktree(sessionId)
  host.refresh(target.session)
  return { sessionId, ...path === undefined ? {} : { path }, moved: record.primary !== null, attached }
}

/** `git status --porcelain -z` 的一个条目：状态码与条目路径（相对检出根）。 */
interface StatusEntry {
  readonly code: string
  readonly path: string
}

/**
 * 检出里的状态条目；git 失败返回 undefined。
 *
 * 用 `-z`：路径不做 C 转义也不加引号，含中文或空格的子仓库目录才对得上记录里的路径。
 * 改名/复制条目在这个格式里紧跟一个原路径字段，要跳过。
 * @param path - 检出目录。
 * @param untracked - 未跟踪文件按目录折叠（`normal`）还是逐个列出（`all`）。
 */
async function statusEntries(path: string, untracked: 'all' | 'normal'): Promise<StatusEntry[] | undefined> {
  try {
    const fields = (await git(path, ['status', '--porcelain', '-z', `--untracked-files=${untracked}`], { timeout: 60_000 }))
      .split('\0')
    const entries: StatusEntry[] = []
    for (let index = 0; index < fields.length; index += 1) {
      const field = fields[index] ?? ''
      if (field === '') continue
      entries.push({ code: field.slice(0, 2), path: field.slice(3) })
      if (field[0] === 'R' || field[0] === 'C') index += 1
    }
    return entries
  } catch {
    return undefined
  }
}

/**
 * 检出里是否有未提交或未跟踪文件（被忽略的不算）；读不到状态按「不干净」算。
 *
 * `ignore` 是相对该检出根的路径：父检出里嵌着子仓库检出时，git 会把子检出报成未跟踪
 * 条目；清理要删的就是它们，检查父检出时应把它们排除，否则永远判脏。
 * @param path - 检出目录。
 * @param ignore - 检查时忽略的相对路径（子仓库检出）。
 */
async function cleanCheckout(path: string, ignore: readonly string[] = []): Promise<boolean> {
  const entries = await statusEntries(path, 'all')
  if (entries === undefined) return false
  const prefixes = ignore.map(relative => normalizeKey(relative.replace(/\/+$/, '')))
  return entries.every(entry => {
    const key = normalizeKey(entry.path.replace(/\/+$/, ''))
    return prefixes.some(prefix => key === prefix || key.startsWith(`${prefix}/`))
  })
}

/** 检出里的未提交文件数（含未跟踪）；读不到状态按 0 算。嵌在里面的子仓库检出是独立仓库，不算。 */
async function dirtyCount(path: string): Promise<number> {
  const entries = await statusEntries(path, 'normal')
  if (entries === undefined) return 0
  let count = 0
  for (const entry of entries) {
    if (entry.code === '??' && existsSync(join(path, entry.path, '.git'))) continue
    count += 1
  }
  return count
}

/** 非 force 删掉一个检出；分支保留。 */
async function removeCheckout(source: string, path: string): Promise<void> {
  const repositoryRoot = await repositoryRootOf(source)
  if (repositoryRoot === undefined) throw new Error(`源目录不是 Git 仓库：${source}`)
  await gitChange(repositoryRoot, ['worktree', 'remove', '--', path])
}

/** 归档清理结果。 */
export interface WorktreeReclaimResult {
  readonly status: 'removed' | 'retained' | 'skipped' | 'failed'
  readonly reason?: string
}

/** 清理目标：一条顶层检出，或嵌在它里面的子仓库检出。 */
interface ReclaimTarget {
  readonly source: string
  readonly path: string
  /** 所属的顶层检出（主检出或某条附加检出）。 */
  readonly top: string
  /** 相对所属顶层检出的路径段；顶层检出自己是空数组。 */
  readonly relative: readonly string[]
  readonly depth: number
}

/**
 * 归档清理：删掉该会话的检出目录（主检出、附加检出，以及它们里面补出的子仓库检出），
 * 分支一律保留。
 *
 * 只在每一处都干净、且没有别的会话引用时删；任何一项不满足就整体保留（不删一半）。
 * 失败只返回状态，不抛给归档流程；调用方负责调度与诊断。
 * @param host - 宿主面。
 * @param sessionId - 已归档的会话。
 * @returns 清理状态与原因。
 */
export async function worktreeReclaim(host: WorktreeHost, sessionId: string): Promise<WorktreeReclaimResult> {
  const record = host.worktreeOf(sessionId)
  if (record === undefined) return { status: 'skipped' }
  // 同一仓库的多条源目录（如主目录与子目录）各自进入同分支时会指向同一个物理检出：
  // 清理按物理检出路径去重，否则第二条对已删检出再跑 `worktree remove` 必然失败。
  const seenTop = new Set<string>()
  const tops: WorkspaceWorktreeCheckout[] = []
  for (const entry of record.primary === null ? record.extras : [record.primary, ...record.extras]) {
    const key = normalizeKey(entry.path)
    if (seenTop.has(key)) continue
    seenTop.add(key)
    tops.push(entry)
  }
  const owners = [...new Set(tops.flatMap(top => host.worktreeOwnersOf(top.path)))].filter(owner => owner !== sessionId)
  if (owners.length > 0) return { status: 'retained', reason: `其它会话（${owners.join('、')}）的记录还指向这个检出` }
  const paths = tops.map(top => top.path)
  const agents = host.get('agents') as AgentsLike | undefined
  for (const agent of agents?.list?.() ?? []) {
    const session = agent.session
    const cwd = session === undefined || session === null ? undefined : host.cwdOf(session)
    if (cwd !== undefined && paths.some(path => insideDirectory(cwd, path))) {
      return { status: 'retained', reason: '还有会话的工作目录在这个检出里' }
    }
  }
  // 每条顶层检出都按源树补过子仓库检出：逐条找出来，先删最深的。
  const children: ReclaimTarget[] = []
  const seenChild = new Set<string>()
  for (const top of tops) {
    for (const child of descendantRepos(top.source, new Set<string>(), host.worktreeDepthOf())) {
      const path = join(top.path, ...child.relative)
      if (!existsSync(join(path, '.git'))) continue
      const key = normalizeKey(path)
      if (seenChild.has(key)) continue
      seenChild.add(key)
      children.push({ source: child.path, path, top: top.path, relative: child.relative, depth: child.depth })
    }
  }
  const targets: ReclaimTarget[] = [
    ...children.sort((left, right) => right.depth - left.depth),
    ...tops.map(top => ({ source: top.source, path: top.path, top: top.path, relative: [], depth: 0 })),
  ].filter(target => existsSync(target.path))
  for (const target of targets) {
    // 嵌在这条检出里面的子仓库检出会被 git 报成未跟踪：它们马上要删，检查时排除。
    // 前缀要剥掉这条检出自己的相对路径——git 报的路径相对它自己的检出根。
    const nested = target.relative
    const ignore = children
      .filter(child => child.top === target.top && child.relative.length > nested.length
        && nested.every((segment, index) => child.relative[index] === segment))
      .map(child => child.relative.slice(nested.length).join('/'))
    if (!(await cleanCheckout(target.path, ignore))) return { status: 'retained', reason: `${target.path} 里有未提交改动` }
  }
  try {
    // 顺序即依赖：先删最深的子仓库检出，再删它们的父检出，最后删主检出与附加检出。
    for (const target of targets) await removeCheckout(target.source, target.path)
  } catch (error) {
    return { status: 'failed', reason: messageOf(error) }
  }
  host.forgetWorktree(sessionId)
  return { status: 'removed' }
}

/** 退出工作树模式的结果：源目录、离开的分支与仓库根。 */
export interface WorktreeExitResult {
  /** 会话切回后的目录；只登记过附加检出（cwd 未动）时为 undefined。 */
  readonly path?: string
  /** 主检出的分支（没有主检出时取第一条附加检出）。 */
  readonly branch: string
  /** 离开的全部去重分支名（主检出分支在前；多源不同分支时完整保留）。 */
  readonly branches: readonly string[]
  /** 离开时检出所在的提交。 */
  readonly baseCommit: string
  readonly repositoryRoot: string
  readonly source: string
  /** 离开时所有去重检出里的未提交文件总数（含未跟踪）；0 表示全部干净。 */
  readonly dirty: number
  /** 本次是否把会话 cwd 切回了源目录。 */
  readonly moved: boolean
  /** 一并清掉的附加检出条数（检出目录与分支都保留）。 */
  readonly attached: number
}

/**
 * 切回源目录（工作树会话的出口）：只改会话工作目录并清记录，检出与分支保留。
 *
 * 退出后会话在源仓库上跑 git——切分支、merge、push 都是普通仓库操作；同名分支仍被那个
 * 检出占着，所以「再进入」走 {@link worktreeIntoMany}，它会切回既有检出而不是新建。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 源目录、离开的分支与仓库根。
 */
export async function worktreeExit(
  host: WorktreeHost,
  sessionId: string,
  exec?: ToolExecution,
): Promise<WorktreeExitResult> {
  const record = host.worktreeOf(sessionId)
  if (record === undefined) throw fail('该会话不在 worktree 里（没有可迁回的检出）', 'WORKTREE_NOT_IN')
  const current = record.primary ?? record.extras[0]
  if (current === undefined) throw fail('该会话没有可迁回的检出', 'WORKTREE_NOT_IN')
  const all = record.primary === null ? record.extras : [record.primary, ...record.extras]
  const branches = [...new Set(all.map(entry => entry.branch))]
  const uniquePaths: string[] = []
  const seenPaths = new Set<string>()
  for (const entry of all) {
    const key = normalizeKey(entry.path)
    if (seenPaths.has(key)) continue
    seenPaths.add(key)
    uniquePaths.push(entry.path)
  }
  const repositoryRoot = await repositoryRootOf(current.source) ?? current.source
  const baseCommit = await gitLine(current.path, ['rev-parse', 'HEAD']) ?? ''
  // 退出前数一下未提交文件：检出留着，脏改动会留在那儿，提示一句免得忘。
  const dirtyCounts = await Promise.all(uniquePaths.map(path => dirtyCount(path)))
  const dirty = dirtyCounts.reduce((sum, count) => sum + count, 0)
  const restored = await worktreeRestore(host, sessionId, exec)
  return {
    ...restored.path === undefined ? {} : { path: restored.path },
    branch: current.branch,
    branches,
    baseCommit,
    repositoryRoot,
    source: current.source,
    dirty,
    moved: restored.moved,
    attached: restored.attached,
  }
}

/** 一条目录在本会话的工作树状态：主检出 / 附加检出 / 子仓库随父检出。 */
export interface WorktreeDirCheckout {
  /** 工作树所在的分支名；`follows` 用父目录检出的分支。 */
  readonly branch: string
  /** `primary` = 会话工作目录所在的主检出；`extra` = 附加检出；`follows` = 子仓库随父检出。 */
  readonly role: 'primary' | 'extra' | 'follows'
}

/** 对话框里一条源目录的状态。 */
export interface WorktreeDirInfo {
  /** 这条目录在工作组里的别名；未绑定工作组、退回会话工作区时为 null。 */
  readonly alias: string | null
  readonly path: string
  /** 该目录在 Git 仓库里（子目录里有独立仓库不算，那种目录不能作为父检出）。 */
  readonly repo: boolean
  /** 实际仓库根（子目录时是祖先目录）；不是仓库为 null。 */
  readonly repositoryRoot: string | null
  /** 当前分支（游离 HEAD 时是短提交）；不是仓库为 null。 */
  readonly branch: string | null
  /** 会话当前的工作面：记录里有它的检出，或会话当前工作目录就在这条目录下。 */
  readonly current: boolean
  /** 该目录在本会话的工作树状态；没有检出（或子仓库的父目录没检出）为 null。 */
  readonly worktree: WorktreeDirCheckout | null
  /** `group` = 工作组/工作区里登记的目录；`child` = 工作组的目录下发现的独立仓库。 */
  readonly kind: 'group' | 'child'
  /** 子仓库所属的上级目录（工作组的目录之一）；`group` 行为 null。 */
  readonly parent: string | null
}

/** 对话框的数据面：当前会话的 worktree、绑定工作组与每条目录的工作树状态。 */
export interface WorktreeInfo {
  readonly sessionId: string
  /** 绑定工作组名；未绑定为 null。 */
  readonly profileName: string | null
  /** 会话主目录（绑定记录的 mainDir，缺失/失效回落组默认主目录，未绑定取所属工作区）；判定不到为 null。 */
  readonly mainDir: string | null
  /** 插件配置的检出池目录（相对源仓库根）。 */
  readonly directory: string
  /** 插件配置的子仓库递归层数。 */
  readonly depth: number
  readonly worktree: WorkspaceWorktreeRecord | null
  readonly dirs: readonly WorktreeDirInfo[]
}

/**
 * 这条目录是否是会话当前的工作面：记录里有它的检出，或会话当前工作目录就在这条目录下。
 * 主目录不算「当前」——会话的工作区是附加目录时，把主目录标成「当前」会与事实不符。
 */
function dirIsCurrent(
  cwd: string | undefined,
  path: string,
  record: WorkspaceWorktreeRecord | null,
): boolean {
  if (record !== null) {
    const checkouts = [...record.primary === null ? [] : [record.primary], ...record.extras]
    if (checkouts.some(entry => samePath(entry.source, path) || samePath(entry.path, path))) return true
  }
  return cwd !== undefined && insideDirectory(cwd, path)
}

/** 记录里与这条目录匹配的检出（源目录或检出路）；没有为 undefined。 */
function checkoutEntryOf(
  record: WorkspaceWorktreeRecord | null,
  path: string,
): WorkspaceWorktreeCheckout | undefined {
  if (record === null) return undefined
  const all = [...record.primary === null ? [] : [record.primary], ...record.extras]
  return all.find(entry => samePath(entry.source, path) || samePath(entry.path, path))
}

/** 这条目录在本会话的工作树状态（主检出 / 附加检出）；没有检出为 null。 */
function worktreeStateOf(record: WorkspaceWorktreeRecord | null, path: string): WorktreeDirCheckout | null {
  if (record === null) return null
  const primary = record.primary
  if (primary !== null && (samePath(primary.source, path) || samePath(primary.path, path))) {
    return { branch: primary.branch, role: 'primary' }
  }
  const extra = record.extras.find(entry => samePath(entry.source, path) || samePath(entry.path, path))
  return extra === undefined ? null : { branch: extra.branch, role: 'extra' }
}

/** 递归发现的一个独立仓库（多仓库项目里的子项目）。 */
interface DescendantRepo {
  readonly name: string
  readonly path: string
  /** 相对工作组的目录的路径段（检出时直接 join 到父检出下）。 */
  readonly relative: readonly string[]
  /** 距工作组的目录的层数（直接子目录 = 1）。 */
  readonly depth: number
  /** 最近一层父目录的绝对路径。 */
  readonly parentPath: string
}

/**
 * 递归发现工作组的某条目录下的独立仓库（多仓库项目：那条目录是父仓库，子项目各自独立）。
 * 只看目录项：符号链接与 junction 不算目录，天然不会绕成环。
 * @param parent - 工作组的目录。
 * @param exclude - 已列出的路径键（不重复）。
 * @param depth - 最大层数（0 表示不找子仓库）。
 * @returns 独立仓库列表（浅层在前，最多 40 条）。
 */
function descendantRepos(parent: string, exclude: ReadonlySet<string>, depth: number): DescendantRepo[] {
  if (depth <= 0) return []
  const found: DescendantRepo[] = []
  const walk = (directory: string, segments: readonly string[]): void => {
    if (segments.length >= depth || found.length >= 40) return
    let entries: Array<{ name: string; isDirectory(): boolean }> = []
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const name = entry.name
      // 隐藏目录（含检出池自己）与依赖目录里不会有要跟随的子仓库，跳过省时间。
      if (name === 'node_modules' || name.startsWith('.')) continue
      const path = join(directory, name)
      if (exclude.has(normalizeKey(path))) continue
      const next = [...segments, name]
      if (existsSync(join(path, '.git'))) {
        found.push({ name, path, relative: next, depth: next.length, parentPath: directory })
        if (found.length >= 40) return
      }
      walk(path, next)
      if (found.length >= 40) return
    }
  }
  walk(parent, [])
  return found
}

/**
 * 会话的 worktree 上下文说明：最多一行（没有记录、也探测不到池时为空串）。
 *
 * 这里只补最少的事实：在检出里给分支与源仓库（路径已经在 `working-directory:current` 里）；
 * 不在检出里但工作区有池时说明那是 worktree 目录、编辑与查询绕开它。切换动作本身只写在
 * 工具说明里，不重复进上下文。
 * @param host - 宿主面（记录、工作组的目录、池目录）。
 * @param session - 当前会话。
 * @returns 一行注入文本；在检出里时不再追加池说明。
 */
export function renderWorktreeContext(host: WorktreeHost, session: SessionLike): string {
  const sessionId = typeof session.id === 'string' ? session.id : ''
  const record = sessionId === '' ? undefined : host.worktreeOf(sessionId)
  if (record !== undefined) {
    if (record.primary !== null) {
      const extras = record.extras.length === 0 ? '' : `；另有 ${record.extras.length} 个仓库检出`
      return `worktree：分支 ${record.primary.branch}（共享 .git${extras}）`
    }
    // 只登记了附加检出：会话工作目录没动，检出按别名或绝对路径访问。
    const branches = [...new Set(record.extras.map(extra => extra.branch))]
    return `worktree：已登记 ${record.extras.length} 个检出（分支 ${branches.join('、')}；会话工作目录未动，按别名或绝对路径访问）`
  }
  // 找池的目录与建检出同一份口径：工作组的目录，未绑定时是会话主目录（工作区）。
  const fallback = sessionId === '' ? undefined : host.primaryDirOf(sessionId, session)
  const bases = host.groupDirsOf(sessionId) ?? (fallback === undefined ? [] : [fallback])
  const pool = host.worktreeDirectoryOf()
  const poolPath = bases
    .map(directory => join(directory, pool))
    .find(directory => existsSync(directory))
  if (poolPath === undefined) return ''
  return `worktree 目录：${poolPath}（Git worktree 池，编辑、查询时绕开）`
}

/**
 * 读对话框要展示的状态。未绑定工作组的会话退回它所属工作区（再退会话头 cwd）一条，
 * 这样「工作区」与「工作组」两种形态共用同一个对话框。
 *
 * 每条目录给出它在本会话记录里的工作树状态（主检出 / 附加检出；子仓库随父检出且检出
 * 目录确实存在），对话框逐行显示「当前分支 + 工作树分支」；会话主目录另随 `mainDir`
 * 返回，供对话框判断勾选是否会切换会话工作目录。
 *
 * 工作组的目录本身是仓库时，还会递归列出它下面的独立仓库（多仓库项目：`dsh-plugins` 下每个
 * 插件各是一个 git，层数取插件配置）。它们只作展示、不单独勾选——建检出时会随父检出一并
 * 建出，列出来是为了让用户看清哪些仓库会跟着一起检出。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @returns 当前 worktree、工作组名、会话主目录与每条源目录的状态。
 */
export async function worktreeInfo(host: WorktreeHost, sessionId: string): Promise<WorktreeInfo> {
  const agents = host.get('agents') as AgentsLike | undefined
  const live = agents?.get?.(sessionId)
  const session = live?.session ?? undefined
  const cwd = session !== undefined ? host.cwdOf(session) : undefined
  const record = host.worktreeOf(sessionId) ?? null
  const profileName = host.groupNameOf(sessionId) ?? null
  const depth = host.worktreeDepthOf()
  const mainDir = host.primaryDirOf(sessionId, session) ?? null
  const dirs: WorktreeDirInfo[] = []
  const entries = host.groupEntriesOf(sessionId)
  if (entries !== undefined && entries.length > 0) {
    const probes = await mapLimited(entries, PROBE_CONCURRENCY, async entry => await probeRepo(entry.path))
    for (const [index, entry] of entries.entries()) {
      const probe = probes[index]!
      dirs.push({
        alias: entry.alias,
        path: entry.path,
        repo: probe.repositoryRoot !== undefined,
        repositoryRoot: probe.repositoryRoot ?? null,
        branch: probe.branch ?? null,
        current: dirIsCurrent(cwd, entry.path, record),
        worktree: worktreeStateOf(record, entry.path),
        kind: 'group',
        parent: null,
      })
    }
  } else {
    // 候选与进入侧同一份口径（`candidateDirs` 也只认主目录）：对话框列得出的目录，进入时一定认。
    const fallback = mainDir ?? undefined
    if (fallback !== undefined) {
      const probe = await probeRepo(fallback)
      dirs.push({
        alias: null,
        path: fallback,
        repo: probe.repositoryRoot !== undefined,
        repositoryRoot: probe.repositoryRoot ?? null,
        branch: probe.branch ?? null,
        current: dirIsCurrent(cwd, fallback, record),
        worktree: worktreeStateOf(record, fallback),
        kind: 'group',
        parent: null,
      })
    }
  }
  // 工作组的目录下递归找独立仓库（深度取插件配置）：父检出里那些位置本来就是空的，只有
  // 把它们列出来才能一起建。
  const seen = new Set(dirs.map(dir => normalizeKey(dir.path)))
  const children: Array<{ readonly owner: WorktreeDirInfo; readonly child: DescendantRepo }> = []
  for (const group of dirs) {
    if (!group.repo) continue
    for (const child of descendantRepos(group.path, seen, depth)) {
      seen.add(normalizeKey(child.path))
      children.push({ owner: group, child })
    }
  }
  const childProbes = await mapLimited(children, PROBE_CONCURRENCY, async item => await probeRepo(item.child.path))
  for (const [index, item] of children.entries()) {
    const probe = childProbes[index]!
    if (probe.repositoryRoot === undefined) continue
    const { owner, child } = item
    // 子仓库不单独登记记录：父目录在本会话有检出、且子仓库确实已随父检出建出时才算跟随。
    const ownerCheckout = checkoutEntryOf(record, owner.path)
    const followedCheckout = ownerCheckout !== undefined && existsSync(join(ownerCheckout.path, ...child.relative))
      ? ownerCheckout
      : undefined
    dirs.push({
      alias: child.relative.join('/'),
      path: child.path,
      repo: true,
      repositoryRoot: probe.repositoryRoot,
      branch: probe.branch ?? null,
      current: dirIsCurrent(cwd, child.path, record),
      worktree: followedCheckout === undefined ? null : { branch: followedCheckout.branch, role: 'follows' },
      kind: 'child',
      parent: child.parentPath,
    })
  }
  return {
    sessionId,
    profileName,
    mainDir,
    directory: host.worktreeDirectoryOf(),
    depth,
    worktree: record,
    dirs,
  }
}
