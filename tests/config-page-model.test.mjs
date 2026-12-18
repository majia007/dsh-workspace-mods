// 「工作台配置」配置页的纯逻辑（page-model）：草稿派生、脏判定（改过又还原不脏）、
// 客户端校验与提交载荷、五页签状态机（工作组页签无草稿；保存只影响本页签 + 干净页签跟随新基线 / 脏页签保留）、
// 子代理选项的合成「（当前值）」与不可用原因。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSaveAction, buildSubagentsSaveInput, comparableSubagentsDraft, comparableSubagentsConfig,
  configDraftsReducer, draftsFromSnapshot, emptySubagentDraftItem, effortSelectOptions, followBaseline,
  HOST_OUTDATED_HINT, isHostSnapshotCompatible,
  isDisplayDirty, isMessagingDirty, isSubagentsDirty, isTabDirty, isWorktreeDirty,
  modelSelectOptions, modelsOfProvider, presetSelectOptions, profileSelectOptions,
  profilesUnavailableReason, providerSelectOptions, routeAfterModelChange, routeAfterProviderChange,
  validateSubagentsDraft, validateWorktreeDraft, withCurrentOption,
} from '../src/client/config/page-model.ts'

/** 构造一份完整快照（默认值与 host 默认一致）。 */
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
    subagents: { identityFallback: 'auto', items: [] },
    subagentOptions: {
      presets: { available: false, reason: 'agent 预设服务不可用', items: [] },
      models: { available: false, reason: 'LLM 模型目录服务不可用', items: [] },
      profiles: { available: false, reason: '档位服务不可用', items: [] },
    },
    ...overrides,
  }
}

test('宿主快照版本守卫：仅 version===4 允许保存，缺失或旧版本一律判为不兼容', () => {
  assert.equal(isHostSnapshotCompatible(snapshot()), true)
  assert.equal(isHostSnapshotCompatible(snapshot({ version: undefined })), false)
  assert.equal(isHostSnapshotCompatible(snapshot({ version: 3 })), false)
  assert.match(HOST_OUTDATED_HINT, /版本 4/)
})

/** 带一个具名配置的快照。 */
function snapshotWithItem() {
  return snapshot({
    subagents: {
      identityFallback: 'auto',
      items: [{ name: 'reviewer', preset: 'lean', route: { provider: 'deepseek', model: 'chat' }, injectAgentsMd: false, contextProfile: 'full', description: { mode: 'custom', text: '你是审查者' } }],
    },
  })
}

test('快照派生草稿：默认值、messaging 的 readMode/readLimit 与子代理段', () => {
  const base = snapshot()
  const drafts = draftsFromSnapshot(base)
  assert.deepEqual(drafts.display, { visibleLimit: '5', collapseHours: '0' })
  assert.deepEqual(drafts.messaging, { windowSeconds: '60', maxMessages: '30', readMode: 'body', readLimit: '20' })
  assert.deepEqual(drafts.worktree, { directory: '.worktrees', depth: '3' })
  assert.deepEqual(drafts.subagents, { identityFallback: 'auto', items: [] })

  const item = snapshotWithItem()
  const withItem = draftsFromSnapshot(item)
  assert.deepEqual(withItem.subagents.items, [{
    name: 'reviewer',
    preset: 'lean',
    provider: 'deepseek',
    model: 'chat',
    reasoningEffort: '',
    injectAgentsMd: 'false',
    contextProfile: 'full',
    descriptionMode: 'custom',
    descriptionText: '你是审查者',
    contextPromptMode: '',
    contextPromptText: '',
  }])
})

test('脏判定：编辑后还原回原值不算脏（数字、下拉、子代理字段都按归一化值比较）', () => {
  const base = snapshotWithItem()
  const saved = draftsFromSnapshot(base)

  assert.equal(isDisplayDirty(saved.display, base.display), false)
  assert.equal(isDisplayDirty({ ...saved.display, visibleLimit: '6' }, base.display), true)
  assert.equal(isDisplayDirty({ ...saved.display, visibleLimit: '5' }, base.display), false)
  // 前后空白不算改动（提交时会 trim）。
  assert.equal(isDisplayDirty({ ...saved.display, visibleLimit: ' 5 ' }, base.display), false)

  assert.equal(isMessagingDirty(saved.messaging, base.messaging), false)
  assert.equal(isMessagingDirty({ ...saved.messaging, readMode: 'full' }, base.messaging), true)
  assert.equal(isMessagingDirty({ ...saved.messaging, readLimit: '21' }, base.messaging), true)
  assert.equal(isMessagingDirty({ ...saved.messaging, readLimit: '20' }, base.messaging), false)

  assert.equal(isWorktreeDirty(saved.worktree, base.worktree), false)
  assert.equal(isWorktreeDirty({ ...saved.worktree, depth: '2' }, base.worktree), true)

  const item = saved.subagents.items[0]
  assert.equal(isSubagentsDirty(saved.subagents, base.subagents), false)
  // 名称改一下再改回来：干净。
  const renamed = { ...saved.subagents, items: [{ ...item, name: 'reviewer2' }] }
  assert.equal(isSubagentsDirty(renamed, base.subagents), true)
  assert.equal(isSubagentsDirty({ ...renamed, items: [{ ...item, name: 'reviewer' }] }, base.subagents), false)
  // 首尾空白：干净（与 Host 的 trim 归一化一致）。
  assert.equal(isSubagentsDirty({ ...saved.subagents, items: [{ ...item, name: ' reviewer ' }] }, base.subagents), false)
  // 切到自定义但文本没变：干净；切到 auto 但旧文本还在草稿里：忽略文本，仍脏。
  assert.equal(isSubagentsDirty({ ...saved.subagents, items: [{ ...item, descriptionMode: 'custom', descriptionText: ' 你是审查者 ' }] }, base.subagents), false)
  assert.equal(isSubagentsDirty({ ...saved.subagents, items: [{ ...item, descriptionMode: 'auto' }] }, base.subagents), true)
  assert.equal(isSubagentsDirty({ ...saved.subagents, items: [{ ...item, descriptionMode: 'auto', descriptionText: '残留文本' }] }, base.subagents), true)
  // 路由只选一半：脏（即使还没填模型）。
  assert.equal(isSubagentsDirty({ ...saved.subagents, items: [{ ...item, model: '' }] }, base.subagents), true)
  // 比较串与对象键顺序无关（稳定序列化）：键序打乱的同一草稿比较串不变。
  const reordered = {
    items: saved.subagents.items.map(item => Object.fromEntries(Object.entries(item).reverse())),
    identityFallback: saved.subagents.identityFallback,
  }
  assert.equal(comparableSubagentsDraft(reordered), comparableSubagentsDraft(saved.subagents))
  assert.notEqual(comparableSubagentsDraft(saved.subagents), comparableSubagentsConfig({ identityFallback: 'none', items: base.subagents.items }))
})

test('保存载荷：带保存动作的四个页签各自只产出自己的动作，非法输入先被客户端拦下', () => {
  const base = snapshotWithItem()
  const drafts = draftsFromSnapshot(base)

  const display = buildSaveAction('display', drafts)
  assert.equal(display.ok, true)
  assert.deepEqual(display.value, { action: 'display', visibleLimit: 5, collapseHours: 0 })

  const messaging = buildSaveAction('messaging', drafts)
  assert.equal(messaging.ok, true)
  assert.deepEqual(messaging.value, { action: 'messaging', windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 })

  const worktree = buildSaveAction('worktree', drafts)
  assert.equal(worktree.ok, true)
  assert.deepEqual(worktree.value, { action: 'worktree-config', directory: '.worktrees', depth: 3 })

  const subagents = buildSaveAction('subagents', drafts)
  assert.equal(subagents.ok, true)
  assert.deepEqual(subagents.value, {
    action: 'subagents',
    subagents: {
      identityFallback: 'auto',
      items: [{ name: 'reviewer', preset: 'lean', route: { provider: 'deepseek', model: 'chat' }, injectAgentsMd: false, contextProfile: 'full', description: { mode: 'custom', text: '你是审查者' } }],
    },
  })
  // 确认只提交当前页签：display 动作里没有 messaging / subagents 的键。
  assert.deepEqual(Object.keys(display.value).sort(), ['action', 'collapseHours', 'visibleLimit'])

  // 范围外数字 / 非法目录 / 空名 / 半截路由都在客户端拦下，不产出动作体。
  const badDisplay = buildSaveAction('display', { ...drafts, display: { visibleLimit: '0', collapseHours: '0' } })
  assert.equal(badDisplay.ok, false)
  assert.match(badDisplay.error, /默认最多显示/)
  const badHours = buildSaveAction('display', { ...drafts, display: { visibleLimit: '5', collapseHours: '8761' } })
  assert.equal(badHours.ok, false)
  assert.match(badHours.error, /自动折叠/)
  const badMessaging = buildSaveAction('messaging', { ...drafts, messaging: { ...drafts.messaging, readLimit: '101' } })
  assert.equal(badMessaging.ok, false)
  assert.match(badMessaging.error, /默认读取条数/)
  const badWorktree = buildSaveAction('worktree', { ...drafts, worktree: { directory: '..\\outside', depth: '3' } })
  assert.equal(badWorktree.ok, false)
  assert.match(badWorktree.error, /检出池目录/)
  assert.equal(validateWorktreeDraft({ directory: ' .worktrees ', depth: '2' }).value.directory, '.worktrees')
  assert.equal(validateWorktreeDraft({ directory: 'C:/abs', depth: '2' }).ok, false)
  assert.equal(validateWorktreeDraft({ directory: '.worktrees', depth: '7' }).ok, false)

  // 子代理：名称为空 / 重名 / 半截路由 / 自定义空文本都由共享校验返回中文错误。
  const emptyName = buildSaveAction('subagents', {
    ...drafts,
    subagents: { identityFallback: 'auto', items: [emptySubagentDraftItem()] },
  })
  assert.equal(emptyName.ok, false)
  assert.match(emptyName.error, /名称不能为空/)
  const dup = buildSaveAction('subagents', {
    ...drafts,
    subagents: {
      identityFallback: 'auto',
      items: [
        { ...drafts.subagents.items[0] },
        { ...drafts.subagents.items[0] },
      ],
    },
  })
  assert.equal(dup.ok, false)
  assert.match(dup.error, /重复/)
  const halfRoute = validateSubagentsDraft({
    identityFallback: 'auto',
    items: [{ ...drafts.subagents.items[0], provider: 'deepseek', model: '' }],
  })
  assert.equal(halfRoute.ok, false)
  assert.match(halfRoute.error, /必须同时给出提供方与模型/)
  const emptyCustom = validateSubagentsDraft({
    identityFallback: 'auto',
    items: [{ ...drafts.subagents.items[0], descriptionMode: 'custom', descriptionText: '   ' }],
  })
  assert.equal(emptyCustom.ok, false)
  assert.match(emptyCustom.error, /自定义描述信息不能为空/)
})

test('子代理草稿 → 保存输入：空值省略键，布尔与描述/上下文提示对象在提交时转换', () => {
  const raw = buildSubagentsSaveInput({
    identityFallback: 'none',
    items: [
      { name: ' a ', preset: '', provider: '', model: '', reasoningEffort: '', injectAgentsMd: '', contextProfile: '', descriptionMode: '', descriptionText: '被忽略', contextPromptMode: 'custom', contextPromptText: '只注入这段' },
      { name: 'b', preset: 'lean', provider: '', model: '', reasoningEffort: '', injectAgentsMd: 'true', contextProfile: 'full', descriptionMode: 'auto', descriptionText: '', contextPromptMode: 'none', contextPromptText: '被忽略' },
    ],
  })
  assert.deepEqual(raw, {
    identityFallback: 'none',
    items: [
      { name: ' a ', contextPrompt: { mode: 'custom', text: '只注入这段' } },
      { name: 'b', preset: 'lean', injectAgentsMd: true, contextProfile: 'full', description: { mode: 'auto' }, contextPrompt: { mode: 'none' } },
    ],
  })
  const validated = validateSubagentsDraft({
    identityFallback: 'none',
    items: [
      { name: ' a ', preset: '', provider: '', model: '', reasoningEffort: '', injectAgentsMd: '', contextProfile: '', descriptionMode: '', descriptionText: '', contextPromptMode: '', contextPromptText: '' },
    ],
  })
  assert.equal(validated.ok, true)
  assert.deepEqual(validated.value, { identityFallback: 'none', items: [{ name: 'a' }] })
})

test('状态机：保存只重置已保存页签，干净页签跟随新基线，脏页签保留草稿', () => {
  const base = snapshot()
  let state = configDraftsReducer({ baseline: null, drafts: null }, { type: 'snapshot', snapshot: base })
  assert.ok(state.drafts !== null)

  // 改两个页签：display（稍后保存）与 messaging（保持脏）。
  state = configDraftsReducer(state, { type: 'edit-display', draft: { visibleLimit: '7', collapseHours: '0' } })
  state = configDraftsReducer(state, { type: 'edit-messaging', draft: { windowSeconds: '90', maxMessages: '30', readMode: 'full', readLimit: '20' } })
  const submitted = state.drafts
  assert.equal(isTabDirty('display', state.drafts, state.baseline), true)
  assert.equal(isTabDirty('messaging', state.drafts, state.baseline), true)

  // 保存 display 成功：Host 返回的新快照里 display=7，且 worktree 被别处改成 2（干净页签应跟随）。
  const savedSnapshot = snapshot({
    display: { visibleLimit: 7, collapseHours: 0 },
    worktree: { directory: '.wt', depth: 2 },
  })
  state = configDraftsReducer(state, { type: 'saved', tab: 'display', snapshot: savedSnapshot, submitted })
  assert.equal(state.baseline, savedSnapshot)
  // 已保存页签回到宿主值（干净）。
  assert.deepEqual(state.drafts.display, { visibleLimit: '7', collapseHours: '0' })
  assert.equal(isTabDirty('display', state.drafts, state.baseline), false)
  // 脏页签保留草稿（不跟随新基线）。
  assert.deepEqual(state.drafts.messaging, { windowSeconds: '90', maxMessages: '30', readMode: 'full', readLimit: '20' })
  assert.equal(isTabDirty('messaging', state.drafts, state.baseline), true)
  // 干净页签跟随新基线。
  assert.deepEqual(state.drafts.worktree, { directory: '.wt', depth: '2' })
  assert.deepEqual(state.drafts.subagents, { identityFallback: 'auto', items: [] })

  // 外部快照更新（非保存）：脏页签保留，干净页签跟随。
  const external = snapshot({
    display: { visibleLimit: 8, collapseHours: 1 },
    messaging: { windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 },
    worktree: { directory: '.wt', depth: 4 },
    subagents: { identityFallback: 'auto', items: [] },
  })
  state = configDraftsReducer(state, { type: 'snapshot', snapshot: external })
  assert.deepEqual(state.drafts.display, { visibleLimit: '8', collapseHours: '1' })
  assert.deepEqual(state.drafts.worktree, { directory: '.wt', depth: '4' })
  assert.deepEqual(state.drafts.messaging, { windowSeconds: '90', maxMessages: '30', readMode: 'full', readLimit: '20' }, '脏页签在外部快照更新时冻结')

  // 还原单个页签：只回退该页签。
  state = configDraftsReducer(state, { type: 'restore', tab: 'messaging' })
  assert.deepEqual(state.drafts.messaging, { windowSeconds: '60', maxMessages: '30', readMode: 'body', readLimit: '20' })
  assert.equal(isTabDirty('messaging', state.drafts, state.baseline), false)
  assert.deepEqual(state.drafts.display, { visibleLimit: '8', collapseHours: '1' })
})

test('状态机：保存期间该页签又被编辑时保留更新的草稿；重新读取丢弃全部草稿', () => {
  const base = snapshot()
  let state = configDraftsReducer({ baseline: null, drafts: null }, { type: 'snapshot', snapshot: base })
  state = configDraftsReducer(state, { type: 'edit-display', draft: { visibleLimit: '7', collapseHours: '0' } })
  const submitted = state.drafts
  // 保存请求在途时用户又改成 9。
  state = configDraftsReducer(state, { type: 'edit-display', draft: { visibleLimit: '9', collapseHours: '0' } })
  const savedSnapshot = snapshot({ display: { visibleLimit: 7, collapseHours: 0 } })
  state = configDraftsReducer(state, { type: 'saved', tab: 'display', snapshot: savedSnapshot, submitted })
  assert.deepEqual(state.drafts.display, { visibleLimit: '9', collapseHours: '0' }, '在途编辑不能被保存回包吞掉')
  assert.equal(isTabDirty('display', state.drafts, state.baseline), true)

  // 重新读取：五页签都回到新快照（工作组恒为空草稿），脏草稿被丢弃。
  state = configDraftsReducer(state, { type: 'edit-subagents', draft: { identityFallback: 'none', items: [emptySubagentDraftItem()] } })
  const fresh = snapshot({
    display: { visibleLimit: 3, collapseHours: 2 },
    messaging: { windowSeconds: 30, maxMessages: 10, readMode: 'full', readLimit: 5 },
  })
  state = configDraftsReducer(state, { type: 'reset', snapshot: fresh })
  assert.equal(state.baseline, fresh)
  assert.deepEqual(state.drafts.display, { visibleLimit: '3', collapseHours: '2' })
  assert.deepEqual(state.drafts.messaging, { windowSeconds: '30', maxMessages: '10', readMode: 'full', readLimit: '5' })
  assert.deepEqual(state.drafts.subagents, { identityFallback: 'auto', items: [] })
  assert.equal(isTabDirty('display', state.drafts, state.baseline), false)
  assert.equal(isTabDirty('subagents', state.drafts, state.baseline), false)

  // 同一份快照重复派发 snapshot 不重建草稿对象（避免无谓重渲染）。
  state = configDraftsReducer(state, { type: 'edit-display', draft: { visibleLimit: '4', collapseHours: '2' } })
  const before = state
  state = configDraftsReducer(state, { type: 'snapshot', snapshot: fresh })
  assert.equal(state, before)

  // followBaseline 纯函数与 reducer 同口径。
  const followed = followBaseline(
    { display: { visibleLimit: '4', collapseHours: '2' }, messaging: { windowSeconds: '30', maxMessages: '10', readMode: 'full', readLimit: '5' }, worktree: { directory: '.worktrees', depth: '3' }, subagents: { identityFallback: 'auto', items: [] } },
    fresh,
    snapshot({ display: { visibleLimit: '2', collapseHours: '0' } }),
  )
  assert.deepEqual(followed.display, { visibleLimit: '4', collapseHours: '2' })
  assert.deepEqual(followed.worktree, { directory: '.worktrees', depth: '3' })
})

test('下拉选项：当前值不在目录里时合成「（当前值）」，不可用时给出原因含协议版本兜底', () => {
  assert.deepEqual(withCurrentOption([{ value: '', label: '空' }], 'legacy').map(item => item.value), ['', 'legacy'])
  assert.equal(withCurrentOption([{ value: '', label: '空' }], 'legacy')[1].label, 'legacy（当前值）')
  assert.deepEqual(withCurrentOption([{ value: 'a', label: 'A' }], 'a'), [{ value: 'a', label: 'A' }])

  const presets = { available: true, items: [{ id: 'lean', name: '精简' }, { id: 'full', name: '完整' }] }
  const presetOptions = presetSelectOptions(presets, 'gone')
  assert.deepEqual(presetOptions.map(item => item.value), ['', 'lean', 'full', 'gone'])
  assert.equal(presetOptions[1].label, '精简（lean）')
  assert.equal(presetOptions[3].label, 'gone（当前值）')

  const profiles = { available: false, protocolVersion: 2, items: [] }
  const reason = profilesUnavailableReason(profiles)
  assert.match(reason, /协议版本不匹配/)
  assert.match(reason, /2/)
  assert.equal(profilesUnavailableReason({ available: false, reason: '档位服务不可用：协议版本不匹配（需要 1，实际 3）', items: [] }), '档位服务不可用：协议版本不匹配（需要 1，实际 3）')
  assert.equal(profilesUnavailableReason({ available: true, items: [] }), null)
  assert.deepEqual(profileSelectOptions({ available: false, items: [] }, 'full').map(item => item.value), ['', 'full'])
})

test('模型路由选项与联动：空提供方继承父会话，提供方/模型/思考等级按目录联动并保留当前值', () => {
  const subagentOptions = {
    presets: { available: true, items: [] },
    models: {
      available: true,
      items: [
        { provider: 'p1', providerName: '提供方一', models: [{ id: 'm1', name: '模型一', efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高', default: true }] }] },
        { provider: 'p2', models: [{ id: 'm1', efforts: [] }] },
      ],
    },
    profiles: { available: true, items: [] },
  }
  assert.deepEqual(providerSelectOptions(subagentOptions.models, 'gone').map(item => item.value), ['', 'p1', 'p2', 'gone'])
  assert.equal(providerSelectOptions(subagentOptions.models, 'gone')[1].label, '提供方一（p1）')
  assert.equal(modelsOfProvider(subagentOptions, 'p1').length, 1)
  assert.equal(modelsOfProvider(subagentOptions, '').length, 0)
  assert.deepEqual(modelSelectOptions(subagentOptions, 'p1', 'm1').map(item => item.value), ['', 'm1'])
  assert.deepEqual(modelSelectOptions(subagentOptions, 'p1', 'legacy').map(item => item.value), ['', 'm1', 'legacy'])
  const efforts = effortSelectOptions(subagentOptions, 'p1', 'm1', '')
  assert.deepEqual(efforts.map(item => item.value), ['', 'low', 'high'])
  assert.equal(efforts[0].label, '模型默认（不指定）')
  assert.equal(efforts[2].label, '高（high）（默认）')
  // 当前思考等级不在该模型的档次里时合成保留。
  assert.deepEqual(effortSelectOptions(subagentOptions, 'p1', 'm1', 'max').map(item => item.value), ['', 'low', 'high', 'max'])

  // 切换提供方：新提供方有同名模型才保留；思考等级不支持则清空。
  assert.deepEqual(routeAfterProviderChange(subagentOptions, { model: 'm1', reasoningEffort: 'high' }, 'p2'), { provider: 'p2', model: 'm1', reasoningEffort: '' })
  assert.deepEqual(routeAfterProviderChange(subagentOptions, { model: 'm1', reasoningEffort: 'high' }, 'missing'), { provider: 'missing', model: '', reasoningEffort: '' })
  assert.deepEqual(routeAfterProviderChange(subagentOptions, { model: 'm1', reasoningEffort: 'high' }, ''), { provider: '', model: '', reasoningEffort: '' })
  assert.deepEqual(routeAfterProviderChange(subagentOptions, { model: 'm1', reasoningEffort: 'high' }, 'p1'), { provider: 'p1', model: 'm1', reasoningEffort: 'high' })
  // 切换模型：思考等级不支持则回到模型默认（空值）。
  assert.deepEqual(routeAfterModelChange(subagentOptions, 'p1', 'high', 'm1'), { model: 'm1', reasoningEffort: 'high' })
  assert.deepEqual(routeAfterModelChange(subagentOptions, 'p2', 'high', 'm1'), { model: 'm1', reasoningEffort: '' })
  assert.deepEqual(routeAfterModelChange(subagentOptions, 'p1', 'high', ''), { model: '', reasoningEffort: '' })
})
