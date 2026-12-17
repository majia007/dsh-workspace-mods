/**
 * 检出工作区状态读取与清理：`git status --porcelain` 解析、干净判定、脏文件计数、移除检出。
 * @module host/worktree/status
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { git, gitChange, normalizeKey, repositoryRootOf } from './git.ts'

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
export async function cleanCheckout(path: string, ignore: readonly string[] = []): Promise<boolean> {
  const entries = await statusEntries(path, 'all')
  if (entries === undefined) return false
  const prefixes = ignore.map(relative => normalizeKey(relative.replace(/\/+$/, '')))
  return entries.every(entry => {
    const key = normalizeKey(entry.path.replace(/\/+$/, ''))
    return prefixes.some(prefix => key === prefix || key.startsWith(`${prefix}/`))
  })
}

/** 检出里的未提交文件数（含未跟踪）；读不到状态按 0 算。嵌在里面的子仓库检出是独立仓库，不算。 */
export async function dirtyCount(path: string): Promise<number> {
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
export async function removeCheckout(source: string, path: string): Promise<void> {
  const repositoryRoot = await repositoryRootOf(source)
  if (repositoryRoot === undefined) throw new Error(`源目录不是 Git 仓库：${source}`)
  await gitChange(repositoryRoot, ['worktree', 'remove', '--', path])
}
