/**
 * session_create 的单测：目标解析（工作组/已注册工作区）、绑定、首轮投递、
 * prompt 必填与失败回执。
 *
 * 假 ctx 只证明「在期望时机调了期望服务」；真实 sessionController / workspaceRegistry
 * 的形状以宿主 checkeout 为准，真机行为以安装后实测为准。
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
 * @param options.resolve - 工作区解析结果：对象、undefined 或 'throw'。
 * @param options.promptError - 首轮投递抛出的错误。
 * @param options.bindResult - 工作组绑定结果。
 * @param options.withController - false 时模拟精简组合（无 sessionController）。
 */
function makeHost(options = {}) {
  const calls = { create: [], prompts: [], binds: [], renames: [] }
  const created = options.created ?? 's-new'
  const profiles = options.profiles ?? []
  const resolve = options.resolve === undefined ? () => ({ id: 'w1' }) : options.resolve
  const controller = options.withController === false ? undefined : {
    async create(request) {
      calls.create.push(request)
      return { sessionId: created }
    },
    async prompt(request, signal) {
      calls.prompts.push({ request, signal })
      if (options.promptError) throw options.promptError
      return { accepted: true }
    },
  }
  const services = {
    sessionController: controller,
    workspaceRegistry: {
      async resolveByPath() {
        if (resolve === 'throw') throw new Error('registry down')
        return resolve()
      },
    },
    agents: { get: () => ({ session: { id: created } }) },
    sessionTitle: {
      rename(session, title) {
        calls.renames.push({ session, title })
        return { title }
      },
    },
  }
  const workgroups = {
    state: () => ({ profiles }),
    bind(sessionId, profileId) {
      calls.binds.push({ sessionId, profileId })
      return options.bindResult ?? { ok: true }
    },
  }
  return {
    calls,
    tool: createSessionCreateTool({ get: name => services[name], workgroups }),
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

test('工具说明写明用途与目标选择，prompt 在 schema 里必填', () => {
  const { tool } = makeHost()
  assert.match(tool.description, /独立会话/)
  assert.match(tool.description, /不是委派通道/)
  assert.match(tool.description, /workgroup/)
  assert.match(tool.description, /workspace/)
  assert.deepEqual(tool.parameters.required, ['prompt'])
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
    assert.deepEqual(calls.binds, [{ sessionId: 's-new', profileId: 'g1' }])
    assert.equal(calls.prompts[0].request.sessionId, 's-new')
    assert.equal(calls.prompts[0].request.content[0].text, '请查一下')
    assert.deepEqual(calls.renames.map(call => call.title), ['新任务'])
    assert.equal(result.session_id, 's-new')
    assert.equal(result.workspace, workspace)
    assert.equal(result.workgroup, '组一')
    assert.equal(result.prompted, true)
    assert.match(result.message, /已创建会话 s-new/)
    assert.match(result.message, /首轮提示已作为用户消息投递/)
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

test('绑定失败把已创建的会话 id 带进错误', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool } = makeHost({
      profiles: [{ id: 'g1', name: '组一', root: workspace }],
      bindResult: { ok: false, error: '配置不存在' },
    })
    await assert.rejects(
      tool.execute({ workgroup: '组一', prompt: '做一下' }, exec()),
      error => error.code === 'SESSION_CREATE_BIND_FAILED' && /s-new/.test(error.message),
    )
  })
})

test('工作组根目录没有已注册工作区时退回 cwd 建会话', async () => {
  await withWorkspace(async ({ workspace }) => {
    const { tool, calls } = makeHost({
      profiles: [{ id: 'g1', name: '组一', root: workspace }],
      resolve: () => undefined,
    })
    const result = await tool.execute({ workgroup: '组一', prompt: '做一下' }, exec())
    assert.deepEqual(calls.create, [{ cwd: workspace }])
    assert.deepEqual(calls.binds, [{ sessionId: 's-new', profileId: 'g1' }])
    assert.equal(result.workgroup, '组一')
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
