import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_WORKTREE,
  isValidWorktreeDirectory,
  normalizeWorktree,
  normalizeWorktreeDirectory,
  worktreeDraftDiffers,
} from '../src/worktree-config.ts'

test('默认池目录 .worktrees（复数：一个池，每条分支一个检出）、深度 3', () => {
  assert.deepEqual(DEFAULT_WORKTREE, { directory: '.worktrees', depth: 3 })
})

test('目录归一化：相对路径、去 ./ 与尾斜杠；绝对路径与 .. 退回默认', () => {
  assert.equal(normalizeWorktreeDirectory('.worktrees'), '.worktrees')
  assert.equal(normalizeWorktreeDirectory('.worktrees/'), '.worktrees')
  assert.equal(normalizeWorktreeDirectory('./.wt\\x'), '.wt/x')
  assert.equal(normalizeWorktreeDirectory(''), '.worktrees')
  assert.equal(normalizeWorktreeDirectory('/abs'), '.worktrees')
  assert.equal(normalizeWorktreeDirectory('C:/x'), '.worktrees')
  assert.equal(normalizeWorktreeDirectory('a//b'), '.worktrees')
  assert.equal(normalizeWorktreeDirectory('../x'), '.worktrees')
  assert.equal(isValidWorktreeDirectory('.worktrees'), true)
  assert.equal(isValidWorktreeDirectory('../x'), false)
})

test('深度夹在 0–6，坏值退回默认', () => {
  assert.equal(normalizeWorktree({ depth: 9 }).depth, 6)
  assert.equal(normalizeWorktree({ depth: -1 }).depth, 0)
  assert.equal(normalizeWorktree({ depth: 2.5 }).depth, 3)
  assert.equal(normalizeWorktree({}).directory, '.worktrees')
  assert.deepEqual(normalizeWorktree({ directory: '.wt', depth: 1 }), { directory: '.wt', depth: 1 })
})

test('表单草稿差异', () => {
  assert.equal(worktreeDraftDiffers({ directory: '.worktrees', depth: '3' }, DEFAULT_WORKTREE), false)
  assert.equal(worktreeDraftDiffers({ directory: '.wt', depth: '3' }, DEFAULT_WORKTREE), true)
  assert.equal(worktreeDraftDiffers({ directory: '.worktrees', depth: '2' }, DEFAULT_WORKTREE), true)
})
