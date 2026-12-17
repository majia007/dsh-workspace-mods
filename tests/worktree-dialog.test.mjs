/**
 * Git 工作树对话框的纯展示模型：目录分组、别名回退、摘要与动态提示文案。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSections, checkoutPathOf, currentSourceView, dirLabel, lastSegment, sourceLabel, worktreeCtaLabel, worktreeNote,
} from '../src/client/profiles/worktree-dialog-model.ts'

function dir(path, extra = {}) {
  const segments = path.split(/[\\/]+/).filter(Boolean)
  return {
    alias: null,
    path,
    repo: true,
    repositoryRoot: path,
    branch: 'main',
    current: false,
    worktree: null,
    kind: 'group',
    parent: null,
    ...extra,
  }
}

test('dirLabel prefers the alias and falls back to the last path segment', () => {
  assert.equal(dirLabel(dir('/repos/web', { alias: 'web' })), 'web')
  assert.equal(dirLabel(dir('/repos/web', { alias: '' })), 'web')
  assert.equal(dirLabel(dir('/repos/web/')), 'web')
  assert.equal(lastSegment('/'), '/')
})

test('buildSections attaches children under the deepest containing group directory', () => {
  const root = dir('/repos/app', { alias: 'app' })
  const child = dir('/repos/app/packages/api', {
    alias: 'packages/api', kind: 'child', parent: '/repos/app/packages',
  })
  const nestedGroup = dir('/repos/app/packages', { alias: 'pkg' })
  const nestedChild = dir('/repos/app/packages/api/sub', {
    alias: 'packages/api/sub', kind: 'child', parent: '/repos/app/packages/api',
  })
  const other = dir('/repos/web', { alias: 'web' })
  const sections = buildSections([root, child, nestedGroup, nestedChild, other])
  assert.deepEqual(sections.map(section => section.group.path), ['/repos/app', '/repos/app/packages', '/repos/web'])
  // 两个组目录都包含子仓库时挂回更深的那一个。
  assert.deepEqual(sections[0].children.map(item => item.path), [])
  assert.deepEqual(
    sections[1].children.map(item => item.path),
    ['/repos/app/packages/api', '/repos/app/packages/api/sub'],
  )
  assert.deepEqual(sections[2].children, [])
})

test('sourceLabel and checkoutPathOf resolve through the info view', () => {
  const web = dir('/repos/web', { alias: 'web' })
  const info = {
    sessionId: 's1',
    profileName: 'group',
    mainDir: '/repos/web',
    directory: '.worktrees',
    depth: 3,
    worktree: {
      primary: { path: '/repos/web/.worktrees/fix', branch: 'fix', source: '/repos/web' },
      createdAt: '2026-01-01T00:00:00.000Z',
      extras: [],
    },
    dirs: [web],
  }
  assert.equal(sourceLabel(info, '/repos/web'), 'web')
  assert.equal(sourceLabel(info, '/repos/unknown/api'), 'api')
  assert.equal(sourceLabel(null, '/repos/web'), 'web')
  assert.equal(checkoutPathOf(info, web), '/repos/web/.worktrees/fix')
  assert.equal(checkoutPathOf(null, web), undefined)
})

test('currentSourceView picks the deepest current source directory without a checkout', () => {
  const outer = dir('/repos/app', { current: true })
  const inner = dir('/repos/app/sub', { current: true })
  const withCheckout = dir('/repos/app/sub/other', { current: true, worktree: { branch: 'fix', role: 'extra' } })
  assert.equal(currentSourceView([outer, inner, withCheckout])?.path, '/repos/app/sub')
  assert.equal(currentSourceView([withCheckout]), undefined)
})

test('worktreeNote covers empty, main-selected, primary, and add-only cases', () => {
  const info = {
    sessionId: 's1',
    profileName: 'group',
    mainDir: '/repos/web',
    directory: '.worktrees',
    depth: 3,
    worktree: null,
    dirs: [dir('/repos/web', { alias: 'web' })],
  }
  const primary = { path: '/repos/web/.worktrees/fix', branch: 'fix', source: '/repos/web' }
  assert.deepEqual(
    worktreeNote({
      selectedCount: 0, info, checkoutsCount: 0, primary: null, mainAlias: 'web', mainSelected: false,
      currentSourceAlias: null,
    }),
    { muted: true, text: '选择要创建或进入工作树的目录；可以多选。' },
  )
  assert.match(
    worktreeNote({
      selectedCount: 0, info, checkoutsCount: 1, primary, mainAlias: 'web', mainSelected: false,
      currentSourceAlias: null,
    }).text,
    /请先退出工作树/,
  )
  assert.match(
    worktreeNote({
      selectedCount: 0, info, checkoutsCount: 1, primary: null, mainAlias: 'web', mainSelected: false,
      currentSourceAlias: null,
    }).text,
    /请先清除检出记录/,
  )
  assert.match(
    worktreeNote({
      selectedCount: 1, info, checkoutsCount: 0, primary: null, mainAlias: 'web', mainSelected: true,
      currentSourceAlias: null,
    }).text,
    /将切换会话工作目录/,
  )
  assert.match(
    worktreeNote({
      selectedCount: 1, info, checkoutsCount: 1, primary, mainAlias: 'web', mainSelected: false,
      currentSourceAlias: null,
    }).text,
    /会话工作目录仍是 web 的工作树 fix/,
  )
  assert.equal(
    worktreeNote({
      selectedCount: 1, info, checkoutsCount: 0, primary: null, mainAlias: null, mainSelected: false,
      currentSourceAlias: null,
    }).text,
    '只有会话主目录的检出会切换工作目录，其余所选目录登记为附加检出。',
  )
  assert.match(
    worktreeNote({
      selectedCount: 1, info, checkoutsCount: 0, primary: null, mainAlias: 'web', mainSelected: false,
      currentSourceAlias: null,
    }).text,
    /会话工作目录不变/,
  )
  assert.match(
    worktreeNote({
      selectedCount: 1, info, checkoutsCount: 0, primary: null, mainAlias: 'web', mainSelected: false,
      currentSourceAlias: 'web',
    }).text,
    /保持在 web 源目录/,
  )
})

test('worktreeCtaLabel reflects pending intent and multi-selection count', () => {
  assert.equal(worktreeCtaLabel(false, 0), '下一条消息时创建工作树')
  assert.equal(worktreeCtaLabel(false, 1), '下一条消息时创建工作树')
  assert.equal(worktreeCtaLabel(false, 3), '下一条消息时创建 3 个工作树')
  assert.equal(worktreeCtaLabel(true, 3), '更新记录（下一条消息生效）')
})
