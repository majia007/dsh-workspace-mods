/**
 * 会话级 Git worktree：创建检出、迁移会话、退出与清理。
 *
 * 全部由本插件自己跑 `git`（{@link checkoutAt}），**不依赖**
 * `@deepseek-ai/dsh-experimental-worktree`；池目录与子仓库深度来自本插件配置（默认
 * `.worktrees` / 3 层，见 `src/worktree-config.ts`）。git 一律异步执行：这里是 Host 进程，
 * 同步等子进程会把所有会话的流式输出一起卡住（多仓库目录探测一次要起几十个 `git`）。
 *
 * **多选**：工作组可能跨多个仓库，一次给多条目录各建一个同分支的检出。会话 cwd 只能有
 * 一个，所以第一个（主目录优先）是「主检出」，其余是「附加检出」：登记为可写根、并进
 * `@` 补全。同一仓库的多条目录只建一条检出（一个分支同时只能被一个工作树检出）。
 *
 * **子仓库自动跟随**：工作组的目录是仓库时，它下面最多 N 层（插件配置，默认 3）的独立仓库
 * （多仓库项目，如 `dsh-plugins` 下每个插件各是一个 git）不单独勾选，随父检出一并建出，
 * 并直接检出到父检出里的同一相对路径——目录名与层级结构都和源树一致。不用 junction：
 * 链接跨卷、权限、已存在同名目录都会失败，直接检出没有这个失败面。
 *
 * **检出目录名 = 分支名 `encodeURIComponent`**：单段、可逆，`feature/x` 不会变成目录嵌套。
 *
 * **迁移不改会话归属**：`workingDirectory.set` 只 append `workspace-root/change`，不动
 * `session.header.cwd`；宿主 Workspace 的成员资格按 header.cwd 判定，所以会话仍属于
 * 源工作区、工作组绑定与侧栏行位置都不漂移。
 *
 * **上下文说明**：{@link renderWorktreeContext} 只补一行（在检出里给分支与源仓库；普通
 * 会话里给池目录与「编辑、查询绕开」）；切换动作只写在工具说明里，不重复进上下文。
 *
 * **配置**：池目录与子仓库递归层数来自 `$DSH_HOME/workspace-sidebar.json` 的 `worktree`
 * 段，在插件页的「侧栏与协作」里改；创建、清理与对话框说明文字都现取同一份值。
 *
 * **新会话先记意图（客户端）**：hero 上的对话框把选择存在页面内存里，发送第一条消息前
 * 由客户端的 `prompt` 钩子调创建路由（{@link worktreeIntoMany}），再放行消息——本轮装配
 * 已是新 cwd。意图不落盘，页面关闭即丢。
 *
 * **状态自洽**：检出目录被外部删掉时，装配钩子退出 worktree 模式（切回源目录、清记录）
 * 并在上下文留一行提示，要再进就重新 `session_worktree`（会先清悬空登记再重建）；会话
 * 归档时 {@link worktreeReclaim} 只删干净、没人引用的检出，分支保留。
 *
 * **隔离边界**：worktree 隔离的是分支与检出，不是沙箱。绑定工作组时工作组的目录本来就会被
 * 登记为可写根，源仓库不会因为会话迁进 worktree 而失去写权限。
 * @module host/worktree
 */
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fail } from './tool-errors.ts'
import type { SessionLike, ToolExecution } from './recall/types.ts'
import { insideDirectory, type WorkspaceWorktreeExtra, type WorkspaceWorktreeRecord } from './profiles.ts'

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

interface RegistryLike {
  list?(): Array<{ path?: unknown; sessionIds?: unknown }>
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
  /** 写入该会话的 worktree 记录（供状态标记与回源）。 */
  recordWorktree(sessionId: string, record: WorkspaceWorktreeRecord): void
  /** 清除该会话的 worktree 记录（回源后）。 */
  forgetWorktree(sessionId: string): void
  /** 插件配置的检出池目录（相对源仓库根）。 */
  worktreeDirectoryOf(): string
  /** 插件配置的子仓库递归层数（0 = 不自动检出子仓库）。 */
  worktreeDepthOf(): number
}

/** 一次迁移请求：源目录、分支/检出名、基准。 */
export interface WorktreeIntoRequest {
  /** 可用目录的绝对路径（绑定工作组时取工作组的目录，未绑定时取工作区目录）；省略时按当前目录推断。 */
  readonly source?: string
  /** 新分支名，也是检出目录名；省略由本插件生成。 */
  readonly name?: string
  /** 基准（本地 commit/branch/tag）；省略 HEAD。 */
  readonly from?: string
}

/** 多选迁移请求。 */
export interface WorktreeManyRequest {
  /** 选中的源目录（至少一条）；顺序不影响主检出——主目录优先。 */
  readonly sources: readonly string[]
  readonly name?: string
  readonly from?: string
}

/** 迁移结果。 */
export interface WorktreeIntoResult {
  /** worktree 检出目录。 */
  readonly path: string
  /** 新分支名。 */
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
  /** 主检出：会话工作目录所在的那个。 */
  readonly primary: WorktreeIntoResult
  /** 其余仓库的检出。 */
  readonly extras: readonly WorktreeDirBuilt[]
  /** 建失败的仓库（部分成功时随结果带回，不抛出）。 */
  readonly failures: readonly { readonly source: string; readonly message: string }[]
  /** 非失败但需要提示的情况（如检出席位被其它会话共享）。 */
  readonly warnings: readonly string[]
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

/** 会话所属工作区的目录（宿主注册表的成员关系），稳定锚，不随 cwd 变化。 */
function workspacePathOf(host: WorktreeHost, sessionId: string): string | undefined {
  const registry = host.get('workspaceRegistry') as RegistryLike | undefined
  for (const entry of registry?.list?.() ?? []) {
    const ids = entry.sessionIds
    if (!Array.isArray(ids) || !ids.includes(sessionId)) continue
    if (typeof entry.path === 'string' && entry.path !== '') return entry.path
  }
  return undefined
}

/** 路径比较键：分隔符归一、win32 忽略大小写。 */
function normalizeKey(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/** 跑一条 git 命令并取完整 stdout；失败时 reject（错误 message 里带 stderr 原文）。 */
function git(
  directory: string,
  args: readonly string[],
  options: { readonly timeout?: number; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', directory, ...args], {
      encoding: 'utf8',
      timeout: options.timeout ?? 10_000,
      maxBuffer: GIT_MAX_BUFFER,
      windowsHide: true,
      ...options.env === undefined ? {} : { env: { ...process.env, ...options.env } },
    }, (error, stdout) => {
      if (error !== null) reject(error)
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
 * 该分支已被哪个工作树检出（返回检出目录）。
 *
 * 一个分支同时只能在一个工作树里被检出；退出工作树后再进入、或对话框重复提交时，
 * 必须切回那个已有检出而不是再 `worktree add`（后者会被 git 直接拒绝）。
 * @param repositoryRoot - 源仓库根。
 * @param branch - 分支名。
 * @returns 已有检出目录；没有、或只被源仓库根自己检出时为 undefined。
 */
async function checkoutOfBranch(repositoryRoot: string, branch: string): Promise<string | undefined> {
  const output = await gitOutput(repositoryRoot, ['worktree', 'list', '--porcelain'])
  if (output === undefined) return undefined
  let path: string | undefined
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      path = line.slice('worktree '.length).trim()
      continue
    }
    if (line !== `branch refs/heads/${branch}` || path === undefined) continue
    // 源仓库根自己检出该分支不算「工作树」，也不能切到别的目录去用它。
    if (samePath(path, repositoryRoot) || !existsSync(path)) return undefined
    return path
  }
  return undefined
}

/** 已有的同分支检出（含它的提交与仓库根）；没有时 undefined。 */
async function existingCheckout(source: string, branch: string): Promise<{ path: string; baseCommit: string; repositoryRoot: string } | undefined> {
  const repositoryRoot = await repositoryRootOf(source)
  if (repositoryRoot === undefined) return undefined
  const path = await checkoutOfBranch(repositoryRoot, branch)
  if (path === undefined) return undefined
  return { path, baseCommit: await gitLine(path, ['rev-parse', 'HEAD']) ?? '', repositoryRoot }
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

/**
 * 在指定目录检出一条分支：已有同名分支就直接检出它，没有就从 `base`（缺省 HEAD）新建。
 *
 * 目标目录由调用方定：主检出落进池、子仓库落进父检出的同一相对路径。hooks 与 filter
 * 一律禁用（检出时不跑 clean/smudge/process）；分支已存在时复用，不用 force。
 * @param source - 源仓库里的任意目录。
 * @param target - 检出目录（必须不存在）。
 * @param branch - 分支名。
 * @param base - 新建分支时的基准；省略用源目录当前 HEAD。分支已存在时忽略。
 * @returns 检出的路径、分支、基准与仓库根。
 */
async function checkoutAt(source: string, target: string, branch: string, base?: string): Promise<CreatedWorktree> {
  const repositoryRoot = await repositoryRootOf(source)
  if (repositoryRoot === undefined) throw new Error(`源目录不是 Git 仓库：${source}`)
  // 目标位于父检出里时父目录已在（父检出就是它）；git 只要求目标本身不存在或为空目录。
  mkdirSync(dirname(target), { recursive: true })
  if (existsSync(target)) throw new Error(`检出目录已存在：${target}`)
  const start = base ?? 'HEAD'
  const reuse = await localBranchExists(source, branch)
  // 复用分支时基准必须是那条分支的提交；否则 `reset --hard HEAD` 会把检出拉回当前分支。
  const baseCommit = await gitLine(source, ['rev-parse', reuse ? `refs/heads/${branch}^{commit}` : `${start}^{commit}`])
  if (baseCommit === undefined) throw new Error(`读不到 ${reuse ? branch : start} 的提交`)
  const env = await filterOverrides(repositoryRoot)
  const addArgs = reuse
    ? ['--work-tree', repositoryRoot, 'worktree', 'add', '--no-checkout', '--', target, branch]
    : ['--work-tree', repositoryRoot, 'worktree', 'add', '--no-checkout', '-b', branch, '--', target, start]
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
  await gitChange(target, ['--work-tree', target, 'reset', '--hard', '--no-recurse-submodules', baseCommit], env)
  return { path: target, branch, baseCommit, repositoryRoot }
}

/**
 * 生成分支名（也是池里的检出目录名）：`<前缀><会话 id 的 uuid 前 8 位>-<4 位随机十六进制>`；
 * 会话 id 里没有 uuid 时是前缀加 8 位随机十六进制。
 * @param sessionId - 目标会话 id。
 * @returns 分支名。
 */
function generatedName(sessionId: string): string {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(sessionId)?.[0]
  return uuid === undefined
    ? `dsh-${randomBytes(4).toString('hex')}`
    : `dsh-${uuid.slice(0, 8).toLowerCase()}-${randomBytes(2).toString('hex')}`
}

/**
 * 分支名 → 池里的检出目录名（单段、可逆）。
 *
 * 分支名里的 `/` 是层级分隔符：直接当目录会嵌套，还可能和同名父分支抢位置（git 自己
 * 也不允许同时存在 `feature` 与 `feature/x` 两个分支）。用 `encodeURIComponent` 把分支名
 * 整体转成单段，`/`、`%`、`<>:"|?*\\`、非 ASCII 全部落到合法字符；Windows 的保留设备名
 * （CON/NUL/COM1…）不是非法字符但做不了目录，加 `~` 前缀避开（`~` 不允许出现在分支名里，
 * 不会与别的分支撞名）。
 * @param branch - 分支名。
 * @returns 能直接做目录名的单段字符串。
 */
function checkoutDirectoryName(branch: string): string {
  const encoded = encodeURIComponent(branch)
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(encoded) ? `~${encoded}` : encoded
}

/**
 * 建一条选中仓库的检出：分支已存在就检出它，没有就从基准（缺省 HEAD）新建。
 *
 * 目录名用 {@link checkoutDirectoryName} 编码成单段。
 * @param host - 宿主面（读池目录）。
 * @param sessionId - 目标会话 id（生成分支名用）。
 * @param source - 选中的源目录。
 * @param request - 分支名与基准。
 * @returns 检出的路径、分支、基准与仓库根。
 */
async function buildCheckout(
  host: WorktreeHost,
  sessionId: string,
  source: string,
  request: { readonly name?: string; readonly from?: string },
): Promise<CreatedWorktree> {
  const repositoryRoot = await repositoryRootOf(source)
  if (repositoryRoot === undefined) throw new Error(`源目录不是 Git 仓库：${source}`)
  const branch = request.name ?? generatedName(sessionId)
  return await checkoutAt(source, join(poolFor(host, repositoryRoot), checkoutDirectoryName(branch)), branch, request.from)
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
 * 该会话可用的源目录：绑定工作组时是工作组的目录；未绑定时退回会话所属工作区（再退当前目录）。
 *
 * 未绑定的会话也能建检出：对话框按工作区把那条目录列成「可建」，创建侧必须接受同一条
 * 目录，两边口径一致这条路才走得通。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param cwd - 会话当前目录。
 * @returns 可选的源目录（至少一条）。
 */
function candidateDirs(host: WorktreeHost, sessionId: string, cwd: string): readonly string[] {
  const dirs = host.groupDirsOf(sessionId)
  if (dirs !== undefined && dirs.length > 0) return dirs
  return [workspacePathOf(host, sessionId) ?? cwd]
}

/**
 * 省略 `source` 时的默认源目录。
 *
 * 绑定工作组：**组里每个 Git 仓库目录都建一条**（同一个分支），子仓库随各自父检出自动
 * 跟随，非 Git 目录跳过；未绑定：会话所属工作区（再退当前目录）。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param cwd - 会话当前目录。
 * @param dirs - 该会话可用的目录集合。
 * @returns 默认源目录（至少一条）。
 */
async function defaultSources(host: WorktreeHost, sessionId: string, cwd: string, dirs: readonly string[]): Promise<readonly string[]> {
  const entries = host.groupEntriesOf(sessionId)
  if (entries === undefined || entries.length === 0) return [workspacePathOf(host, sessionId) ?? cwd]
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
 * @param cwd - 会话当前目录。
 * @param requested - 请求里的源目录（空数组表示按当前目录推断）。
 * @returns 排好序、去重后的源目录。
 */
async function pickSources(
  host: WorktreeHost,
  sessionId: string,
  cwd: string,
  requested: readonly string[],
): Promise<string[]> {
  const dirs = candidateDirs(host, sessionId, cwd)
  const entries = host.groupEntriesOf(sessionId) ?? []
  const rootPath = entries[0]?.path
  const wanted = requested.length === 0 ? await defaultSources(host, sessionId, cwd, dirs) : [...requested]
  const sources: string[] = []
  for (const source of wanted) {
    const match = dirs.find(dir => samePath(dir, source))
    if (match === undefined) {
      throw fail(
        `源目录不在该会话可用的目录里：${source}；可用目录：${dirs.join('、')}`,
        'WORKTREE_SOURCE_NOT_IN_GROUP',
      )
    }
    if (!sources.some(existing => samePath(existing, match))) sources.push(match)
  }
  // 主目录优先，保证会话落在工作组的主仓库检出里。
  sources.sort((left, right) => {
    const leftRoot = rootPath !== undefined && samePath(left, rootPath) ? 0 : 1
    const rightRoot = rootPath !== undefined && samePath(right, rootPath) ? 0 : 1
    return leftRoot - rightRoot
  })
  // 同一仓库的多条目录（主目录与它的子目录各登记了别名）只建一条：一个分支只能被一个
  // 工作树检出。留会话当前所在的那条（迁回源目录时回到出发点），否则留排序后的第一条。
  // 必须排在重叠检查之前：同一仓库的「父目录 + 子目录」不是两个仓库，不该报重叠。
  const keeper = new Map<string, string>()
  for (const source of sources) {
    const root = await repositoryRootOf(source)
    const key = root === undefined ? `dir:${normalizeKey(source)}` : normalizeKey(root)
    const current = keeper.get(key)
    if (current === undefined || (samePath(source, cwd) && !samePath(current, cwd))) keeper.set(key, source)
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
 * 解析并校验一次建检出请求（不含 git 写动作）：所有入口共用这一份校验，
 * 避免「对话框能录、创建时才报错」的两套规则。
 * @param host - 宿主面。
 * @param target - 会话与它的 Agent。
 * @param request - 源目录与分支/基准。
 * @returns 准备好的参数。
 */
async function prepareWorktree(
  host: WorktreeHost,
  target: WorktreeTarget,
  request: WorktreeManyRequest,
): Promise<{ readonly cwd: string; readonly sources: readonly string[] }> {
  const cwd = host.cwdOf(target.session)
  if (cwd === undefined) throw fail('读不到会话的工作目录，无法确定源仓库', 'WORKTREE_INVALID_ARGS')
  return { cwd, sources: await pickSources(host, target.sessionId, cwd, request.sources) }
}

/**
 * 为校验好的源目录各建一个同分支检出，并把会话迁进主检出。
 *
 * 主检出 = 主目录那条（不在选中里时取第一条成功项）。其余登记为附加检出；每条检出
 * 建成后按源树相对路径补齐它下面的独立仓库（子仓库不单独选、跟着父检出一并建）。
 * 部分失败不抛：已建成功的写进记录并随结果带回 `failures`；主检出失败才抛。
 * @param host - 宿主面。
 * @param prepared - 已校验的源目录与目标会话。
 * @param request - 分支名与基准。
 * @param signal - 取消。
 * @returns 主检出、附加检出与失败明细。
 */
async function buildMany(
  host: WorktreeHost,
  prepared: { readonly target: WorktreeTarget; readonly cwd: string; readonly sources: readonly string[] },
  request: WorktreeManyRequest,
  signal?: AbortSignal,
): Promise<WorktreeManyResult> {
  const { target, sources } = prepared
  signal?.throwIfAborted()

  const workingDirectory = host.get('workingDirectory') as WorkingDirectoryLike | undefined
  if (typeof workingDirectory?.set !== 'function') {
    throw fail('这个 Host 不能移动会话工作目录（workingDirectory 缺失）', 'WORKTREE_UNAVAILABLE')
  }
  const built: WorktreeIntoResult[] = []
  const failures: Array<{ source: string; message: string }> = []
  const warnings: string[] = []
  const name = request.name
  // 先看哪些源目录已有同名检出（直接切进去）：一个分支同时只能被一个工作树检出。
  const entered = new Map<string, { path: string; baseCommit: string; repositoryRoot: string }>()
  if (name !== undefined) {
    for (const source of sources) {
      const existing = await existingCheckout(source, name)
      if (existing !== undefined) entered.set(source, existing)
    }
  }
  for (const source of sources) {
    signal?.throwIfAborted()
    try {
      const existing = name === undefined ? undefined : entered.get(source)
      if (existing !== undefined) {
        // 同一个检出可能同时被别的会话用着：两个会话会写同一份文件，提示而不是硬拒绝
        // （恢复旧会话、临时接手都是合理用法）。
        const owners = host.worktreeOwnersOf(existing.path).filter(owner => owner !== target.sessionId)
        if (owners.length > 0) {
          warnings.push(`检出 ${existing.path} 同时被会话 ${owners.join('、')} 使用（共享同一份工作区文件）`)
        }
        built.push({ path: existing.path, branch: name!, baseCommit: existing.baseCommit, repositoryRoot: existing.repositoryRoot, source })
        continue
      }
      built.push({ ...await buildCheckout(host, target.sessionId, source, request), source })
    } catch (error) {
      failures.push({ source, message: messageOf(error) })
    }
  }
  const primary = built[0]
  if (primary === undefined) {
    const detail = failures.map(failure => `${failure.source}：${failure.message}`).join('；')
    throw fail(`没有建成任何 worktree：${detail}`, 'WORKTREE_FAILED')
  }

  // 子仓库：父检出已经在位，按源树同一相对路径直接检出到它里面（失败只记明细）。
  // 直接切进去的既有检出首次创建时已补过子仓库，跳过（否则会报「目录已存在」）。
  const selected = new Set(sources.map(source => normalizeKey(source)))
  for (const entry of built) {
    signal?.throwIfAborted()
    if (entered.has(entry.source)) continue
    await checkoutChildren(entry.source, entry.path, entry.branch, selected, host.worktreeDepthOf(), failures)
  }

  // 建检出要花时间：解析目标时它还空闲，不代表现在还空闲。迁移动作前再确认一次，
  // 调用方自己除外（它本来就处在自己的轮次里）。这时已建出的检出不回滚——同名再进
  // 会直接切回它。
  if (!target.self) assertIdle((target.agent as { status?: string } | null)?.status)
  await workingDirectory.set(target.agent, primary.path, signal)
  const extras = built.slice(1).map(entry => ({ path: entry.path, branch: entry.branch, source: entry.source }))
  host.recordWorktree(target.sessionId, {
    path: primary.path,
    branch: primary.branch,
    source: primary.source,
    createdAt: new Date().toISOString(),
    extras,
  })
  host.refresh(target.session)
  return { primary, extras, failures, warnings }
}

/**
 * 按会话 id 建检出并迁移：先解析目标（必要时恢复冷会话），再建、再迁。
 * 对话框路由、`session_worktree` 与 `session_create` 的 `worktree` 参数都走这一条。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param request - 选中的源目录与分支/基准（`sources` 为空表示取默认）。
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
 * 在已解析的目标上建检出并迁移（不再解析/恢复会话）。
 * @param host - 宿主面。
 * @param target - 会话与它的 Agent。
 * @param request - 源目录与分支/基准。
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
  return await buildMany(host, { target, ...prepared }, request, signal)
}

/**
 * 给一条已建检出补齐它下面的独立仓库：检出直接落在父检出里的同一相对路径
 * （目录名与层级都和源树一致），分支名跟着父检出——已有就检出、没有就从子仓库自己的
 * HEAD 新建（`from` 是父仓库的基准，在子仓库里没有意义）。递归层数取插件配置。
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
    try {
      await checkoutAt(child.path, join(checkoutPath, ...child.relative), branch)
    } catch (error) {
      failures.push({ source: child.path, message: messageOf(error) })
    }
  }
}

/**
 * 迁回源目录：把会话的工作目录从主检出切回记录里的源目录，并清掉记录。
 *
 * 宿主 Stable 版没有 `exit_worktree`，所以这一半由本插件用 `workingDirectory.set`
 * 自己完成——只改目录，不删检出、不动分支（检出留着，可再进）。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @param exec - 工具执行上下文（调用方会话与取消信号）。
 * @returns 会话 id 与回源后的目录。
 */
export async function worktreeRestore(
  host: WorktreeHost,
  sessionId: string,
  exec?: ToolExecution,
): Promise<{ readonly sessionId: string; readonly path: string }> {
  const record = host.worktreeOf(sessionId)
  if (record === undefined) {
    throw fail('该会话没有 worktree 记录（可能已经从源目录重新开始）', 'WORKTREE_NOT_IN')
  }
  const target = await resolveWorktreeTarget(host, sessionId, exec)
  const workingDirectory = host.get('workingDirectory') as WorkingDirectoryLike | undefined
  if (typeof workingDirectory?.set !== 'function') {
    throw fail('这个 Host 不能移动会话工作目录（workingDirectory 缺失）', 'WORKTREE_UNAVAILABLE')
  }
  try {
    await workingDirectory.set(target.agent, record.source, exec?.signal)
  } catch (error) {
    throw fail(`迁回源目录失败：${messageOf(error)}`, 'WORKTREE_RESTORE_FAILED')
  }
  host.forgetWorktree(sessionId)
  host.refresh(target.session)
  return { sessionId, path: record.source }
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
  const tops = [record, ...record.extras]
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
  for (const top of tops) {
    for (const child of descendantRepos(top.source, new Set<string>(), host.worktreeDepthOf())) {
      const path = join(top.path, ...child.relative)
      if (!existsSync(join(path, '.git'))) continue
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

/** 迁回源目录的结果：源目录、离开的分支与仓库根。 */
export interface WorktreeExitResult {
  /** 会话切回后的目录（记录的源目录）。 */
  readonly path: string
  /** 离开的检出分支。 */
  readonly branch: string
  /** 离开时检出所在的提交。 */
  readonly baseCommit: string
  readonly repositoryRoot: string
  readonly source: string
  /** 离开时检出里的未提交文件数（含未跟踪）；0 表示干净。 */
  readonly dirty: number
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
  const repositoryRoot = await repositoryRootOf(record.source) ?? record.source
  const baseCommit = await gitLine(record.path, ['rev-parse', 'HEAD']) ?? ''
  // 退出前数一下未提交文件：检出留着，脏改动会留在那儿，提示一句免得忘。
  const dirty = await dirtyCount(record.path)
  const restored = await worktreeRestore(host, sessionId, exec)
  return { path: restored.path, branch: record.branch, baseCommit, repositoryRoot, source: record.source, dirty }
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
  /** 会话现在就在这条目录下（或 worktree 记录里的源目录是它）。 */
  readonly current: boolean
  /** `group` = 工作组/工作区里登记的目录；`child` = 工作组的目录下发现的独立仓库。 */
  readonly kind: 'group' | 'child'
  /** 子仓库所属的上级目录（工作组的目录之一）；`group` 行为 null。 */
  readonly parent: string | null
}

/** 对话框的数据面：当前会话的 worktree、绑定工作组与每条目录的可建性。 */
export interface WorktreeInfo {
  readonly sessionId: string
  /** 绑定工作组名；未绑定为 null。 */
  readonly profileName: string | null
  /** 插件配置的检出池目录（相对源仓库根）。 */
  readonly directory: string
  /** 插件配置的子仓库递归层数。 */
  readonly depth: number
  readonly worktree: WorkspaceWorktreeRecord | null
  readonly dirs: readonly WorktreeDirInfo[]
}

/** 会话是否在这条目录下：记录里的源目录优先，其次看当前工作目录。 */
function dirIsCurrent(cwd: string | undefined, path: string, record: WorkspaceWorktreeRecord | null): boolean {
  if (record !== null && samePath(record.source, path)) return true
  if (record !== null && record.extras.some(extra => samePath(extra.source, path))) return true
  return cwd !== undefined && insideDirectory(cwd, path)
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
    const extras = record.extras.length === 0 ? '' : `；另有 ${record.extras.length} 个仓库检出`
    return `worktree：分支 ${record.branch}（源 ${record.source}，共享 .git${extras}）`
  }
  // 找池的目录与建检出同一份口径：工作组的目录，未绑定时是会话所属工作区（再退当前目录）。
  const fallback = sessionId === '' ? undefined : workspacePathOf(host, sessionId) ?? host.cwdOf(session)
  const bases = host.groupDirsOf(sessionId) ?? (fallback === undefined ? [] : [fallback])
  const pool = host.worktreeDirectoryOf()
  const poolPath = bases
    .map(directory => join(directory, pool))
    .find(directory => existsSync(directory))
  if (poolPath === undefined) return ''
  return `worktree 目录：${poolPath}（Git worktree 池，编辑、查询时绕开）`
}

/**
 * 读对话框要展示的状态。未绑定工作组的会话退回它所属工作区（或当前目录）一条，
 * 这样「工作区」与「工作组」两种形态共用同一个对话框。
 *
 * 工作组的目录本身是仓库时，还会递归列出它下面的独立仓库（多仓库项目：`dsh-plugins` 下每个
 * 插件各是一个 git，层数取插件配置）。它们只作展示、不单独勾选——建检出时会随父检出一并
 * 建出，列出来是为了让用户看清哪些仓库会跟着一起检出。
 * @param host - 宿主面。
 * @param sessionId - 目标会话。
 * @returns 当前 worktree、工作组名与每条源目录的状态。
 */
export async function worktreeInfo(host: WorktreeHost, sessionId: string): Promise<WorktreeInfo> {
  const agents = host.get('agents') as AgentsLike | undefined
  const live = agents?.get?.(sessionId)
  const session = live?.session ?? null
  const cwd = session !== null ? host.cwdOf(session) : undefined
  const record = host.worktreeOf(sessionId) ?? null
  const profileName = host.groupNameOf(sessionId) ?? null
  const depth = host.worktreeDepthOf()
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
        kind: 'group',
        parent: null,
      })
    }
  } else {
    const fallback = workspacePathOf(host, sessionId) ?? cwd
    if (fallback !== undefined) {
      const probe = await probeRepo(fallback)
      dirs.push({
        alias: null,
        path: fallback,
        repo: probe.repositoryRoot !== undefined,
        repositoryRoot: probe.repositoryRoot ?? null,
        branch: probe.branch ?? null,
        current: true,
        kind: 'group',
        parent: null,
      })
    }
  }
  // 工作组的目录下递归找独立仓库（深度取插件配置）：父检出里那些位置本来就是空的，只有
  // 把它们列出来才能一起建。
  const seen = new Set(dirs.map(dir => normalizeKey(dir.path)))
  const children: DescendantRepo[] = []
  for (const group of dirs) {
    if (!group.repo) continue
    for (const child of descendantRepos(group.path, seen, depth)) {
      seen.add(normalizeKey(child.path))
      children.push(child)
    }
  }
  const childProbes = await mapLimited(children, PROBE_CONCURRENCY, async child => await probeRepo(child.path))
  for (const [index, child] of children.entries()) {
    const probe = childProbes[index]!
    if (probe.repositoryRoot === undefined) continue
    dirs.push({
      alias: child.relative.join('/'),
      path: child.path,
      repo: true,
      repositoryRoot: probe.repositoryRoot,
      branch: probe.branch ?? null,
      current: dirIsCurrent(cwd, child.path, record),
      kind: 'child',
      parent: child.parentPath,
    })
  }
  return {
    sessionId,
    profileName,
    directory: host.worktreeDirectoryOf(),
    depth,
    worktree: record,
    dirs,
  }
}
