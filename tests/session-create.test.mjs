// session_create 核心不变量：参数与目标校验（workgroup XOR workspace、main_directory 与真实目录检查、
// 成对 provider/model、必填 prompt）、预检零副作用、固定应用顺序与部分失败边界。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionCreateTool } from '../src/host/session-create.ts'

const CALLER = { id: 's-caller', header: { cwd: 'D:/caller' } }
const exec = (agent = { session: CALLER }) => ({ agent, signal: undefined })

function makeHost(options = {}) {
  const calls = { resolves: [], create: [], prompts: [], binds: [], renames: [], order: [], modelSelects: [], setRoots: [] }
  const profiles = options.profiles ?? []
  const resolve = options.resolve === undefined ? () => ({ id: 'w1' }) : options.resolve
  const services = {
    sessionController: options.withController === false ? undefined : {
      async create(request) { calls.order.push('create'); calls.create.push(request); return { sessionId: 's-new' } },
      async prompt(request) {
        calls.order.push('prompt')
        calls.prompts.push(request)
        if (options.promptError) throw options.promptError
        return { accepted: true }
      },
    },
    workspaceRegistry: {
      async resolveByPath(path) { calls.resolves.push(path); return resolve(path) },
    },
    agents: options.agents === undefined ? {
      get: id => ({
        session: { id },
        model: {
          select(selection) {
            calls.order.push('model.select')
            calls.modelSelects.push({ sessionId: id, selection })
            if (options.modelSelectError) throw options.modelSelectError
          },
        },
      }),
    } : options.agents,
    llm: options.llm === undefined ? {
      async isModelInCatalog() { return options.listed ?? true },
      async resolveCallConfig(config) {
        if (options.resolveError) throw options.resolveError
        return config
      },
    } : options.llm,
    sessionTitle: { rename(session, title) { calls.renames.push({ session, title }); return { title } } },
    ...(options.profileService === undefined ? {} : { sessionContextProfiles: options.profileService }),
  }
  const workgroups = {
    state: () => ({ profiles }),
    bind(sessionId, profileId, mainDir) {
      calls.order.push('bind')
      calls.binds.push({ sessionId, profileId, ...(mainDir === undefined ? {} : { mainDir }) })
      if (options.bindError) throw options.bindError
      return options.bindResult ?? { ok: true }
    },
  }
  const worktree = options.worktree === undefined ? undefined : (...args) => {
    calls.order.push('worktree')
    return options.worktree(...args)
  }
  return { calls, tool: createSessionCreateTool({ get: name => services[name], workgroups, worktree }) }
}

function makeProfileService(options = {}) {
  const sets = []
  const service = {
    protocolVersion: options.protocolVersion ?? 1,
    listProfiles: () => options.profiles ?? [{ id: 'prof-a', name: '档位甲' }],
    async assign() {},
    async release() {},
    assignmentOf: () => null,
    currentProfileOf: () => null,
    async setRootProfile(sessionId, profileId) {
      sets.push({ sessionId, profileId })
      if (options.setError) throw options.setError
    },
  }
  if (options.noSetRoot) delete service.setRootProfile
  return { service, sets }
}

async function withWorkspace(fn) {
  const root = await mkdtemp(join(tmpdir(), 'dshwm-create-'))
  const workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  try { await fn({ root, workspace }) } finally { await rm(root, { recursive: true, force: true }) }
}

test('参数与目标校验：workgroup XOR workspace、必填 prompt、成对路由与非法 main_directory 均零副作用拒绝', async () => {
  await withWorkspace(async ({ root, workspace }) => {
    const outside = join(root, 'outside')
    const file = join(root, 'a-file.txt')
    await mkdir(outside, { recursive: true })
    await writeFile(file, 'x')
    const profiles = [{ id: 'g1', name: '组一', root: workspace, rootAlias: 'main', extras: [] }]

    const invalidCases = [
      {},
      { workgroup: '组一', workspace, prompt: 'x' },
      { workspace },
      { workspace, prompt: 'x', provider: 'p1' },
      { workspace, prompt: 'x', model: 'm1' },
      { workspace, prompt: 'x', reasoning_effort: 'high' },
      { workspace, prompt: 'x', context_profile: 42 },
      { workgroup: '组一', prompt: 'x', main_directory: outside },
      { workgroup: '组一', prompt: 'x', main_directory: join(workspace, 'child') },
      { workgroup: '组一', prompt: 'x', main_directory: 'relative' },
      { workspace, prompt: 'x', main_directory: workspace },
    ]
    for (const args of invalidCases) {
      const { tool, calls } = makeHost({ profiles })
      await assert.rejects(tool.execute(args, exec()), e => e.code === 'SESSION_CREATE_INVALID_ARGS', JSON.stringify(args))
      assert.deepEqual(calls.order, [])
    }

    // 真实目录校验：文件或缺失目录报 BAD_TARGET；未注册 workspace 报 UNKNOWN_WORKSPACE
    for (const badPath of [file, join(root, 'missing')]) {
      const { tool, calls } = makeHost({ profiles })
      await assert.rejects(tool.execute({ workspace: badPath, prompt: 'x' }, exec()), e => e.code === 'SESSION_CREATE_BAD_TARGET')
      assert.deepEqual(calls.order, [])
    }
    const { tool: unknownWs, calls: uCalls } = makeHost({ resolve: () => undefined })
    await assert.rejects(unknownWs.execute({ workspace, prompt: 'x' }, exec()), e => e.code === 'SESSION_CREATE_UNKNOWN_WORKSPACE')
    assert.deepEqual(uCalls.create, [])

    // 同名/未知工作组拒绝
    const dup = makeHost({ profiles: [{ id: 'g1', name: '同名', root: workspace }, { id: 'g2', name: '同名', root: outside }] })
    await assert.rejects(dup.tool.execute({ workgroup: '同名', prompt: 'x' }, exec()), e => e.code === 'SESSION_CREATE_AMBIGUOUS_WORKGROUP')
    await assert.rejects(dup.tool.execute({ workgroup: '未知', prompt: 'x' }, exec()), e => e.code === 'SESSION_CREATE_UNKNOWN_WORKGROUP')
  })
})

test('模型与档位预检失败零副作用：不在目录、effort 不支持、档位服务不兼容/缺 setRootProfile/未知档位', async () => {
  await withWorkspace(async ({ workspace }) => {
    for (const opts of [{ listed: false }, { resolveError: new Error('unsupported effort') }, { llm: null }]) {
      const { tool, calls } = makeHost(opts)
      await assert.rejects(
        tool.execute({ workspace, prompt: 'x', provider: 'p1', model: 'm1', reasoning_effort: 'ultra' }, exec()),
        e => e.code === 'SESSION_CREATE_MODEL_UNAVAILABLE',
      )
      assert.deepEqual(calls.order, [])
    }

    for (const [opts, code, profile] of [
      [{}, 'SESSION_CREATE_PROFILE_UNAVAILABLE', 'prof-a'],
      [{ profileService: makeProfileService({ protocolVersion: 2 }).service }, 'SESSION_CREATE_PROFILE_UNAVAILABLE', 'prof-a'],
      [{ profileService: makeProfileService({ noSetRoot: true }).service }, 'SESSION_CREATE_PROFILE_UNAVAILABLE', 'prof-a'],
      [{ profileService: makeProfileService().service }, 'SESSION_CREATE_UNKNOWN_PROFILE', 'ghost'],
      [{ profileService: makeProfileService().service }, 'SESSION_CREATE_UNKNOWN_PROFILE', 'none'],
    ]) {
      const { tool, calls } = makeHost(opts)
      await assert.rejects(tool.execute({ workspace, prompt: 'x', context_profile: profile }, exec()), e => e.code === code)
      assert.deepEqual(calls.order, [])
    }
  })
})

test('完整创建顺序与字段透传：create → model.select → setRootProfile → bind → worktree → prompt', async () => {
  await withWorkspace(async ({ root, workspace }) => {
    const extra = join(root, 'extra')
    await mkdir(extra, { recursive: true })
    const prof = makeProfileService()
    const { tool, calls } = makeHost({
      profiles: [{ id: 'g1', name: '组一', root: workspace, rootAlias: 'main', extras: [{ alias: 'extra', path: extra }] }],
      resolve: () => undefined,
      profileService: prof.service,
      worktree: async (_id, req) => ({
        primary: { source: extra, path: join(root, 'wt'), branch: req.name },
        entered: { source: extra, path: join(root, 'wt'), branch: req.name },
        extras: [], failures: [], warnings: [],
      }),
    })

    const res = await tool.execute({
      workgroup: '组一',
      main_directory: ` ${extra}/./ `,
      agent_preset: 'lean',
      provider: 'p1',
      model: 'm1',
      reasoning_effort: 'high',
      context_profile: ' prof-a ',
      worktree: { name: 'dev' },
      title: '  新任务  ',
      prompt: '  执行任务  ',
    }, exec())

    assert.deepEqual(calls.create, [{ cwd: extra, agentPreset: 'lean' }])
    assert.deepEqual(calls.modelSelects, [{ sessionId: 's-new', selection: { provider: 'p1', model: 'm1', reasoningEffort: 'high' } }])
    assert.deepEqual(prof.sets, [{ sessionId: 's-new', profileId: 'prof-a' }])
    assert.deepEqual(calls.binds, [{ sessionId: 's-new', profileId: 'g1', mainDir: extra }])
    assert.deepEqual(calls.renames.map(r => r.title), ['新任务'])
    assert.equal(calls.prompts[0].content[0].text, '执行任务')
    assert.deepEqual(calls.order, ['create', 'model.select', 'bind', 'worktree', 'prompt'])
    assert.equal(res.session_id, 's-new')
    assert.equal(res.workspace, extra)
    assert.equal(res.prompted, true)
    assert.deepEqual(res.model, { provider: 'p1', model: 'm1', reasoning_effort: 'high' })
  })
})

test('部分失败边界：model/profile/bind 失败阻断后续步骤并带 session_id；prompt 失败返回 warning', async () => {
  await withWorkspace(async ({ workspace }) => {
    const profiles = [{ id: 'g1', name: '组一', root: workspace }]

    const modelFail = makeHost({ profiles, modelSelectError: new Error('disk full') })
    await assert.rejects(
      modelFail.tool.execute({ workgroup: '组一', prompt: 'x', provider: 'p1', model: 'm1' }, exec()),
      e => e.code === 'SESSION_CREATE_MODEL_FAILED' && e.message.includes('s-new'),
    )
    assert.deepEqual(modelFail.calls.binds, [])
    assert.deepEqual(modelFail.calls.prompts, [])

    const profFail = makeHost({ profiles, profileService: makeProfileService({ setError: new Error('profile boom') }).service })
    await assert.rejects(
      profFail.tool.execute({ workgroup: '组一', prompt: 'x', context_profile: 'prof-a' }, exec()),
      e => e.code === 'SESSION_CREATE_PROFILE_FAILED' && e.message.includes('s-new'),
    )
    assert.deepEqual(profFail.calls.binds, [])
    assert.deepEqual(profFail.calls.prompts, [])

    const bindFail = makeHost({ profiles, bindResult: { ok: false, error: '配置不存在' }, worktree: async () => {} })
    await assert.rejects(
      bindFail.tool.execute({ workgroup: '组一', prompt: 'x', worktree: { name: 'dev' } }, exec()),
      e => e.code === 'SESSION_CREATE_BIND_FAILED' && e.message.includes('s-new'),
    )
    assert.deepEqual(bindFail.calls.order, ['create', 'bind'])

    const promptFail = makeHost({ promptError: new Error('model unavailable') })
    const res = await promptFail.tool.execute({ workspace, prompt: 'x' }, exec())
    assert.equal(res.session_id, 's-new')
    assert.equal(res.prompted, false)
    assert.match(res.warning, /model unavailable/)
  })
})
