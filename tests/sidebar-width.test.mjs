// 侧栏宽度偏好取值：0.3.0 的官方存档优先、插件键兜底——两版宿主并存时唯一的取值规则。
import test from 'node:test'
import assert from 'node:assert/strict'
import { preferredSidebarWidth } from '../src/client/width-preference.ts'

test('官方键有正数时优先（0.3.0 用户拖拽才是最新事实）', () => {
  assert.equal(preferredSidebarWidth({
    officialRaw: JSON.stringify({ sidebar: 320, rightbar: 480 }),
    pluginRaw: '280',
  }), 320)
})

test('没有官方键时用插件键（0.2.2 唯一真源）', () => {
  assert.equal(preferredSidebarWidth({ pluginRaw: '280' }), 280)
})

test('官方键坏值或非正数回落插件键', () => {
  assert.equal(preferredSidebarWidth({ officialRaw: '{bad', pluginRaw: '300' }), 300)
  assert.equal(preferredSidebarWidth({ officialRaw: JSON.stringify({ sidebar: 0 }), pluginRaw: '300' }), 300)
})

test('两个来源都没有合法正数时返回 undefined', () => {
  assert.equal(preferredSidebarWidth({}), undefined)
  assert.equal(preferredSidebarWidth({ officialRaw: 'null', pluginRaw: '' }), undefined)
})
