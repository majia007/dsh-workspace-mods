// hero 行工作组 chip 的取名：快照绑定优先、绑定在途用本机认领、拿不到归属返回 null。
// 组件本身只负责渲染（import 了 .module.css，Node 测试读不了），判定收在纯函数里。
import test from 'node:test'
import assert from 'node:assert/strict'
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
