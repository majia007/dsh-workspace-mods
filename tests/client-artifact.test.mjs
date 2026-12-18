// Client bundle artifact test: the browser half must ship as the loader's
// lazy-CJS factory artifact with module-table externals only (node cannot
// mount it — these are static shape checks over the built bytes).
//
// 断言迁移自 esbuild 版(tsdown/rolldown 产物):banner/footer 按 rolldown 重排后的
// 形状断言(不锚定单行字节);类名映射断言用 "local": "dsws-local" 映射对(与迁移前
// 自制编译逐字节一致,见 build/preset.mjs 的 CSS_PREFIX);ensureStyles 机制随迁移
// 删除——CSS Modules 注入器按标签复用并更新样式。inject/apply 的功能性断言
// 在 scripts/harness.mjs(离线激活)。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

test('client bundle is a loader factory registration for this package', () => {
  // rolldown re-prints the banner through its codegen: the single-line banner
  // lands as an indented multi-line head. Assert the registration head by
  // shape, not by exact bytes.
  assert.match(
    bundle,
    /^window\.__ModuleLoader__\.load\(\{\s*id: "@jia-tools\/dsh-workspace-mods",\s*factory: \(require\) => \{/,
    'bundle must open with the factory registration banner',
  )
  const closing = bundle.trimEnd().replace(/\n*\/\/# sourceMappingURL=client\.js\.map$/, '')
  assert.match(closing, /return module\.exports;\s*\}\s*\}\);$/, 'bundle must close the factory')
})

test('client bundle resolves shared modules through the module table only', () => {
  // 以同一个提取器核对完整集合；漏掉 require 的开引号时必须报缺项，不能把空表当作没有越界。
  const requested = [...bundle.matchAll(/\brequire\(\s*(["'])([^"']+)\1\s*\)/g)].map(match => match[2])
  assert.deepEqual([...new Set(requested)].sort(), [
    'react',
    'react/jsx-runtime',
    'react-dom',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-primitives',
  ].sort())
})

test('client bundle exports the plugin entry face', () => {
  assert.match(bundle, /exports\.apply = apply;/)
  assert.match(bundle, /exports\.inject = inject;/)
})

test('injects the twelve stylesheets through the CSS-modules injector', () => {
  // Each *.module.css ships as an injector module registering into the ordered
  // registry (CSS_SHEET_ORDER in build/preset.mjs); the flush injects one
  // data-plugin-css tagged <style> per sheet, tag = package/basename.
  for (const sheet of [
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
  ]) {
    assert.ok(bundle.includes(`"${sheet}"`), `the ${sheet} sheet must be in the registry order`)
  }
  assert.match(bundle, /dataset\.pluginCss/)
  assert.match(bundle, /data-plugin-css=/)
})

test('class names keep the dsws- prefix of the pre-migration compiler', () => {
  // dsws-[local] mapping (build/preset.mjs): identical bytes to the hand-rolled
  // esbuild-era prefixing, so the live DOM class names do not change with the
  // bundler swap. Identity mapping (model-efforts) is NOT applicable here:
  // this package's locals are bare names (sessionRow), not full namespaces.
  assert.match(bundle, /"sessionRow": "dsws-sessionRow"/)
  assert.match(bundle, /"modalError": "dsws-modalError"/)
  // The Workspace header's folded-group badges ride the same mapping.
  assert.match(bundle, /"pendingBadge": "dsws-pendingBadge"/)
  assert.match(bundle, /"completedBadge": "dsws-completedBadge"/)
  // 异常中止的红色计数徽标与后台图标上的红点角标。
  assert.match(bundle, /"abortedBadge": "dsws-abortedBadge"/)
  assert.match(bundle, /"backgroundGlyphAbortBadge": "dsws-backgroundGlyphAbortBadge"/)
  // 工作组配置对话框（类名带 profiles 前缀，避免与 fork 的同名宿主类互相覆盖）。
  assert.match(bundle, /"profilesDirAlias": "dsws-profilesDirAlias"/)
  assert.match(bundle, /"profilesMainBadge": "dsws-profilesMainBadge"/)
  // 带筛选的下拉（公共组件，类名带 filterSelect 前缀）。
  assert.match(bundle, /"filterSelectTrigger": "dsws-filterSelectTrigger"/)
  assert.match(bundle, /"filterSelectRow": "dsws-filterSelectRow"/)
  // 快速归档弹窗（同样是带 archive 前缀的域类名）。
  assert.match(bundle, /"archiveDaysRow": "dsws-archiveDaysRow"/)
  assert.match(bundle, /"archiveModal": "dsws-archiveModal"/)
  // 新会话 hero 行的工作组 chip。
  assert.match(bundle, /"heroChip": "dsws-heroChip"/)
  // hero chip 的加载/移除态：占位、转圈、叉号、错误态。
  assert.match(bundle, /"heroChipSkeleton": "dsws-heroChipSkeleton"/)
  assert.match(bundle, /"heroChipSpinner": "dsws-heroChipSpinner"/)
  assert.match(bundle, /"heroChipRemove": "dsws-heroChipRemove"/)
  assert.match(bundle, /"heroChipError": "dsws-heroChipError"/)
  assert.match(bundle, /"heroChipRetry": "dsws-heroChipRetry"/)
  // 会话顶部的只读主目录 chip。
  assert.match(bundle, /"mainDirChip": "dsws-mainDirChip"/)
  assert.match(bundle, /"mainDirChipIcon": "dsws-mainDirChipIcon"/)
  assert.match(bundle, /"mainDirChipLabel": "dsws-mainDirChipLabel"/)
  // 「工作台配置」独立配置页（类名带 configPage 前缀，与旧 ConfigSection 表单不同表）。
  assert.match(bundle, /"configPage": "dsws-configPage"/)
  assert.match(bundle, /"configPageHead": "dsws-configPageHead"/)
  assert.match(bundle, /"configPageTabs": "dsws-configPageTabs"/)
  assert.match(bundle, /"configPageTabActive": "dsws-configPageTabActive"/)
  assert.match(bundle, /"configPageScroll": "dsws-configPageScroll"/)
  assert.match(bundle, /"configPageCard": "dsws-configPageCard"/)
  assert.match(bundle, /"configPageSubagentItem": "dsws-configPageSubagentItem"/)
  // 旧配置表单的类名不应再出现在产物里。
  assert.doesNotMatch(bundle, /"configSection"\s*:/)
  assert.equal(bundle.includes('dsws-configSection'), false)
})

test('standalone config page ships its route, tab hooks and field anchors', () => {
  // 数据面两处路由常量都迁到新路径（旧路径只留 Host 别名，不再由客户端请求）。
  assert.ok(bundle.includes('/workspace-mods/api/profiles'), 'client must call the renamed profiles route')
  assert.equal(bundle.includes('/workspace-sidebar/api/profiles'), false, 'client must not keep the legacy route')
  // 真机/冒烟锚点：页面根、页签按钮、未保存标记与稳定 data-field。
  assert.ok(bundle.includes('data-config-page'), 'page root must carry data-config-page')
  assert.ok(bundle.includes('"data-tab"') || bundle.includes('data-tab'), 'tab buttons must carry data-tab')
  assert.ok(bundle.includes('data-dirty'), 'tab buttons must carry data-dirty when dirty')
  assert.ok(bundle.includes('data-field'), 'form controls must carry stable data-field')
  // 带草稿页签的字段锚点（工作组页签无字段锚点）与页面结构标记都随产物发出；
  // 页脚常驻提示用描述性文案（不写页签数量，增减页签无需改文案与断言）。
  for (const marker of [
    'display.visibleLimit', 'messaging.readMode', 'worktree.directory',
    'subagents.item.', '各页签的草稿互相独立',
  ]) {
    assert.ok(bundle.includes(marker), `config page marker ${marker} must ship`)
  }
  // 新动作形状：subagents 保存带整段配置；旧配置槽注册与表单文案不再出现。
  assert.ok(bundle.includes('"subagents"'), 'subagents action/snapshot field must ship')
  assert.equal(bundle.includes('plugins.bundle.config'), false, 'old bundle config slot must be gone')
  assert.equal(bundle.includes('plugins.row.config'), false, 'old row config slot must be gone')
})

test('archive candidates skip Sessions the list has not pulled yet', () => {
  // 名单（工作区/工作组的 sessionIds）可能先于列表快照到达：没有摘要就没有行上的时间，
  // 拿 0 当时间会把看不见的会话当成最旧的一批归档掉。tree.ts 的行派生用同一判据。
  assert.match(bundle, /const summary = list\.byId\[id\];\s*if \(summary === void 0\) continue;/)
  assert.doesNotMatch(bundle, /lastActivityAt: summary === void 0 \? 0 : sessionUpdatedAt\(summary\)/)
})

/** 两条断言独立运行也必须读到所有表，否则「无重复」只是在检查空集合。 */
function classMaps() {
  const maps = [...bundle.matchAll(/var (\w+)_module_css_default = \{([\s\S]*?)\n\t+\};/g)]
  assert.equal(maps.length, 11, 'tokens 无类名；类名表按有类名的十一张表计数')
  return maps.map(([, name, body]) => {
    const keys = [...body.matchAll(/^\s*"([^"]+)":/gm)].map(match => match[1])
    assert.ok(keys.length > 0, `${name} 必须含类名`)
    return { name, keys }
  })
}

test('class-map keys are sorted so two builds emit identical bytes', () => {
  // lightningcss hands back `exports` in its hash-map iteration order, which
  // changes per process: unsorted keys make lib/client.js differ on every
  // build (three builds, three hashes, observed). build/preset.mjs sorts the
  // key set; this guards the reproducibility fix on the artifact.
  for (const { name, keys } of classMaps()) {
    assert.deepEqual(keys, [...keys].sort(), `${name} class keys must be emitted sorted`)
  }
})

test('no stylesheet shadows another stylesheet\'s local class name', () => {
  // dsws-[local] means same-named locals collapse into one global selector and
  // the later sheet in CSS_SHEET_ORDER wins. A new domain class like `root`
  // therefore rewrites the sidebar layout. Only the pre-existing collisions are
  // allowed; everything else must carry a domain prefix.
  // 只放行指定文件之间的历史同名；其它表再用 title 或 renameInput 一样会覆盖侧栏。
  const deliberate = new Map([
    ['renameInput', ['Rows', 'WorkspaceBrowser']],
    ['title', ['Rows', 'WorkspacePicker']],
  ])
  const owners = new Map()
  for (const { name, keys } of classMaps()) {
    for (const key of keys) {
      if (!owners.has(key)) owners.set(key, [])
      owners.get(key).push(name)
    }
  }
  for (const [key, names] of owners) {
    if (names.length > 1) assert.deepEqual(names.sort(), deliberate.get(key), `跨表类名 ${key} 冲突，请加域前缀`)
  }
})

test('swaps the shipped workspace browser entry in place, keeping the safety net', () => {
  // The whole mechanism: find the priority-0 registration of the single-slot
  // region, swap its component for the fork (error boundary falls back to the
  // original), nudge the renderer with a transient priority-1 entry, and
  // re-try on late registrations via slot subscription.
  assert.match(bundle, /SLOT = "sidebar\.workspaces"/)
  assert.match(bundle, /name: SLOT/)
  assert.match(bundle, /priority: 1/)
  assert.match(bundle, /getDerivedStateFromError/)
  assert.match(bundle, /componentDidCatch/)
})

test('persists the sidebar width under the plugin storage key', () => {
  assert.match(bundle, /SIDEBAR_WIDTH_KEY = "dsh-workspace-sidebar:sidebar-width"/)
  assert.match(bundle, /localStorage\.getItem\(SIDEBAR_WIDTH_KEY\)/)
  // 0.3.0 的官方宽度存档优先于插件键：键名写错不会报错，只会静默回落旧值。
  assert.match(bundle, /LAYOUT_WIDTHS_KEY = "dsh\.layout\.widths"/)
  assert.match(bundle, /localStorage\.getItem\(LAYOUT_WIDTHS_KEY\)/)
})

test('collapse all returns the list scroller to the top', () => {
  // 组多时折叠后列表仍可能高于一屏：停在原处会看到收起后的中间一段（docs/sidebar-fork.md 第 11 条）。
  assert.match(bundle, /querySelector\("\[data-sidebar-list-area\]"\)\?\.scrollTo\(\{\s*top: 0\s*\}\)/)
})

test('background-running screen-reader copy ships from the plugin dictionary', () => {
  // 折叠工作区行的后台读屏文案走插件自己的 workspace-sidebar 命名空间:上游
  // workspace 字典没有这个键(宿主 locale 查找回退成原始键名),t 座位解析不出。
  assert.ok(bundle.includes('后台任务运行中'), 'zh copy must ship in the plugin dictionary')
  assert.ok(bundle.includes('Background tasks running'), 'en copy must ship in the plugin dictionary')
  assert.ok(!/\bt\(\s*["']status\.backgroundRunning["']\s*\)/.test(bundle), 'must not read the key through the upstream workspace seat')
})

test('abnormal-ending copy ships from the plugin dictionary', () => {
  // 同一个理由:上游 workspace 字典没有「任务异常中止/被中断」与它的计数文案。
  assert.ok(bundle.includes('任务异常中止'), 'zh abort copy must ship')
  assert.ok(bundle.includes('任务被中断'), 'zh crash copy must ship')
  assert.ok(bundle.includes('Task ended abnormally'), 'en abort copy must ship')
  assert.ok(bundle.includes('Task interrupted'), 'en crash copy must ship')
  assert.ok(!/\bt\(\s*["']status\.aborted/.test(bundle), 'must not read the key through the upstream workspace seat')
})

test('background-task status copy ships from the plugin dictionary', () => {
  // 上游 workspace 字典不认识 job:会话行/悬浮卡的后台任务文案只能走插件自己的命名空间。
  assert.ok(bundle.includes('{n} 个后台任务运行中'), 'zh job copy must ship')
  assert.ok(bundle.includes('{n} background task running'), 'en singular job copy must ship')
  assert.ok(bundle.includes('{n} background tasks running'), 'en plural job copy must ship')
  assert.ok(!/\bt\(\s*["']status\.jobsRunning/.test(bundle), 'must not read the key through the upstream workspace seat')
})

test('keeps the abort acknowledgements under the plugin storage key', () => {
  // 已读记录必须在 DSH 重启后仍然有效(崩溃恰恰发生在重启前),所以落浏览器存储。
  assert.match(bundle, /SEEN_ABORTS_KEY = "dsh-workspace-sidebar:seen-aborts"/)
  assert.match(bundle, /localStorage/)
})

test('the group clear-notifications copy ships from the plugin dictionary', () => {
  // 「已读」文本按钮的按钮字、悬停与读屏文案:上游 workspace 字典没有这些键。
  assert.match(bundle, /row\.markGroupRead["']?\s*:\s*["']已读["']/, 'zh button text must ship in the plugin dictionary')
  assert.ok(bundle.includes('一键清除本组通知'), 'zh hint copy must ship in the plugin dictionary')
  assert.ok(bundle.includes('Read: clear notifications in'), 'en aria copy must ship in the plugin dictionary')
  // WCAG 2.5.3 Label in Name:可访问名必须包含可见文字,否则读屏念出来的和看到的对不上。
  assert.match(bundle, /row\.markGroupRead\.aria["']?\s*:\s*["']已读：一键清除本组通知/, 'zh aria name must start with the visible label')
  assert.ok(bundle.includes('markReadButton'), 'the hollow badge-shaped button class must ship')
  assert.ok(!/\bt\(\s*["']row\.markGroupRead/.test(bundle), 'must not read the key through the upstream workspace seat')
})

test('keeps the completion acknowledgements under the plugin storage key', () => {
  assert.match(bundle, /SEEN_COMPLETIONS_KEY = "dsh-workspace-sidebar:seen-completions"/)
})

test('persisting an acknowledgement never runs inside a state updater', () => {
  // 两份已读表都在事件回调里同步算表、写盘、再提交:setState 的更新器按纯函数对待,
  // StrictMode 下会调两次、也可能被延后,写盘放进去会重复落盘或晚于点击。
  for (const write of [/writeSeenAborts\(/, /writeSeenCompletions\(/]) {
    const updaters = bundle.match(/set(?:Seen|SeenCompletions)\(\s*(?:previous|prev)\s*=>\s*\{[^}]*\}\s*\)/g) ?? []
    for (const updater of updaters) assert.ok(!write.test(updater), `${write} must not run inside ${updater}`)
  }
  assert.match(bundle, /const next = ackCompletions\(seenRef\.current, entries\)/)
  assert.match(bundle, /const next = ackAborts\(seenRef\.current, entries\)/)
})

test('carries no ask-choice polling surface', () => {
  // ask-choice 已归档：侧栏只读宿主投影，不再轮询另一个插件的路由。
  assert.ok(!bundle.includes('__DSH_BOOT__'), 'no page-runtime roster read')
  assert.ok(!bundle.includes('@jia-tools/dsh-ask-choice'))
  assert.ok(!bundle.includes('/ask-choice/api/pending'))
})
