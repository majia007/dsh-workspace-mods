/**
 * worktree 的单测：源目录解析、建检出与会话迁移、退出与切回、归档清理、对话框数据面，
 * 以及 `session_worktree` 工具与 `session_create` 的 worktree 参数。
 *
 * 建/退/清直接在临时目录里跑真实 git；假宿主只提供 workingDirectory / agents /
 * sessionController / workspaceRegistry 的最小面，证明「在期望时机调了期望服务」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkoutDirectoryName, describeGitFailure, renderWorktreeContext, resolveWorktreeTarget, worktreeExit, worktreeInfo, worktreeInto, worktreeIntoMany, worktreeReclaim, worktreeRestore } from '../src/host/worktree.ts'
import { createSessionWorktreeTool } from '../src/host/session-worktree.ts'
import { createSessionCreateTool } from '../src/host/session-create.ts'
import { normalizeWorktreeInfo, normalizeWorktreeRecord } from '../src/client/profiles/api.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

const SESSION_ID = 's-1'
/** 插件配置的默认池目录（与 src/worktree-config.ts 同值；写死是为了断言路径形状）。 */
const POOL = '.worktrees'
const CREATED = {
  path: 'D:/repo/.worktrees/wt-1',
  branch: 'wt-1',
  baseCommit: 'a'.repeat(40),
  repositoryRoot: 'D:/repo',
}

/** 跑一条测试用 git 命令（固定身份，避免依赖本机 git config）。 */
function git(cwd, args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=dsh', '-c', 'user.email=dsh@example.com', '-C', cwd, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim()
}

/** 测试里常用的已存在分支（工具只用已建分支，须事先存在）。 */
const PRE_BRANCHES = ['dev', 'dev2', 'fix-login', 'wt-1', 'wt-ok', 'wt-ws', 'wt-bare', 'wt-archive', 'wt-dirty', 'wt-shared', 'wt-recreate', 'feature/x', 'a%b', 'other-branch']

/** 建一个有初始提交的仓库（worktree 需要至少一个 commit），并预建常用分支。 */
function initRepo(directory) {
  execFileSync('git', ['init', '-q', directory], { stdio: 'ignore' })
  git(directory, ['commit', '-q', '--allow-empty', '-m', 'init'])
  for (const branch of PRE_BRANCHES) git(directory, ['branch', branch])
}

/** 两个路径是否同一个目录（git 输出用正斜杠、Windows 大小写不敏感）。 */
function sameDir(left, right) {
  return left.replace(/\\/g, '/').toLowerCase() === right.replace(/\\/g, '/').toLowerCase()
}

/** 在临时目录里执行用例，结束后整个删掉。 */
async function withRoot(prefix, run) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  try {
    await run(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * 假宿主：workingDirectory / agents / sessionController / workspaceRegistry 按最小面桩出。
 * @param options.dirs - 绑定工作组时的目录集合；undefined 表示未绑定（退回工作区注册表，再退当前目录）。
 * @param options.cwd - 会话当前工作目录。
 * @param options.registry - 宿主工作区注册表（会话所属工作区）。
 * @param options.status - 会话 Agent 的状态。
 * @param options.ownersOf - 「哪些会话的记录指向这个检出」的替身。
 */
function makeHost(options = {}) {
  const calls = { sets: [], refreshes: [], records: [], forgets: [] }
  const records = new Map()
  const cwd = options.cwd ?? 'D:/repo'
  const live = { status: options.status ?? 'idle' }
  const services = {
    workingDirectory: {
      get: () => cwd,
      async set(agent, path) {
        calls.sets.push({ agent, path })
        return path
      },
    },
    agents: options.withoutAgents === true ? undefined : {
      get: id => (options.status === 'missing'
        ? undefined
        : {
          session: { id, header: { cwd } },
          get status() { return live.status },
        }),
    },
    sessionController: options.withoutController === true ? undefined : {
      async resolveAgent(id) {
        if (options.resolveError) return { error: { message: options.resolveError } }
        return { agent: { session: { id, header: { cwd } }, status: 'idle' } }
      },
    },
    workspaceRegistry: { list: () => options.registry ?? [] },
  }
  const host = {
    get: name => services[name],
    groupDirsOf: () => options.dirs,
    groupEntriesOf: () => (options.dirs ?? []).map((path, index) => ({ alias: `dir${index}`, path })),
    groupNameOf: () => (options.dirs === undefined ? undefined : '组一'),
    primaryDirOf: () => options.primaryDir ?? options.dirs?.[0] ?? options.registry?.[0]?.path ?? cwd,
    cwdOf: session => (options.cwdOf !== undefined ? options.cwdOf(session) : cwd),
    refresh: session => { calls.refreshes.push(session) },
    worktreeOf: sessionId => options.worktree ?? records.get(sessionId),
    worktreeOwnersOf: (path) => {
      if (options.ownersOf !== undefined) return options.ownersOf(path)
      return options.owners ?? [...records]
        .filter(([, record]) => [...(record.primary === null ? [] : [record.primary]), ...record.extras]
          .some(entry => sameDir(entry.path, path)))
        .map(([sessionId]) => sessionId)
    },
    recordWorktree: (sessionId, record) => {
      records.set(sessionId, record)
      calls.records.push({ sessionId, record })
    },
    forgetWorktree: (sessionId) => {
      records.delete(sessionId)
      calls.forgets.push(sessionId)
    },
    worktreeDirectoryOf: () => POOL,
    worktreeDepthOf: () => options.depth ?? 3,
  }
  return { host, calls, live }
}

const caller = { session: { id: SESSION_ID, header: { cwd: 'D:/repo' } } }
const exec = (agent = caller) => ({ agent, signal: undefined })

test('session_worktree 的输出 schema 通过宿主方言门禁', () => {
  const { host } = makeHost()
  const tool = createSessionWorktreeTool(host)
  assertHostOutputSchema(tool.output?.schema, 'session_worktree')
  assert.equal(tool.isConcurrencySafe(), false)
})

test('显式 source 选中组里的附加目录：只登记附加检出，不切 cwd；主目录才切', async () => {
  await withRoot('dshwm-wt-source-', async (root) => {
    const repo = join(root, 'repo')
    const sub = join(repo, 'sub')
    await mkdir(sub, { recursive: true })
    initRepo(repo)
    const { host, calls } = makeHost({ cwd: sub, dirs: [repo, sub], registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const outcome = await worktreeIntoMany(host, SESSION_ID, { sources: [sub], name: 'fix-login' }, exec())
    assert.equal(outcome.becamePrimary, false)
    assert.equal(outcome.primary, null, '主目录没有检出，会话 cwd 不动')
    const entered = outcome.entered
    assert.equal(sameDir(entered.path, join(repo, POOL, 'fix-login')), true)
    assert.equal(entered.branch, 'fix-login')
    assert.equal(sameDir(entered.source, sub), true)
    assert.equal(sameDir(entered.repositoryRoot, repo), true)
    assert.deepEqual(calls.sets, [], '附加检出不动 cwd')
    const record = calls.records[0].record
    assert.equal(record.primary, null)
    assert.equal(sameDir(record.extras[0].path, entered.path), true)
    assert.equal(calls.refreshes.length, 1)

    // 主目录的检出才切 cwd。
    const primary = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'fix-login' }, exec())
    assert.equal(primary.becamePrimary, true)
    assert.equal(sameDir(primary.primary.path, join(repo, POOL, 'fix-login')), true)
    assert.deepEqual(calls.sets.map(call => call.path), [primary.primary.path])
  })
})

test('检出建好后会话切过去；创建失败时目录不动', async () => {
  await withRoot('dshwm-wt-outside-', async (root) => {
    const repo = join(root, 'repo')
    const other = join(root, 'other')
    await mkdir(repo, { recursive: true })
    await mkdir(other, { recursive: true })
    initRepo(repo)
    const options = { cwd: other, dirs: [repo], registry: [{ path: repo, sessionIds: [SESSION_ID] }] }
    const { host, calls } = makeHost(options)
    const result = (await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'wt-ok' }, exec())).primary
    assert.equal(sameDir(result.path, join(repo, POOL, 'wt-ok')), true)
    assert.deepEqual(calls.sets.map(call => call.path), [result.path])

    const failing = makeHost(options)
    await assert.rejects(
      worktreeIntoMany(failing.host, SESSION_ID, { sources: [repo], name: 'bad..name' }, exec()),
      error => error.code === 'WORKTREE_INVALID_BRANCH' && /分支名不合法/.test(error.message),
    )
    assert.deepEqual(failing.calls.sets, [], '创建失败不应移动会话目录')
  })
})

test('未绑定工作组的会话按它自己的工作区建检出（再退当前目录）', async () => {
  await withRoot('dshwm-wt-unbound-', async (root) => {
    const repo = join(root, 'repo')
    const other = join(root, 'other')
    await mkdir(repo, { recursive: true })
    await mkdir(other, { recursive: true })
    initRepo(repo)
    const { host, calls } = makeHost({ cwd: other, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const result = (await worktreeIntoMany(host, SESSION_ID, { sources: [], name: 'wt-ws' }, exec())).primary
    assert.equal(sameDir(result.source, repo), true)
    assert.equal(sameDir(result.path, join(repo, POOL, 'wt-ws')), true)
    assert.equal(sameDir(calls.records[0].record.primary.source, repo), true)

    // 连工作区注册表都没有时退回当前目录，同样可建。
    const bare = makeHost({ cwd: repo, registry: [] })
    const bareResult = (await worktreeIntoMany(bare.host, SESSION_ID, { sources: [], name: 'wt-bare' }, exec())).primary
    assert.equal(sameDir(bareResult.source, repo), true)
  })
})

test('source 必须是可用目录里的一条，否则列出来', async () => {
  const { host } = makeHost({ dirs: ['D:/repo', 'D:/api'] })
  await assert.rejects(
    worktreeIntoMany(host, SESSION_ID, { sources: ['D:/elsewhere'], name: 'dev' }, exec()),
    error => error.code === 'WORKTREE_SOURCE_NOT_IN_GROUP'
      && /D:\/repo/.test(error.message) && /D:\/api/.test(error.message),
  )
})

test('session_worktree 省略 source 只进会话主目录，不按工作组首项或当前 cwd 选仓', async () => {
  await withRoot('dshwm-wt-session-main-', async (root) => {
    const app = join(root, 'app')
    const api = join(root, 'api')
    await mkdir(app)
    initRepo(api)
    const { host, calls } = makeHost({ dirs: [app, api], primaryDir: api, cwd: app })
    const entered = await createSessionWorktreeTool(host).execute({ name: 'dev' }, exec())
    assert.equal(entered.source, api)
    assert.deepEqual(calls.sets.map(call => call.path), [entered.path])
    const record = host.worktreeOf(SESSION_ID)
    assert.equal(record.primary.source, api)
    assert.deepEqual(record.extras, [])
    assert.equal((await worktreeExit(host, SESSION_ID, exec())).path, api)
  })
})

test('建检出期间发生解绑或组编辑：切 cwd 前重判主目录与可用源', async () => {
  await withRoot('dshwm-wt-recheck-main-', async root => {
    const repo = join(root, 'repo')
    const other = join(root, 'other')
    initRepo(repo)
    await mkdir(other)
    for (const removed of [false, true]) {
      let primary = repo
      let dirs = [repo, other]
      // 此钩子在磁盘检出完成后执行，精确模拟等待 git 期间绑定发生变化。
      const { host, calls } = makeHost({ cwd: other, ownersOf: () => {
        primary = other
        if (removed) dirs = [other]
        return []
      } })
      host.primaryDirOf = () => primary
      host.groupDirsOf = () => dirs
      const entering = worktreeInto(host, SESSION_ID, { name: 'dev' }, exec())
      if (removed) {
        await assert.rejects(entering, error => error.code === 'WORKTREE_SOURCE_NOT_IN_GROUP')
        assert.deepEqual(calls.records, [])
      } else {
        const result = await entering
        assert.equal(result.becamePrimary, false)
        assert.equal(result.primary, null)
        assert.equal(result.extras[0].source, repo)
      }
      assert.deepEqual(calls.sets, [])
    }
  })
})

test('worktree 单源和批量都不把相对 source 按 Host 进程目录补成合法候选', async () => {
  const { host, calls } = makeHost({ dirs: [process.cwd()] })
  host.worktreeDirectoryOf = () => { throw new Error('相对路径不应进入仓库预检') }
  const rejected = error => error.code === 'WORKTREE_SOURCE_NOT_IN_GROUP'
  await assert.rejects(worktreeInto(host, SESSION_ID, { source: '.', name: 'dev' }, exec()), rejected)
  await assert.rejects(worktreeIntoMany(host, SESSION_ID, { sources: ['.'], name: 'dev' }, exec()), rejected)
  assert.deepEqual(calls.records, [])
  assert.deepEqual(calls.sets, [])
})

test('其他会话运行中拒绝；冷会话经 sessionController 恢复', async () => {
  // 调用方自己永远在自己的轮次里，迁移它是允许的（同轮后续工具按新 cwd）；这里测的是别的会话。
  const running = makeHost({ status: 'running' })
  await assert.rejects(
    resolveWorktreeTarget(running.host, 's-other', exec()),
    error => error.code === 'WORKTREE_TARGET_BUSY',
  )

  const cold = makeHost({ withoutAgents: true })
  const target = await resolveWorktreeTarget(cold.host, 's-other', exec())
  assert.equal(target.sessionId, 's-other')
  assert.equal(target.session.id, 's-other')
  assert.equal(target.self, false)

  const unavailable = makeHost({ withoutAgents: true, withoutController: true })
  await assert.rejects(
    resolveWorktreeTarget(unavailable.host, 's-other', exec()),
    error => error.code === 'WORKTREE_SESSION_NOT_FOUND',
  )
})

test('调用方会话直接用 exec.agent，不算「正在运行」', async () => {
  const { host } = makeHost({ withoutAgents: true, status: 'missing' })
  const target = await resolveWorktreeTarget(host, SESSION_ID, exec())
  assert.equal(target.agent, caller)
  assert.equal(target.self, true)
})

test('建检出期间目标开跑：迁移动作前再确认一次，不移动目录', async () => {
  await withRoot('dshwm-wt-busy-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host, calls, live } = makeHost({ cwd: repo, dirs: [repo] })
    // 解析目标时还空闲；同步段结束后（第一个 await 让出之前）把它改成运行中。
    const pending = worktreeIntoMany(host, 's-other', { sources: [repo], name: 'dev' })
    live.status = 'running'
    await assert.rejects(pending, error => error.code === 'WORKTREE_TARGET_BUSY')
    assert.deepEqual(calls.sets, [], '目标开跑后不再迁移')
  })
})

test('session_worktree 工具：子代理也能调用，成功返回迁移摘要', async () => {
  await withRoot('dshwm-wt-tool-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host } = makeHost({ cwd: repo, dirs: [repo] })
    const tool = createSessionWorktreeTool(host)
    const child = { session: { id: SESSION_ID, header: { cwd: repo, origin: 'subagent' } } }
    const result = await tool.execute({ source: repo, name: 'wt-1' }, exec(child))
    assert.equal(result.action, 'enter')
    assert.equal(result.session_id, SESSION_ID)
    assert.equal(sameDir(result.path, join(repo, POOL, 'wt-1')), true)
    assert.equal(result.branch, 'wt-1')
    assert.equal(sameDir(result.repository_root, repo), true)
    assert.match(result.message, /已把会话 s-1 迁到 worktree/)
  })
})

test('session_create 的 worktree 参数：建完会话后迁移并把结果带进回执', async () => {
  await withRoot('dshwm-wt-create-', async (root) => {
    const calls = { creates: [], prompts: [], worktree: [] }
    const profiles = [{ id: 'g1', name: '组一', root }]
    const tool = createSessionCreateTool({
      get: name => ({
        sessionController: {
          async create(request) {
            calls.creates.push(request)
            return { sessionId: 's-new' }
          },
          async prompt(request) {
            calls.prompts.push(request)
            return { accepted: true }
          },
        },
        workspaceRegistry: { async resolveByPath() { return { id: 'w1' } } },
        agents: { get: () => ({ session: { id: 's-new' } }) },
        sessionTitle: { rename: () => ({ title: 'x' }) },
      })[name],
      workgroups: { state: () => ({ profiles }), bind: () => ({ ok: true }) },
      worktree: async (sessionId, request) => {
        calls.worktree.push({ sessionId, request })
        const entered = { ...CREATED, source: root }
        return { primary: entered, entered, extras: [], failures: [], warnings: [] }
      },
    })
    const result = await tool.execute({ workgroup: '组一', prompt: '做一下', worktree: { name: 'wt-1' } }, exec())
    assert.deepEqual(calls.worktree, [{ sessionId: 's-new', request: { name: 'wt-1' } }])
    assert.deepEqual(result.worktree, { path: CREATED.path, branch: 'wt-1' })
    assert.match(result.message, /首轮提示已作为用户消息投递。已在 worktree/)
  })
})

test('session_create：worktree 失败只回 warning，会话保留；无入口时同样只 warning', async () => {
  await withRoot('dshwm-wt-create-fail-', async (root) => {
    const profiles = [{ id: 'g1', name: '组一', root }]
    const services = {
      sessionController: {
        async create() { return { sessionId: 's-new' } },
        async prompt() { return { accepted: true } },
      },
      workspaceRegistry: { async resolveByPath() { return { id: 'w1' } } },
      agents: { get: () => ({ session: { id: 's-new' } }) },
    }
    const failing = createSessionCreateTool({
      get: name => services[name],
      workgroups: { state: () => ({ profiles }), bind: () => ({ ok: true }) },
      worktree: async () => { throw new Error('worktree service unavailable') },
    })
    const failed = await failing.execute({ workgroup: '组一', prompt: '做一下', worktree: { name: 'wt-1' } }, exec())
    assert.equal(failed.session_id, 's-new')
    assert.equal(failed.worktree, undefined)
    assert.match(failed.warning, /worktree service unavailable/)
    assert.equal(failed.prompted, true, 'worktree 失败不影响首轮投递')

    const absent = createSessionCreateTool({
      get: name => services[name],
      workgroups: { state: () => ({ profiles }), bind: () => ({ ok: true }) },
    })
    const missing = await absent.execute({ workgroup: '组一', prompt: '做一下', worktree: { name: 'x' } }, exec())
    assert.match(missing.warning, /没有 worktree 入口/)
  })
})

test('session_create：worktree 与首轮投递都失败时，两条提示都留在 warning 里', async () => {
  await withRoot('dshwm-wt-create-both-', async (root) => {
    const profiles = [{ id: 'g1', name: '组一', root }]
    const tool = createSessionCreateTool({
      get: () => ({
        async create() { return { sessionId: 's-new' } },
        async prompt() { throw new Error('model unavailable') },
      }),
      workgroups: { state: () => ({ profiles }), bind: () => ({ ok: true }) },
      worktree: async () => { throw new Error('disk full') },
    })
    const result = await tool.execute({ workgroup: '组一', prompt: '做一下', worktree: { name: 'wt-1' } }, exec())
    assert.equal(result.prompted, false)
    assert.match(result.warning, /disk full/)
    assert.match(result.warning, /首轮提示投递失败/)
  })
})

test('session_create：worktree 未给分支名时整单拒绝（不建会话）', async () => {
  const profiles = [{ id: 'g1', name: '组一', root: 'D:/repo' }]
  const tool = createSessionCreateTool({
    get: () => ({}),
    workgroups: { state: () => ({ profiles }), bind: () => ({ ok: true }) },
  })
  await assert.rejects(
    tool.execute({ workgroup: '组一', prompt: '做一下', worktree: {} }, exec()),
    error => error.code === 'SESSION_CREATE_INVALID_ARGS' && /分支须事先/.test(error.message),
  )
})

test('session_create 的 worktree 参数必须是对象', async () => {
  await withRoot('dshwm-wt-create-bad-', async (root) => {
    const profiles = [{ id: 'g1', name: '组一', root }]
    const tool = createSessionCreateTool({
      get: () => ({}),
      workgroups: { state: () => ({ profiles }), bind: () => ({ ok: true }) },
      worktree: async () => ({ primary: CREATED, extras: [], failures: [], warnings: [] }),
    })
    await assert.rejects(
      tool.execute({ workgroup: '组一', prompt: '做一下', worktree: 'branch-name' }, exec()),
      error => error.code === 'SESSION_CREATE_INVALID_ARGS',
    )
  })
})

test('迁移成功后写一条记录（路径 / 分支 / 源目录 / 时间）', async () => {
  await withRoot('dshwm-wt-record-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host, calls } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const result = (await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'wt-1' }, exec())).primary
    assert.equal(calls.records.length, 1)
    assert.equal(calls.records[0].sessionId, SESSION_ID)
    const record = calls.records[0].record
    assert.equal(sameDir(record.primary.path, result.path), true)
    assert.equal(record.primary.branch, 'wt-1')
    assert.equal(sameDir(record.primary.source, repo), true)
    assert.deepEqual(record.extras, [])
    assert.match(record.createdAt, /^\d{4}-\d{2}-\d{2}T/)
  })
})

test('worktreeRestore：退出工作树（切回源目录）、清记录并刷新；没有记录时拒绝', async () => {
  const record = { primary: { path: 'D:/repo/.worktrees/wt-1', branch: 'wt-1', source: 'D:/repo' }, createdAt: '2026-01-02T03:04:05.000Z', extras: [] }
  const { host, calls } = makeHost({ worktree: record })
  const result = await worktreeRestore(host, SESSION_ID, exec())
  assert.equal(result.moved, true)
  assert.equal(result.path, 'D:/repo')
  assert.deepEqual(calls.sets.map(call => call.path), ['D:/repo'])
  assert.deepEqual(calls.forgets, [SESSION_ID])
  assert.equal(calls.refreshes.length, 1)

  const missing = makeHost({})
  await assert.rejects(
    worktreeRestore(missing.host, SESSION_ID, exec()),
    error => error.code === 'WORKTREE_NOT_IN',
  )
})

test('worktreeInfo：已绑定工作组时逐条列出目录及其工作树状态', async () => {
  await withRoot('dshwm-wt-info-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    execFileSync('git', ['init', '-q', repo], { stdio: 'ignore' })
    const plain = join(root, 'plain')
    await mkdir(plain, { recursive: true })
    const { host } = makeHost({ cwd: repo, dirs: [repo, plain] })
    const info = await worktreeInfo(host, SESSION_ID)
    assert.equal(info.profileName, '组一')
    assert.equal(info.directory, POOL)
    assert.equal(info.depth, 3)
    assert.equal(info.dirs.length, 2)
    assert.deepEqual(info.dirs.map(dir => [dir.alias, dir.repo, dir.kind]), [['dir0', true, 'group'], ['dir1', false, 'group']])
    assert.equal(info.mainDir, repo)
    assert.equal(info.dirs[0].current, true)
    assert.equal(info.dirs[0].branch, null, '没有提交的仓库报不出分支')
    assert.equal(info.dirs[0].worktree, null, '没有记录时逐目录工作树状态为空')
    assert.equal(info.dirs[1].worktree, null)
  })
})

test('worktreeInfo：未绑定工作组时退回会话工作区一条', async () => {
  await withRoot('dshwm-wt-info-fallback-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const info = await worktreeInfo(host, SESSION_ID)
    assert.equal(info.profileName, null)
    assert.equal(info.mainDir, repo)
    assert.equal(info.dirs.length, 1)
    assert.equal(info.dirs[0].alias, null)
    assert.equal(info.dirs[0].repo, true)
    assert.equal(info.dirs[0].current, true)
    assert.equal(info.dirs[0].branch, git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']))
    assert.equal(info.dirs[0].worktree, null)
  })
})

test('worktreeInfo：工作组的目录下的独立仓库按配置深度递归列出（默认 3 层）', async () => {
  await withRoot('dshwm-wt-child-info-', async (root) => {
    const parent = join(root, 'parent')
    const pkg = join(parent, 'pkg-a')
    const lib = join(pkg, 'vendor', 'lib-b')
    const deep = join(lib, 'inner')
    await mkdir(lib, { recursive: true })
    await mkdir(deep, { recursive: true })
    initRepo(parent)
    initRepo(pkg)
    initRepo(lib)
    initRepo(deep)
    const { host } = makeHost({ cwd: parent, dirs: [parent] })
    const info = await worktreeInfo(host, SESSION_ID)
    assert.deepEqual(info.dirs.map(dir => [dir.alias, dir.kind]), [
      ['dir0', 'group'],
      ['pkg-a', 'child'],
      ['pkg-a/vendor/lib-b', 'child'],
    ])
    assert.equal(info.dirs[1].parent, parent)
    assert.equal(info.dirs[2].parent, join(pkg, 'vendor'))
    assert.equal(info.dirs[1].branch, git(pkg, ['rev-parse', '--abbrev-ref', 'HEAD']))
    assert.equal(info.mainDir, parent)
    assert.equal(info.dirs[1].worktree, null, '没有记录时子仓库不标随父检出')
    // 检出池自己是隐藏目录，不会被当成子仓库。
    assert.equal(info.dirs.some(dir => dir.path.includes(POOL)), false)
  })
})

test('worktreeInfo：逐条给出工作树分支与角色（主检出 / 附加检出 / 子仓库随父检出）', async () => {
  await withRoot('dshwm-wt-info-state-', async (root) => {
    const parent = join(root, 'parent')
    const child = join(parent, 'pkg-a')
    const api = join(root, 'api')
    await mkdir(child, { recursive: true })
    await mkdir(api, { recursive: true })
    initRepo(parent)
    initRepo(child)
    initRepo(api)
    const checkout = join(parent, POOL, 'dev')
    const { host } = makeHost({ cwd: checkout, dirs: [parent, api] })
    await worktreeIntoMany(host, SESSION_ID, { sources: [parent, api], name: 'dev' }, exec())

    const info = await worktreeInfo(host, SESSION_ID)
    assert.equal(info.mainDir, parent)
    const byAlias = Object.fromEntries(info.dirs.map(dir => [dir.alias, dir]))
    assert.deepEqual(byAlias.dir0.worktree, { branch: 'dev', role: 'primary' })
    assert.deepEqual(byAlias.dir1.worktree, { branch: 'dev', role: 'extra' })
    assert.deepEqual(byAlias['pkg-a'].worktree, { branch: 'dev', role: 'follows' })
    assert.equal(sameDir(byAlias['pkg-a'].path, child), true, 'path 仍是源树里的子仓库目录')

    // 子仓库检出目录被删掉后不再标「随父检出」。
    await rm(join(checkout, 'pkg-a'), { recursive: true, force: true })
    const after = await worktreeInfo(host, SESSION_ID)
    assert.equal(after.dirs.find(dir => dir.kind === 'child').worktree, null)
  })
})

test('子仓库随父检出自动建出：直接检出到父检出的同一相对路径，退出时不把它们算成未提交', async () => {
  await withRoot('dshwm-wt-child-build-', async (root) => {
    const parent = join(root, 'parent')
    const child = join(parent, 'pkg-a')
    await mkdir(child, { recursive: true })
    initRepo(parent)
    initRepo(child)
    const { host, calls } = makeHost({ cwd: parent, dirs: [parent] })
    const checkout = join(parent, POOL, 'dev')

    const result = (await worktreeIntoMany(host, SESSION_ID, { sources: [parent], name: 'dev' }, exec())).primary
    assert.equal(sameDir(result.path, checkout), true)
    assert.deepEqual(calls.records[0].record.extras, [])

    const childCheckout = join(checkout, 'pkg-a')
    assert.equal(existsSync(join(childCheckout, '.git')), true, '子仓库应直接检出到父检出的同名相对路径')
    assert.equal(sameDir(git(childCheckout, ['rev-parse', '--show-toplevel']), childCheckout), true)
    assert.equal(git(childCheckout, ['rev-parse', '--abbrev-ref', 'HEAD']), 'dev')

    // 嵌在里面的子仓库检出是独立仓库：退出时的未提交计数不算它。
    const left = await worktreeExit(host, SESSION_ID, exec())
    assert.equal(left.dirty, 0)
  })
})

test('子仓库已有同名分支时检出它，不从 HEAD 新建', async () => {
  await withRoot('dshwm-wt-child-reuse-', async (root) => {
    const parent = join(root, 'parent')
    const child = join(parent, 'pkg-a')
    await mkdir(child, { recursive: true })
    initRepo(parent)
    initRepo(child)
    const baseBranch = git(child, ['rev-parse', '--abbrev-ref', 'HEAD'])
    git(child, ['checkout', '-q', 'dev'])
    git(child, ['commit', '-q', '--allow-empty', '-m', 'dev work'])
    const devCommit = git(child, ['rev-parse', 'HEAD'])
    git(child, ['checkout', '-q', baseBranch])

    const { host } = makeHost({ cwd: parent, dirs: [parent] })
    const checkout = join(parent, POOL, 'dev')
    await worktreeIntoMany(host, SESSION_ID, { sources: [parent], name: 'dev' }, exec())

    const childCheckout = join(checkout, 'pkg-a')
    assert.equal(git(childCheckout, ['rev-parse', 'HEAD']), devCommit, '子仓库应检出已有的 dev 分支')
    assert.equal(git(childCheckout, ['rev-parse', '--abbrev-ref', 'HEAD']), 'dev')
  })
})

test('子仓库检出失败只进 failures，父检出照常返回', async () => {
  await withRoot('dshwm-wt-child-fail-', async (root) => {
    const parent = join(root, 'parent')
    const child = join(parent, 'pkg-a')
    await mkdir(child, { recursive: true })
    initRepo(parent)
    initRepo(child)
    // 子仓库的 dev 分支已经在别处检出：父检出建好后，子仓库这一步会被 git 拒绝。
    execFileSync('git', ['-C', child, 'worktree', 'add', '-q', join(root, 'child-occupied'), 'dev'], { stdio: 'ignore' })
    const { host } = makeHost({ cwd: parent, dirs: [parent] })
    const checkout = join(parent, POOL, 'dev')

    const result = await worktreeIntoMany(host, SESSION_ID, { sources: [parent], name: 'dev' }, exec())
    assert.equal(sameDir(result.primary.path, checkout), true)
    assert.equal(result.failures.length, 1)
    assert.equal(sameDir(result.failures[0].source, child), true)
    assert.match(result.failures[0].message, /already (checked out|used|exists|registered)/)
  })
})

test('父子目录同时选中：拒绝重叠（子仓库随父检出一并建出）', async () => {
  await withRoot('dshwm-wt-overlap-', async (root) => {
    const parent = join(root, 'parent')
    const child = join(parent, 'pkg-a')
    await mkdir(child, { recursive: true })
    initRepo(parent)
    initRepo(child)
    const { host, calls } = makeHost({ cwd: parent, dirs: [parent, child] })
    await assert.rejects(
      worktreeIntoMany(host, SESSION_ID, { sources: [parent, child], name: 'dev' }, exec()),
      error => error.code === 'WORKTREE_OVERLAP' && /只选父目录即可/.test(error.message),
    )
    assert.equal(existsSync(join(parent, POOL)), false, '校验失败时不建任何检出')
    assert.deepEqual(calls.records, [])
  })
})

test('同一仓库的多条目录只建一条检出：留主目录那条', async () => {
  await withRoot('dshwm-wt-same-repo-', async (root) => {
    const repo = join(root, 'repo')
    const web = join(repo, 'packages', 'web')
    await mkdir(web, { recursive: true })
    initRepo(repo)
    // 主目录和它的子目录各登记了一个别名：同在一个仓库里，一个分支只能检出一次。
    const { host } = makeHost({ cwd: web, dirs: [repo, web] })
    const picked = await worktreeIntoMany(host, SESSION_ID, { sources: [repo, web], name: 'dev' }, exec())
    assert.deepEqual(picked.failures, [])
    assert.deepEqual(picked.extras, [])
    assert.equal(sameDir(picked.primary.source, repo), true, '同一仓库多条目录时留主目录那条（它的检出才切 cwd）')
    assert.equal(sameDir(picked.primary.path, join(repo, POOL, 'dev')), true)

    // 省略 source（组里每个仓库各一条）同样只有一条；会话不在任何一条上时留主目录。
    const { host: byDefault } = makeHost({ cwd: root, dirs: [repo, web] })
    const result = await worktreeIntoMany(byDefault, SESSION_ID, { sources: [], name: 'dev' })
    assert.equal(sameDir(result.primary.source, repo), true)
    assert.equal(result.extras.length, 0)

    // session_create 的内部批量：会话主目录可以是组里第二条；去重不能把它降成附加检出。
    const { host: nested, calls } = makeHost({ cwd: web, dirs: [repo, web], primaryDir: web })
    const preferred = await worktreeIntoMany(nested, SESSION_ID, { sources: [], name: 'dev' })
    assert.equal(preferred.entered.source, web)
    assert.equal(preferred.primary?.source, web)
    assert.deepEqual(preferred.extras, [])
    assert.deepEqual(calls.sets.map(call => call.path), [preferred.primary.path])
  })
})

test('worktreeExit：报告检出里的未提交文件数', async () => {
  await withRoot('dshwm-wt-dirty-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const checkout = join(repo, POOL, 'dev')
    await mkdir(join(repo, POOL), { recursive: true })
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', checkout, 'dev'], { stdio: 'ignore' })
    await writeFile(join(checkout, 'dirty.txt'), 'x', 'utf8')
    await writeFile(join(checkout, '中文 文件.txt'), 'x', 'utf8')
    const record = { primary: { path: checkout, branch: 'dev', source: repo }, createdAt: '2026-01-02T03:04:05.000Z', extras: [] }
    const { host } = makeHost({ worktree: record })
    const result = await worktreeExit(host, SESSION_ID, exec())
    assert.equal(result.dirty, 2, '含中文与空格的文件名也要数进去')
    assert.equal(result.branch, 'dev')
  })
})

test('工作组：省略 source 时组里每个 Git 仓库各建一条检出', async () => {
  await withRoot('dshwm-wt-group-', async (root) => {
    const left = join(root, 'left')
    const right = join(root, 'right')
    await mkdir(left, { recursive: true })
    await mkdir(right, { recursive: true })
    initRepo(left)
    initRepo(right)
    const { host, calls } = makeHost({ cwd: left, dirs: [left, right], registry: [{ path: left, sessionIds: [SESSION_ID] }] })
    const result = await worktreeIntoMany(host, SESSION_ID, { sources: [], name: 'dev' }, exec())
    assert.equal(result.primary.source, left)
    assert.deepEqual(result.extras.map(entry => entry.source), [right])
    assert.equal(git(join(left, POOL, 'dev'), ['rev-parse', '--abbrev-ref', 'HEAD']), 'dev')
    assert.equal(git(join(right, POOL, 'dev'), ['rev-parse', '--abbrev-ref', 'HEAD']), 'dev')
    assert.deepEqual(result.failures, [])
    assert.equal(calls.records.at(-1).record.extras.length, 1)
  })
})

test('切回其它会话已占用的检出时给出共享提示', async () => {
  await withRoot('dshwm-wt-shared-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const checkout = join(repo, POOL, 'dev')
    await mkdir(join(repo, POOL), { recursive: true })
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', checkout, 'dev'], { stdio: 'ignore' })
    const { host } = makeHost({
      cwd: repo,
      registry: [{ path: repo, sessionIds: [SESSION_ID] }],
      owners: ['s-other'],
    })
    const result = await worktreeIntoMany(host, SESSION_ID, { sources: [], name: 'dev' }, exec())
    assert.equal(result.warnings.length, 1)
    assert.match(result.warnings[0], /s-other/)
  })
})

test('分支名带 / 或 % 时检出目录用 URL 编码成单段，再进入切回同一目录', async () => {
  await withRoot('dshwm-wt-slash-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const created = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'feature/x' }, exec())
    const result = created.primary
    assert.equal(result.branch, 'feature/x')
    assert.equal(sameDir(result.path, join(repo, POOL, 'feature%2Fx')), true)
    assert.equal(git(result.path, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/x')

    const again = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'feature/x' }, exec())
    assert.equal(sameDir(again.primary.path, result.path), true, '同名分支再进入应切回同一检出')

    // 换分支须先 exit（记录已在 feature/x）：退出后再进 a%b。
    await worktreeExit(host, SESSION_ID, exec())
    const percent = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'a%b' }, exec())
    assert.equal(sameDir(percent.primary.path, join(repo, POOL, 'a%25b')), true)
  })
})

test('池内历史命名（旧编码）的检出也能识别为已有检出，不报池外', async () => {
  await withRoot('dshwm-wt-legacy-name-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    // 模拟旧版本按整段 encodeURIComponent 建的目录名：中文会被编码成 %XX，与当前命名规则不同。
    const branch = 'feature/小元'
    git(repo, ['branch', branch])
    const legacy = join(repo, POOL, encodeURIComponent(branch))
    await mkdir(join(repo, POOL), { recursive: true })
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', legacy, branch], { stdio: 'ignore' })
    const { host, calls } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const result = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: branch }, exec())
    assert.equal(sameDir(result.primary.path, legacy), true, '应切回历史目录而不是新建')
    assert.equal(calls.sets.at(-1).path, result.primary.path)
    assert.equal(git(repo, ['worktree', 'list']).split('\n').filter(Boolean).length, 2, '没有再建第二条检出')
  })
})

test('同名分支已有检出时切回它，不再新建（退出后再次进入）', async () => {
  await withRoot('dshwm-wt-reenter-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const checkout = join(repo, POOL, 'dev')
    await mkdir(join(repo, POOL), { recursive: true })
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', checkout, 'dev'], { stdio: 'ignore' })
    const { host, calls } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const result = (await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'dev' }, exec())).primary
    assert.equal(sameDir(result.path, checkout), true)
    assert.equal(result.branch, 'dev')
    assert.equal(git(repo, ['worktree', 'list']).split('\n').filter(Boolean).length, 2, '没有再建第二条检出')
    assert.equal(calls.sets.at(-1).path, result.path)
    assert.equal(sameDir(calls.records.at(-1).record.primary.path, checkout), true)

    // 退出后再进：切回同一个检出。
    await worktreeExit(host, SESSION_ID, exec())
    const reentered = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'dev' }, exec())
    assert.equal(sameDir(reentered.primary.path, checkout), true)
  })
})

test('同名分支已有池内检出时切回它（不论谁建的，只要在池内预期位置）', async () => {
  await withRoot('dshwm-wt-reenter-pool-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const checkout = join(repo, POOL, 'dev')
    await mkdir(join(repo, POOL), { recursive: true })
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', checkout, 'dev'], { stdio: 'ignore' })
    const { host } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const result = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'dev' }, exec())
    assert.equal(sameDir(result.primary.path, checkout), true)
    assert.deepEqual(result.failures, [])
    assert.equal(git(repo, ['worktree', 'list']).split('\n').filter(Boolean).length, 2, '没有再建第二条检出')
  })
})

test('检出目录被删除后按分支重新创建（先清悬空登记）', async () => {
  await withRoot('dshwm-wt-recreate-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const first = (await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'wt-recreate' }, exec())).primary
    await rm(first.path, { recursive: true, force: true })
    const again = (await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'wt-recreate' }, exec())).primary
    assert.equal(sameDir(again.path, first.path), true)
    assert.equal(existsSync(join(again.path, '.git')), true)
  })
})

test('归档清理：干净检出被删除、分支保留', async () => {
  await withRoot('dshwm-wt-reclaim-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host, calls } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const result = (await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'wt-archive' }, exec())).primary
    const reclaim = await worktreeReclaim(host, SESSION_ID)
    assert.equal(reclaim.status, 'removed')
    assert.equal(existsSync(result.path), false)
    assert.match(git(repo, ['branch', '--list', 'wt-archive']), /wt-archive/, '分支必须保留')
    assert.deepEqual(calls.forgets, [SESSION_ID])
    assert.equal((await worktreeReclaim(host, SESSION_ID)).status, 'skipped', '记录已清，再清一次无事可做')
  })
})

test('归档清理：检出不干净、或被其它会话引用时保留', async () => {
  await withRoot('dshwm-wt-reclaim-keep-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const options = { cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] }
    const { host } = makeHost(options)
    const result = (await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'wt-dirty' }, exec())).primary
    await writeFile(join(result.path, 'dirty.txt'), 'x', 'utf8')
    assert.equal((await worktreeReclaim(host, SESSION_ID)).status, 'retained')
    assert.equal(existsSync(result.path), true)

    const shared = makeHost({ ...options, owners: ['s-other'] })
    const sharedResult = (await worktreeIntoMany(shared.host, SESSION_ID, { sources: [repo], name: 'wt-shared' }, exec())).primary
    const reclaim = await worktreeReclaim(shared.host, SESSION_ID)
    assert.equal(reclaim.status, 'retained')
    assert.match(reclaim.reason ?? '', /s-other/)
    assert.equal(existsSync(sharedResult.path), true)
  })
})

test('归档清理：其它会话的记录指向附加检出时也保留', async () => {
  await withRoot('dshwm-wt-reclaim-extra-owner-', async (root) => {
    const left = join(root, 'left')
    const right = join(root, 'right')
    await mkdir(left, { recursive: true })
    await mkdir(right, { recursive: true })
    initRepo(left)
    initRepo(right)
    const extraCheckout = join(right, POOL, 'dev')
    const { host } = makeHost({
      cwd: left,
      dirs: [left, right],
      ownersOf: path => (sameDir(path, extraCheckout) ? ['s-other'] : []),
    })
    await worktreeIntoMany(host, SESSION_ID, { sources: [], name: 'dev' }, exec())
    const reclaim = await worktreeReclaim(host, SESSION_ID)
    assert.equal(reclaim.status, 'retained')
    assert.match(reclaim.reason ?? '', /s-other/)
    assert.equal(existsSync(join(left, POOL, 'dev')), true)
  })
})

test('归档清理：仓库里嵌着仓库时由深到浅删除，中文目录名也能对上', async () => {
  await withRoot('dshwm-wt-reclaim-nested-', async (root) => {
    const parent = join(root, 'parent')
    const pkg = join(parent, 'pkg-a')
    const lib = join(pkg, 'vendor', 'lib-b')
    const named = join(parent, '插件')
    await mkdir(lib, { recursive: true })
    await mkdir(named, { recursive: true })
    for (const directory of [parent, pkg, lib, named]) initRepo(directory)
    const { host, calls } = makeHost({ cwd: parent, dirs: [parent] })
    const checkout = (await worktreeIntoMany(host, SESSION_ID, { sources: [parent], name: 'dev' }, exec())).primary.path
    assert.equal(existsSync(join(checkout, 'pkg-a', 'vendor', 'lib-b', '.git')), true, '第 3 层仓库应随父检出建出')
    assert.equal(existsSync(join(checkout, '插件', '.git')), true)

    assert.equal((await worktreeReclaim(host, SESSION_ID)).status, 'removed')
    assert.equal(existsSync(checkout), false)
    for (const [repository, relative] of [[pkg, 'pkg-a'], [lib, 'pkg-a/vendor/lib-b'], [named, '插件']]) {
      assert.equal(
        git(repository, ['worktree', 'list']).split('\n').filter(Boolean).length, 1,
        `${relative} 的检出登记应清掉，只剩仓库自己`,
      )
      assert.match(git(repository, ['branch', '--list', 'dev']), /dev/, '子仓库的分支也保留')
    }
    assert.deepEqual(calls.forgets, [SESSION_ID])
  })
})

test('归档清理：附加检出里的子仓库一并删除', async () => {
  await withRoot('dshwm-wt-reclaim-extra-', async (root) => {
    const left = join(root, 'left')
    const right = join(root, 'right')
    const tools = join(right, 'tools')
    await mkdir(left, { recursive: true })
    await mkdir(tools, { recursive: true })
    initRepo(left)
    initRepo(right)
    initRepo(tools)
    const { host } = makeHost({ cwd: left, dirs: [left, right] })
    const result = await worktreeIntoMany(host, SESSION_ID, { sources: [], name: 'dev' }, exec())
    assert.deepEqual(result.extras.map(entry => entry.source), [right])
    assert.equal(existsSync(join(right, POOL, 'dev', 'tools', '.git')), true)

    assert.equal((await worktreeReclaim(host, SESSION_ID)).status, 'removed')
    assert.equal(existsSync(join(left, POOL, 'dev')), false)
    assert.equal(existsSync(join(right, POOL, 'dev')), false)
    assert.equal(git(tools, ['worktree', 'list']).split('\n').filter(Boolean).length, 1)
  })
})

test('归档清理：嵌套的子仓库检出里有未提交改动时整体保留', async () => {
  await withRoot('dshwm-wt-reclaim-nested-dirty-', async (root) => {
    const parent = join(root, 'parent')
    const pkg = join(parent, 'pkg-a')
    await mkdir(pkg, { recursive: true })
    initRepo(parent)
    initRepo(pkg)
    const { host } = makeHost({ cwd: parent, dirs: [parent] })
    const checkout = (await worktreeIntoMany(host, SESSION_ID, { sources: [parent], name: 'dev' }, exec())).primary.path
    await writeFile(join(checkout, 'pkg-a', 'dirty.txt'), 'x', 'utf8')
    const reclaim = await worktreeReclaim(host, SESSION_ID)
    assert.equal(reclaim.status, 'retained')
    assert.match(reclaim.reason ?? '', /未提交改动/)
    assert.equal(existsSync(checkout), true)
  })
})

test('子仓库递归检出：默认 3 层、深度可配', async () => {
  await withRoot('dshwm-wt-nested-', async (root) => {
    const parent = join(root, 'parent')
    const nested = join(parent, 'a', 'b', 'lib')
    await mkdir(nested, { recursive: true })
    initRepo(parent)
    initRepo(nested)

    const { host } = makeHost({ cwd: parent, dirs: [parent], depth: 3 })
    const result = (await worktreeIntoMany(host, SESSION_ID, { sources: [parent], name: 'dev' }, exec())).primary
    const childCheckout = join(result.path, 'a', 'b', 'lib')
    assert.equal(existsSync(join(childCheckout, '.git')), true, '第 3 层仓库应随父检出建出')
    assert.equal(git(childCheckout, ['rev-parse', '--abbrev-ref', 'HEAD']), 'dev')

    const shallow = makeHost({ cwd: parent, dirs: [parent], depth: 2 })
    const shallowResult = (await worktreeIntoMany(shallow.host, SESSION_ID, { sources: [parent], name: 'dev2' }, exec())).primary
    assert.equal(existsSync(join(shallowResult.path, 'a', 'b', 'lib', '.git')), false, '深度 2 不检第 3 层')
  })
})

test('renderWorktreeContext：在检出里只给一行分支与源仓库', () => {
  const record = {
    primary: { path: 'D:/repo/.worktrees/fix', branch: 'fix', source: 'D:/repo' },
    createdAt: '2026-01-02T03:04:05.000Z',
    extras: [{ path: 'D:/api/.worktrees/fix', branch: 'fix', source: 'D:/api' }],
  }
  const { host } = makeHost({ worktree: record })
  const text = renderWorktreeContext(host, { id: SESSION_ID })
  assert.equal(text, 'worktree：分支 fix（共享 .git；另有 1 个仓库检出）')
  assert.doesNotMatch(text, /action=exit/)
})

test('renderWorktreeContext：只有附加检出时说明工作目录未动', () => {
  const record = {
    primary: null,
    createdAt: '2026-01-02T03:04:05.000Z',
    extras: [
      { path: 'D:/api/.worktrees/fix', branch: 'fix', source: 'D:/api' },
      { path: 'D:/web/.worktrees/fix', branch: 'feature/fix', source: 'D:/web' },
    ],
  }
  const { host } = makeHost({ worktree: record })
  const text = renderWorktreeContext(host, { id: SESSION_ID })
  assert.match(text, /已登记 2 个检出/)
  assert.match(text, /工作目录未动/)
  assert.match(text, /分支 fix、feature\/fix/)
})

test('renderWorktreeContext：不在检出里但工作区有池时只说目录与绕开（未绑定时按工作区找）', async () => {
  await withRoot('dshwm-wt-context-', async (root) => {
    await mkdir(join(root, POOL), { recursive: true })
    const bound = makeHost({ dirs: [root] })
    const expected = `worktree 目录：${join(root, POOL)}（Git worktree 池，编辑、查询时绕开）`
    assert.equal(renderWorktreeContext(bound.host, { id: SESSION_ID }), expected)

    const unbound = makeHost({ cwd: 'D:/elsewhere', registry: [{ path: root, sessionIds: [SESSION_ID] }] })
    assert.equal(renderWorktreeContext(unbound.host, { id: SESSION_ID }), expected)
  })
})

test('renderWorktreeContext：既没有记录也没有池时为空', () => {
  const bound = makeHost({ dirs: ['D:/no-such-project'] })
  assert.equal(renderWorktreeContext(bound.host, { id: SESSION_ID }), '')
  const unbound = makeHost({ cwd: 'D:/repo', registry: [] })
  assert.equal(renderWorktreeContext(unbound.host, { id: SESSION_ID }), '')
})

test('分支不存在时拒绝且零副作用（不建池、不写记录、不切目录）', async () => {
  await withRoot('dshwm-wt-no-branch-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host, calls } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    await assert.rejects(
      worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'no-such-branch' }, exec()),
      error => error.code === 'WORKTREE_BRANCH_NOT_FOUND'
        && error.message.includes(repo.replace(/\\/g, '/')) && /请先.*建好同名分支/.test(error.message),
    )
    assert.equal(existsSync(join(repo, POOL)), false, '预检失败不建池目录')
    assert.deepEqual(calls.records, [])
    assert.deepEqual(calls.sets, [])
  })
})

test('形似预编码的分支名拒绝（工具内统一编码，不接受外部预编码）', async () => {
  await withRoot('dshwm-wt-preencoded-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    const { host } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    await assert.rejects(
      worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'feature%2Fx' }, exec()),
      error => error.code === 'WORKTREE_INVALID_BRANCH' && /疑似已 URL 编码/.test(error.message),
    )
  })
})

test('已有检出在池外时拒绝（不切换、不新建）', async () => {
  await withRoot('dshwm-wt-outside-pool-', async (root) => {
    const repo = join(root, 'repo')
    const sibling = join(root, 'repo-dev')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', sibling, 'dev'], { stdio: 'ignore' })
    const { host, calls } = makeHost({ cwd: repo, registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    await assert.rejects(
      worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'dev' }, exec()),
      error => error.code === 'WORKTREE_CHECKOUT_OUTSIDE_POOL'
        && error.message.includes(sibling.replace(/\\/g, '/')),
    )
    assert.deepEqual(calls.sets, [])
    assert.deepEqual(calls.records, [])
  })
})

test('子仓库缺同名分支时失败句带定位（子仓地址 + 父源 + 分支）', async () => {
  await withRoot('dshwm-wt-child-missing-', async (root) => {
    const parent = join(root, 'parent')
    const child = join(parent, 'pkg-a')
    await mkdir(child, { recursive: true })
    initRepo(parent)
    initRepo(child)
    git(child, ['branch', '-D', 'dev'])
    const { host } = makeHost({ cwd: parent, dirs: [parent] })
    const result = await worktreeIntoMany(host, SESSION_ID, { sources: [parent], name: 'dev' }, exec())
    assert.equal(sameDir(result.primary.path, join(parent, POOL, 'dev')), true, '父检出照常')
    assert.equal(result.failures.length, 1)
    assert.equal(sameDir(result.failures[0].source, child), true)
    assert.match(result.failures[0].message, /子仓库未建/)
    assert.ok(result.failures[0].message.includes(child), '失败句须带子仓绝对地址')
    assert.ok(result.failures[0].message.includes(parent), '失败句须带父源目录')
    assert.match(result.failures[0].message, /分支 dev/)
    assert.match(result.failures[0].message, /没有同名分支/)
  })
})

test('单源多次进入：主目录定主检出、其余登记附加项、同源换名拒绝', async () => {
  await withRoot('dshwm-wt-accumulate-', async (root) => {
    const left = join(root, 'left')
    const right = join(root, 'right')
    await mkdir(left, { recursive: true })
    await mkdir(right, { recursive: true })
    initRepo(left)
    initRepo(right)
    const { host, calls } = makeHost({ cwd: left, dirs: [left, right], registry: [{ path: left, sessionIds: [SESSION_ID] }] })
    const tool = createSessionWorktreeTool(host)
    const first = await tool.execute({ source: left, name: 'dev' }, exec())
    assert.match(first.message, /迁到 worktree/)
    assert.equal(calls.sets.length, 1)
    const second = await tool.execute({ source: right, name: 'dev' }, exec())
    assert.match(second.message, /登记为附加检出/)
    assert.equal(calls.sets.length, 1, '附加检出不动 cwd')
    assert.equal(calls.records.at(-1).record.extras.length, 1)
    assert.equal(sameDir(calls.records.at(-1).record.extras[0].source, right), true)
    // 同源同分支重入幂等：不重复登记。
    await tool.execute({ source: right, name: 'dev' }, exec())
    assert.equal(calls.records.at(-1).record.extras.length, 1)
    // 已在 dev 里时换分支名拒绝。
    await assert.rejects(
      tool.execute({ source: left, name: 'other-branch' }, exec()),
      error => error.code === 'WORKTREE_ALREADY_IN',
    )
  })
})

test('未给分支名时拒绝（工具不自动生成）', async () => {
  const { host } = makeHost({ dirs: ['D:/repo'] })
  const tool = createSessionWorktreeTool(host)
  await assert.rejects(
    tool.execute({ source: 'D:/repo' }, exec()),
    error => error.code === 'SESSION_WORKTREE_INVALID_ARGS',
  )
})

test('附加检出：不同源目录可用不同分支名；同一源换分支仍要求先 exit', async () => {
  await withRoot('dshwm-wt-multi-branch-', async (root) => {
    const left = join(root, 'left')
    const right = join(root, 'right')
    await mkdir(left, { recursive: true })
    await mkdir(right, { recursive: true })
    initRepo(left)
    initRepo(right)
    const { host, calls } = makeHost({ cwd: left, dirs: [left, right], registry: [{ path: left, sessionIds: [SESSION_ID] }] })
    const tool = createSessionWorktreeTool(host)
    await tool.execute({ source: left, name: 'dev' }, exec())
    // 不同源、不同分支：允许，且不动 cwd。
    const extra = await tool.execute({ source: right, name: 'feature/x' }, exec())
    assert.match(extra.message, /登记为附加检出/)
    const record = calls.records.at(-1).record
    assert.equal(record.primary.branch, 'dev')
    assert.equal(record.extras.length, 1)
    assert.equal(record.extras[0].branch, 'feature/x')
    assert.equal(calls.sets.length, 1, '附加检出不切 cwd')
    // 同一源换分支：仍拒绝。
    await assert.rejects(
      tool.execute({ source: right, name: 'dev2' }, exec()),
      error => error.code === 'WORKTREE_ALREADY_IN' && /同一目录换分支/.test(error.message),
    )
  })
})

test('只登记附加检出时 exit 不动工作目录', async () => {
  const record = {
    primary: null,
    createdAt: '2026-01-02T03:04:05.000Z',
    extras: [{ path: 'D:/api/.worktrees/fix', branch: 'fix', source: 'D:/api' }],
  }
  const { host, calls } = makeHost({ worktree: record })
  const result = await worktreeExit(host, SESSION_ID, exec())
  assert.equal(result.moved, false)
  assert.equal(result.path, undefined)
  assert.equal(result.attached, 1)
  assert.deepEqual(calls.sets, [], '附加检出退出不动 cwd')
  assert.deepEqual(calls.forgets, [SESSION_ID])
})

test('worktreeExit：切回源目录、清记录并保留检出', async () => {
  const record = { primary: { path: 'D:/repo/.worktrees/wt-1', branch: 'wt-1', source: 'D:/repo' }, createdAt: '2026-01-02T03:04:05.000Z', extras: [] }
  const { host, calls } = makeHost({ worktree: record })
  const result = await worktreeExit(host, SESSION_ID, exec())
  assert.equal(result.path, 'D:/repo')
  assert.equal(result.branch, 'wt-1')
  assert.equal(result.source, 'D:/repo')
  assert.equal(result.dirty, 0, '读不到检出状态时不虚报未提交')
  assert.deepEqual(calls.sets.map(call => call.path), ['D:/repo'])
  assert.deepEqual(calls.forgets, [SESSION_ID])

  const missing = makeHost({})
  await assert.rejects(
    worktreeExit(missing.host, SESSION_ID, exec()),
    error => error.code === 'WORKTREE_NOT_IN',
  )
})

test('session_worktree：action=exit 切回源目录，非法 action 被拒', async () => {
  const record = { primary: { path: 'D:/repo/.worktrees/wt-1', branch: 'wt-1', source: 'D:/repo' }, createdAt: '2026-01-02T03:04:05.000Z', extras: [] }
  const { host, calls } = makeHost({ worktree: record })
  const tool = createSessionWorktreeTool(host)
  const result = await tool.execute({ action: 'exit' }, exec())
  assert.equal(result.action, 'exit')
  assert.equal(result.session_id, SESSION_ID)
  assert.equal(result.path, 'D:/repo')
  assert.equal(result.branch, 'wt-1')
  assert.match(result.message, /切回源目录/)
  assert.deepEqual(calls.forgets, [SESSION_ID])

  await assert.rejects(
    tool.execute({ action: 'move' }, exec()),
    error => error.code === 'SESSION_WORKTREE_INVALID_ARGS',
  )
})

test('checkoutDirectoryName：中文原样保留，仅转义分隔符与 Windows 不安全字符', () => {
  assert.equal(checkoutDirectoryName('dev/ID-小元'), 'dev%2FID-小元')
  assert.equal(checkoutDirectoryName('a%b:c*d?e'), 'a%25b%3Ac%2Ad%3Fe')
  assert.equal(checkoutDirectoryName('CON'), '~CON')
  assert.equal(checkoutDirectoryName('nul.txt'), '~nul.txt')
  assert.equal(checkoutDirectoryName('trail.'), 'trail%2E')
})

test('describeGitFailure：压掉进度与警告行，保留 fatal、错误计数、首个 error 与修复提示', () => {
  const stderr = [
    'Command failed: git -C D:/repo reset --hard abc',
    'Updating files:  12% (10/80)',
    'warning: LF will be replaced by CRLF',
    'error: unable to create file a/b/c.ts: Filename too long',
    'error: unable to create file a/b/d.ts: Filename too long',
    'error: unable to create file a/b/e.ts: Permission denied',
    'fatal: Could not reset index file to revision \'abc\'.',
  ].join('\n')
  const summary = describeGitFailure(new Error(stderr))
  assert.match(summary, /fatal: Could not reset index file/)
  assert.match(summary, /error 3 处：Filename too long（2 处）；Permission denied/)
  assert.match(summary, /首个：error: unable to create file a\/b\/c\.ts/)
  assert.match(summary, /Windows 路径超 260/)
  assert.doesNotMatch(summary, /Updating files/)
  assert.doesNotMatch(summary, /warning:/)

  const killed = Object.assign(new Error('Command failed: git reset --hard\nUpdating files: 50%'), { killed: true })
  assert.match(describeGitFailure(killed), /git 进程被终止（超时或被杀）/)
})

test('新建检出缺 node_modules 时附一次性依赖提示；切回已有检出不再重复提示', async () => {
  await withRoot('dshwm-wt-deps-hint-', async (root) => {
    const repo = join(root, 'repo')
    await mkdir(repo, { recursive: true })
    initRepo(repo)
    await writeFile(join(repo, 'package.json'), '{"name":"demo"}\n', 'utf8')
    git(repo, ['add', 'package.json'])
    git(repo, ['commit', '-q', '-m', 'add pkg'])
    git(repo, ['branch', 'with-pkg'])
    const { host } = makeHost({ cwd: repo, dirs: [repo], registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    const first = await worktreeInto(host, SESSION_ID, { source: repo, name: 'with-pkg' }, exec())
    assert.ok(first.warnings.some(line => /node_modules/.test(line)), '新建检出缺依赖应提示')
    const second = await worktreeInto(host, SESSION_ID, { source: repo, name: 'with-pkg' }, exec())
    assert.equal(second.warnings.some(line => /node_modules/.test(line)), false, '切回已有检出不再重复提示')
  })
})

test('recordEnter：附加检出升级为主检出时同步迁移 primary 并移出 extras', async () => {
  await withRoot('dshwm-wt-promote-', async (root) => {
    const repo = join(root, 'repo')
    const other = join(root, 'other')
    await mkdir(repo, { recursive: true })
    await mkdir(other, { recursive: true })
    initRepo(repo)
    let primaryDir = other
    const { host, calls } = makeHost({ cwd: other, dirs: [other, repo], registry: [{ path: other, sessionIds: [SESSION_ID] }] })
    host.primaryDirOf = () => primaryDir

    // 先作为附加检出进入：primary=null，不动 cwd。
    await worktreeInto(host, SESSION_ID, { source: repo, name: 'dev' }, exec())
    assert.equal(host.worktreeOf(SESSION_ID).primary, null)
    assert.equal(host.worktreeOf(SESSION_ID).extras.length, 1)
    assert.deepEqual(calls.sets, [])

    // 主目录切到 repo 后再进入同一分支：切 cwd 且从 extras 升到 primary。
    primaryDir = repo
    await worktreeInto(host, SESSION_ID, { source: repo, name: 'dev' }, exec())
    const upgraded = host.worktreeOf(SESSION_ID)
    assert.ok(upgraded.primary !== null)
    assert.equal(sameDir(upgraded.primary.source, repo), true)
    assert.deepEqual(upgraded.extras, [])
    assert.equal(calls.sets.length, 1)

    // 随后 exit 必须把 cwd 切回源目录。
    const left = await worktreeExit(host, SESSION_ID, exec())
    assert.equal(left.moved, true)
    assert.equal(sameDir(calls.sets.at(-1).path, repo), true)
  })
})

test('recordEnter：主目录切换后再进入新主目录时，旧主检出降级保留进 extras', async () => {
  await withRoot('dshwm-wt-demote-', async (root) => {
    const left = join(root, 'left')
    const right = join(root, 'right')
    await mkdir(left, { recursive: true })
    await mkdir(right, { recursive: true })
    initRepo(left)
    initRepo(right)
    let primaryDir = left
    const { host } = makeHost({ cwd: left, dirs: [left, right], registry: [{ path: left, sessionIds: [SESSION_ID] }] })
    host.primaryDirOf = () => primaryDir

    await worktreeInto(host, SESSION_ID, { source: left, name: 'dev' }, exec())
    assert.equal(sameDir(host.worktreeOf(SESSION_ID).primary.source, left), true)

    primaryDir = right
    await worktreeInto(host, SESSION_ID, { source: right, name: 'feature/x' }, exec())
    const updated = host.worktreeOf(SESSION_ID)
    assert.equal(sameDir(updated.primary.source, right), true)
    assert.equal(updated.primary.branch, 'feature/x')
    assert.equal(updated.extras.length, 1, '旧主检出应降级进 extras，不能丢记录')
    assert.equal(sameDir(updated.extras[0].source, left), true)
    assert.equal(updated.extras[0].branch, 'dev')
  })
})

test('worktreeInfo：未进入检出时只有实际 cwd 所在目录标 current，不把非 cwd 的主目录误标成当前', async () => {
  await withRoot('dshwm-wt-info-current-', async (root) => {
    const main = join(root, 'main')
    const side = join(root, 'side')
    await mkdir(main, { recursive: true })
    await mkdir(side, { recursive: true })
    initRepo(main)
    initRepo(side)
    const { host } = makeHost({ cwd: side, dirs: [main, side], registry: [{ path: side, sessionIds: [SESSION_ID] }] })
    const info = await worktreeInfo(host, SESSION_ID)
    assert.equal(info.mainDir, main)
    assert.equal(info.dirs[0].current, false, '主目录不是当前 cwd，不应标当前')
    assert.equal(info.dirs[1].current, true, '当前 cwd 所在目录应标当前')
    assert.equal(info.dirs[0].worktree, null)
    assert.equal(info.dirs[1].worktree, null)
  })
})

test('归档清理：primary 与 extras 指向同一物理检出时按路径去重，不重复删除失败', async () => {
  await withRoot('dshwm-wt-reclaim-dedup-', async (root) => {
    const repo = join(root, 'repo')
    const sub = join(repo, 'sub')
    await mkdir(sub, { recursive: true })
    initRepo(repo)
    const { host, calls } = makeHost({ cwd: sub, dirs: [repo, sub], registry: [{ path: repo, sessionIds: [SESSION_ID] }] })
    await worktreeIntoMany(host, SESSION_ID, { sources: [sub], name: 'fix-login' }, exec())
    await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'fix-login' }, exec())
    const reclaim = await worktreeReclaim(host, SESSION_ID)
    assert.equal(reclaim.status, 'removed')
    assert.equal(existsSync(join(repo, POOL, 'fix-login')), false)
    assert.deepEqual(calls.forgets, [SESSION_ID])
  })
})

test('worktreeExit：多检出合计未提交文件数，纯附加检出多分支完整回报', async () => {
  await withRoot('dshwm-wt-exit-multi-', async (root) => {
    const left = join(root, 'left')
    const right = join(root, 'right')
    const main = join(root, 'main')
    await mkdir(left, { recursive: true })
    await mkdir(right, { recursive: true })
    await mkdir(main, { recursive: true })
    initRepo(left)
    initRepo(right)
    const { host } = makeHost({ cwd: main, dirs: [main, left, right], registry: [{ path: main, sessionIds: [SESSION_ID] }] })
    const tool = createSessionWorktreeTool(host)
    const first = await tool.execute({ source: left, name: 'dev' }, exec())
    const second = await tool.execute({ source: right, name: 'feature/x' }, exec())
    await writeFile(join(first.path, 'a.txt'), 'a', 'utf8')
    await writeFile(join(second.path, 'b.txt'), 'b', 'utf8')
    const leftOut = await tool.execute({ action: 'exit' }, exec())
    assert.match(leftOut.message, /2 条附加检出记录（分支 dev、feature\/x）/)
    assert.match(leftOut.message, /还有 2 个未提交文件/)
  })
})

test('客户端 normalizeWorktreeRecord：兼容旧顶层结构与新 primary=null 结构', () => {
  const legacy = normalizeWorktreeRecord({
    path: 'D:/repo/.worktrees/dev',
    branch: 'dev',
    source: 'D:/repo',
    createdAt: '2026-01-01T00:00:00.000Z',
    extras: [],
  })
  assert.deepEqual(legacy, {
    primary: { path: 'D:/repo/.worktrees/dev', branch: 'dev', source: 'D:/repo' },
    createdAt: '2026-01-01T00:00:00.000Z',
    extras: [],
  })
  const extrasOnly = normalizeWorktreeRecord({
    primary: null,
    createdAt: '',
    extras: [{ path: 'D:/api/.worktrees/fix', branch: 'fix', source: 'D:/api' }],
  })
  assert.equal(extrasOnly.primary, null)
  assert.equal(extrasOnly.extras.length, 1)
  assert.equal(normalizeWorktreeRecord({ primary: null, extras: [] }), null)
  assert.equal(normalizeWorktreeRecord(null), null)
})

test('客户端 normalizeWorktreeInfo：新 Host 的逐目录状态原样保留，旧 Host 缺字段时按记录补齐', () => {
  const record = {
    primary: { path: 'D:/main/.worktrees/dev', branch: 'dev', source: 'D:/main' },
    createdAt: '',
    extras: [{ path: 'D:/api/.worktrees/fix', branch: 'fix', source: 'D:/api' }],
  }
  const baseDirs = [
    { alias: 'main', path: 'D:/main', repo: true, repositoryRoot: 'D:/main', branch: 'release', current: true, kind: 'group', parent: null },
    { alias: 'api', path: 'D:/api', repo: true, repositoryRoot: 'D:/api', branch: 'release', current: true, kind: 'group', parent: null },
    { alias: 'pkg-a', path: 'D:/main/pkg-a', repo: true, repositoryRoot: 'D:/main/pkg-a', branch: 'release', current: false, kind: 'child', parent: 'D:/main' },
    { alias: 'plain', path: 'D:/plain', repo: false, repositoryRoot: null, branch: null, current: false, kind: 'group', parent: null },
  ]
  const expected = [
    { branch: 'dev', role: 'primary' },
    { branch: 'fix', role: 'extra' },
    { branch: 'dev', role: 'follows' },
    null,
  ]

  // 新 Host：逐目录带 worktree（显式 null / 对象）与 mainDir。
  const fresh = normalizeWorktreeInfo({
    sessionId: 's1', profileName: '组', mainDir: 'D:/main', directory: '.worktrees', depth: 2, worktree: record,
    dirs: [
      { ...baseDirs[0], worktree: { branch: 'dev', role: 'primary' } },
      { ...baseDirs[1], worktree: { branch: 'fix', role: 'extra' } },
      { ...baseDirs[2], worktree: { branch: 'dev', role: 'follows' } },
      { ...baseDirs[3], worktree: null },
    ],
  })
  assert.equal(fresh.mainDir, 'D:/main')
  assert.deepEqual(fresh.dirs.map(dir => dir.worktree), expected)

  // 旧 Host：没有 mainDir 与逐目录 worktree，按记录补；子仓库随所属父目录的检出。
  const legacy = normalizeWorktreeInfo({
    sessionId: 's1', profileName: '组', directory: '.worktrees', depth: 2, worktree: record,
    dirs: baseDirs,
  })
  assert.equal(legacy.mainDir, 'D:/main')
  assert.deepEqual(legacy.dirs.map(dir => dir.worktree), expected)
})
