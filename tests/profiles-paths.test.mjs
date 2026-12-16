// 浏览器端路径比较与「工作组包含」判定：尾分隔符、Windows 盘符大小写与分隔符归一、
// POSIX 大小写敏感（反斜杠是普通字符）。这段逻辑决定候选筛选与绑定按钮是否出现，
// 必须与 Host 的 `profileContainsDirectory` 同口径。
import test from 'node:test'
import assert from 'node:assert/strict'
import { insideDirectory as clientInside, profileContainsPath, samePath } from '../src/client/profiles/paths.ts'
import { insideDirectory as hostInside, profileContainsDirectory } from '../src/host/profiles.ts'

test('路径比较：尾分隔符、Windows 盘符大小写与分隔符', () => {
  assert.equal(samePath('D:/', 'd:\\'), true)
  assert.equal(samePath('D:/', 'D:'), false)
  assert.equal(samePath('//SERVER/share/', '\\\\server\\share'), true)
  assert.equal(samePath('D:\\work\\alpha', 'D:\\work\\alpha\\'), true)
  assert.equal(samePath('D:\\Work\\Alpha', 'd:\\work\\alpha'), true)
  assert.equal(samePath('D:/work/alpha', 'D:\\work\\alpha'), true)
  assert.equal(samePath('D:\\work\\alpha', 'D:\\work\\alpha2'), false)
})

test('路径比较：POSIX 大小写敏感，反斜杠是普通字符', () => {
  assert.equal(samePath('/work/a\\', '/work/a'), false)
  assert.equal(samePath('/', ''), false)
  assert.equal(samePath('/work/Alpha', '/work/alpha'), false)
  assert.equal(samePath('/work/a\\b', '/work/a\\B'), false)
})

test('工作组的目录集合的包含判定只看相等，不看子目录', () => {
  const profile = {
    root: 'D:\\work\\alpha',
    extras: [{ alias: 'harness', path: 'D:\\ide\\harness' }],
  }
  assert.equal(profileContainsPath(profile, 'D:\\IDE\\HARNESS'), true)
  assert.equal(profileContainsPath(profile, 'D:\\ide\\harness\\src'), false)
  assert.equal(profileContainsPath(profile, 'D:\\work'), false)
})

test('换区与主目录别名：盘符、UNC、点段和 POSIX 字面反斜杠同 Host 判等', () => {
  for (const [platform, root, target, expected] of [
    ['win32', 'D:/app', 'd:/work/.././App/', true],
    ['win32', 'D:/', 'd:\\', true],
    ['win32', 'D:/', 'D:', false],
    ['win32', '//server/share', '\\\\SERVER\\share\\..\\', true],
    ['win32', '//server/share', '//server/other', false],
    ['linux', '/a', '/a/./', true],
    ['linux', '/a', '/b/../a', true],
    ['linux', '/a', '/a\\', false],
    ['linux', '/a', '/A', false],
  ]) {
    const profile = { root, extras: [] }
    assert.equal(profileContainsDirectory(profile, target, platform), expected, `Host: ${target}`)
    assert.equal(profileContainsPath(profile, target), expected, `Client: ${target}`)
  }
})

test('目录包含判定：子仓库挂回父目录用，与 Host insideDirectory 同口径', () => {
  for (const [platform, candidate, root, expected] of [
    ['win32', 'D:\\main\\pkg-a', 'D:\\main', true],
    ['win32', 'd:/Main/pkg-a', 'D:\\main', true],
    ['win32', 'D:\\main', 'D:\\main', true],
    ['win32', 'D:\\main2', 'D:\\main', false],
    ['win32', 'D:\\main', 'D:\\main\\pkg-a', false],
    ['win32', 'D:\\main\\pkg-a\\vendor\\lib', 'D:\\main', true],
    ['linux', '/work/main/pkg-a', '/work/main', true],
    ['linux', '/work/main2', '/work/main', false],
    ['linux', '/work/main/a\\b', '/work/main', true],
    ['linux', '/work/Main/pkg-a', '/work/main', false],
  ]) {
    assert.equal(hostInside(candidate, root, platform), expected, `Host: ${candidate}`)
    // 浏览器端按路径形状判平台（盘符 / UNC 走 Windows 规则，其余区分大小写），同一批用例同值。
    assert.equal(clientInside(candidate, root), expected, `Client: ${candidate}`)
  }
})
