/**
 * 目录路径比较（浏览器端）。
 *
 * 工作区路径来自宿主注册表（已 realpath、无尾分隔符），配置里的路径可能是手输留下的
 * 写法，所以两边按绝对路径消去点段再比。浏览器没有 node:path，跨端判等用例见
 * `tests/profiles-paths.test.mjs`；工作区选择器、主目录别名与绑定判定共用这一份。
 * @module client/profiles/paths
 */

/**
 * 两个路径是否指向同一个目录。
 * @param left - 一侧路径。
 * @param right - 另一侧路径。
 * @returns 是否等价。
 */
export function samePath(left: string, right: string): boolean {
  return left === right || directoryKey(left) === directoryKey(right)
}

function directoryKey(value: string): string {
  // 先识别盘符根与 UNC 共享根，避免 D:\ 退成相对路径 D:，或 .. 越过共享根。
  const trimmed = value.trim()
  const windows = /^[A-Za-z]:[\\/]/.test(trimmed) || /^(?:\\\\|\/\/)[^\\/]/.test(trimmed)
  const path = windows ? trimmed.replace(/\\/g, '/').toLowerCase() : trimmed
  const root = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/.exec(path)?.[0]
  if (!root) return path
  const parts: string[] = []
  for (const part of path.slice(root.length).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return (root.endsWith('/') ? root : `${root}/`) + parts.join('/')
}

/**
 * 工作组的目录集合是否包含这条路径（与 Host 的 `profileContainsDirectory` 同口径）。
 *
 * @param profile - 工作组的目录集合（默认主目录 + 附加目录）。
 * @param path - 会话工作区路径。
 * @returns 是否包含。
 */
export function profileContainsPath(
  profile: { readonly root: string; readonly extras: readonly { readonly path: string }[] },
  path: string,
): boolean {
  return samePath(profile.root, path) || profile.extras.some(extra => samePath(extra.path, path))
}
