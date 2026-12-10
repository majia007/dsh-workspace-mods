/**
 * 目录路径比较（浏览器端）。
 *
 * 工作区路径来自宿主注册表（已 realpath、无尾分隔符），配置里的路径可能是手输留下的
 * 写法，所以两边都去尾分隔符再比；Windows 形态（带反斜杠）忽略大小写，与 Host 的
 * `rootKey` 同口径。对话框的下拉与浏览区解析「主目录对应哪个工作区」共用这一份。
 * @module client/profiles/paths
 */

/**
 * 两个路径是否指向同一个目录。
 * @param left - 一侧路径。
 * @param right - 另一侧路径。
 * @returns 是否等价。
 */
export function samePath(left: string, right: string): boolean {
  const norm = (value: string): string => {
    const trimmed = value.trim().replace(/[\\/]+$/, '')
    // 按盘符/UNC 判断 Windows 形态，不能只看是否含反斜杠——POSIX 路径里反斜杠是合法字符，
    // 那样会把 `/a\B` 与 `/a\b` 误判成同一目录。Windows 形态统一分隔符并忽略大小写。
    const windows = /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')
    return windows ? trimmed.replace(/\//g, '\\').toLowerCase() : trimmed
  }
  return norm(left) === norm(right)
}

/**
 * 工作组的目录集合是否包含这条路径（与 Host 的 `profileContainsDirectory` 同口径）。
 *
 * 覆盖三种用途：会话模式下的候选筛选、绑定按钮是否出现、侧栏是否把会话画进组行。
 * @param profile - 工作组的目录集合（主目录 + 附加目录）。
 * @param path - 会话工作区路径。
 * @returns 是否包含。
 */
export function profileContainsPath(
  profile: { readonly root: string; readonly extras: readonly { readonly path: string }[] },
  path: string,
): boolean {
  return [profile.root, ...profile.extras.map(extra => extra.path)].some(candidate => samePath(candidate, path))
}
