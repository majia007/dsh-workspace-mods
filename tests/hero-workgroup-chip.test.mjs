// 归属展示看最新认领，解绑在途保留点击对象；只测纯判定和样式约束，不模拟页面。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { workgroupNameOf } from '../src/client/profiles/hero-label.ts'

const snapshot = {
  profiles: [{ id: 'ws_a', name: '小元开发', root: 'D:/x', rootAlias: 'x', extras: [] }],
  sessions: { 'session-1': 'ws_a' },
  resolved: [],
}

test('绑定落进快照：显示该工作组的名字', () => {
  assert.equal(workgroupNameOf(snapshot, undefined, 'session-1'), '小元开发')
})

test('绑定在途：用本机认领兜住', () => {
  assert.equal(workgroupNameOf({ ...snapshot, sessions: {} }, 'ws_a', 'session-2'), '小元开发')
})

test('复用已绑定的空白会话：先显示新认领，认领失败撤回后回到原归属', () => {
  const reused = {
    ...snapshot,
    profiles: [...snapshot.profiles, { id: 'ws_b', name: '新组', root: 'D:/x', rootAlias: 'x', extras: [] }],
  }
  assert.equal(workgroupNameOf(reused, 'ws_b', 'session-1'), '新组')
  assert.equal(workgroupNameOf(reused, undefined, 'session-1'), '小元开发')
})

test('先点 × 再收到绑定回包：撤认领后仍给本会话保留解绑中的组名，落定即消失', () => {
  const pending = { sessionId: 'session-2', profileId: 'ws_a' }
  assert.equal(workgroupNameOf(snapshot, undefined, 'session-2', pending), '小元开发')
  assert.equal(workgroupNameOf(snapshot, undefined, 'session-3', pending), null, '不借给另一个会话')
  assert.equal(workgroupNameOf(snapshot, undefined, 'session-2', null), null, '解绑完成后不留加回入口')
  assert.equal(workgroupNameOf({ ...snapshot, profiles: [] }, undefined, 'session-2', pending), null, '已删的组不复活')
})

test('未归属工作组：不渲染', () => {
  assert.equal(workgroupNameOf(snapshot, undefined, 'session-2'), null)
})

test('配置已删、会话 id 无效或快照未到：都不渲染', () => {
  assert.equal(workgroupNameOf(snapshot, 'ws_gone', 'session-3'), null)
  assert.equal(workgroupNameOf(snapshot, 'ws_a', null), null)
  assert.equal(workgroupNameOf(snapshot, 'ws_a', ''), null)
  assert.equal(workgroupNameOf(null, 'ws_a', 'session-3'), null)
  assert.equal(workgroupNameOf(null, undefined, 'session-3'), null)
})

test('hero 的圆形转圈和移出按钮退出宿主超椭圆，减少动态效果时两种动画都停止', async () => {
  const css = await readFile(new URL('../src/client/profiles/HeroWorkgroupChip.module.css', import.meta.url), 'utf8')
  for (const name of ['heroChipSpinner', 'heroChipRemove']) {
    const rule = css.match(new RegExp(`\\.${name}\\s*\\{([^}]+)\\}`))?.[1] ?? ''
    assert.match(rule, /corner-shape:\s*round\b/, name)
  }
  const reduced = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
  for (const name of ['heroChipSkeleton', 'heroChipSpinner']) {
    assert.match(reduced, new RegExp(`\\.${name}\\b[^{]*\\{[^}]*animation:\\s*none\\b`), name)
  }
})
