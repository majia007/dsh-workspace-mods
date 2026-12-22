/**
 * session_create 的单测：目标解析（工作组/已注册工作区）、绑定、首轮投递、
 * prompt 必填、显式模型路由的预检与写入、失败回执。
 *
 * 假 ctx 只证明「在期望时机调了期望服务」；真实 sessionController / workspaceRegistry
 * 的形状以宿主 checkout 为准，真机行为以安装后实测为准。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSessionCreateTool } from '../src/host/session-create.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const CALLER = { id: 's-caller', header: { cwd: 'D:/caller' } }

function exec(agent = { session: CALLER }, signal = undefined) {
  return { agent, signal }
}

/**
 * 假宿主：sessionController / workspaceRegistry / agents / sessionTitle 全按最小面桩出。
 * @param options.created - create 返回的会话 id。
 * @param options.profiles - 工作组列表。
 * @param options.resolve - 按目录解析工作区的函数，或 'throw'。
 * @param options.promptError - 首轮投递抛出的错误。
 * @param options.bindResult - 工作组绑定结果；bindError 则模拟绑定抛错。
 * @param options.worktree - 可选的检出入口。
 * @param options.withController - false 时模拟精简组合（无 sessionController）。
 */
function makeHost(options = {}) {
  const calls = {
    resolves: [], create: [], prompts: [], binds: [], renames: [], order: [],
    catalog: [], resolveConfig: [], modelSelects: [],
  }
  const created = options.created ?? 's-new'
  const profiles = options.profiles ?? []
  const resolve = options.resolve === undefined ? () => ({ id: 'w1' }) : options.resolve
  const controller = options.withController === false ? undefined : {
    async create(request) {
      calls.order.push('create')
      calls.create.push(request)
      return { sessionId: created }
    },
    async prompt(request, signal) {
      calls.order.push('prompt')
      calls.prompts.push({ request, signal })
      if (options.promptError) throw options.promptError
      return { accepted: true }
    },
  }
  const defaultAgents = {
    get(id) {
      return {
        session: { id },
        model: {
          select(selection) {
            calls.order.push('model.select')
            calls.modelSelects.push({ sessionId: id, selection })
            if (options.modelSelectError) throw options.modelSelectError
          },
        },
      }
    },
  }
  const defaultLlm = {
    async isModelInCatalog(provider, model) {
      calls.catalog.push({ provider, model })
      if (options.catalogError) throw options.catalogError
      if (typeof options.listed === 'function') return options.listed(provider, model)
      return options.listed ?? true
    },
    async resolveCallConfig(config, signal) {
      calls.resolveConfig.push({ config, signal })
      if (options.resolveError) throw options.resolveError
      return config
    },
  }
  const services = {
    sessionController: controller,
    workspaceRegistry: {
      async resolveByPath(path) {
        calls.resolves.push(path)
        if (resolve === 'throw') throw new Error('registry down')
        return resolve(path)
      },
    },
    agents: options.agents === undefined ? defaultAgents : options.agents,
    llm: options.llm === undefined ? defaultLlm : options.llm,
    agentPresets: options.agentPresets === undefined
      ? { async list() { return [] } }
      : options.agentPresets,
    sessionTitle: {
      rename(session, title) {
        calls.renames.push({ session, title })
        return { title }
      },
    },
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
  return {
    calls,
    tool: createSessionCreateTool({ get: name => services[name], workgroups, worktree }),
  }
}

async function withWorkspace(fn) {
  const root = await mkdtemp(join(tmpdir(), 'dshwm-create-'))
  const workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  try {
    await fn({ root, workspace })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('工具注册面通过宿主 output schema 门禁', () => {
  const { tool } = makeHost()
  assertHostOutputSchema(tool.output?.schema, 'session_create')
  assert.equal(tool.isConcurrencySafe(), false)
})

test('prompt 在参数 schema 里必填', () => {
  const { tool } = makeHost()
  assert.ok(tool.parameters.required.includes('prompt'))
})

test('按工作组创建：attach 工作区、写绑定、投递首轮、命名标题', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost({
      profiles: [{ id: 'g1', name: '组一', root: workspace }],
    })
    const result = await tool.execute(
      { workgroup: '组一', prompt: '  请查一下  ', title: '  新任务  ' },
      exec(),
    )
    assert.deepEqual(calls.create, [{ workspaceId: 'w1' }])
    assert.deepEqual(calls.binds, [{ sessionId: 's-new', profileId: 'g1', mainDir: workspace }])
    assert.equal(calls.prompts[0].request.sessionId, 's-new')
    assert.equal(calls.prompts[0].request.content[0].text, '请查一下')
    assert.deepEqual(calls.renames.map(call => call.title), ['新任务'])
    assert.equal(result.session_id, 's-new')
    assert.equal(result.workspace, workspace)
    assert.equal(result.workgroup, '组一')
    assert.equal(result.prompted, true)
    assert.match(result.message, /已创建会话 s-new/)
    assert.match(result.message, /首轮提示已作为用户消息投递/)
    assert.deepEqual(calls.catalog, [])
    assert.deepEqual(calls.resolveConfig, [])
    assert.deepEqual(calls.modelSelects, [])
    assert.equal(result.model, undefined)
  })
})

test('按已注册工作区创建：不写工作组绑定', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost()
    const result = await tool.execute({ workspace, prompt: '做一下' }, exec())
    assert.deepEqual(calls.create, [{ workspaceId: 'w1' }])
    assert.deepEqual(calls.binds, [])
    assert.equal(result.workgroup, undefined)
    assert.equal(result.prompted, true)
    assert.match(result.message, /首轮提示已作为用户消息投递/)
  })
})

test('未注册目录不是合法 workspace 目标', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost({ resolve: () => undefined })
    await assert.rejects(
      tool.execute({ workspace, prompt: '做一下' }, exec()),
      error => error.code === 'SESSION_CREATE_UNKNOWN_WORKSPACE',
    )
    assert.deepEqual(calls.create, [])
  })
})

test('workgroup 与 workspace 必须二选一', async () => {
  const { tool } = makeHost()
  await assert.rejects(tool.execute({}, exec()), /必须且只能给一个/)
  await assert.rejects(
    tool.execute({ workgroup: '组一', workspace: 'D:/w' }, exec()),
    /必须且只能给一个/,
  )
})

test('未知工作组报错并列出可用名字', async () => {
  const { tool } = makeHost({ profiles: [{ id: 'g1', name: '组一', root: 'D:/g1' }] })
  await assert.rejects(
    tool.execute({ workgroup: '组二' }, exec()),
    error => error.code === 'SESSION_CREATE_UNKNOWN_WORKGROUP' && /组一/.test(error.message),
  )
})

test('同名工作组要求改用 workspace 路径', async () => {
  const { tool } = makeHost({
    profiles: [
      { id: 'g1', name: '同名', root: 'D:/a' },
      { id: 'g2', name: '同名', root: 'D:/b' },
    ],
  })
  await assert.rejects(
    tool.execute({ workgroup: '同名' }, exec()),
    error => error.code === 'SESSION_CREATE_AMBIGUOUS_WORKGROUP',
  )
})

test('目标目录不存在时报错，不触达创建', async () => {
  const { tool, calls } = makeHost({
    profiles: [{ id: 'g1', name: '组一', root: 'D:/definitely-missing-dir' }],
  })
  await assert.rejects(
    tool.execute({ workgroup: '组一', prompt: '做一下' }, exec()),
    error => error.code === 'SESSION_CREATE_BAD_TARGET',
  )
  assert.deepEqual(calls.create, [])
})

test('缺少 prompt 直接拒绝，不创建会话', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost()
    await assert.rejects(
      tool.execute({ workspace }, exec()),
      error => error.code === 'SESSION_CREATE_INVALID_ARGS' && /prompt/.test(error.message),
    )
    assert.deepEqual(calls.create, [])
  })
})

test('子代理也能创建会话：不按 origin 拦截', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost()
    const child = { session: { id: 's-child', header: { origin: 'subagent' } } }
    const result = await tool.execute({ workspace, prompt: '跑一下' }, exec(child))
    assert.deepEqual(calls.create, [{ workspaceId: 'w1' }])
    assert.equal(result.session_id, 's-new')
  })
})

test('精简组合没有 sessionController 时明确报错', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool } = makeHost({ withController: false })
    await assert.rejects(
      tool.execute({ workspace, prompt: '做一下' }, exec()),
      error => error.code === 'SESSION_CREATE_UNAVAILABLE',
    )
  })
})

test('首轮投递失败不影响会话本身，返回 warning', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool } = makeHost({ promptError: new Error('model unavailable') })
    const result = await tool.execute({ workspace, prompt: '任务' }, exec())
    assert.equal(result.session_id, 's-new')
    assert.equal(result.prompted, false)
    assert.match(result.warning, /model unavailable/)
    assert.match(result.message, /首轮提示投递失败/)
  })
})

test('绑定被拒或抛错都带已创建的会话 id，不进入工作树、不投递首轮', async () => {
  await withWorkspace(async ({ workspace }) => {
    for (const failure of [{ bindResult: { ok: false, error: '配置不存在' } }, { bindError: new Error('配置不存在') }]) {
      const { tool, calls } = makeHost({
        profiles: [{ id: 'g1', name: '组一', root: workspace, rootAlias: '根', extras: [] }],
        worktree: async () => {},
        ...failure,
      })
      await assert.rejects(
        tool.execute({ workgroup: '组一', main_directory: workspace, prompt: '做一下', worktree: { name: 'dev' } }, exec()),
        error => error.code === 'SESSION_CREATE_BIND_FAILED' && /s-new.*配置不存在/.test(error.message),
      )
      assert.deepEqual(calls.order, ['create', 'bind'])
    }
  })
})

test('工作组主目录没有已注册工作区时退回 cwd 建会话', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost({
      profiles: [{ id: 'g1', name: '组一', root: workspace }],
      resolve: () => undefined,
    })
    const result = await tool.execute({ workgroup: '组一', prompt: '做一下' }, exec())
    assert.deepEqual(calls.create, [{ cwd: workspace }])
    assert.deepEqual(calls.binds, [{ sessionId: 's-new', profileId: 'g1', mainDir: workspace }])
    assert.equal(result.workgroup, '组一')
  })
})

test('main_directory 指定未注册的组内目录：创建、绑定、回执都用配置中的路径原形', async () => {
  await withWorkspace(async ({ root, workspace }) => {
    const extra = join(root, 'extra')
    await mkdir(extra, { recursive: true })
    const { tool, calls } = makeHost({
      profiles: [{
        id: 'g1', name: '组一', root: workspace, rootAlias: 'main',
        extras: [{ alias: 'extra', path: extra }],
      }],
      // extra 不是已注册工作区：会话按 cwd 建在那条目录（与工作组目标同一条路）。
      resolve: () => undefined,
    })
    const result = await tool.execute(
      { workgroup: '组一', main_directory: ` ${extra}/./ `, prompt: '做一下' },
      exec(),
    )
    assert.deepEqual(calls.resolves, [extra])
    assert.deepEqual(calls.create, [{ cwd: extra }])
    assert.deepEqual(calls.binds, [{ sessionId: 's-new', profileId: 'g1', mainDir: extra }])
    assert.deepEqual(calls.order, ['create', 'bind', 'prompt'])
    assert.equal(result.workspace, extra)
    assert.match(result.message, /会话主目录/)
  })
})

test('main_directory 命中已注册工作区：先绑定再进工作树，首轮失败不误报已开始工作', async () => {
  await withWorkspace(async ({ root, workspace }) => {
    const extra = join(root, 'Extra Dir')
    await mkdir(extra)
    const variant = process.platform === 'win32' ? extra.toUpperCase().replaceAll('\\', '/') : extra
    const checkout = join(root, 'checkout')
    const { tool, calls } = makeHost({
      profiles: [{ id: 'g1', name: '组一', root: workspace, rootAlias: '根', extras: [{ alias: '附加', path: extra }] }],
      resolve: path => path === extra ? { id: 'w-extra' } : undefined,
      worktree: async (_id, request) => {
        const entered = { source: extra, path: checkout, branch: request.name }
        return { primary: entered, entered, extras: [], failures: [], warnings: [] }
      },
      promptError: new Error('投递异常'),
    })
    const result = await tool.execute({
      workgroup: '组一', main_directory: `${variant}/`, worktree: { name: 'dev' }, prompt: '任务',
    }, exec())
    assert.deepEqual(calls.resolves, [extra])
    assert.deepEqual(calls.create, [{ workspaceId: 'w-extra' }])
    assert.deepEqual(calls.binds, [{ sessionId: 's-new', profileId: 'g1', mainDir: extra }])
    assert.deepEqual(calls.order, ['create', 'bind', 'worktree', 'prompt'])
    assert.equal(result.workspace, extra)
    assert.deepEqual(result.worktree, { path: checkout, branch: 'dev' })
    assert.equal(result.prompted, false)
    assert.match(result.warning, /投递异常/)
    assert.doesNotMatch(result.message, /开始工作/)
  })
})

test('main_directory 非法、误拼或放错层级均在创建前拒绝，不能静默选默认目录', async () => {
  await withWorkspace(async ({ root, workspace }) => {
    const outside = join(root, 'outside')
    await mkdir(outside, { recursive: true })
    const profiles = [{
      id: 'g1', name: '组一', root: workspace, rootAlias: 'main',
      extras: [],
    }]
    const cases = [
      { workgroup: '组一', main_directory: outside },
      { workgroup: '组一', main_directory: join(workspace, 'child') },
      ...['relative', '', '  \t', null, 42].map(main_directory => ({ workgroup: '组一', main_directory })),
      { workgroup: '组一', mainDir: workspace },
      { workgroup: '组一', worktree: { name: 'dev', main_directory: workspace } },
      { workspace, main_directory: ' ' },
      { workspace, main_directory: workspace },
    ]
    if (process.platform === 'win32') {
      for (const path of ['D:relative', '\\', '/']) {
        cases.push({ workspace: path }, { workgroup: '组一', main_directory: path })
      }
    }
    for (const args of cases) {
      const { tool, calls } = makeHost({ profiles })
      await assert.rejects(
        tool.execute({ prompt: '做一下', ...args }, exec()),
        error => error.code === 'SESSION_CREATE_INVALID_ARGS',
        JSON.stringify(args),
      )
      assert.deepEqual(calls.resolves, [])
      assert.deepEqual(calls.order, [])
    }
  })
})

test('main_directory 在组中但已消失或变成文件时拒绝，不退到默认主目录', async () => {
  await withWorkspace(async ({ root, workspace }) => {
    const file = join(root, 'file')
    await writeFile(file, 'x')
    for (const path of [file, join(root, 'missing')]) {
      const { tool, calls } = makeHost({
        profiles: [{ id: 'g1', name: '组一', root: workspace, rootAlias: '根', extras: [{ alias: '附加', path }] }],
      })
      await assert.rejects(
        tool.execute({ workgroup: '组一', main_directory: path, prompt: '任务' }, exec()),
        error => error.code === 'SESSION_CREATE_BAD_TARGET',
      )
      assert.deepEqual(calls.order, [])
    }
  })
})

test('agent_preset 原样透传给会话创建', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost()
    await tool.execute({ workspace, agent_preset: 'lean', prompt: '做一下' }, exec())
    assert.deepEqual(calls.create, [{ workspaceId: 'w1', agentPreset: 'lean' }])
  })
})

test('目标是文件而不是目录时拒绝', async () => {
  await withWorkspace(async ({ root }) => {
    const file = join(root, 'not-a-dir.txt')
    await writeFile(file, 'x')
    const { tool, calls } = makeHost()
    await assert.rejects(
      tool.execute({ workspace: file, prompt: '做一下' }, exec()),
      error => error.code === 'SESSION_CREATE_BAD_TARGET',
    )
    assert.deepEqual(calls.create, [])
  })
})

test('显式模型与思考等级：创建前校验，创建后写入本会话选择，再投递首轮', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost()
    const result = await tool.execute(
      { workspace, prompt: '做一下', provider: 'p1', model: 'm1', reasoning_effort: 'high' },
      exec(),
    )
    assert.deepEqual(calls.create, [{ workspaceId: 'w1' }])
    assert.deepEqual(calls.catalog, [{ provider: 'p1', model: 'm1' }])
    assert.deepEqual(calls.resolveConfig.map(call => call.config), [{ provider: 'p1', model: 'm1', reasoningEffort: 'high' }])
    assert.deepEqual(calls.modelSelects, [{ sessionId: 's-new', selection: { provider: 'p1', model: 'm1', reasoningEffort: 'high' } }])
    assert.deepEqual(calls.order, ['create', 'model.select', 'prompt'])
    assert.deepEqual(result.model, { provider: 'p1', model: 'm1', reasoning_effort: 'high' })
    assert.equal(result.prompted, true)
    assert.match(result.message, /p1\/m1/)
    assert.match(result.message, /思考等级 high/)
  })
})

test('只给 provider/model：思考等级不传，按所选模型默认档', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost()
    const result = await tool.execute({ workspace, prompt: '做一下', provider: 'p1', model: 'm1' }, exec())
    assert.deepEqual(calls.resolveConfig.map(call => call.config), [{ provider: 'p1', model: 'm1' }])
    assert.deepEqual(calls.modelSelects, [{ sessionId: 's-new', selection: { provider: 'p1', model: 'm1' } }])
    assert.deepEqual(result.model, { provider: 'p1', model: 'm1', reasoning_effort: null })
    assert.match(result.message, /思考等级用模型默认档/)
  })
})

test('模型字段空白视为省略；成对、互斥、类型与长度错误在创建前拒绝', async () => {
  await withWorkspace(async ({ workspace }) => {
    const blank = makeHost()
    const plain = await blank.tool.execute({ workspace, prompt: '做一下', provider: '  ', model: '  ', reasoning_effort: ' ' }, exec())
    assert.equal(plain.model, undefined)
    assert.deepEqual(blank.calls.catalog, [])
    assert.deepEqual(blank.calls.modelSelects, [])

    const cases = [
      { provider: 'p1' },
      { model: 'm1' },
      { reasoning_effort: 'high' },
      { provider: 'p1', reasoning_effort: 'high' },
      { model: 'm1', reasoning_effort: 'high' },
      { provider: ' ', model: 'm1' },
      { provider: 42, model: 'm1' },
      { provider: 'p1', model: ['m1'] },
      { provider: 'p1', model: 'm1', reasoning_effort: false },
      { provider: 'p'.repeat(201), model: 'm1' },
      { provider: 'p1', model: 'm'.repeat(201) },
      { provider: 'p1', model: 'm1', reasoning_effort: 'e'.repeat(201) },
      { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
    ]
    for (const args of cases) {
      const { tool, calls } = makeHost()
      await assert.rejects(
        tool.execute({ workspace, prompt: '做一下', ...args }, exec()),
        error => error.code === 'SESSION_CREATE_INVALID_ARGS',
        JSON.stringify(args),
      )
      assert.deepEqual(calls.order, [], JSON.stringify(args))
      assert.deepEqual(calls.catalog, [], JSON.stringify(args))
    }
  })
})

test('模型不在目录或目录读取失败：创建前拒绝，不产生任何副作用', async () => {
  await withWorkspace(async ({ workspace }) => {
    for (const failure of [{ listed: false }, { catalogError: new Error('catalog down') }]) {
      const { tool, calls } = makeHost(failure)
      await assert.rejects(
        tool.execute({ workspace, prompt: '做一下', provider: 'ghost', model: 'none' }, exec()),
        error => error.code === 'SESSION_CREATE_MODEL_UNAVAILABLE',
      )
      assert.deepEqual(calls.order, [])
      assert.deepEqual(calls.modelSelects, [])
    }
  })
})

test('思考等级不被模型支持：resolveCallConfig 拒绝后不创建会话', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost({
      resolveError: new Error('provider "p1" model "m1" does not support reasoning effort "ultra"'),
    })
    await assert.rejects(
      tool.execute({ workspace, prompt: '做一下', provider: 'p1', model: 'm1', reasoning_effort: 'ultra' }, exec()),
      error => error.code === 'SESSION_CREATE_MODEL_UNAVAILABLE' && /does not support reasoning effort/.test(error.message),
    )
    assert.deepEqual(calls.order, [])
    assert.deepEqual(calls.create, [])
  })
})

test('llm 或 agents 服务缺失：显式路由在创建前明确报错', async () => {
  await withWorkspace(async ({ workspace }) => {
    for (const failure of [{ llm: null }, { agents: null }, { llm: {} }]) {
      const { tool, calls } = makeHost(failure)
      await assert.rejects(
        tool.execute({ workspace, prompt: '做一下', provider: 'p1', model: 'm1' }, exec()),
        error => error.code === 'SESSION_CREATE_MODEL_UNAVAILABLE',
      )
      assert.deepEqual(calls.order, [])
    }
  })
})

test('会话已创建但模型写入失败：报错带会话 id，不绑定、不投递首轮', async () => {
  await withWorkspace(async ({ workspace }) => {
    const cases = [
      { failure: { modelSelectError: new Error('disk full') }, order: ['create', 'model.select'] },
      { failure: { agents: { get: () => ({ session: { id: 's-new' } }) } }, order: ['create'] },
    ]
    for (const { failure, order } of cases) {
      const { tool, calls } = makeHost({
        profiles: [{ id: 'g1', name: '组一', root: workspace }],
        ...failure,
      })
      await assert.rejects(
        tool.execute({ workgroup: '组一', prompt: '做一下', provider: 'p1', model: 'm1' }, exec()),
        error => error.code === 'SESSION_CREATE_MODEL_FAILED'
          && /s-new/.test(error.message)
          && /首轮提示未投递/.test(error.message),
      )
      assert.deepEqual(calls.order, order)
      assert.deepEqual(calls.binds, [])
      assert.deepEqual(calls.prompts, [])
    }
  })
})

test('guidance 段：异步预取可用 agent 预设，同步渲染，TTL 内不重复拉取', async () => {
  let calls = 0
  const { tool } = makeHost({
    agentPresets: {
      async list() {
        calls += 1
        return [
          { id: 'standard', name: '标准', order: 1 },
          { id: 'cordis', name: '创造模式', order: 4 },
          { id: 'plain', order: 2 },
          { id: 'same', name: 'same' },
          { id: 'broken', broken: 'x' },
        ]
      },
    },
  })
  // 首次装配：异步在途，同步返回空串，不阻塞。
  assert.equal(tool.guidance.text(['session_create']), '')
  await new Promise(resolve => setTimeout(resolve, 0))
  const text = tool.guidance.text(['session_create'])
  for (const id of ['standard', 'plain', 'cordis', 'same']) assert.match(text, new RegExp(id))
  assert.doesNotMatch(text, /broken/)
  assert.equal(tool.guidance.text(['session_create']), text)
  assert.equal(calls, 1)
})

test('guidance 段：预设服务缺失或读取失败时为空串，不影响工具', async () => {
  for (const agentPresets of [null, { list: async () => { throw new Error('down') } }]) {
    const { tool } = makeHost({ agentPresets })
    assert.equal(tool.guidance.text(['session_create']), '')
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(tool.guidance.text(['session_create']), '')
    assert.equal(tool.name, 'session_create')
  }
})

test('agent_preset 与模型路由同传：两者都生效', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost()
    const result = await tool.execute(
      { workspace, prompt: '做一下', agent_preset: 'lean', provider: 'p1', model: 'm1', reasoning_effort: 'low' },
      exec(),
    )
    assert.deepEqual(calls.create, [{ workspaceId: 'w1', agentPreset: 'lean' }])
    assert.deepEqual(calls.modelSelects, [{ sessionId: 's-new', selection: { provider: 'p1', model: 'm1', reasoningEffort: 'low' } }])
    assert.equal(result.prompted, true)
  })
})

/** 假档位服务（protocolVersion 1 契约的最小面），记录 listProfiles 与 setRootProfile 调用。 */
function makeProfileService(options = {}) {
  const calls = { sets: [], lists: 0 }
  const profiles = options.profiles ?? [
    { id: 'prof-a', name: '档位甲', description: '', workspaceInstructionsOff: false },
    { id: 'prof-b', name: '档位乙', description: '', workspaceInstructionsOff: true },
  ]
  const service = {
    protocolVersion: options.protocolVersion === undefined ? 1 : options.protocolVersion,
    listProfiles() {
      calls.lists += 1
      if (options.listError) throw options.listError
      return options.listValue === undefined ? profiles : options.listValue
    },
    async assign() {},
    async release() {},
    assignmentOf: () => null,
    currentProfileOf: () => null,
    async setRootProfile(sessionId, profileId) {
      calls.sets.push({ sessionId, profileId })
      if (options.setError) throw options.setError
    },
  }
  if (options.noSetRoot === true) delete service.setRootProfile
  return { service, calls }
}

test('context_profile 参数校验：非字符串/超长在创建前拒绝；空白视为省略', async () => {
  await withWorkspace(async ({ workspace }) => {
    for (const context_profile of [42, null, false, ['prof-a'], 'x'.repeat(201)]) {
      const { tool, calls } = makeHost()
      await assert.rejects(
        tool.execute({ workspace, prompt: '做一下', context_profile }, exec()),
        error => error.code === 'SESSION_CREATE_INVALID_ARGS',
        JSON.stringify(context_profile),
      )
      assert.deepEqual(calls.order, [])
      assert.deepEqual(calls.create, [])
    }
    const { tool, calls } = makeHost()
    const result = await tool.execute({ workspace, prompt: '做一下', context_profile: '   ' }, exec())
    assert.equal(result.session_id, 's-new')
    assert.doesNotMatch(result.message, /已指定档位/)
    assert.deepEqual(calls.order, ['create', 'prompt'])
  })
})

test('context_profile 预检：服务缺失/版本不对/缺 setRootProfile/目录坏/未知都零副作用', async () => {
  await withWorkspace(async ({ workspace }) => {
    const cases = [
      { options: {}, code: 'SESSION_CREATE_PROFILE_UNAVAILABLE' },
      { options: { profileService: makeProfileService({ protocolVersion: 2 }).service }, code: 'SESSION_CREATE_PROFILE_UNAVAILABLE' },
      { options: { profileService: makeProfileService({ noSetRoot: true }).service }, code: 'SESSION_CREATE_PROFILE_UNAVAILABLE' },
      { options: { profileService: makeProfileService({ listError: new Error('list down') }).service }, code: 'SESSION_CREATE_PROFILE_UNAVAILABLE' },
      { options: { profileService: makeProfileService({ listValue: 'bad' }).service }, code: 'SESSION_CREATE_PROFILE_UNAVAILABLE' },
      { options: { profileService: makeProfileService().service }, code: 'SESSION_CREATE_UNKNOWN_PROFILE', profile: 'ghost' },
      { options: { profileService: makeProfileService().service }, code: 'SESSION_CREATE_UNKNOWN_PROFILE', profile: 'none' },
    ]
    for (const entry of cases) {
      const { tool, calls } = makeHost(entry.options)
      await assert.rejects(
        tool.execute({ workspace, prompt: '做一下', context_profile: entry.profile ?? 'prof-a' }, exec()),
        error => error.code === entry.code,
        JSON.stringify(entry.code),
      )
      assert.deepEqual(calls.order, [], '预检失败不创建会话')
      assert.deepEqual(calls.create, [])
    }
  })
})

test('context_profile 生效：创建后调用 setRootProfile，回执说明已指定档位；与模型同传都生效', async () => {
  await withWorkspace(async ({ workspace }) => {
    const first = makeProfileService()
    const { tool, calls } = makeHost({
      profiles: [{ id: 'g1', name: '组一', root: workspace }],
      profileService: first.service,
    })
    const result = await tool.execute(
      { workgroup: '组一', prompt: '做一下', context_profile: ' prof-b ' },
      exec(),
    )
    assert.deepEqual(first.calls.sets, [{ sessionId: 's-new', profileId: 'prof-b' }])
    assert.equal(first.calls.lists, 1)
    assert.deepEqual(calls.order, ['create', 'bind', 'prompt'])
    assert.match(result.message, /已指定档位 prof-b。/)
    assert.equal(result.session_id, 's-new')
    assert.equal(result.prompted, true)

    const second = makeProfileService()
    const withRoute = makeHost({ profileService: second.service })
    const routed = await withRoute.tool.execute(
      { workspace, prompt: '做一下', provider: 'p1', model: 'm1', context_profile: 'prof-a' },
      exec(),
    )
    assert.deepEqual(second.calls.sets, [{ sessionId: 's-new', profileId: 'prof-a' }])
    assert.deepEqual(withRoute.calls.modelSelects, [{ sessionId: 's-new', selection: { provider: 'p1', model: 'm1' } }])
    assert.equal(routed.prompted, true)

    // 省略 context_profile 时不触达档位服务。
    const third = makeProfileService()
    const omitted = makeHost({ profileService: third.service })
    const plain = await omitted.tool.execute({ workspace, prompt: '做一下' }, exec())
    assert.equal(third.calls.lists, 0)
    assert.deepEqual(third.calls.sets, [])
    assert.doesNotMatch(plain.message, /已指定档位/)
  })
})

test('context_profile 写入失败：SESSION_CREATE_PROFILE_FAILED 带会话 id，停止绑定/检出/投递', async () => {
  await withWorkspace(async ({ workspace }) => {
    const profile = makeProfileService({ setError: new Error('profile boom') })
    const worktreeCalls = []
    const { tool, calls } = makeHost({
      profiles: [{ id: 'g1', name: '组一', root: workspace }],
      profileService: profile.service,
      worktree: async (...args) => {
        worktreeCalls.push(args)
        return { primary: null, extras: [], failures: [], warnings: [] }
      },
    })
    await assert.rejects(
      tool.execute({
        workgroup: '组一', prompt: '做一下', context_profile: 'prof-a', worktree: { name: 'dev' },
      }, exec()),
      error => error.code === 'SESSION_CREATE_PROFILE_FAILED'
        && /s-new/.test(error.message)
        && /首轮提示未投递/.test(error.message)
        && /profile boom/.test(error.message),
    )
    assert.deepEqual(calls.order, ['create'])
    assert.deepEqual(calls.binds, [])
    assert.deepEqual(calls.prompts, [])
    assert.deepEqual(worktreeCalls, [])
  })
})

test('guidance 段：包含可用会话档位目录；档位服务缺失/读取失败时省略该段', async () => {
  const profile = makeProfileService()
  const { tool } = makeHost({ profileService: profile.service })
  const withProfile = tool.guidance.text(['session_create'])
  assert.match(withProfile, /prof-a/)
  assert.match(withProfile, /prof-b/)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(tool.guidance.text(['session_create']), /prof-a/)

  const both = makeHost({
    profileService: makeProfileService().service,
    agentPresets: { async list() { return [{ id: 'standard', name: '标准', order: 1 }] } },
  })
  assert.match(both.tool.guidance.text(['session_create']), /prof-a/)
  await new Promise(resolve => setTimeout(resolve, 0))
  const afterPreset = both.tool.guidance.text(['session_create'])
  assert.match(afterPreset, /standard/)
  assert.match(afterPreset, /prof-a/)

  for (const failure of [
    { profileService: makeProfileService({ listError: new Error('down') }).service },
    { profileService: makeProfileService({ protocolVersion: 2 }).service },
    {},
  ]) {
    const { tool: failing } = makeHost(failure)
    assert.equal(failing.guidance.text(['session_create']), '')
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(failing.guidance.text(['session_create']), '')
  }
})
