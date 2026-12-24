// 后台重读与并发保存的竞态不变量：去重在途后台重读、面板读取等待在途后台重读落地、
// 失败不卡死后续重读，以及并发分段保存回包乱序时按段合入不回滚。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  profilesError, profilesLoading, refreshProfilesQuietly, reloadProfiles, runProfileMutation, sessionProfileOf,
} from '../src/client/profiles/ui.ts'

const respond = sessions => async () => ({
  ok: true, status: 200, text: async () => JSON.stringify({ ok: true, profiles: [], sessions, resolved: [] }),
})

function deferredFetch() {
  const pending = []
  let calls = 0
  return {
    fetch: () => {
      calls += 1
      return new Promise((resolve, reject) => { pending.push({ resolve, reject }) })
    },
    get calls() { return calls },
    resolve: (sessions) => { for (const item of pending.splice(0)) item.resolve(respond(sessions)()) },
    reject: (error) => { for (const item of pending.splice(0)) item.reject(error) },
  }
}

const tick = () => new Promise(resolve => { setTimeout(resolve, 0) })

test('并发后台重读去重，且失败静默不卡死下一次重读', async () => {
  const original = globalThis.fetch
  try {
    const gate = deferredFetch()
    globalThis.fetch = gate.fetch
    const first = refreshProfilesQuietly()
    const second = refreshProfilesQuietly()
    assert.equal(gate.calls, 1)
    assert.equal(profilesLoading(), false)
    gate.resolve({ 's-single': 'ws_a' })
    await Promise.all([first, second])
    assert.equal(sessionProfileOf('s-single'), 'ws_a')

    globalThis.fetch = async () => { throw new Error('网络断了') }
    await refreshProfilesQuietly()
    assert.equal(profilesError(), null)
    globalThis.fetch = respond({ 's-retry': 'ws_b' })
    await refreshProfilesQuietly()
    assert.equal(sessionProfileOf('s-retry'), 'ws_b')
  } finally {
    globalThis.fetch = original
  }
})

test('面板读取与后台重读互斥排序：面板在途时后台让位，后台在途时面板等其落地再发', async () => {
  const original = globalThis.fetch
  try {
    const gate = deferredFetch()
    globalThis.fetch = gate.fetch
    const panel = reloadProfiles()
    await refreshProfilesQuietly()
    assert.equal(gate.calls, 1)
    gate.resolve({ 's-panel': 'ws_a' })
    await panel
    assert.equal(sessionProfileOf('s-panel'), 'ws_a')

    const gate2 = deferredFetch()
    globalThis.fetch = gate2.fetch
    const quiet = refreshProfilesQuietly()
    const panel2 = reloadProfiles()
    await tick()
    assert.equal(gate2.calls, 1, '后台读取未落地前面板不发请求')
    gate2.resolve({ 's-order': 'ws_old' })
    await quiet
    await tick()
    assert.equal(gate2.calls, 2)
    gate2.resolve({ 's-order': 'ws_new' })
    await panel2
    assert.equal(sessionProfileOf('s-order'), 'ws_new')
  } finally {
    globalThis.fetch = original
  }
})

test('并发配置保存回包乱序：晚到的 display 回包按段合入，不覆盖已落地的 messaging', async () => {
  const original = globalThis.fetch
  try {
    const pending = []
    globalThis.fetch = (_url, init) => new Promise((resolve) => {
      const body = JSON.parse(init.body)
      pending.push({
        action: body.action,
        resolve: () => resolve({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            version: 4,
            profiles: [],
            sessions: {},
            resolved: [],
            display: { visibleLimit: body.action === 'display' ? 9 : 5, collapseHours: body.action === 'display' ? 3 : 0 },
            messaging: { windowSeconds: 60, maxMessages: 30, readMode: 'full', readLimit: body.action === 'messaging' ? 42 : 20 },
          }),
        }),
      })
    })
    const first = runProfileMutation({ action: 'display', visibleLimit: 9, collapseHours: 3 })
    const second = runProfileMutation({ action: 'messaging', windowSeconds: 60, maxMessages: 30, readMode: 'full', readLimit: 42 })
    pending[1].resolve()
    assert.equal((await second).snapshot.messaging.readLimit, 42)
    pending[0].resolve()
    const firstResult = await first
    assert.deepEqual(firstResult.snapshot.display, { visibleLimit: 9, collapseHours: 3 })
    assert.equal(firstResult.snapshot.messaging.readLimit, 42)
  } finally {
    globalThis.fetch = original
  }
})
