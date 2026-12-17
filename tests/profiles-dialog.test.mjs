/**
 * 工作组配置对话框的纯草稿模型：草稿构造、目录增删与保存载荷。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  aliasOfPath, buildSavePayload, choiceLabel, draftHasDirectory, draftOf, extrasSummary, newDraft, removeDraftDir,
} from '../src/client/profiles/profiles-dialog-model.ts'

const profile = {
  id: 'ws_1',
  name: '插件开发',
  root: 'D:/work/web',
  rootAlias: 'web',
  extras: [{ alias: 'api', path: 'D:/work/api' }],
}

test('draftOf puts the default root first and preserves extras order', () => {
  assert.deepEqual(draftOf(profile), {
    id: 'ws_1',
    name: '插件开发',
    dirs: [{ alias: 'web', path: 'D:/work/web' }, { alias: 'api', path: 'D:/work/api' }],
    main: 0,
  })
})

test('newDraft prefills the anchor workspace and derives an alias', () => {
  assert.deepEqual(newDraft(null), { name: '', dirs: [{ alias: '', path: '' }], main: 0 })
  assert.deepEqual(newDraft('D:/work/my project'), {
    name: '',
    dirs: [{ alias: 'my-project', path: 'D:/work/my project' }],
    main: 0,
  })
})

test('aliasOfPath takes the last segment and strips whitespace/separators', () => {
  assert.equal(aliasOfPath('D:/work/my project'), 'my-project')
  assert.equal(aliasOfPath('/srv/app/'), 'app')
  assert.equal(aliasOfPath('D:/'), 'D-')
  assert.equal(aliasOfPath('///'), '')
})

test('choiceLabel only adds the title when it differs from the path tail', () => {
  assert.equal(choiceLabel({ path: 'D:/work/web', title: 'web' }), 'D:/work/web')
  assert.equal(choiceLabel({ path: 'D:/work/web', title: '前端' }), '前端 — D:/work/web')
  assert.equal(choiceLabel({ path: 'D:/work/web', title: '  ' }), 'D:/work/web')
})

test('extrasSummary lists aliases or reports none', () => {
  assert.equal(extrasSummary(profile), 'api')
  assert.equal(extrasSummary({ ...profile, extras: [] }), '无附加目录')
})

test('draftHasDirectory ignores empty paths and compares normalized paths', () => {
  const draft = draftOf(profile)
  assert.equal(draftHasDirectory(draft, 'd:/work/web/'), true)
  assert.equal(draftHasDirectory(draft, 'D:/work/missing'), false)
  assert.equal(draftHasDirectory(newDraft(null), ''), false)
})

test('removeDraftDir keeps at least one row and shifts the main marker', () => {
  const draft = draftOf(profile)
  assert.deepEqual(removeDraftDir(draft, 0), {
    id: 'ws_1',
    name: '插件开发',
    dirs: [{ alias: 'api', path: 'D:/work/api' }],
    main: 0,
  })
  assert.equal(removeDraftDir({ name: '', dirs: [{ alias: 'x', path: '/x' }], main: 0 }, 0).dirs.length, 1)
  const three = {
    name: 'g',
    dirs: [{ alias: 'a', path: '/a' }, { alias: 'b', path: '/b' }, { alias: 'c', path: '/c' }],
    main: 2,
  }
  assert.equal(removeDraftDir(three, 0).main, 1)
  const middle = { ...three, main: 1 }
  assert.deepEqual(removeDraftDir(middle, 0), {
    name: 'g',
    dirs: [{ alias: 'b', path: '/b' }, { alias: 'c', path: '/c' }],
    main: 0,
  })
  assert.equal(removeDraftDir(three, 2).main, 1)
})

test('buildSavePayload maps the marked row to root and the rest to extras', () => {
  const draft = {
    id: 'ws_1',
    name: '插件开发',
    dirs: [
      { alias: 'web', path: 'D:/work/web' },
      { alias: 'api', path: 'D:/work/api' },
      { alias: 'docs', path: 'D:/work/docs' },
    ],
    main: 1,
  }
  assert.deepEqual(buildSavePayload(draft, true), {
    action: 'save',
    acknowledgeUnbind: true,
    profile: {
      id: 'ws_1',
      name: '插件开发',
      root: 'D:/work/api',
      rootAlias: 'api',
      extras: [
        { alias: 'web', path: 'D:/work/web' },
        { alias: 'docs', path: 'D:/work/docs' },
      ],
    },
  })
  const created = buildSavePayload(newDraft('/x/y'), false)
  assert.deepEqual(created.profile, {
    name: '',
    root: '/x/y',
    rootAlias: 'y',
    extras: [],
  })
  assert.equal('id' in created.profile, false)
})
