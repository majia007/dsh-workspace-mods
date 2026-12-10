// 浏览器端路径比较与「工作组包含」判定：尾分隔符、Windows 盘符大小写与分隔符归一、
// POSIX 大小写敏感（反斜杠是普通字符）。这段逻辑决定候选筛选与绑定按钮是否出现，
// 必须与 Host 的 `profileContainsDirectory` 同口径。
import test from 'node:test'
import assert from 'node:assert/strict'
import { profileContainsPath, samePath } from '../src/client/profiles/paths.ts'

test('路径比较：尾分隔符、Windows 盘符大小写与分隔符', () => {
  assert.equal(samePath('D:\\work\\alpha', 'D:\\work\\alpha\\'), true)
  assert.equal(samePath('D:\\Work\\Alpha', 'd:\\work\\alpha'), true)
  assert.equal(samePath('D:/work/alpha', 'D:\\work\\alpha'), true)
  assert.equal(samePath('D:\\work\\alpha', 'D:\\work\\alpha2'), false)
})

test('路径比较：POSIX 大小写敏感，反斜杠是普通字符', () => {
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
