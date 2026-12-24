/**
 * 离线激活脚手架：按 loader 方式加载 lib/client.js，校验严格 5 外部模块表、
 * 样式表注入不重复，以及 face.apply(ctx) 在有/无 layout 服务下均干净装配。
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
const storage = { getItem: () => null }
globalThis.window = { __ModuleLoader__: { load(def) { captured = def } }, localStorage: storage }
const appended = []
globalThis.document = {
  querySelector: () => null,
  createElement: name => ({ name, dataset: {} }),
  head: { appendChild: tag => { appended.push(tag) } },
}

const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))
const bundle = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8')
new Function('window', 'document', 'localStorage', bundle)(globalThis.window, globalThis.document, storage)
assert.equal(captured?.id, pkg.name, 'factory id 必须是包名')

const StubComponent = () => null
const primitives = new Proxy({}, {
  get(_target, prop) {
    return typeof prop === 'symbol' ? undefined : StubComponent
  },
})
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

assert.ok(appended.length > 0, '应注入样式表')
const cssTags = new Set()
for (const tag of appended) {
  assert.equal(tag.name, 'style')
  assert.equal(tag.dataset.plugin, pkg.name)
  assert.ok(tag.dataset.pluginCss?.startsWith(`${pkg.name}/`), '样式表标签应带包名前缀')
  assert.ok(!cssTags.has(tag.dataset.pluginCss), `样式表标签重复: ${tag.dataset.pluginCss}`)
  cssTags.add(tag.dataset.pluginCss)
  assert.ok(typeof tag.textContent === 'string' && tag.textContent.length > 0)
}

assert.equal(typeof face.apply, 'function')

function runApply(withLayout) {
  const registrations = []
  const layout = { selectPanel: () => {} }
  const sessions = { fork: async (req) => `child-of-${req.sessionId}` }
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    get: (name) => (name === 'sessions' ? sessions : withLayout && name === 'layout' ? layout : undefined),
    layout: withLayout ? layout : undefined,
    contextMenus: { register: () => () => {} },
    inject: (names, cb) => { if (withLayout || !names.includes('layout')) cb(ctx) },
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: {
      entries: () => [],
      subscribe: () => () => {},
      register: (options, component) => { registrations.push({ options, component }); return () => {} },
      inject: (key, cb) => {
        const start = registrations.length
        const res = cb()
        const disposers = typeof res === 'function' ? [res] : [...res]
        assert.ok(registrations.length > start, `${key} 注入回调未注册组件`)
        return () => { for (const d of disposers) d() }
      },
    },
  }
  face.apply(ctx)
  return { registrations, sessions }
}

const withLayout = runApply(true)
assert.ok(withLayout.registrations.length > 0)
assert.equal(await withLayout.sessions.fork({ sessionId: 'p' }), 'child-of-p')

const withoutLayout = runApply(false)
const mainWithout = withoutLayout.registrations.find(item => item.options?.name === 'main')
assert.ok(mainWithout, '无 layout 服务时 main 页面仍应注册')
assert.equal('closePanel' in mainWithout.options.inject(), false)

console.log('harness: lib/client.js 离线激活 OK (id=%s, 样式 %d 张)', captured.id, appended.length)
