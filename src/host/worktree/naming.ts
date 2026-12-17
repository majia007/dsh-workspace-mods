/**
 * 检出目录名编码（纯函数）。
 *
 * 检出池里的目录名必须单段、可逆、跨平台合法；规则见 {@link checkoutDirectoryName}。
 * @module host/worktree/naming
 */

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
