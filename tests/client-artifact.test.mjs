// Client bundle artifact test: the browser half must ship as the loader's
// lazy-CJS factory artifact with module-table externals only (node cannot
// mount it — these are static shape checks over the built bytes).
//
// 断言迁移自 esbuild 版(tsdown/rolldown 产物):banner/footer 按 rolldown 重排后的
// 形状断言(不锚定单行字节);类名映射断言用 "local": "dsws-local" 映射对(与迁移前
// 自制编译逐字节一致,见 build/preset.mjs 的 CSS_PREFIX);ensureStyles 机制随迁移
// 删除——CSS Modules 注入器是官方 preset 的 skip-if-present 语义。inject/apply 的
// 功能性断言在 scripts/harness.mjs(离线激活)。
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
  // The fork's actual request surface: react + jsx-runtime for the components,
  // store for defineStore/createSnapshotStore, primitives for the UI components
  // and icons. react-dom and cordis sit in no import the tree keeps — the fork
  // ships no navigation/shortcut implementation copies at all (the trimmed type
  // face in contract/workspace.ts is type-only and erased).
  for (const external of [
    'react',
    'react/jsx-runtime',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-primitives',
  ]) {
    assert.ok(bundle.includes(`require("${external}")`), `${external} must stay an external require`)
  }
  // The bundle-purity shape: @deepseek-ai packages may appear only as the
  // declared module-table requires above — everything else stays type-only
  // and is erased at build (the api/ui contract faces the fork consumes).
  const allowed = new Set(['@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives'])
  const offenders = [...bundle.matchAll(/(?:require\(|from\s*")(@deepseek-ai\/[^"]+)["')]/g)]
    .map(match => match[1])
    .filter(name => !allowed.has(name))
  assert.deepEqual(offenders, [])
})

test('client bundle exports the plugin entry face', () => {
  assert.match(bundle, /exports\.apply = apply;/)
  assert.match(bundle, /exports\.inject = inject;/)
})

test('injects the eleven stylesheets through the CSS-modules injector', () => {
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
    'profiles/WorktreeChip.module.css',
    'profiles/ProfilesDialog.module.css',
    'profiles/WorktreeDialog.module.css',
    'config/ConfigSection.module.css',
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
  assert.match(bundle, /"modalAction": "dsws-modalAction"/)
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
  // 新会话 hero 行的只读工作组 chip。
  assert.match(bundle, /"heroChip": "dsws-heroChip"/)
  // 组合包详情页的显示配置分区。
  assert.match(bundle, /"configSection": "dsws-configSection"/)
})

test('archive candidates skip Sessions the list has not pulled yet', () => {
  // 名单（工作区/工作组的 sessionIds）可能先于列表快照到达：没有摘要就没有行上的时间，
  // 拿 0 当时间会把看不见的会话当成最旧的一批归档掉。tree.ts 的行派生用同一判据。
  assert.match(bundle, /const summary = list\.byId\[id\];\s*if \(summary === void 0\) continue;/)
  assert.doesNotMatch(bundle, /lastActivityAt: summary === void 0 \? 0 : sessionUpdatedAt\(summary\)/)
})

test('class-map keys are sorted so two builds emit identical bytes', () => {
  // lightningcss hands back `exports` in its hash-map iteration order, which
  // changes per process: unsorted keys make lib/client.js differ on every
  // build (three builds, three hashes, observed). build/preset.mjs sorts the
  // key set; this guards the reproducibility fix on the artifact.
  const maps = [...bundle.matchAll(/var (\w+)_module_css_default = \{([\s\S]*?)\n\t+\};/g)]
  assert.equal(maps.length, 10, 'tokens 无类名；类名表按有类名的十张表计数')
  for (const [, name, body] of maps) {
    const keys = [...body.matchAll(/^\s*"([^"]+)":/gm)].map(match => match[1])
    assert.ok(keys.length > 0, `${name} must carry class keys`)
    assert.deepEqual(keys, [...keys].sort(), `${name} class keys must be emitted sorted`)
  }
})

test('no stylesheet shadows another stylesheet\'s local class name', () => {
  // dsws-[local] means same-named locals collapse into one global selector and
  // the later sheet in CSS_SHEET_ORDER wins. A new domain class like `root`
  // therefore rewrites the sidebar layout. Only the pre-existing collisions are
  // allowed; everything else must carry a domain prefix.
  const deliberate = new Set(['renameInput', 'title'])
  const maps = [...bundle.matchAll(/var (\w+)_module_css_default = \{([\s\S]*?)\n\t+\};/g)]
  const counts = new Map()
  for (const [, , body] of maps) {
    for (const match of body.matchAll(/^\s*"([^"]+)":/gm)) {
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1)
    }
  }
  const duplicates = [...counts]
    .filter(([key, count]) => count > 1 && !deliberate.has(key))
    .map(([key]) => key)
    .sort()
  assert.deepEqual(duplicates, [], 'a same-named local would override the earlier sheet; prefix it with its domain')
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
