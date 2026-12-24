// 分叉继承工作组归属的核心不变量：onCreated 阶段改名失败仍继承、工作区附着失败不继承、
// 绑定失败撤回认领且不连坐，以及 claims 代际令牌防止旧请求或旧快照误撤新认领。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createForkInheritance, installForkInheritance } from '../src/client/profiles/fork-inherit.ts'
import {
  claimProfileSession, currentProfileClaims, releaseProfileSession, retireSettledProfileClaims,
} from '../src/client/profiles/claims.ts'

const settle = () => new Promise(resolve => { setTimeout(resolve, 0) })

test('分叉后按父会话归属与主目录认领并写绑定；绑定失败/抛错撤认领不外抛', async () => {
  const events = []
  const service = {
    marker: 'kept',
    async fork(request) { return `${this.marker}:child-${request.sessionId}` },
  }
  const restore = installForkInheritance(service, createForkInheritance({
    profileOf: id => (id === 'p1' ? 'ws_a' : id === 'p2' ? 'ws_b' : undefined),
    mainDirOf: id => (id === 'p1' ? 'D:\\work\\alpha' : undefined),
    claim: (id, profileId) => events.push(['claim', id, profileId]),
    release: id => events.push(['release', id]),
    bind: async (id, profileId, mainDir) => {
      events.push(['bind', id, profileId, mainDir])
      return profileId === 'ws_b' ? '不在工作组里' : null
    },
    note: () => {},
  }))

  assert.equal(await service.fork({ sessionId: 'p1' }), 'kept:child-p1')
  assert.equal(await service.fork({ sessionId: 'p2' }), 'kept:child-p2')
  assert.equal(await service.fork({ sessionId: 'unbound' }), 'kept:child-unbound')
  await settle()
  assert.deepEqual(events, [
    ['claim', 'kept:child-p1', 'ws_a'],
    ['bind', 'kept:child-p1', 'ws_a', 'D:\\work\\alpha'],
    ['claim', 'kept:child-p2', 'ws_b'],
    ['bind', 'kept:child-p2', 'ws_b', undefined],
    ['release', 'kept:child-p2'],
  ])
  restore()
})

test('onCreated 后改名失败仍继承一次，workspace-attach-failed 不继承，原异常照常抛出', async () => {
  for (const stage of ['成功', '改名失败', '附着失败']) {
    const failure = new Error(stage)
    if (stage === '附着失败') failure.rpcError = { code: 'session/workspace-attach-failed' }
    const created = []
    const inherited = []
    const service = {
      async fork(request) {
        request.onCreated('child')
        if (stage !== '成功') throw failure
        return 'child'
      },
    }
    const restore = installForkInheritance(service, (...ids) => inherited.push(ids))
    const forked = service.fork({ sessionId: 'p', increaseTitle: true, onCreated: id => created.push(id) })
    if (stage === '成功') assert.equal(await forked, 'child')
    else await assert.rejects(forked, error => error === failure)
    assert.deepEqual(created, ['child'])
    assert.deepEqual(inherited, stage === '附着失败' ? [] : [['p', 'child']])
    restore()
  }
})

test('claims 代际令牌：绑定同步抛错撤认领；旧请求 token 与旧组快照不得撤掉新认领', () => {
  const failures = []
  createForkInheritance({
    profileOf: id => (id === 'parent' ? 'ws_a' : undefined),
    mainDirOf: () => 'D:/beta',
    claim: claimProfileSession,
    release: releaseProfileSession,
    bind: () => { throw new Error('绑定失败') },
    note: (_label, error) => failures.push(error.message),
  })('parent', 'reused')
  assert.deepEqual(failures, ['绑定失败'])
  assert.equal(currentProfileClaims().has('reused'), false)

  const staleToken = claimProfileSession('reused', 'ws_b')
  const freshToken = claimProfileSession('reused', 'ws_b')
  assert.notEqual(staleToken, freshToken)
  releaseProfileSession('reused', staleToken)
  assert.equal(currentProfileClaims().get('reused'), 'ws_b', '旧 token 不能撤掉新认领')

  retireSettledProfileClaims({ reused: 'ws_a' })
  assert.equal(currentProfileClaims().get('reused'), 'ws_b', '旧组快照不能退休新组认领')
  retireSettledProfileClaims({ reused: 'ws_b' })
  assert.equal(currentProfileClaims().has('reused'), false)
})
