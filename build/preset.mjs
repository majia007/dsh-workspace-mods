/**
 * 本包的产物声明:稳定内核在 `./preset-kernel.mjs`(生成文件,勿手改)。
 *
 * Node 半边(投影 + 注入 + 路由)+ client bundle;类名映射 `dsws-[local]`(全局前缀式类名,
 * 与迁移前自制编译的产物类名一致),样式走定序注册表(`ordered`)。
 */
import { relative } from 'node:path'
import { defineConfigs, PKG_ROOT } from './preset-kernel.mjs'

/** CSS Modules 类名前缀(不含连字符);与样式里的 `dsws-` 类名空间一致。 */
export const CSS_PREFIX = 'dsws'

/**
 * 样式表注入顺序(相对 `src/client` 的 POSIX 路径)。顺序是视觉契约的一部分:
 * 前缀式类名让跨文件同名类坍缩成同一选择器,冲突属性的胜者由后注入的表决定
 * (如 Rows 和 WorkspaceBrowser 共享 renameInput,后注入的 Browser 表决定冲突属性)。
 * `tokens.module.css` 必须首位:它是共享字号变量块的生成文件,后面的表都引用 `--dsws-fs-*`。
 * 新增 *.module.css 必须登记进这里,漏登记构建直接报错。
 */
const CSS_SHEET_ORDER = [
  'tokens.module.css',
  'WorkspacePicker.module.css',
  'rows/Rows.module.css',
  'rows/WorkspaceBrowser.module.css',
  'archive/ArchiveDialog.module.css',
  'ui/FilterSelect.module.css',
  'profiles/HeroWorkgroupChip.module.css',
  'profiles/MainDirChip.module.css',
  'profiles/WorktreeChip.module.css',
  'profiles/ProfilesDialog.module.css',
  'profiles/WorktreeDialog.module.css',
  'config/ConfigPage.module.css',
]

/** 把产物注释里的 `\0dsh-css:<本机绝对路径>` 归一为相对包根的 POSIX 路径,避免发布包带本机目录。 */
function stripCssAbsPaths() {
  return {
    name: 'strip-css-abs-paths',
    renderChunk(code) {
      return code.replace(/^(\s*\/\/ \\0dsh-css:)(.+\.module\.css\.mjs)$/gm, (_match, prefix, rawPath) => {
        const rel = relative(PKG_ROOT, rawPath).replaceAll('\\', '/')
        return prefix + rel
      })
    },
  }
}

export function makeConfigs() {
  const configs = defineConfigs({
    client: { cssPrefix: CSS_PREFIX, sheets: 'ordered', sheetOrder: CSS_SHEET_ORDER },
  })
  const client = configs.at(-1)
  if (client !== undefined) {
    client.sourcemap = false
    client.plugins = [...(client.plugins ?? []), stripCssAbsPaths()]
  }
  return configs
}
