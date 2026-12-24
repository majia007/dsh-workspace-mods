// Git 工作树对话框纯展示模型：子仓库归属到最深包含组目录，以及选出最深的未检出当前源目录。
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSections, currentSourceView } from '../src/client/profiles/worktree-dialog-model.ts'

function dir(path, extra = {}) {
  return {
    alias: null, path, repo: true, repositoryRoot: path, branch: 'main',
    current: false, worktree: null, kind: 'group', parent: null, ...extra,
  }
}

test('buildSections 将子仓库挂回最深的包含组目录', () => {
  const root = dir('/repos/app', { alias: 'app' })
  const child = dir('/repos/app/packages/api', { alias: 'packages/api', kind: 'child', parent: '/repos/app/packages' })
  const nestedGroup = dir('/repos/app/packages', { alias: 'pkg' })
  const nestedChild = dir('/repos/app/packages/api/sub', { alias: 'packages/api/sub', kind: 'child', parent: '/repos/app/packages/api' })
  const other = dir('/repos/web', { alias: 'web' })

  const sections = buildSections([root, child, nestedGroup, nestedChild, other])
  assert.deepEqual(sections.map(s => s.group.path), ['/repos/app', '/repos/app/packages', '/repos/web'])
  assert.deepEqual(sections[0].children, [])
  assert.deepEqual(sections[1].children.map(i => i.path), ['/repos/app/packages/api', '/repos/app/packages/api/sub'])
  assert.deepEqual(sections[2].children, [])
})

test('currentSourceView 选出最深且未建检出的当前源目录', () => {
  const outer = dir('/repos/app', { current: true })
  const inner = dir('/repos/app/sub', { current: true })
  const withCheckout = dir('/repos/app/sub/other', { current: true, worktree: { branch: 'fix', role: 'extra' } })
  assert.equal(currentSourceView([outer, inner, withCheckout])?.path, '/repos/app/sub')
  assert.equal(currentSourceView([withCheckout]), undefined)
})
