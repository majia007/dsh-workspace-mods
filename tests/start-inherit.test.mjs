// 新会话继承工作组归属的核心逻辑：无参落在当前会话主目录、显式工作区/草稿透传、
// 补建工作区失败回退宿主原调用 vs openWorkspace 失败不回退，以及在途补建被卸载/导航取消。
import test from 'node:test'
import assert from 'node:assert/strict'
import { installStartInheritance } from '../src/client/profiles/start-inherit.ts'
import {
  answerInstallationDirectoryConfirm, awaitsInstallationDirectoryAcceptance, createWorkspaceAcceptingInstallation,
  InstallationDirectoryDeclinedError, pendingInstallationDirectoryConfirm, subscribeInstallationDirectoryConfirm,
} from '../src/client/installation-directory.ts'

const settle = () => new Promise(resolve => { setTimeout(resolve, 0) })

function makeDeps(events, notes, over = {}) {
  return {
    currentSessionId: () => 'cur-1',
    profileOf: id => (id === 'cur-1' ? 'ws_a' : undefined),
    mainDirOf: () => undefined,
    profileRootOf: id => (id === 'ws_a' ? 'D:\\work\\alpha' : undefined),
    findWorkspaceId: path => (path === 'D:\\work\\alpha' ? 'ws-alpha' : undefined),
    createWorkspace: async path => `created:${path}`,
    openWorkspace: async (workspaceId, beforeOpen, options) => {
      events.push(['open', workspaceId, options])
      beforeOpen?.('new-session-1')
    },
    claim: (id, profileId) => events.push(['claim', id, profileId]),
    release: id => events.push(['release', id]),
    bind: async (id, profileId) => { events.push(['bind', id, profileId]); return null },
    note: (message, error) => notes.push([message, error]),
    ...over,
  }
}

function makeService() {
  const calls = []
  const service = {
    startSession(workspaceId, options) {
      calls.push({ workspaceId, options })
      return 'ok'
    },
  }
  return { service, calls }
}

test('无参落在当前会话主目录并写绑定；显式工作区或草稿初始化一律透传', async () => {
  const { service, calls } = makeService()
  const events = []
  const restore = installStartInheritance(service, makeDeps(events, [], {
    mainDirOf: () => 'D:\\work\\beta',
    findWorkspaceId: path => (path === 'D:\\work\\beta' ? 'ws-beta' : undefined),
  }))

  service.startSession(undefined, { agentPreset: 'cordis' })
  assert.equal(service.startSession('ws-explicit'), 'ok')
  service.startSession(undefined, { prompt: '跑测试' })
  service.startSession(undefined, { clearPreviousDraft: true })
  await settle()

  assert.deepEqual(events, [
    ['open', 'ws-beta', { agentPreset: 'cordis' }],
    ['claim', 'new-session-1', 'ws_a'],
    ['bind', 'new-session-1', 'ws_a'],
  ])
  assert.equal(calls.length, 3)
  restore()
})

test('createWorkspace 失败回退原调用，openWorkspace 失败不回退，绑定失败撤认领', async () => {
  // 补建失败 -> 回退
  const s1 = makeService()
  const e1 = []
  const n1 = []
  const r1 = installStartInheritance(s1.service, makeDeps(e1, n1, {
    findWorkspaceId: () => undefined,
    createWorkspace: async () => { throw new Error('主目录打不开') },
  }))
  s1.service.startSession(undefined, { agentPreset: 'cordis' })
  await settle()
  assert.deepEqual(e1, [])
  assert.deepEqual(s1.calls, [{ workspaceId: undefined, options: { agentPreset: 'cordis' } }])
  assert.equal(n1.length, 1)
  r1()

  // openWorkspace 失败 -> 不回退
  const s2 = makeService()
  const e2 = []
  const n2 = []
  const r2 = installStartInheritance(s2.service, makeDeps(e2, n2, {
    openWorkspace: async () => { throw new Error('session/create 被拒绝') },
  }))
  s2.service.startSession()
  await settle()
  assert.deepEqual(s2.calls, [])
  assert.equal(n2.length, 1)
  r2()

  // 绑定失败 -> 撤认领、不回退
  const s3 = makeService()
  const e3 = []
  const r3 = installStartInheritance(s3.service, makeDeps(e3, [], {
    bind: async () => '不在工作组里',
  }))
  s3.service.startSession()
  await settle()
  assert.deepEqual(e3, [['open', 'ws-alpha', {}], ['claim', 'new-session-1', 'ws_a'], ['release', 'new-session-1']])
  assert.deepEqual(s3.calls, [])
  r3()
})

test('在途补建被卸载或后续导航取消：迟到的成功或失败都不再接管主视图', async () => {
  for (const cancel of ['卸载', '后续导航']) {
    for (const outcome of ['成功', '失败']) {
      const { service, calls } = makeService()
      const events = []
      const control = new AbortController()
      const gate = Promise.withResolvers()
      const restore = installStartInheritance(service, makeDeps(events, [], {
        findWorkspaceId: () => undefined,
        beginNavigation: () => control.signal,
        createWorkspace: () => gate.promise,
      }))
      service.startSession()
      if (cancel === '卸载') restore()
      else control.abort()
      if (outcome === '成功') gate.resolve('new')
      else gate.reject(new Error('补建失败'))
      await settle()
      assert.deepEqual(events, [])
      assert.deepEqual(calls, [])
      restore()
    }
  }
})

test('安装目录拒绝：确认后带 acceptInstallationDirectory 重试，取消/无对话框时不创建', async () => {
  const refusal = () => {
    const error = new Error('withheld')
    error.name = 'WorkspaceCreateError'
    error.rpcError = { code: 'workspace/installation-directory', message: 'withheld', details: { path: 'C:/installed/app' } }
    return error
  }
  assert.equal(awaitsInstallationDirectoryAcceptance(refusal()), true)
  assert.equal(awaitsInstallationDirectoryAcceptance(new Error('plain')), false)

  const calls = []
  const stop = subscribeInstallationDirectoryConfirm(() => {
    if (pendingInstallationDirectoryConfirm() === 'C:/installed/app') answerInstallationDirectoryConfirm(true)
  })
  try {
    const created = await createWorkspaceAcceptingInstallation(async (input) => {
      calls.push(input)
      if (input.acceptInstallationDirectory !== true) throw refusal()
      return { workspaceId: 'w-installed' }
    }, 'C:/installed/app')
    assert.deepEqual(created, { workspaceId: 'w-installed' })
    assert.deepEqual(calls, [
      { path: 'C:/installed/app' },
      { path: 'C:/installed/app', acceptInstallationDirectory: true },
    ])
  } finally {
    stop()
  }

  const declinedCalls = []
  const declined = await createWorkspaceAcceptingInstallation(async (input) => {
    declinedCalls.push(input)
    throw refusal()
  }, 'C:/installed/app')
  assert.equal(declined, undefined)
  assert.deepEqual(declinedCalls, [{ path: 'C:/installed/app' }])

  const transport = new Error('offline')
  await assert.rejects(
    createWorkspaceAcceptingInstallation(async () => { throw transport }, '/work/app'),
    error => error === transport,
  )

  const events = []
  const fallbackCalls = []
  const notes = []
  const service = { startSession: (...args) => { fallbackCalls.push(args) } }
  const restore = installStartInheritance(service, makeDeps(events, notes, {
    findWorkspaceId: () => undefined,
    createWorkspace: async () => { throw new InstallationDirectoryDeclinedError() },
  }))
  try {
    service.startSession()
    await settle()
    assert.deepEqual(fallbackCalls, [], '明确拒绝安装目录时不回退到原 startSession')
    assert.deepEqual(notes, [])
  } finally {
    restore()
  }
})
