/**
 * 仓库目录树的只读发现：子仓库递归发现与检出依赖提示。
 * @module host/worktree/repo-tree
 */
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { normalizeKey } from './git.ts'

/** 递归发现的一个独立仓库（多仓库项目里的子项目）。 */
export interface DescendantRepo {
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
export function descendantRepos(parent: string, exclude: ReadonlySet<string>, depth: number): DescendantRepo[] {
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
 * 新建检出的构建依赖提示：检出只带 git 跟踪的文件，`node_modules`/`target` 这类
 * 产物不会跟过来。只提示一次（新建时），不替用户安装。
 * @param checkout - 检出目录。
 * @returns 提示句（没有可提示的内容时为空数组）。
 */
export function dependencyHints(checkout: string): string[] {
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
