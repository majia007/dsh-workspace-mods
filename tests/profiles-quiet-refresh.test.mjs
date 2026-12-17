// 后台重读（refreshProfilesQuietly，浏览区的跨页面绑定自愈用它）：只更新快照、不占面板的
// loading/error 席位；同一时刻只跑一份；面板读取在途时让位；面板读取也不与它并发——先等
// 后台读取落地再发，避免先发的响应后到、盖掉较新的快照；失败静默且不卡死下一次重读。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  profilesError, profilesLoading, refreshProfilesQuietly, reloadProfiles, runProfileMutation, sessionProfileOf,
} from '../src/client/profiles/ui.ts'

/** 按给定绑定表应答的 fetch 桩。 */
const respond = sessions => async () => ({
  ok: true, status: 200, text: async () => JSON.stringify({ ok: true, profiles: [], sessions, resolved: [] }),
})

/** 可由测试手动放行的 fetch 桩：每次调用记一笔，逐次放行。 */
function deferredFetch() {
  const pending = []
  let calls = 0
  return {
    fetch: () => {
      calls += 1
      return new Promise((resolve, reject) => { pending.push({ resolve, reject }) })
    },
    get calls() { return calls },
    resolve: (sessions) => {
      for (const item of pending.splice(0)) item.resolve(respond(sessions)())
    },
    reject: (error) => {
      for (const item of pending.splice(0)) item.reject(error)
    },
  }
}

/** 等一个宏任务轮次，让等待中的后续请求发出去。 */
const tick = () => new Promise(resolve => { setTimeout(resolve, 0) })

test('后台重读只更新快照：不动 loading，也不清面板正显示的错误', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: false, status: 500, text: async () => JSON.stringify({ ok: false, error: '面板读取失败' }),
    })
    await reloadProfiles()
    assert.equal(profilesError(), '面板读取失败')

    const gate = deferredFetch()
    globalThis.fetch = gate.fetch
    const refreshing = refreshProfilesQuietly()
    assert.equal(profilesLoading(), false, '后台读取不占 loading 席位')
    gate.resolve({ 's-quiet': 'ws_a' })
    await refreshing
    assert.equal(sessionProfileOf('s-quiet'), 'ws_a', '快照已更新')
    assert.equal(profilesError(), '面板读取失败', '面板的错误原样保留')
  } finally {
    globalThis.fetch = original
  }
})

test('同一时刻只跑一份后台读取', async () => {
  const original = globalThis.fetch
  try {
    const gate = deferredFetch()
    globalThis.fetch = gate.fetch
    const first = refreshProfilesQuietly()
    const second = refreshProfilesQuietly()
    assert.equal(gate.calls, 1, '第二次调用复用在途的那一份')
    gate.resolve({ 's-single': 'ws_a' })
    await Promise.all([first, second])
    assert.equal(sessionProfileOf('s-single'), 'ws_a')
  } finally {
    globalThis.fetch = original
  }
})

test('面板读取在途时后台读取让位：那次读取会带回同样新的快照', async () => {
  const original = globalThis.fetch
  try {
    const gate = deferredFetch()
    globalThis.fetch = gate.fetch
    const panel = reloadProfiles()
    assert.equal(profilesLoading(), true)
    await refreshProfilesQuietly()
    assert.equal(gate.calls, 1, '后台读取没有再发请求')
    gate.resolve({ 's-panel-first': 'ws_a' })
    await panel
    assert.equal(profilesLoading(), false)
    assert.equal(sessionProfileOf('s-panel-first'), 'ws_a')
  } finally {
    globalThis.fetch = original
  }
})

test('后台读取在途时，面板读取先等它落地再发自己的请求', async () => {
  const original = globalThis.fetch
  try {
    const gate = deferredFetch()
    globalThis.fetch = gate.fetch
    const quiet = refreshProfilesQuietly()
    const panel = reloadProfiles()
    assert.equal(profilesLoading(), true, '面板读取一开始就占住 loading')
    await tick()
    assert.equal(gate.calls, 1, '后台读取未落地前面板不发请求')
    gate.resolve({ 's-order': 'ws_old' })
    await quiet
    await tick()
    assert.equal(gate.calls, 2, '后台读取落地后面板才发请求')
    gate.resolve({ 's-order': 'ws_new' })
    await panel
    assert.equal(sessionProfileOf('s-order'), 'ws_new', '后发的面板读取胜出')
    assert.equal(profilesLoading(), false)
  } finally {
    globalThis.fetch = original
  }
})

test('后台读取失败静默：不写面板错误，也不卡死下一次重读', async () => {
  const original = globalThis.fetch
  try {
    globalThis.fetch = async () => { throw new Error('网络断了') }
    await refreshProfilesQuietly()
    assert.equal(profilesError(), null, '后台失败不写面板错误')
    globalThis.fetch = respond({ 's-retry': 'ws_a' })
    await refreshProfilesQuietly()
    assert.equal(sessionProfileOf('s-retry'), 'ws_a', '失败后在途标记已清，下一次照常读取')
  } finally {
    globalThis.fetch = original
  }
})

test('并发配置保存的回包乱序：晚到的 display 回包只合入自己的段，不回滚先落地的 messaging 新值', async () => {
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
            messaging: {
              windowSeconds: 60,
              maxMessages: 30,
              readMode: 'full',
              readLimit: body.action === 'messaging' ? 42 : 20,
            },
          }),
        }),
      })
    })
    const first = runProfileMutation({ action: 'display', visibleLimit: 9, collapseHours: 3 })
    const second = runProfileMutation({ action: 'messaging', windowSeconds: 60, maxMessages: 30, readMode: 'full', readLimit: 42 })
    assert.deepEqual(pending.map(entry => entry.action), ['display', 'messaging'])
    // 后发的 messaging 先回来落地，先发的 display 晚到。
    pending[1].resolve()
    const secondResult = await second
    assert.equal(secondResult.snapshot.messaging.readLimit, 42)
    pending[0].resolve()
    const firstResult = await first
    assert.deepEqual(firstResult.snapshot.display, { visibleLimit: 9, collapseHours: 3 })
    assert.deepEqual(firstResult.snapshot.messaging, { windowSeconds: 60, maxMessages: 30, readMode: 'full', readLimit: 42 },
      '晚到的旧回包不能把已落地的另一页签新值覆盖回默认')
    assert.equal(firstResult.snapshot.version, 4)
  } finally {
    globalThis.fetch = original
  }
})
