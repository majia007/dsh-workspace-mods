/**
 * Git 子进程、失败摘要与仓库探查。
 *
 * 全部 git 调用异步执行：这里是 Host 进程，同步等子进程会把所有会话的流式输出一起
 * 卡住（多仓库目录探测一次要起几十个 `git`）。失败输出在这里压成可读摘要，不把整屏
 * stderr 透传给模型。
 * @module host/worktree/git
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fail } from '../tool-errors.ts'
import { insideDirectory } from '../profiles.ts'

/** 子进程输出上限：`git status` 在又大又脏的检出里可能很长，默认的 1MB 不够。 */
const GIT_MAX_BUFFER = 64 * 1024 * 1024

/** 对话框探测目录时的并发数：够把几十个 `git` 的等待叠起来，又不会一次起一大堆进程。 */
export const PROBE_CONCURRENCY = 8

/**
 * win32 下每次 git 调用都带 `core.longpaths`：检出池目录叠上深层包路径很容易越过
 * Windows 的 260 字符上限，而 `core.longpaths` 是 git 自己的开关，不能指望用户机器
 * 的全局配置已经打开。
 */
const LONG_PATH_ARGS: readonly string[] = process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []

/** 两个路径是否同一个目录（win32 大小写与分隔符归一）。 */
export function samePath(left: string, right: string): boolean {
  return insideDirectory(left, right) && insideDirectory(right, left)
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 运行中的会话拒绝迁移：换目录会让在跑轮次的相对路径假设失效。 */
export function assertIdle(status: string | undefined): void {
  if (status === 'running') {
    throw fail('目标会话正在运行；等它空闲后再迁移（或先让它结束当前轮次）', 'WORKTREE_TARGET_BUSY')
  }
}

/** 路径比较键：分隔符归一、win32 忽略大小写。 */
export function normalizeKey(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * 有限并发地跑一批异步任务，结果顺序与输入一致。
 * @param items - 输入。
 * @param limit - 同时在途的上限。
 * @param task - 单项任务。
 */
export async function mapLimited<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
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
export function git(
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
export async function gitLine(directory: string, args: readonly string[]): Promise<string | undefined> {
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
export function gitChange(directory: string, args: readonly string[], env?: NodeJS.ProcessEnv): Promise<string> {
  return git(directory, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], {
    // 大仓库首次检出可能很久；单条命令给 5 分钟。
    timeout: 300_000,
    env,
  })
}

/** 目录所在仓库根；不是仓库时为 undefined。 */
export async function repositoryRootOf(directory: string): Promise<string | undefined> {
  return await gitLine(directory, ['rev-parse', '--show-toplevel'])
}

/** 目录当前的 git 分支；游离 HEAD 时返回提交短号，不是仓库时为 undefined。 */
async function currentBranchOf(directory: string): Promise<string | undefined> {
  const branch = await gitLine(directory, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (branch === undefined) return undefined
  return branch === 'HEAD' ? gitLine(directory, ['rev-parse', '--short', 'HEAD']) : branch
}

/** 本地是否已有该分支（`rev-parse --verify` 有输出即存在）。 */
export async function localBranchExists(directory: string, branch: string): Promise<boolean> {
  return await gitLine(directory, ['rev-parse', '--verify', `refs/heads/${branch}`]) !== undefined
}

/** 一条目录的仓库探测结果；不是仓库时两项都为 undefined。 */
export interface RepoProbe {
  readonly repositoryRoot: string | undefined
  readonly branch: string | undefined
}

export async function probeRepo(directory: string): Promise<RepoProbe> {
  const [repositoryRoot, branch] = await Promise.all([repositoryRootOf(directory), currentBranchOf(directory)])
  return { repositoryRoot, branch }
}

/**
 * 读仓库里配置的 filter 驱动并在本命令里全部禁用：不让 clean/smudge/process 在检出时
 * 跑起来，慢或失败都不该拖住迁移。
 * @param repositoryRoot - 仓库根目录。
 * @returns `GIT_CONFIG_*` 环境变量。
 */
export async function filterOverrides(repositoryRoot: string): Promise<NodeJS.ProcessEnv> {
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
 * 该分支已被工作树检出的全部位置（池内预期路径的判定在调用方）。
 *
 * 一个分支同时只能在一个工作树里被检出。源仓库根自己检出该分支不算工作树检出、
 * 也不在此列（调用方按「分支已存在且无池内检出 → 建新检出」处理，见预检）。
 * @param repositoryRoot - 源仓库根。
 * @param branch - 分支名。
 * @returns 检出目录列表（可能为空）。
 */
export async function checkoutsOfBranch(repositoryRoot: string, branch: string): Promise<string[]> {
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
