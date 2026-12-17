/**
 * 离线激活脚手架:按 loader 的方式加载 lib/client.js,捕获 lazy factory,用桩模块表
 * 物化插件并调用 apply,回答「apply 会不会抛、抛在哪」。桩表只供本 bundle 声明的
 * 五个外部行(react、react/jsx-runtime、react-dom、store、primitives)——生产里请求面是平台种子表,
 * 构建期已与 checkout 校验过。桩只证明模块求值与 apply 的同步部分,不是真实宿主。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
const React = require('react')
const ReactDOM = require('react-dom')
const jsxRuntime = require('react/jsx-runtime')

let captured = null
// 槽位必须读自己的会话，即使浏览器存储里有另一个主视图的会话。
const storage = { getItem: key => key === 'dsh.sessions.current' ? '{"sessionId":"other-tab"}' : null }
globalThis.window = { __ModuleLoader__: { load(def) { captured = def } }, localStorage: storage }
// 只算真正 append 的样式表：给游离标签写过 textContent 不等于挂上了样式。
const appended = []
globalThis.document = {
  querySelector: () => null,
  createElement: name => ({ name, dataset: {} }),
  head: { appendChild: tag => { appended.push(tag) } },
}

const bundle = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')
new Function('window', 'document', 'localStorage', bundle)(globalThis.window, globalThis.document, storage)
assert.equal(captured?.id, JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).name, 'factory id 必须是包名')

// ui-primitives 桩:任意导出名都是哑组件——apply 只引用组件、从不渲染。
const StubComponent = () => null
const primitives = new Proxy({}, {
  get(_target, prop) {
    if (typeof prop === 'symbol') return undefined
    return StubComponent
  },
})
// store 桩:足以让模块顶层的 createSnapshotStore/defineStore 求值。
const storeStub = {
  createSnapshotStore: (init) => {
    let value = init
    const listeners = new Set()
    return {
      getSnapshot: () => value,
      set: (next) => { value = next; for (const l of listeners) l() },
      subscribe: (l) => { listeners.add(l); return () => listeners.delete(l) },
    }
  },
  defineStore: () => ({ spec: {}, create: () => ({ getSnapshot: () => ({}), subscribe: () => () => {}, actions: {} }) }),
}

const face = captured.factory((name) => {
  if (name === 'react') return React
  if (name === 'react/jsx-runtime') return jsxRuntime
  if (name === 'react-dom') return ReactDOM
  if (name === '@deepseek-ai/dsh-client-store') return storeStub
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`模块表没有 ${name}`)
})

// 每个标签由包名和文件基名标识；既看注入顺序，也看样式正文是否和标签一一对应。
const sheets = [
  ['tokens', 'body{'],
  ['WorkspacePicker', '.dsws-modalAction'],
  ['Rows', '.dsws-sessionRow'],
  ['WorkspaceBrowser', '.dsws-headerMenu'],
  ['ArchiveDialog', '.dsws-archiveDaysRow'],
  ['FilterSelect', '.dsws-filterSelectTrigger'],
  ['HeroWorkgroupChip', '.dsws-heroChip'],
  ['MainDirChip', '.dsws-mainDirChip'],
  ['WorktreeChip', '.dsws-worktreeChip'],
  ['ProfilesDialog', '.dsws-profilesDirAlias'],
  ['WorktreeDialog', '.dsws-worktreeRow'],
  ['ConfigPage', '.dsws-configPage'],
]
assert.equal(appended.length, sheets.length, '十二张样式表各注入一次')
for (const [index, [name, marker]] of sheets.entries()) {
  const tag = appended[index]
  assert.equal(tag.name, 'style')
  assert.equal(tag.dataset.plugin, captured.id)
  assert.equal(tag.dataset.pluginCss, `${captured.id}/${name}.module.css`, `第 ${index + 1} 张样式表的标签`)
  assert.ok(tag.textContent.includes(marker), `${name} 的样式正文应含 ${marker}`)
}

assert.deepEqual(face.inject, ['slots', 'uiWorkspace', 'locale', 'contextMenus'])
assert.equal(typeof face.apply, 'function')

// apply 的同步面:locale 注册、席位订阅兜底、会话行菜单入口、图标具名槽、宽度持久化订阅、
// 分叉继承的服务等待、菜单贡献注册。slots.entries 返回空 → 换组件路径直接跳过,不触真
// 组件;这里只证明装配链不抛。
const injectedSlots = []
const slotRegistrations = []
const injectedServices = []
// 分叉继承的接线面:apply 时服务已在 → 会往 sessions.fork 装一层包装。
const originalFork = async (request) => `child-of-${request.sessionId}`
const sessionsService = { fork: originalFork }
const menuContributions = []
// 页头关闭动作:main 的 inject face 调 layout.selectPanel(null),这里记下调用参数。
const closedPanels = []
const layoutService = { selectPanel: (id) => { closedPanels.push(id) } }
const ctx = {
  effect: (fn) => { fn(); return () => {} },
  get: (name) => {
    if (name === 'sessions') return sessionsService
    if (name === 'layout') return layoutService
    return undefined
  },
  // ctx.inject(['layout']) 回调拿到的 scoped.layout;与真实 Cordis 一样由 scoped 暴露。
  layout: layoutService,
  // 宿主菜单注册表:apply 时往它上面挂两个贡献(工作区行 / 工作组行),桩只记账。
  contextMenus: { register: (contribution) => { menuContributions.push(contribution); return () => {} } },
  // 服务注入(ctx.inject)与槽位注入(ctx.slots.inject)是两套 API:桩里分别记账。
  inject: (names, callback) => {
    injectedServices.push(names.join(','))
    callback(ctx)
  },
  locale: {
    register: () => () => {},
    bind: () => (key) => key,
  },
  slots: {
    entries: () => [],
    subscribe: () => () => {},
    register: (options, component) => {
      slotRegistrations.push({ options, component })
      return () => {}
    },
    inject: (key, callback) => {
      injectedSlots.push(key)
      // contextMenu.icon 用生成器一次注册两个键，只调 callback 而不迭代不会执行注册。
      const start = slotRegistrations.length
      const result = callback()
      const disposers = typeof result === 'function' ? [result] : [...result]
      assert.ok(slotRegistrations.length > start, `${key} 注入回调没有注册组件`)
      for (const { options } of slotRegistrations.slice(start)) assert.equal(options.name, key)
      return () => { for (const dispose of disposers) dispose() }
    },
  },
}
face.apply(ctx)
assert.deepEqual(injectedSlots, [
  'sidebar.workspaces.session.menu.item',
  'sidebar.workspaces.session.menu.item',
  'conversation.session.header.actions',
  'conversation.session.header.utilities',
  'conversation.hero.options',
  'sidebar.panellist',
  'main',
  'contextMenu.icon',
  'conversation.hero.options',
], '会话行菜单（归属 + worktree）、会话头主目录标记（actions）与 worktree 标记（utilities）、侧栏全局面板入口与 main 配置页、菜单图标与 hero 入口必须挂到宿主槽位')
// 每个 id 只注册一次：只数 inject 次数会漏掉注册错组件、顺序反了、会话 id 丢失等问题。
for (const [name, id, order, component] of [
  ['conversation.session.header.actions', 'workspace-sidebar:main-dir', -20, 'MainDirChip'],
  ['conversation.session.header.utilities', 'workspace-sidebar:worktree', 40, 'WorktreeHeaderChip'],
  ['conversation.hero.options', 'workspace-sidebar', 11, 'HeroWorkgroupChip'],
  ['conversation.hero.options', 'workspace-sidebar:worktree', 12, 'WorktreeHeroButton'],
]) {
  const matches = slotRegistrations.filter(item => item.options.name === name && item.options.id === id)
  assert.equal(matches.length, 1, `${name} 内的 ${id} 必须只注册一次`)
  const entry = matches[0]
  assert.equal(entry.options.order, order, component)
  assert.equal(typeof entry.component, 'function', component)
  assert.equal(entry.component.name, component, id)
  assert.equal(entry.options.inject('slot-session').sessionId, 'slot-session', component)
  if (component === 'MainDirChip' || component === 'HeroWorkgroupChip') {
    assert.equal(entry.options.inject(undefined).sessionId, null, `${component} 不能借用别的主视图会话`)
  }
}
assert.deepEqual(slotRegistrations.filter(item => item.options.name === 'contextMenu.icon').map(item => item.options.key), [
  'workspace-sidebar:archive', 'workspace-sidebar:edit-workgroup',
], '菜单图标必须实际注册两个键')
// 「工作台配置」独立配置页：侧栏全局面板入口（sidebar.panellist）与 main keyed 页面同 id 配对。
const panelEntry = slotRegistrations.find(item => item.options?.name === 'sidebar.panellist' && item.options?.id === 'workspace-mods')
assert.ok(panelEntry, '侧栏全局面板入口必须按 id=workspace-mods 注册')
assert.equal(panelEntry.options.order, 50, '侧栏入口排在同区已有全局面板之后')
assert.equal(panelEntry.options.label(), '工作台配置', '侧栏入口名必须与页面标题同字')
assert.equal(typeof panelEntry.component, 'function', '侧栏入口图标必须是组件')
const glyph = panelEntry.component({ size: 16, active: true })
assert.equal(glyph?.type, 'svg', '侧栏入口图标必须接受 {size, active} 并渲染 SVG')
const mainEntry = slotRegistrations.find(item => item.options?.name === 'main' && item.options?.key === 'workspace-mods')
assert.ok(mainEntry, 'main 配置页必须按 key=workspace-mods 注册')
assert.equal(typeof mainEntry.component, 'function', 'main 配置页必须有组件')
const mainFace = mainEntry.options.inject()
assert.equal(mainFace.presentation, 'panel', 'main 的 inject face 要带 presentation=panel')
assert.equal(typeof mainFace.closePanel, 'function', '有 layout 服务时 closePanel 必须可调用')
mainFace.closePanel()
assert.deepEqual(closedPanels, [null], '关闭面板必须调 layout.selectPanel(null)')
assert.equal(
  slotRegistrations.some(item => item.options?.name === 'plugins.bundle.config' || item.options?.name === 'plugins.row.config'),
  false,
  '旧配置槽（plugins.bundle.config / plugins.row.config）注册必须已删除',
)
assert.deepEqual(injectedServices, ['layout', 'sessions', 'uiWorkspace,workspaces,sessions'], '关闭动作动态等待可选 layout；分叉继承独立等待，两个新会话入口共用本页会话与工作区服务')

// 无 layout 服务时：inject(['layout']) 不炸，main 的 inject face 不传 closePanel（页头不渲染关闭按钮）。
const noLayoutRegistrations = []
const noLayoutCtx = {
  effect: (fn) => { fn(); return () => {} },
  get: () => undefined,
  inject: (names, callback) => {
    // 真实 Cordis 里可选服务缺失时回调不会执行;这里同样跳过 layout。
    if (!names.includes('layout')) callback(noLayoutCtx)
  },
  contextMenus: { register: () => () => {} },
  locale: ctx.locale,
  slots: {
    entries: () => [],
    subscribe: () => () => {},
    register: (options, component) => {
      noLayoutRegistrations.push({ options, component })
      return () => {}
    },
    inject: (key, callback) => {
      const start = noLayoutRegistrations.length
      const result = callback()
      const disposers = typeof result === 'function' ? [result] : [...result]
      assert.ok(noLayoutRegistrations.length > start, `${key} 注入回调没有注册组件`)
      for (const { options } of noLayoutRegistrations.slice(start)) assert.equal(options.name, key)
      return () => { for (const dispose of disposers) dispose() }
    },
  },
}
face.apply(noLayoutCtx)
const noLayoutMain = noLayoutRegistrations.find(item => item.options?.name === 'main')
assert.ok(noLayoutMain, '无 layout 服务时 main 配置页仍要注册')
const noLayoutFace = noLayoutMain.options.inject()
assert.equal(noLayoutFace.presentation, 'panel')
assert.equal('closePanel' in noLayoutFace, false, '无 layout 服务时不传 closePanel，页头因此不渲染关闭按钮')
assert.deepEqual(menuContributions.map(item => [item.id, item.target, item.order]), [
  ['workspace-sidebar:archive-workspace', 'workspace', 200],
  ['workspace-sidebar:workgroup', 'workgroup', 100],
], '工作区行与工作组行的菜单贡献按各自目标族注册')
assert.equal(menuContributions[1].resolve({ profileId: 'ws_1', name: '插件开发' }, new AbortController().signal).length, 2, '工作组菜单有「编辑」「按时间归档」两条')
assert.notEqual(sessionsService.fork, originalFork, '分叉继承必须包在 sessions.fork 上')
// 包装后分叉本身照常:这里没有可用的 Host 快照,继承按未归属处理,不影响返回值。
assert.equal(await sessionsService.fork({ sessionId: 'parent' }), 'child-of-parent', '包装后分叉仍返回子会话 id')

console.log(
  'harness: lib/client.js 离线激活 OK(id=%s, inject=%j, 样式 %d 张)',
  captured.id,
  face.inject,
  appended.length,
)
