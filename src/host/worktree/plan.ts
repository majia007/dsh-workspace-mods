/**
 * 分支校验、检出池位置查询与只读预检。
 *
 * 本模块只读：分支须在仓库里存在；已有工作树检出必须直接位于池目录下；无检出时
 * 池内目标未被占用。任一不过抛带错误码的错。建池与写 `.gitignore` 在 `checkout.ts`。
 * @module host/worktree/plan
 */
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fail } from '../tool-errors.ts'
import { checkoutsOfBranch, gitLine, localBranchExists, repositoryRootOf, samePath } from './git.ts'
import { checkoutDirectoryName } from './naming.ts'
import type { WorktreeHost, WorktreePlan } from './types.ts'

/**
 * 分支名格式校验（与仓库无关）：`git check-ref-format` 为权威判据，另拒以 `-` 开头、
 * 单独的 `@`、形似已 URL 编码的 `%XX` 序列（防外部预编码导致双重编码）。
 * @param name - 原始分支名（由调用方原样传入，工具内统一编码）。
 */
export async function assertValidBranchName(name: string): Promise<void> {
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

/** 某分支在源仓库池内预期的检出路径（只拼路径、不建目录；预检与建检出共用同一口径）。 */
function poolTargetFor(host: WorktreeHost, repositoryRoot: string, branch: string): string {
  return join(repositoryRoot, host.worktreeDirectoryOf(), checkoutDirectoryName(branch))
}

/**
 * 对一条源目录做迁移前预检（全部只读，不建池、不写任何文件）：
 * 分支须在该仓已存在；已有工作树检出必须直接位于池目录下（目录名按当前或历史命名规则都认）；
 * 无检出时校验池内目标未被占用。任一不过抛带错误码的错，消息给出定位。
 * @param host - 宿主面（池目录口径）。
 * @param source - 选中的源目录。
 * @param branch - 原始分支名。
 */
export async function planCheckout(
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
