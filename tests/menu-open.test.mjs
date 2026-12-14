// 行菜单打开态的旧宿主（0.2.2）判据：按目标对象判等，纯逻辑直读 src/client/menu-open.ts。
// 0.3.0 的 opener id 分支在 Rows 里自比，不在这里；这里守护的是「拿旧钩子时点亮正确的行、
// 不跨目标族误判、没有打开目标时不点亮」——漏掉这条分支的表现是整块侧栏静默回退宿主原版。
import test from 'node:test'
import assert from 'node:assert/strict'
import { projectMenuOpen, sessionMenuOpen } from '../src/client/menu-open.ts'

/** 宿主工作区行的目标（字段形状同 ui-context-menu 的 workspace 目标族）。 */
function workspaceTarget(workspaceId) {
  return { kind: 'workspace', value: { workspaceId, path: '/p', displayTitle: '工作区' } }
}

/** 工作组行的目标（本插件自注册的目标族）。 */
function workgroupTarget(profileId) {
  return { kind: 'workgroup', value: { profileId, name: '工作组' } }
}

/** 会话行的目标。 */
function sessionTarget(sessionId) {
  return { kind: 'session', value: { sessionId, displayTitle: '会话' } }
}

test('工作区行只认自己那一个工作区目标', () => {
  assert.equal(projectMenuOpen(workspaceTarget('ws1'), { workspaceId: 'ws1' }), true)
  assert.equal(projectMenuOpen(workspaceTarget('ws2'), { workspaceId: 'ws1' }), false)
  // 没有工作区身份的桶（未分组 / 工作组行）不会被工作区目标点亮。
  assert.equal(projectMenuOpen(workspaceTarget('ws1'), {}), false)
})

test('工作组行只认自己那一个工作组目标，不借工作区目标', () => {
  assert.equal(projectMenuOpen(workgroupTarget('p1'), { profileId: 'p1' }), true)
  assert.equal(projectMenuOpen(workgroupTarget('p2'), { profileId: 'p1' }), false)
  // 两个目标族互不串门：工作区行不认工作组目标，工作组行不认工作区目标。
  assert.equal(projectMenuOpen(workspaceTarget('ws1'), { profileId: 'p1' }), false)
  assert.equal(projectMenuOpen(workgroupTarget('p1'), { workspaceId: 'ws1' }), false)
})

test('会话行只认自己那一个会话目标', () => {
  assert.equal(sessionMenuOpen(sessionTarget('s1'), 's1'), true)
  assert.equal(sessionMenuOpen(sessionTarget('s2'), 's1'), false)
  assert.equal(sessionMenuOpen(workspaceTarget('ws1'), 's1'), false)
})

test('没有打开目标时任何行都不点亮', () => {
  for (const target of [null, undefined]) {
    assert.equal(projectMenuOpen(target, { workspaceId: 'ws1' }), false)
    assert.equal(projectMenuOpen(target, { profileId: 'p1' }), false)
    assert.equal(sessionMenuOpen(target, 's1'), false)
  }
})
