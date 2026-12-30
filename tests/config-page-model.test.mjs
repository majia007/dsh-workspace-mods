// 「工作台配置」配置页状态机与模型路由联动：多页签独立草稿（保存重置本页签、干净页签跟随新基线、
// 脏页签冻结、在途编辑不被保存回包覆盖、reset 丢弃全部草稿）与 provider/model 联动清空不支持项。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSaveAction, configDraftsReducer, draftsFromSnapshot, emptySubagentDraftItem,
  isHostSnapshotCompatible, isTabDirty, routeAfterModelChange, routeAfterProviderChange,
} from '../src/client/config/page-model.ts'
import { normalizeReference } from '../src/reference-config.ts'

function snapshot(overrides = {}) {
  return {
    version: 4,
    profiles: [],
    sessions: {},
    mainDirs: {},
    worktrees: {},
    resolved: [],
    display: { visibleLimit: 5, collapseHours: 0 },
    messaging: { windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 },
    worktree: { directory: '.worktrees', depth: 3 },
    reference: { directories: [], maxEntries: 50000, unlimitedOnEmpty: true, slashAsSeparator: true },
    subagents: { identityFallback: 'auto', items: [] },
    subagentOptions: {
      presets: { available: false, items: [] },
      models: { available: false, items: [] },
      profiles: { available: false, items: [] },
    },
    ...overrides,
  }
}

test('版本守卫与脏判定还原归零、各页签只提交本页签动作', () => {
  const base = snapshot({
    subagents: {
      identityFallback: 'auto',
      items: [{ name: 'reviewer', preset: 'lean', route: { provider: 'deepseek', model: 'chat' }, injectAgentsMd: false, description: { mode: 'custom', text: '审查者' } }],
    },
  })
  assert.equal(isHostSnapshotCompatible(base), true)
  assert.equal(isHostSnapshotCompatible(snapshot({ version: 3 })), false)
  assert.equal(isHostSnapshotCompatible(snapshot({ version: undefined })), false)

  const drafts = draftsFromSnapshot(base)
  assert.equal(isTabDirty('display', drafts, base), false)
  assert.equal(isTabDirty('display', { ...drafts, display: { visibleLimit: ' 5 ', collapseHours: '0' } }, base), false)
  assert.equal(isTabDirty('subagents', {
    ...drafts,
    subagents: { ...drafts.subagents, items: [{ ...drafts.subagents.items[0], model: '' }] },
  }, base), true, '半截路由算脏')

  const displayAction = buildSaveAction('display', drafts)
  assert.equal(displayAction.ok, true)
  assert.deepEqual(Object.keys(displayAction.value).sort(), ['action', 'collapseHours', 'visibleLimit'])
  const subagentsAction = buildSaveAction('subagents', drafts)
  assert.equal(subagentsAction.ok, true)
  assert.equal(subagentsAction.value.action, 'subagents')
})

test('configDraftsReducer：保存重置本页签，干净页签跟随新基线，脏页签冻结，单页还原', () => {
  const base = snapshot()
  let state = configDraftsReducer({ baseline: null, drafts: null }, { type: 'snapshot', snapshot: base })
  state = configDraftsReducer(state, { type: 'edit-display', draft: { visibleLimit: '7', collapseHours: '0' } })
  state = configDraftsReducer(state, { type: 'edit-messaging', draft: { windowSeconds: '90', maxMessages: '30', readMode: 'full', readLimit: '20' } })
  const submitted = state.drafts

  const savedSnap = snapshot({
    display: { visibleLimit: 7, collapseHours: 0 },
    worktree: { directory: '.wt', depth: 2 },
  })
  state = configDraftsReducer(state, { type: 'saved', tab: 'display', snapshot: savedSnap, submitted })
  assert.equal(isTabDirty('display', state.drafts, state.baseline), false)
  assert.equal(isTabDirty('messaging', state.drafts, state.baseline), true)
  assert.deepEqual(state.drafts.messaging, { windowSeconds: '90', maxMessages: '30', readMode: 'full', readLimit: '20' })
  assert.deepEqual(state.drafts.worktree, { directory: '.wt', depth: '2' }, '干净页签跟随新基线')

  // 外部快照更新同样冻结脏页签、更新干净页签
  const external = snapshot({ display: { visibleLimit: 8, collapseHours: 1 }, worktree: { directory: '.wt', depth: 4 } })
  state = configDraftsReducer(state, { type: 'snapshot', snapshot: external })
  assert.deepEqual(state.drafts.display, { visibleLimit: '8', collapseHours: '1' })
  assert.equal(state.drafts.messaging.windowSeconds, '90')

  // 单页还原只回退该页签
  state = configDraftsReducer(state, { type: 'restore', tab: 'messaging' })
  assert.equal(isTabDirty('messaging', state.drafts, state.baseline), false)
  assert.equal(state.drafts.display.visibleLimit, '8')
})

test('configDraftsReducer：在途编辑不被保存回包吞掉；reset 丢弃全部草稿；同快照幂等', () => {
  const base = snapshot()
  let state = configDraftsReducer({ baseline: null, drafts: null }, { type: 'snapshot', snapshot: base })
  state = configDraftsReducer(state, { type: 'edit-display', draft: { visibleLimit: '7', collapseHours: '0' } })
  const submitted = state.drafts
  state = configDraftsReducer(state, { type: 'edit-display', draft: { visibleLimit: '9', collapseHours: '0' } })
  state = configDraftsReducer(state, {
    type: 'saved', tab: 'display', snapshot: snapshot({ display: { visibleLimit: 7, collapseHours: 0 } }), submitted,
  })
  assert.deepEqual(state.drafts.display, { visibleLimit: '9', collapseHours: '0' })
  assert.equal(isTabDirty('display', state.drafts, state.baseline), true)

  state = configDraftsReducer(state, { type: 'edit-subagents', draft: { identityFallback: 'none', items: [emptySubagentDraftItem()] } })
  const fresh = snapshot({ display: { visibleLimit: 3, collapseHours: 2 } })
  state = configDraftsReducer(state, { type: 'reset', snapshot: fresh })
  assert.deepEqual(state.drafts.display, { visibleLimit: '3', collapseHours: '2' })
  assert.deepEqual(state.drafts.subagents, { identityFallback: 'auto', items: [] })
  assert.equal(configDraftsReducer(state, { type: 'snapshot', snapshot: fresh }), state, '同快照不重建对象')
})

test('@ 补全页签：草稿、脏判定、校验与保存动作', () => {
  const base = snapshot({
    reference: {
      directories: ['.agents'],
      maxEntries: 50000,
      unlimitedOnEmpty: true,
      slashAsSeparator: true,
    },
  })
  let state = configDraftsReducer({ baseline: null, drafts: null }, { type: 'snapshot', snapshot: base })
  assert.deepEqual(state.drafts.reference, {
    directories: ['.agents'],
    maxEntries: '50000',
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
  assert.equal(isTabDirty('reference', state.drafts, base), false)

  state = configDraftsReducer(state, {
    type: 'edit-reference',
    draft: {
      directories: ['.agents', 'docs/.notes'],
      maxEntries: '100000',
      unlimitedOnEmpty: false,
      slashAsSeparator: true,
    },
  })
  assert.equal(isTabDirty('reference', state.drafts, base), true)
  const action = buildSaveAction('reference', state.drafts)
  assert.equal(action.ok, true)
  assert.deepEqual(action.value, {
    action: 'reference',
    directories: ['.agents', 'docs/.notes'],
    maxEntries: 100000,
    unlimitedOnEmpty: false,
    slashAsSeparator: true,
  })

  const cleaned = buildSaveAction('reference', {
    ...state.drafts,
    reference: {
      directories: [' .agents/ ', 'docs\\.notes'],
      maxEntries: ' 50000 ',
      unlimitedOnEmpty: true,
      slashAsSeparator: false,
    },
  })
  assert.equal(cleaned.ok, true)
  assert.deepEqual(cleaned.value.directories, ['.agents', 'docs/.notes'])
  assert.equal(cleaned.value.maxEntries, 50000)
  assert.equal(cleaned.value.unlimitedOnEmpty, true)
  assert.equal(cleaned.value.slashAsSeparator, false)
  for (const bad of [[''], ['/abs'], ['C:/x'], ['../x'], ['.agents', '.agents/']]) {
    const result = buildSaveAction('reference', {
      ...state.drafts,
      reference: { ...state.drafts.reference, directories: bad },
    })
    assert.equal(result.ok, false, JSON.stringify(bad))
  }
  for (const badMax of ['', 'abc', '0', '99', '1000001', '1.5', '-1']) {
    const result = buildSaveAction('reference', {
      ...state.drafts,
      reference: { ...state.drafts.reference, maxEntries: badMax },
    })
    assert.equal(result.ok, false, JSON.stringify(badMax))
  }
  for (const badSwitch of ['unlimitedOnEmpty', 'slashAsSeparator']) {
    const result = buildSaveAction('reference', {
      ...state.drafts,
      reference: { ...state.drafts.reference, [badSwitch]: 'yes' },
    })
    assert.equal(result.ok, false, badSwitch)
  }
  assert.deepEqual(normalizeReference({ directories: ['.agents', '.agents/', '/abs', 7, 'x/../y', 'docs/.notes'] }), {
    directories: ['.agents', 'docs/.notes'],
    maxEntries: 50000,
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
  assert.deepEqual(normalizeReference({ directories: [], maxEntries: 42 }), {
    directories: [],
    maxEntries: 100,
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
  assert.deepEqual(normalizeReference({ directories: [], maxEntries: 2_000_000 }), {
    directories: [],
    maxEntries: 1000000,
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
  assert.deepEqual(normalizeReference({
    directories: [],
    maxEntries: '100000',
    unlimitedOnEmpty: false,
    slashAsSeparator: false,
  }), {
    directories: [],
    maxEntries: 50000,
    unlimitedOnEmpty: false,
    slashAsSeparator: false,
  })

  const submitted = state.drafts
  const saved = configDraftsReducer(state, {
    type: 'saved',
    tab: 'reference',
    submitted,
    snapshot: snapshot({
      reference: {
        directories: ['.agents', 'docs/.notes'],
        maxEntries: 100000,
        unlimitedOnEmpty: false,
        slashAsSeparator: true,
      },
    }),
  })
  assert.equal(isTabDirty('reference', saved.drafts, saved.baseline), false)
  const restored = configDraftsReducer(state, { type: 'restore', tab: 'reference' })
  assert.deepEqual(restored.drafts.reference, {
    directories: ['.agents'],
    maxEntries: '50000',
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
})

test('routeAfterProviderChange 与 routeAfterModelChange 按目录联动清理不支持的下游字段', () => {
  const options = {
    presets: { available: true, items: [] },
    models: {
      available: true,
      items: [
        { provider: 'p1', models: [{ id: 'm1', efforts: [{ id: 'low' }, { id: 'high', default: true }] }] },
        { provider: 'p2', models: [{ id: 'm1', efforts: [] }] },
      ],
    },
    profiles: { available: true, items: [] },
  }
  assert.deepEqual(routeAfterProviderChange(options, { model: 'm1', reasoningEffort: 'high' }, 'p1'), { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
  assert.deepEqual(routeAfterProviderChange(options, { model: 'm1', reasoningEffort: 'high' }, 'p2'), { provider: 'p2', model: 'm1', reasoningEffort: '' })
  assert.deepEqual(routeAfterProviderChange(options, { model: 'm1', reasoningEffort: 'high' }, 'missing'), { provider: 'missing', model: '', reasoningEffort: '' })
  assert.deepEqual(routeAfterProviderChange(options, { model: 'm1', reasoningEffort: 'high' }, ''), { provider: '', model: '', reasoningEffort: '' })

  assert.deepEqual(routeAfterModelChange(options, 'p1', 'high', 'm1'), { model: 'm1', reasoningEffort: 'high' })
  assert.deepEqual(routeAfterModelChange(options, 'p2', 'high', 'm1'), { model: 'm1', reasoningEffort: '' })
  assert.deepEqual(routeAfterModelChange(options, 'p1', 'high', ''), { model: '', reasoningEffort: '' })
})
