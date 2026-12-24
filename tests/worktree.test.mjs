// worktree 真实 git 集成测试与纯工具函数：分支名编码与历史命名兼容、缺分支零副作用、
// 池外检出拒绝、删目录重建、递归子仓库深度 2 vs 3、归档脏检查 + 由深到浅清理并保留分支、
// 主目录 vs 附加目录角色升降级、同源换分支拒绝与 node_modules 一次性提示。
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  checkoutDirectoryName, describeGitFailure, worktreeExit, worktreeInfo,
  worktreeInto, worktreeIntoMany, worktreeReclaim,
} from '../src/host/worktree.ts'
import { createSessionWorktreeTool } from '../src/host/session-worktree.ts'

const SESSION_ID = 's-1'
const POOL = '.worktrees'
const PRE_BRANCHES = [
  'dev', 'dev2', 'fix-login', 'wt-1', 'wt-ok', 'wt-archive',
  'wt-dirty', 'wt-shared', 'wt-recreate', 'feature/x', 'a%b', 'other-branch',
]

function git(cwd, args, input) {
  return execFileSync(
    'git',
    ['-c', 'user.name=dsh', '-c', 'user.email=dsh@example.com', '-C', cwd, ...args],
    { encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], input },
  ).trim()
}

/** 共享模板仓：只初始化一次，每个测试目录直接 cp 克隆，省去几十次 git init/commit 开销。 */
const TEMPLATE_ROOT = await mkdtemp(join(tmpdir(), 'dshwm-wt-tpl-'))
const TEMPLATE_REPO = join(TEMPLATE_ROOT, 'repo')
execFileSync('git', ['init', '-q', TEMPLATE_REPO], { stdio: 'ignore' })
git(TEMPLATE_REPO, ['commit', '-q', '--allow-empty', '-m', 'init'])
const TEMPLATE_HEAD = git(TEMPLATE_REPO, ['rev-parse', 'HEAD'])
git(TEMPLATE_REPO, ['update-ref', '--stdin'], `${PRE_BRANCHES.map(b => `create refs/heads/${b} ${TEMPLATE_HEAD}`).join('\n')}\n`)
test.after(() => rm(TEMPLATE_ROOT, { recursive: true, force: true }))

async function initRepo(directory) {
  await mkdir(directory, { recursive: true })
  await cp(TEMPLATE_REPO, directory, { recursive: true })
}

const sameDir = (a, b) => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()

async function withRoot(prefix, run) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  try { await run(root) } finally { await rm(root, { recursive: true, force: true }) }
}

function makeHost(options = {}) {
  const calls = { sets: [], refreshes: [], records: [], forgets: [] }
  const records = new Map()
  const cwd = options.cwd ?? 'D:/repo'
  const live = { status: options.status ?? 'idle' }
  const services = {
    workingDirectory: {
      get: () => cwd,
      async set(agent, path) { calls.sets.push({ agent, path }); return path },
    },
    agents: {
      get: id => ({ session: { id, header: { cwd } }, get status() { return live.status } }),
    },
  }
  const host = {
    get: name => services[name],
    groupDirsOf: () => options.dirs,
    groupEntriesOf: () => (options.dirs ?? []).map((path, index) => ({ alias: `dir${index}`, path })),
    groupNameOf: () => (options.dirs === undefined ? undefined : '组一'),
    primaryDirOf: () => options.primaryDir ?? options.dirs?.[0] ?? cwd,
    cwdOf: () => cwd,
    refresh: session => { calls.refreshes.push(session) },
    worktreeOf: sessionId => options.worktree ?? records.get(sessionId),
    worktreeOwnersOf: (path) => {
      if (options.ownersOf !== undefined) return options.ownersOf(path)
      return options.owners ?? [...records]
        .filter(([, rec]) => [...(rec.primary === null ? [] : [rec.primary]), ...rec.extras].some(e => sameDir(e.path, path)))
        .map(([sessionId]) => sessionId)
    },
    recordWorktree: (sessionId, record) => { records.set(sessionId, record); calls.records.push({ sessionId, record }) },
    forgetWorktree: (sessionId) => { records.delete(sessionId); calls.forgets.push(sessionId) },
    worktreeDirectoryOf: () => POOL,
    worktreeDepthOf: () => options.depth ?? 3,
  }
  return { host, calls, live }
}

const caller = { session: { id: SESSION_ID, header: { cwd: 'D:/repo' } } }
const exec = (agent = caller) => ({ agent, signal: undefined })

test('纯工具函数：checkoutDirectoryName 编码规则与 describeGitFailure 错误摘要', () => {
  assert.equal(checkoutDirectoryName('dev/ID-小元'), 'dev%2FID-小元')
  assert.equal(checkoutDirectoryName('a%b:c*d?e'), 'a%25b%3Ac%2Ad%3Fe')
  assert.equal(checkoutDirectoryName('CON'), '~CON')
  assert.equal(checkoutDirectoryName('nul.txt'), '~nul.txt')
  assert.equal(checkoutDirectoryName('trail.'), 'trail%2E')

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
  assert.match(summary, /error 3 处/)
  assert.match(summary, /Windows 路径超 260/)
  assert.doesNotMatch(summary, /Updating files|warning:/)

  const killed = Object.assign(new Error('Command failed: git reset --hard'), { killed: true })
  assert.match(describeGitFailure(killed), /超时或被杀/)
})

test('主目录 vs 附加目录角色、升降级、同源换分支拒绝、相对路径与组外源拒绝', async () => {
  await withRoot('dshwm-wt-roles-', async (root) => {
    const left = join(root, 'left')
    const right = join(root, 'right')
    await initRepo(left)
    await initRepo(right)

    // 组外源与相对路径拒绝
    const guard = makeHost({ cwd: left, dirs: [left, right] })
    await assert.rejects(worktreeInto(guard.host, SESSION_ID, { source: root, name: 'dev' }, exec()), e => e.code === 'WORKTREE_SOURCE_NOT_IN_GROUP')
    await assert.rejects(worktreeInto(guard.host, SESSION_ID, { source: '.', name: 'dev' }, exec()), e => e.code === 'WORKTREE_SOURCE_NOT_IN_GROUP')

    // 主目录切 cwd，附加目录只登记不切 cwd；不同源可不同分支，同源重入幂等，同源换分支拒绝
    let primaryDir = left
    const { host, calls } = makeHost({ cwd: left, dirs: [left, right] })
    host.primaryDirOf = () => primaryDir
    const tool = createSessionWorktreeTool(host)

    const pEnter = await tool.execute({ source: left, name: 'dev' }, exec())
    assert.equal(pEnter.action, 'enter')
    assert.equal(calls.sets.length, 1)

    await tool.execute({ source: right, name: 'feature/x' }, exec())
    assert.equal(calls.sets.length, 1, '附加检出不动 cwd')
    await tool.execute({ source: right, name: 'feature/x' }, exec())
    assert.equal(host.worktreeOf(SESSION_ID).extras.length, 1, '同源同分支重入幂等')

    await assert.rejects(tool.execute({ source: right, name: 'dev2' }, exec()), e => e.code === 'WORKTREE_ALREADY_IN')
    await assert.rejects(tool.execute({ source: left, name: 'other-branch' }, exec()), e => e.code === 'WORKTREE_ALREADY_IN')
    await assert.rejects(tool.execute({ source: left }, exec()), e => e.code === 'SESSION_WORKTREE_INVALID_ARGS')

    // 主目录切换到 right 后进入 right：旧主检出 left 降级保留进 extras，right 升级为主检出
    primaryDir = right
    await worktreeInto(host, SESSION_ID, { source: right, name: 'feature/x' }, exec())
    const upgraded = host.worktreeOf(SESSION_ID)
    assert.equal(sameDir(upgraded.primary.source, right), true)
    assert.equal(upgraded.extras.length, 1)
    assert.equal(sameDir(upgraded.extras[0].source, left), true)

    // 退出切回源目录并统计脏文件
    await writeFile(join(upgraded.primary.path, 'dirty.txt'), 'x')
    await writeFile(join(upgraded.extras[0].path, '中文 文件.txt'), 'x')
    const leftOut = await worktreeExit(host, SESSION_ID, exec())
    assert.equal(leftOut.moved, true)
    assert.equal(sameDir(leftOut.path, right), true)
    assert.equal(leftOut.dirty, 2)
  })
})

test('分支预检与边界：缺分支零副作用、预编码名拒绝、池外已有检出拒绝、等待期间主目录变化重判', async () => {
  await withRoot('dshwm-wt-guards-', async (root) => {
    const repo = join(root, 'repo')
    const other = join(root, 'other')
    await initRepo(repo)
    await mkdir(other, { recursive: true })

    const { host, calls } = makeHost({ cwd: repo, dirs: [repo] })
    // 缺分支零副作用
    await assert.rejects(
      worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'no-such-branch' }, exec()),
      e => e.code === 'WORKTREE_BRANCH_NOT_FOUND',
    )
    assert.equal(existsSync(join(repo, POOL)), false)
    assert.deepEqual(calls.records, [])
    assert.deepEqual(calls.sets, [])

    // 疑似已 URL 编码名与非法分支名拒绝
    await assert.rejects(worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'feature%2Fx' }, exec()), e => e.code === 'WORKTREE_INVALID_BRANCH')
    await assert.rejects(worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'bad..name' }, exec()), e => e.code === 'WORKTREE_INVALID_BRANCH')

    // 已有检出在池外拒绝
    const sibling = join(root, 'repo-outside')
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', sibling, 'dev'], { stdio: 'ignore' })
    await assert.rejects(
      worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'dev' }, exec()),
      e => e.code === 'WORKTREE_CHECKOUT_OUTSIDE_POOL',
    )

    // 建检出期间解绑/移出源目录：重判后不切 cwd、不写记录
    let dirs = [repo, other]
    const raced = makeHost({
      cwd: other,
      ownersOf: () => { dirs = [other]; return [] },
    })
    raced.host.primaryDirOf = () => dirs[0]
    raced.host.groupDirsOf = () => dirs
    await assert.rejects(worktreeInto(raced.host, SESSION_ID, { name: 'wt-ok' }, exec()), e => e.code === 'WORKTREE_SOURCE_NOT_IN_GROUP')
    assert.deepEqual(raced.calls.sets, [])
    assert.deepEqual(raced.calls.records, [])
  })
})

test('分支编码、历史命名兼容、删目录后重建与 node_modules 一次性提示', async () => {
  await withRoot('dshwm-wt-compat-', async (root) => {
    const repo = join(root, 'repo')
    await initRepo(repo)
    await writeFile(join(repo, 'package.json'), '{"name":"demo"}\n')
    git(repo, ['add', 'package.json'])
    git(repo, ['commit', '-q', '-m', 'add pkg'])
    git(repo, ['branch', 'with-pkg'])

    const { host } = makeHost({ cwd: repo, dirs: [repo] })
    // 新建缺 node_modules 提示一次；重入不重复提示
    const first = await worktreeInto(host, SESSION_ID, { source: repo, name: 'with-pkg' }, exec())
    assert.ok(first.warnings.some(w => /node_modules/.test(w)))
    const second = await worktreeInto(host, SESSION_ID, { source: repo, name: 'with-pkg' }, exec())
    assert.equal(second.warnings.some(w => /node_modules/.test(w)), false)

    // 删掉检出目录后重建（先清悬空登记）
    await rm(first.entered.path, { recursive: true, force: true })
    const recreated = await worktreeInto(host, SESSION_ID, { source: repo, name: 'with-pkg' }, exec())
    assert.equal(sameDir(recreated.entered.path, first.entered.path), true)
    assert.equal(existsSync(join(recreated.entered.path, '.git')), true)
    await worktreeExit(host, SESSION_ID, exec())

    // / 与 % 编码成单段，再进入切回同一目录
    const slash = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'feature/x' }, exec())
    assert.equal(sameDir(slash.primary.path, join(repo, POOL, 'feature%2Fx')), true)
    await worktreeExit(host, SESSION_ID, exec())
    const pct = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: 'a%b' }, exec())
    assert.equal(sameDir(pct.primary.path, join(repo, POOL, 'a%25b')), true)
    await worktreeExit(host, SESSION_ID, exec())

    // 池内旧版本整段 encodeURIComponent 命名识别为已有检出，不报池外
    const branch = 'feature/小元'
    git(repo, ['branch', branch])
    const legacy = join(repo, POOL, encodeURIComponent(branch))
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', legacy, branch], { stdio: 'ignore' })
    const reused = await worktreeIntoMany(host, SESSION_ID, { sources: [repo], name: branch }, exec())
    assert.equal(sameDir(reused.primary.path, legacy), true)
  })
})

test('递归子仓库：深度 3 vs 2、同仓多目录去重、父子重叠拒绝、子仓缺分支带定位失败、worktreeInfo 角色', async () => {
  await withRoot('dshwm-wt-subrepos-', async (root) => {
    const parent = join(root, 'parent')
    const subDir = join(parent, 'packages', 'web')
    const deepRepo = join(parent, 'a', 'b', 'lib')
    const missingBranchChild = join(parent, 'pkg-no-dev')
    await initRepo(parent)
    await mkdir(subDir, { recursive: true })
    await initRepo(deepRepo)
    await initRepo(missingBranchChild)
    git(missingBranchChild, ['branch', '-D', 'dev'])

    // 父子独立仓库同时选中 -> 拒绝重叠
    const overlap = makeHost({ cwd: parent, dirs: [parent, missingBranchChild] })
    await assert.rejects(
      worktreeIntoMany(overlap.host, SESSION_ID, { sources: [parent, missingBranchChild], name: 'dev' }, exec()),
      e => e.code === 'WORKTREE_OVERLAP',
    )

    // 深度 3 检出第 3 层子仓；子仓缺同名分支只进 failures 且带定位，父检出照常；同仓子目录自动去重
    const { host } = makeHost({ cwd: parent, dirs: [parent, subDir], depth: 3 })
    const res = await worktreeIntoMany(host, SESSION_ID, { sources: [parent, subDir], name: 'dev' }, exec())
    assert.equal(sameDir(res.primary.source, parent), true)
    assert.deepEqual(res.extras, [])
    assert.equal(existsSync(join(res.primary.path, 'a', 'b', 'lib', '.git')), true)
    assert.equal(res.failures.length, 1)
    assert.ok(res.failures[0].message.includes(missingBranchChild) && res.failures[0].message.includes(parent))

    // worktreeInfo：子仓库在检出时标 follows
    const info = await worktreeInfo(host, SESSION_ID)
    assert.deepEqual(info.dirs.find(d => d.alias === 'dir0')?.worktree, { branch: 'dev', role: 'primary' })
    assert.deepEqual(info.dirs.find(d => d.alias === 'a/b/lib')?.worktree, { branch: 'dev', role: 'follows' })

    // 深度 2 不检出第 3 层子仓
    const shallow = makeHost({ cwd: parent, dirs: [parent], depth: 2 })
    const sRes = await worktreeIntoMany(shallow.host, SESSION_ID, { sources: [parent], name: 'dev2' }, exec())
    assert.equal(existsSync(join(sRes.primary.path, 'a', 'b', 'lib', '.git')), false)
  })
})

test('归档清理：脏检出/他会话引用保留；嵌套多仓与附加检出由深到浅删清并保留分支，同物理路径去重', async () => {
  await withRoot('dshwm-wt-reclaim-', async (root) => {
    const parent = join(root, 'parent')
    const pkg = join(parent, 'pkg-a')
    const lib = join(pkg, 'vendor', 'lib-b')
    const named = join(parent, '插件')
    const right = join(root, 'right')
    const tools = join(right, 'tools')
    for (const dir of [parent, pkg, lib, named, right, tools]) await initRepo(dir)

    // 1) 嵌套子仓脏 -> 整体保留
    const dirtyHost = makeHost({ cwd: parent, dirs: [parent, right] })
    const built = await worktreeIntoMany(dirtyHost.host, SESSION_ID, { sources: [], name: 'wt-dirty' }, exec())
    await writeFile(join(built.primary.path, 'pkg-a', 'dirty.txt'), 'x')
    assert.equal((await worktreeReclaim(dirtyHost.host, SESSION_ID)).status, 'retained')
    assert.equal(existsSync(built.primary.path), true)

    // 2) 清理脏文件但被他会话引用（含附加检出）-> 保留
    await rm(join(built.primary.path, 'pkg-a', 'dirty.txt'))
    const sharedHost = makeHost({
      cwd: parent,
      dirs: [parent, right],
      worktree: dirtyHost.host.worktreeOf(SESSION_ID),
      ownersOf: p => (sameDir(p, built.extras[0].path) ? ['s-other'] : []),
    })
    const sharedRes = await worktreeReclaim(sharedHost.host, SESSION_ID)
    assert.equal(sharedRes.status, 'retained')
    assert.match(sharedRes.reason ?? '', /s-other/)

    // 3) 干净且无他会话引用 -> 由深到浅全部删除（含中文目录与附加检出子仓），所有分支保留
    const cleanRes = await worktreeReclaim(dirtyHost.host, SESSION_ID)
    assert.equal(cleanRes.status, 'removed')
    assert.equal(existsSync(built.primary.path), false)
    assert.equal(existsSync(built.extras[0].path), false)
    for (const repo of [parent, pkg, lib, named, right, tools]) {
      assert.equal(git(repo, ['worktree', 'list']).split('\n').filter(Boolean).length, 1)
      assert.match(git(repo, ['branch', '--list', 'wt-dirty']), /wt-dirty/)
    }
    assert.equal((await worktreeReclaim(dirtyHost.host, SESSION_ID)).status, 'skipped')

    // 4) primary 与 extras 指向同一物理检出时按路径去重，不重复删除失败
    const sub = join(parent, 'sub')
    await mkdir(sub, { recursive: true })
    const dedupHost = makeHost({ cwd: sub, dirs: [parent, sub] })
    await worktreeIntoMany(dedupHost.host, SESSION_ID, { sources: [sub], name: 'wt-archive' }, exec())
    await worktreeIntoMany(dedupHost.host, SESSION_ID, { sources: [parent], name: 'wt-archive' }, exec())
    assert.equal((await worktreeReclaim(dedupHost.host, SESSION_ID)).status, 'removed')
    assert.equal(existsSync(join(parent, POOL, 'wt-archive')), false)
  })
})
