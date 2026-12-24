// 工作组附加目录的 AGENTS.md 补充：真实文件系统发现链、更新/删除/压缩后重发、
// read 已读去重（CRLF、2000 字符行截断、字节上限前段 vs 显式 limit/offset、sourceEventSeqs 追踪）、
// 与工作目录包含关系跳过，以及 UTF-8 多字节安全的预算省略与截断。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInstructionSupplement } from '../src/host/instructions.ts'

const session = (id, cwd) => ({ id, header: { cwd } })
const textOf = message => message.content.map(block => block.text).join('\n')
const supplement = ({ cwd, dirs, budget = {} }) => createInstructionSupplement({
  directoriesFor: () => dirs, cwdOf: () => cwd, note: () => {}, budget: () => budget,
})

function visibleSession(id, cwd) {
  const events = new Map()
  const face = { id, header: { cwd }, surface: { nodes: [] }, eventAt: seq => events.get(seq) }
  const appendLogOnly = event => { const seq = events.size; events.set(seq, event); return seq }
  const appendEvent = event => { const seq = appendLogOnly(event); face.surface.nodes = [...face.surface.nodes, seq]; return seq }
  return {
    session: face,
    appendEvent,
    appendLogOnly,
    append: message => appendEvent({ type: 'user/message', data: { content: message.content, source: message.source } }),
    compact() { events.clear(); face.surface.nodes = [] },
  }
}

function readLines(text, lineCap) {
  const raw = text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
  return raw.map((line, i) => ({
    number: i + 1,
    text: lineCap !== undefined && line.length > lineCap ? `${line.substring(0, lineCap)}... (line truncated to ${lineCap} chars)` : line,
  }))
}

function readEvent(path, text, { offset = 1, lines, totalLines, lineCap, coveredLines, isError = false, sourceEventSeqs } = {}) {
  const all = readLines(text, lineCap)
  const windowLines = offset > 1 ? all.slice(offset - 1) : all
  const covered = coveredLines === undefined ? windowLines : windowLines.slice(0, Math.max(0, coveredLines))
  return {
    type: 'tool/result',
    ...(sourceEventSeqs === undefined ? {} : { sourceEventSeqs }),
    data: {
      message: { role: 'tool', content: [], isError },
      meta: { path, offset, lines: lines ?? covered, totalLines: totalLines ?? all.length },
    },
  }
}

function appendRead(face, path, text, { args, ...options } = {}) {
  const callSeq = face.appendLogOnly({
    type: 'tool/call',
    data: { name: 'read', arguments: JSON.stringify({ file_path: path, ...(args ?? {}) }) },
  })
  face.appendEvent(readEvent(path, text, { ...options, sourceEventSeqs: [callSeq] }))
}

async function withFixture(files, fn) {
  const home = await mkdtemp(join(tmpdir(), 'dshws-instr-'))
  const work = join(home, 'work')
  const extra = join(home, 'extra')
  await mkdir(work, { recursive: true })
  await mkdir(extra, { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const full = join(home, rel)
    await mkdir(join(full, '..'), { recursive: true })
    if (content === null) await mkdir(full, { recursive: true })
    else await writeFile(full, content)
  }
  try {
    await fn({ home, work, extra })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

async function touchOnce(instructions, agent, path) {
  instructions.touch(agent, path)
  const composed = await instructions.compose(agent)
  composed?.commit()
  const text = composed?.message === undefined ? undefined : textOf(composed.message)
  return {
    text,
    bytes: text === undefined ? 0 : Buffer.byteLength(text, 'utf8'),
    changes: composed?.message?.source.changes ?? [],
  }
}

test('首次触碰发现整条 AGENTS.md 链；未变不重发，变化出 replace，删除出 remove', async () => {
  await withFixture({
    'extra/.git': null,
    'extra/AGENTS.md': '仓库根规则',
    'extra/src/AGENTS.md': 'src 规则',
    'extra/src/useAuth.ts': 'auth',
  }, async ({ work, extra }) => {
    const instructions = supplement({ cwd: work, dirs: [work, extra] })
    const agent = { session: session('s1', work) }

    assert.equal(await instructions.compose(agent), undefined, '未触碰不预载')

    const first = await touchOnce(instructions, agent, join(extra, 'src', 'useAuth.ts'))
    assert.ok(first.text.includes('仓库根规则') && first.text.includes('src 规则'))
    assert.ok(first.text.includes(join(extra, 'src', 'AGENTS.md')))
    assert.deepEqual(first.changes.map(c => [c.action, c.path]), [
      ['set', join(extra, 'AGENTS.md')],
      ['set', join(extra, 'src', 'AGENTS.md')],
    ])
    assert.equal(await instructions.compose(agent), undefined)

    // 仅改首尾空白不重发
    await writeFile(join(extra, 'AGENTS.md'), '\n  仓库根规则  \n')
    assert.equal((await touchOnce(instructions, agent, join(extra, 'src', 'useAuth.ts'))).text, undefined)

    // 改内容出 replace
    await writeFile(join(extra, 'AGENTS.md'), '第二版')
    const updated = await touchOnce(instructions, agent, join(extra, 'src', 'useAuth.ts'))
    assert.ok(updated.text.includes('第二版'))
    assert.deepEqual(updated.changes.map(c => c.action), ['replace'])

    // 删除出 remove
    await rm(join(extra, 'AGENTS.md'))
    const removed = await touchOnce(instructions, agent, join(extra, 'src', 'useAuth.ts'))
    assert.deepEqual(removed.changes.map(c => c.action), ['remove'])
  })
})

test('压缩移出可见面后重发全文；无 eventAt 时退回内存记账不重复注入', async () => {
  await withFixture({ 'extra/AGENTS.md': '规则', 'extra/a.ts': 'a' }, async ({ work, extra }) => {
    const target = join(extra, 'a.ts')
    const instructions = supplement({ cwd: work, dirs: [work, extra] })
    const face = visibleSession('s1', work)
    const agent = { session: face.session }

    instructions.touch(agent, target)
    const first = await instructions.compose(agent)
    first.commit()
    face.append(first.message)
    assert.deepEqual(first.message.source.changes.map(c => c.action), ['set'])

    // 可见面仍在：不重发
    assert.equal((await touchOnce(instructions, agent, target)).text, undefined)

    // 压缩后重发全文
    face.compact()
    instructions.touch(agent, target)
    const replayed = await instructions.compose(agent)
    assert.ok(textOf(replayed.message).includes('规则'))
    assert.deepEqual(replayed.message.source.changes.map(c => c.action), ['set'])
    replayed.commit()
    face.append(replayed.message)
    assert.equal((await touchOnce(instructions, agent, target)).text, undefined)

    // 无 eventAt 退回 seen 记账
    const fallbackAgent = { session: { id: 's2', header: { cwd: work }, surface: { nodes: [] } } }
    assert.ok((await touchOnce(instructions, fallbackAgent, target)).text)
    assert.equal((await touchOnce(instructions, fallbackAgent, target)).text, undefined)
  })
})

test('已读去重：完整读取、CRLF + 2000 字符行截断、上限前段与压缩失效', async () => {
  const longLine = '长'.repeat(2195)
  const fileLines = Array.from({ length: 12 }, (_, i) => (i === 2 ? longLine : `line ${i + 1}`))
  const crlf = `${fileLines.join('\r\n')}\r\n`
  const lf = `${fileLines.join('\n')}\n`

  await withFixture({ 'extra/AGENTS.md': crlf, 'extra/a.ts': 'a' }, async ({ work, extra }) => {
    const target = join(extra, 'a.ts')
    const agents = join(extra, 'AGENTS.md')
    const run = async face => {
      const instructions = supplement({ cwd: work, dirs: [work, extra] })
      return touchOnce(instructions, { session: face.session }, target)
    }

    // 完整读取（含行内截断）：不注入
    const full = visibleSession('s1', work)
    appendRead(full, agents, lf, { lineCap: 2000 })
    assert.equal((await run(full)).text, undefined)

    // 字节/行数上限截断前段（无显式 limit）：按已读前段匹配，不注入
    const prefix = visibleSession('s2', work)
    appendRead(prefix, agents, lf, { lineCap: 2000, coveredLines: 8 })
    assert.equal((await run(prefix)).text, undefined)

    // 非 read 工具同形 meta 不算已读
    const foreign = visibleSession('s3', work)
    const call = foreign.appendLogOnly({ type: 'tool/call', data: { name: 'grep', arguments: '{}' } })
    foreign.appendEvent({ ...readEvent(agents, lf), sourceEventSeqs: [call] })
    assert.ok((await run(foreign)).text)

    // 压缩把已读证据移走后照常注入
    full.compact()
    assert.ok((await run(full)).text.includes('line 1'))
  })
})

test('已读去重边界：显式 limit/offset、sourceEventSeqs 替换链追查、缺失调用与文件变更', async () => {
  const fileLines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`)
  const content = fileLines.join('\n')
  await withFixture({ 'extra/AGENTS.md': content, 'extra/a.ts': 'a' }, async ({ work, extra }) => {
    const target = join(extra, 'a.ts')
    const agents = join(extra, 'AGENTS.md')
    const run = async face => touchOnce(supplement({ cwd: work, dirs: [work, extra] }), { session: face.session }, target)

    // 显式 limit 局部读取 -> 照常注入
    const sliced = visibleSession('s1', work)
    appendRead(sliced, agents, content, { coveredLines: 8, args: { limit: 8 } })
    assert.ok((await run(sliced)).text)

    // 经裁剪器替换后的 tool/result 链式追查 tool/call 的显式 limit -> 照常注入
    const pruned = visibleSession('s1p', work)
    const call = pruned.appendLogOnly({ type: 'tool/call', data: { name: 'read', arguments: JSON.stringify({ file_path: agents, limit: 8 }) } })
    const orig = pruned.appendLogOnly(readEvent(agents, content, { coveredLines: 8, sourceEventSeqs: [call] }))
    pruned.appendEvent({ ...readEvent(agents, content, { coveredLines: 8 }), sourceEventSeqs: [orig] })
    assert.ok((await run(pruned)).text)

    // 查不到调用记录时上限前段保守照常注入
    const lost = visibleSession('s1l', work)
    lost.appendEvent(readEvent(agents, content, { coveredLines: 8 }))
    assert.ok((await run(lost)).text)

    // offset > 1 -> 照常注入；limit 覆盖全文 -> 按整份读取去重
    const tail = visibleSession('s2', work)
    appendRead(tail, agents, content, { offset: 2 })
    assert.ok((await run(tail)).text)

    const covered = visibleSession('s2b', work)
    appendRead(covered, agents, content, { coveredLines: 8, args: { limit: 12 } })
    assert.equal((await run(covered)).text, undefined)

    // 已读前段变更或未读尾部增行 -> 照常注入新内容
    const changed = visibleSession('s3', work)
    appendRead(changed, agents, content, { coveredLines: 8 })
    await writeFile(agents, ['line 1 changed', ...fileLines.slice(1)].join('\n'))
    assert.ok((await run(changed)).text.includes('line 1 changed'))

    await writeFile(agents, content)
    const grown = visibleSession('s4', work)
    appendRead(grown, agents, content, { coveredLines: 8 })
    await writeFile(agents, `${content}\nnew line`)
    assert.ok((await run(grown)).text.includes('new line'))
  })
})

test('与工作目录有包含关系的目录跳过；相对路径按会话工作目录解析', async () => {
  await withFixture({
    'work/AGENTS.md': '宿主负责',
    'work/sub/a.ts': 'a',
    'AGENTS.md': '祖先目录',
    'extra/AGENTS.md': '副仓库规则',
    'extra/a.ts': 'a',
  }, async ({ home, work, extra }) => {
    const instructions = supplement({ cwd: work, dirs: [work, join(work, 'sub'), home, extra] })
    const agent = { session: session('s1', work) }

    instructions.touch(agent, join(work, 'sub', 'a.ts'))
    instructions.touch(agent, join(home, 'b.ts'))
    instructions.touch(agent, 'a.ts')
    assert.equal(await instructions.compose(agent), undefined)

    const rel = await touchOnce(instructions, agent, join('..', 'extra', 'a.ts'))
    assert.ok(rel.text.includes('副仓库规则'))
  })
})

test('预算省略与补发：超预算先省宽泛文件，单独放得下时补发，未变不再下发标记', async () => {
  await withFixture({
    'extra/.git': null,
    'extra/AGENTS.md': 'A'.repeat(400),
    'extra/src/AGENTS.md': 'B'.repeat(400),
    'extra/src/main.ts': 'main',
    'extra/a.ts': 'a',
  }, async ({ work, extra }) => {
    const target = join(extra, 'src', 'main.ts')
    const unlimited = await touchOnce(supplement({ cwd: work, dirs: [work, extra] }), { session: session('s0', work) }, target)
    const maxBytes = unlimited.bytes - 60

    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes } })
    const agent = { session: session('s1', work) }
    const first = await touchOnce(instructions, agent, target)
    assert.ok(first.bytes <= maxBytes)
    assert.ok(first.text.includes('B'.repeat(400)) && !first.text.includes('A'.repeat(400)))
    assert.deepEqual(first.changes.map(c => [c.action, c.path]), [['set', join(extra, 'src', 'AGENTS.md')]])

    // 下一轮被省略的宽泛文件单独放得下 -> 补发，再下一轮无变化不再注入
    const second = await touchOnce(instructions, agent, target)
    assert.ok(second.text.includes('A'.repeat(400)))
    assert.deepEqual(second.changes.map(c => [c.action, c.path]), [['set', join(extra, 'AGENTS.md')]])
    assert.equal((await touchOnce(instructions, agent, target)).text, undefined)

    // 变更文件因预算被省略：不算删除，下次补发为 replace
    const budget = {}
    const rt2 = supplement({ cwd: work, dirs: [work, extra], budget })
    const a2 = { session: session('s2', work) }
    const rootOnly = await touchOnce(rt2, a2, join(extra, 'a.ts'))
    budget.maxBytes = rootOnly.bytes
    await writeFile(join(extra, 'AGENTS.md'), 'Z'.repeat(400))
    const squeezed = await touchOnce(rt2, a2, target)
    assert.deepEqual(squeezed.changes.map(c => c.action), ['set'])
    const backfilled = await touchOnce(rt2, a2, target)
    assert.ok(backfilled.text.includes('Z'.repeat(400)))
    assert.deepEqual(backfilled.changes.map(c => [c.action, c.path]), [['replace', join(extra, 'AGENTS.md')]])
  })
})

test('预算截断：UTF-8 多字节不截断半个字符、极小预算只下发一次标记、maxBytes=0 禁用', async () => {
  await withFixture({ 'extra/AGENTS.md': '中'.repeat(200), 'extra/a.ts': 'a' }, async ({ work, extra }) => {
    const target = join(extra, 'a.ts')
    const unlimited = await touchOnce(supplement({ cwd: work, dirs: [work, extra] }), { session: session('s0', work) }, target)
    const maxBytes = unlimited.bytes - 100

    const cut = await touchOnce(supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes } }), { session: session('s1', work) }, target)
    const included = Number(/from 600 to (\d+) bytes/.exec(cut.text)?.[1])
    assert.ok(included > 0 && included % 3 === 0)
    assert.ok(cut.text.includes('中'.repeat(included / 3)) && !cut.text.includes('\uFFFD'))
    assert.ok(cut.bytes <= maxBytes)

    // 预算极小：放不下正文，只发一次标记，不重复
    const tiny = supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes: 260 } })
    const a2 = { session: session('s2', work) }
    const markerOnly = await touchOnce(tiny, a2, target)
    assert.ok(markerOnly.bytes <= 260)
    assert.deepEqual(markerOnly.changes, [])
    assert.equal((await touchOnce(tiny, a2, target)).text, undefined)

    // maxBytes <= 0：禁用注入且清空待处理项
    const disabled = supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes: 0 } })
    const a3 = { session: session('s3', work) }
    assert.equal((await touchOnce(disabled, a3, target)).text, undefined)
    assert.equal(await disabled.compose(a3), undefined)
  })
})
