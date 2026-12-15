/**
 * 离线激活脚手架:按 loader 的方式加载 lib/client.js,捕获 lazy factory,用桩模块表
 * 物化插件并调用 apply,回答「apply 会不会抛、抛在哪」。桩表只供本 bundle 声明的
 * 四个外部行(react、react/jsx-runtime、store、primitives)——生产里请求面是平台种子表,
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
globalThis.window = { __ModuleLoader__: { load(def) { captured = def } } }
// document 桩:捕获八个 module.css 注入器(tokens + 七张有类名的表)的样式写入。
const appended = []
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, set textContent(value) { appended.push(value) } }),
  head: { appendChild: () => {} },
}

new Function('window', 'document', readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8'))(globalThis.window, globalThis.document)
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
  if (name === '@deepseek-ai/cordis') return { Service: class {}, Context: class {} }
  if (name === '@deepseek-ai/dsh-client-store') return storeStub
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error(`模块表没有 ${name}`)
})

assert.equal(appended.length, 11, '十一个样式表(tokens + Picker + Rows + Browser + Archive + FilterSelect + HeroChip + WorktreeChip + ProfilesDialog + WorktreeDialog + ConfigSection)各注入一次')
// 注入顺序是视觉契约(同名冲突类的胜者由后者决定,见 build/preset.mjs 的 CSS_SHEET_ORDER):
// tokens(共享字号变量块)必须最先注入;其余保持迁移前聚合表的 Picker → Rows → Browser 序,
// 归档弹窗与带筛选的下拉随后,工作组 hero chip 与 worktree chip 在配置对话框之前,配置类
// 样式表(ProfilesDialog、WorktreeDialog、ConfigSection)最后注入。
assert.ok(appended[0].startsWith('body{'), '第一张是 tokens.module.css(共享字号变量块)')
assert.ok(appended[1].includes('.dsws-modalAction'), '第二张是 WorkspacePicker.module.css')
assert.ok(appended[2].includes('.dsws-sessionRow'), '第三张是 Rows.module.css')
assert.ok(appended[3].includes('.dsws-headerMenu'), '第四张是 WorkspaceBrowser.module.css')
assert.ok(appended[4].includes('.dsws-archiveDaysRow'), '第五张是 archive/ArchiveDialog.module.css')
assert.ok(appended[5].includes('.dsws-filterSelectTrigger'), '第六张是 ui/FilterSelect.module.css')
assert.ok(appended[6].includes('.dsws-heroChip'), '第七张是 profiles/HeroWorkgroupChip.module.css')
assert.ok(appended[7].includes('.dsws-worktreeChip'), '第八张是 profiles/WorktreeChip.module.css')
assert.ok(appended[8].includes('.dsws-profilesDirAlias'), '第九张是 profiles/ProfilesDialog.module.css')
assert.ok(appended[9].includes('.dsws-worktreeRow'), '第十张是 profiles/WorktreeDialog.module.css')
assert.ok(appended[10].includes('.dsws-configSection'), '第十一张是 config/ConfigSection.module.css')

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
const ctx = {
  effect: (fn) => { fn(); return () => {} },
  get: (name) => (name === 'sessions' ? sessionsService : undefined),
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
      callback()
      return () => {}
    },
  },
}
face.apply(ctx)
assert.deepEqual(injectedSlots, [
  'sidebar.workspaces.session.menu.item',
  'sidebar.workspaces.session.menu.item',
  'conversation.session.header.utilities',
  'conversation.hero.options',
  'plugins.bundle.config',
  'plugins.row.config',
  'contextMenu.icon',
  'conversation.hero.options',
], '会话行菜单（归属 + worktree）、会话顶部 worktree 标记、组合包详情页/行配置页、菜单图标与 hero 入口必须挂到宿主槽位')
const configRegistration = slotRegistrations.find(item => item.options?.name === 'plugins.bundle.config' && item.options?.key !== undefined)
assert.ok(configRegistration, '详情页配置分区必须按包名注册')
assert.equal(configRegistration.options.key, '@jia-tools/dsh-workspace-mods', '详情页配置的 key 是包名，不是行 id')
assert.equal(typeof configRegistration.component, 'function', '详情页配置分区必须有组件')
const rowConfigRegistration = slotRegistrations.find(item => item.options?.name === 'plugins.row.config')
assert.ok(rowConfigRegistration, '行配置页必须按 <包名>#<行 id> 注册')
assert.equal(rowConfigRegistration.options.key, '@jia-tools/dsh-workspace-mods#workspace-mods', '行配置页 key 是包名加行 id')
assert.deepEqual(injectedServices, ['sessions', 'uiWorkspace,workspaces,sessions'], '分叉继承与新会话继承等服务出现后再装(服务缺失时静默跳过)')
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
