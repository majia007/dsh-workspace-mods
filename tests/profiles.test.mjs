// 工作组配置的纯逻辑：路径包含与同目录判定、会话解析（只认显式绑定）、输入校验、
// 状态归一化（含 v1 迁移）与增删改。直读 src（Node 类型擦除），不依赖构建产物。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bindSession, defaultProfileState, insideDirectory, normalizeProfileInput, normalizeProfileState,
  profileContainsDirectory, profileDirectories, removeProfile, resolveProfile, upsertProfile,
} from '../src/host/profiles.ts'

const WIN = 'win32'

function profile(over = {}) {
  return { id: 'p1', name: '一号', root: 'D:\\work\\alpha', rootAlias: 'alpha', extras: [], ...over }
}

function state(over = {}) {
  return { version: 3, profiles: [], sessions: {}, worktrees: {}, ...over }
}

test('路径包含：同路径、子目录、前缀陷阱与大小写', () => {
  assert.equal(insideDirectory('D:\\work\\alpha', 'D:\\work\\alpha', WIN), true)
  assert.equal(insideDirectory('D:\\work\\alpha\\src', 'D:\\work\\alpha', WIN), true)
  assert.equal(insideDirectory('D:\\work\\alpha\\src', 'D:\\work\\alpha\\', WIN), true)
  // 前缀相同但不是层级关系
  assert.equal(insideDirectory('D:\\work\\alphabet', 'D:\\work\\alpha', WIN), false)
  // Windows 大小写不敏感
  assert.equal(insideDirectory('d:\\WORK\\ALPHA\\src', 'D:\\work\\alpha', WIN), true)
  // 越过盘符
  assert.equal(insideDirectory('E:\\work\\alpha', 'D:\\work\\alpha', WIN), false)
})

test('目录集合：主目录在前，包含判定按目录相等而不是包含于其下', () => {
  const own = profile({ extras: [{ alias: 'ide', path: 'D:\\ide\\harness' }] })
  assert.deepEqual(profileDirectories(own), ['D:\\work\\alpha', 'D:\\ide\\harness'])
  // 主目录、附加目录都算包含；子目录不算——它是独立的工作区
  assert.equal(profileContainsDirectory(own, 'D:\\work\\alpha', WIN), true)
  assert.equal(profileContainsDirectory(own, 'D:\\ide\\harness', WIN), true)
  assert.equal(profileContainsDirectory(own, 'D:\\ide\\harness\\packages', WIN), false)
  // Windows 大小写不敏感
  assert.equal(profileContainsDirectory(own, 'd:\\WORK\\alpha', WIN), true)
})

test('解析：只认显式绑定，目录相同不会自动归属', () => {
  const current = state({ profiles: [profile()], sessions: { s1: { profileId: 'p1' } } })
  assert.equal(resolveProfile(current, 's1')?.id, 'p1')
  // 同一主目录下没有绑定的会话不注入任何东西——两个工作组共用主目录时目录匹配只能挑一个
  assert.equal(resolveProfile(current, 's2'), undefined)
  assert.equal(resolveProfile(current, undefined), undefined)
})

test('解析：绑定指向已删除的配置时视为未绑定', () => {
  const current = state({ profiles: [profile()], sessions: { s1: { profileId: 'gone' } } })
  assert.equal(resolveProfile(current, 's1'), undefined)
})

test('校验：拒绝相对默认主目录、坏别名、重复别名与重复目录', () => {
  const relative = normalizeProfileInput({ name: 'x', root: 'relative\\dir', extras: [] }, WIN)
  assert.equal(relative.ok, false)
  assert.match(relative.error, /默认主目录必须是绝对路径/)
  assert.equal(normalizeProfileInput({ name: 'x', root: '' }, WIN).error, '默认主目录不能为空')
  assert.match(normalizeProfileInput({ name: 'x', root: 'D:/a', rootAlias: 'a/b' }, WIN).error, /默认主目录别名/)

  const nativeDrive = normalizeProfileInput({ name: 'x', root: 'D:work', extras: [] }, WIN)
  assert.equal(nativeDrive.ok, false)

  const emptyAlias = normalizeProfileInput({ name: 'x', root: 'D:\\a', extras: [{ alias: ' ', path: 'D:\\b' }] }, WIN)
  assert.equal(emptyAlias.ok, false)

  const slashAlias = normalizeProfileInput({ name: 'x', root: 'D:\\a', extras: [{ alias: 'a/b', path: 'D:\\b' }] }, WIN)
  assert.equal(slashAlias.ok, false)

  const duplicateAlias = normalizeProfileInput({
    name: 'x', root: 'D:\\a', rootAlias: 'main', extras: [{ alias: 'a', path: 'D:\\b' }, { alias: 'a', path: 'D:\\c' }],
  }, WIN)
  assert.equal(duplicateAlias.ok, false)
  assert.match(duplicateAlias.error, /别名重复/)

  // 主目录别名与附加目录撞名同样不行：别名是模型认目录的唯一标识
  const rootClash = normalizeProfileInput({
    name: 'x', root: 'D:\\a', rootAlias: 'a', extras: [{ alias: 'a', path: 'D:\\b' }],
  }, WIN)
  assert.equal(rootClash.ok, false)
  assert.match(rootClash.error, /别名重复/)

  const duplicatePath = normalizeProfileInput({
    name: 'x', root: 'D:\\a', rootAlias: 'main', extras: [{ alias: 'b', path: 'D:\\a\\' }],
  }, WIN)
  assert.equal(duplicatePath.ok, false)
  assert.match(duplicatePath.error, /目录重复/)
})

test('校验：名称与路径去空白，缺少 id 时生成，缺少主目录别名时按尾段补', () => {
  const result = normalizeProfileInput({
    name: '  插件开发  ', root: '  D:\\work\\alpha  ', rootAlias: '  alpha  ',
    extras: [{ alias: '  harness ', path: '  D:\\ide\\ds  ' }],
  }, WIN)
  assert.equal(result.ok, true)
  assert.equal(result.profile.name, '插件开发')
  assert.equal(result.profile.root, 'D:\\work\\alpha')
  assert.equal(result.profile.rootAlias, 'alpha')
  assert.equal(result.profile.extras[0].alias, 'harness')
  assert.equal(result.profile.extras[0].path, 'D:\\ide\\ds')
  assert.match(result.profile.id, /^ws_/)

  const derived = normalizeProfileInput({ name: 'x', root: 'D:\\work\\alpha', extras: [] }, WIN)
  assert.equal(derived.ok, true)
  assert.equal(derived.profile.rootAlias, 'alpha')

  const rootDrive = normalizeProfileInput({ name: 'x', root: 'D:\\', extras: [] }, WIN)
  assert.equal(rootDrive.ok, true)
  assert.equal(rootDrive.profile.rootAlias, 'D-')
})

test('归一化：丢弃坏配置、去重 id、剪掉悬空绑定', () => {
  const raw = {
    version: 99,
    profiles: [
      profile({ id: 'a' }),
      profile({ id: 'a', name: '重复 id' }),
      profile({ id: 'b', root: 'D:\\work\\alpha\\' }),
      { id: 'bad', name: '', root: 'D:\\x' },
      { id: 'bad2', name: 'y', root: 'relative' },
    ],
    // v2 的字符串绑定与 v3 的对象绑定混在一起：两种都读得懂，不回填缺失的 mainDir。
    sessions: { s1: 'a', s2: { profileId: 'b' }, s3: 'ghost', s4: { profileId: 'a', mainDir: 'D:\\work\\alpha' } },
  }
  const normalized = normalizeProfileState(raw, WIN)
  assert.deepEqual(normalized.profiles.map(item => item.id), ['a', 'b'])
  assert.deepEqual(normalized.sessions, {
    s1: { profileId: 'a' },
    s2: { profileId: 'b' },
    s4: { profileId: 'a', mainDir: 'D:\\work\\alpha' },
  })
  assert.equal(normalized.version, 4)
  // 旧文件没有 display：读入时补默认值，不把坏字段带进运行时。
  assert.deepEqual(normalized.display, { visibleLimit: 5, collapseHours: 0 })
})

test('归一化：绑定里的 mainDir 必须是绝对路径，缺失或非法就不写（读取方回落默认主目录）', () => {
  const raw = {
    profiles: [profile({ id: 'a' })],
    sessions: {
      ok: { profileId: 'a', mainDir: 'D:\\work\\alpha\\sub' },
      relative: { profileId: 'a', mainDir: 'relative\\dir' },
      drive: { profileId: 'a', mainDir: 'D:work\\alpha' },
      rooted: { profileId: 'a', mainDir: '\\work\\alpha' },
      invalid: { profileId: 'a', mainDir: 'D:\\work\\alpha\0bad' },
      nonText: { profileId: 'a', mainDir: 123 },
      empty: { profileId: 'a', mainDir: '   ' },
      wrong: { profileId: 7 },
    },
  }
  const normalized = normalizeProfileState(raw, WIN)
  assert.deepEqual(normalized.sessions, {
    ok: { profileId: 'a', mainDir: 'D:\\work\\alpha\\sub' },
    relative: { profileId: 'a' },
    drive: { profileId: 'a' },
    rooted: { profileId: 'a' },
    invalid: { profileId: 'a' },
    nonText: { profileId: 'a' },
    empty: { profileId: 'a' },
  })
})

test('归一化：v1 文件读得懂，补出主目录别名并让出冲突的名字', () => {
  const raw = {
    version: 1,
    profiles: [{
      id: 'a', name: '一号', root: 'D:\\work\\alpha', default: true,
      extras: [{ alias: 'alpha', path: 'D:\\ide\\ds' }],
    }],
    sessions: { s1: 'a' },
    lastProfileId: 'a',
  }
  const normalized = normalizeProfileState(raw, WIN)
  assert.equal(normalized.profiles.length, 1)
  const [migrated] = normalized.profiles
  assert.equal(migrated.rootAlias, 'alpha-2')
  assert.equal(migrated.extras[0].alias, 'alpha')
  assert.equal('default' in migrated, false)
  assert.deepEqual(normalized.sessions, { s1: { profileId: 'a' } })
})

test('写入：新配置追加到末尾，编辑保持原位', () => {
  const base = state({ profiles: [profile({ id: 'a' }), profile({ id: 'b' })] })
  const added = upsertProfile(base, profile({ id: 'c', name: 'C' }))
  assert.deepEqual(added.profiles.map(item => item.id), ['a', 'b', 'c'])

  const edited = upsertProfile(added, profile({ id: 'b', name: 'B2', extras: [] }))
  assert.deepEqual(edited.profiles.map(item => item.id), ['a', 'b', 'c'])
  assert.equal(edited.profiles[1].name, 'B2')
})

test('删除：清掉指向它的会话绑定', () => {
  const base = state({
    profiles: [profile({ id: 'a' }), profile({ id: 'b' })],
    sessions: { s1: { profileId: 'a' }, s2: { profileId: 'b' } },
  })
  const next = removeProfile(base, 'a')
  assert.deepEqual(next.profiles.map(item => item.id), ['b'])
  assert.deepEqual(next.sessions, { s2: { profileId: 'b' } })
})

test('绑定：写入有效配置，解除或指向未知配置时清除', () => {
  const base = state({ profiles: [profile({ id: 'a' })] })
  const bound = bindSession(base, 's1', 'a')
  assert.deepEqual(bound.sessions, { s1: { profileId: 'a' } })
  assert.deepEqual(bindSession(bound, 's1', null).sessions, {})
  assert.deepEqual(bindSession(bound, 's1', 'ghost').sessions, {})
  // 显式主目录写在绑定里；空串按未指定处理（读取方回落配置主目录）。
  assert.deepEqual(bindSession(base, 's1', 'a', 'D:\\work\\alpha').sessions, {
    s1: { profileId: 'a', mainDir: 'D:\\work\\alpha' },
  })
  assert.deepEqual(bindSession(base, 's1', 'a', '').sessions, { s1: { profileId: 'a' } })
})

test('空状态是有效的 v4 状态，并带默认显示、会话间消息、@ 匹配目录、子代理配置与会话登记', () => {
  assert.deepEqual(defaultProfileState(), {
    version: 4,
    profiles: [],
    sessions: {},
    worktrees: {},
    display: { visibleLimit: 5, collapseHours: 0 },
    messaging: { windowSeconds: 60, maxMessages: 30, readMode: 'body', readLimit: 20 },
    worktree: { directory: '.worktrees', depth: 3 },
    reference: { directories: [], maxEntries: 50000, unlimitedOnEmpty: true, slashAsSeparator: true },
    subagents: { identityFallback: 'auto', items: [] },
    subagentSessions: {},
  })
})

test('@ 匹配目录与索引预算配置：旧文件缺段补默认，坏项丢弃、合法项去重保留，预算夹取/回落默认', () => {
  assert.deepEqual(normalizeProfileState({ profiles: [], sessions: {} }, WIN).reference, {
    directories: [],
    maxEntries: 50000,
    unlimitedOnEmpty: true,
    slashAsSeparator: true,
  })
  const state = normalizeProfileState({
    profiles: [],
    sessions: {},
    reference: {
      directories: [' .agents/ ', '.agents', '/abs', '../x', 'docs\\.notes', 7, 'C:/x', ''],
      maxEntries: 100000,
      unlimitedOnEmpty: false,
      slashAsSeparator: false,
    },
  }, WIN)
  assert.deepEqual(state.reference, {
    directories: ['.agents', 'docs/.notes'],
    maxEntries: 100000,
    unlimitedOnEmpty: false,
    slashAsSeparator: false,
  })
  assert.deepEqual(
    normalizeProfileState({ profiles: [], sessions: {}, reference: { maxEntries: 'bad' } }, WIN).reference,
    { directories: [], maxEntries: 50000, unlimitedOnEmpty: true, slashAsSeparator: true },
  )
  assert.deepEqual(
    normalizeProfileState({ profiles: [], sessions: {}, reference: { maxEntries: 12 } }, WIN).reference,
    { directories: [], maxEntries: 100, unlimitedOnEmpty: true, slashAsSeparator: true },
  )
  assert.deepEqual(
    normalizeProfileState({
      profiles: [],
      sessions: {},
      reference: { unlimitedOnEmpty: 'yes', slashAsSeparator: 0 },
    }, WIN).reference,
    { directories: [], maxEntries: 50000, unlimitedOnEmpty: true, slashAsSeparator: true },
  )
})

test('worktree 记录：字段不完整的整条丢弃，合法记录原样保留', () => {
  const state = normalizeProfileState({
    profiles: [],
    sessions: {},
    worktrees: {
      s1: { path: 'D:\\work\\a', branch: 'fix', source: 'D:\\work\\a' },
      s2: { path: 'relative\\a', branch: 'fix', source: 'D:\\work\\a' },
      s3: { path: 'D:\\work\\a', branch: '', source: 'D:\\work\\a' },
      s4: {
        path: 'D:\\work\\a', branch: 'fix', source: 'D:\\work\\a', createdAt: '2026-01-01T00:00:00.000Z',
      },
    },
  }, WIN)
  assert.deepEqual(Object.keys(state.worktrees).sort(), ['s1', 's4'])
  assert.equal(state.worktrees['s4'].createdAt, '2026-01-01T00:00:00.000Z')
  assert.deepEqual(state.worktrees['s4'].primary, { path: 'D:\\work\\a', branch: 'fix', source: 'D:\\work\\a' })
  assert.deepEqual(state.worktrees['s4'].extras, [])
})

test('worktree 记录：支持 primary 为 null 的纯附加检出，并丢弃全空或坏项', () => {
  const state = normalizeProfileState({
    profiles: [],
    sessions: {},
    worktrees: {
      's-extras-only': {
        primary: null,
        createdAt: '2026-02-01T00:00:00.000Z',
        extras: [
          { path: 'D:\\work\\api\\.worktrees\\dev', branch: 'dev', source: 'D:\\work\\api' },
          { path: 'relative\\bad', branch: 'dev', source: 'D:\\work\\bad' },
        ],
      },
      's-empty': { primary: null, createdAt: '', extras: [] },
      's-new-primary': {
        primary: { path: 'D:\\work\\app\\.worktrees\\fix', branch: 'fix', source: 'D:\\work\\app' },
        createdAt: '',
        extras: [],
      },
    },
  }, WIN)
  assert.deepEqual(Object.keys(state.worktrees).sort(), ['s-extras-only', 's-new-primary'])
  assert.equal(state.worktrees['s-extras-only'].primary, null)
  assert.equal(state.worktrees['s-extras-only'].extras.length, 1)
  assert.equal(state.worktrees['s-new-primary'].primary.branch, 'fix')
})
