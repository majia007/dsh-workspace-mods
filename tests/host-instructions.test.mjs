// 工作组附加目录的 AGENTS.md 补充：首次触碰才发现、与工作目录有包含关系的目录跳过、
// 预算复用宿主 agent-instructions 行的配置（读不到不裁剪；按本次下发的整条消息计、
// 只随裁剪结果变化下发一次）、内容变化/删除出通知、压缩后按可见性补发、比较忽略首尾空白、
// 模型完整读过同一份内容时不再注入（压缩掉读取证据后照常注入）。
// 单测直接用临时目录证明发现与渲染；宿主里 pre-step 的折叠时机以真机为准。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createInstructionSupplement,
  filePathOf,
  isFileTouchTool,
  readHostInstructionBudget,
} from '../src/host/instructions.ts'

/** 一个未绑定会话的 session 面。 */
function session(id, cwd) {
  return { id, header: { cwd } }
}

/** 组装一个补充器；`budget` 可逐次覆盖。 */
function supplement({ cwd, dirs, budget }) {
  return createInstructionSupplement({
    directoriesFor: () => dirs,
    cwdOf: () => cwd,
    note: () => {},
    budget: () => budget,
  })
}

/** 读消息正文。 */
function textOf(message) {
  return message.content.map(block => block.text).join('\n')
}

/**
 * 带可见面的假会话：`surface.nodes` 与 `eventAt` 读同一份事件表，用来模拟宿主的压缩。
 * `append` 对应宿主在 step 开头把 pre-step 消息追加成 `user/message` 事件。
 */
function visibleSession(id, cwd) {
  const events = new Map()
  const session = {
    id,
    header: { cwd },
    surface: { nodes: [] },
    eventAt: seq => events.get(seq),
  }
  /** 追加任意会话事件并让它进入可见面（对应宿主按顺序 append）。 */
  const appendEvent = (event) => {
    const seq = events.size
    events.set(seq, event)
    session.surface.nodes = [...session.surface.nodes, seq]
    return seq
  }
  return {
    session,
    appendEvent,
    append(message) {
      appendEvent({ type: 'user/message', data: { content: message.content, source: message.source } })
    },
    /** 压缩：surface 整体替换成 checkpoint，之前的事件全部不可见。 */
    compact() {
      events.clear()
      session.surface.nodes = []
    },
  }
}

/**
 * 一次 `read` 的 `tool/result` 事件：`meta` 是 dsh-tool-fs 的 `presentationMeta` 结构
 * （`{ path, offset, lines, totalLines }`）。`lines` 与 `totalLines` 可覆盖，用来模拟只读了一段。
 */
function readEvent(path, text, { offset = 1, lines, totalLines, isError = false } = {}) {
  const built = text === ''
    ? []
    : text.split('\n').map((line, index) => ({ number: index + 1, text: line }))
  return {
    type: 'tool/result',
    data: {
      message: { role: 'tool', content: [], isError },
      meta: { path, offset, lines: lines ?? built, totalLines: totalLines ?? built.length },
    },
  }
}

test('首次触碰附加目录文件时，从该附加目录自己的项目根发现整条链', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dshws-instr-'))
  try {
    const work = join(home, 'work')
    const extra = join(home, 'extra')
    await mkdir(join(extra, '.git'), { recursive: true })
    await mkdir(join(extra, 'src'), { recursive: true })
    await mkdir(work, { recursive: true })
    await writeFile(join(extra, 'AGENTS.md'), '仓库根规则')
    await writeFile(join(extra, 'src', 'AGENTS.md'), 'src 规则')
    await writeFile(join(extra, 'src', 'useAuth.ts'), 'auth')

    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: {} })
    const agent = { session: session('s1', work) }

    // 没触碰过：compose 什么都不做（不预载）。
    assert.equal(await instructions.compose(agent), undefined)

    instructions.touch(agent, join(extra, 'src', 'useAuth.ts'))
    const composed = await instructions.compose(agent)
    assert.ok(composed?.message, '首次触碰应产出注入消息')
    composed.commit()
    const text = textOf(composed.message)
    assert.match(text, /<system-reminder>/)
    assert.match(text, /Additional instructions from: .*AGENTS\.md/)
    assert.match(text, /仓库根规则/)
    assert.match(text, /src 规则/)
    assert.match(text, /These instructions apply to work under `/)
    assert.deepEqual(
      composed.message.source.changes.map(change => [change.action, change.path]),
      [
        ['set', join(extra, 'AGENTS.md')],
        ['set', join(extra, 'src', 'AGENTS.md')],
      ],
    )
    // 完整路径：不是相对工作目录的投影。
    assert.ok(text.includes(join(extra, 'src', 'AGENTS.md')))

    // 已结算：没有新触碰就没有新消息。
    assert.equal(await instructions.compose(agent), undefined)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('再次触碰同一目录：内容未变不重复注入，变化出 Updated、删除出 removed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dshws-instr-'))
  try {
    const work = join(home, 'work')
    const extra = join(home, 'extra')
    await mkdir(join(extra, '.git'), { recursive: true })
    await mkdir(join(extra, 'src'), { recursive: true })
    await mkdir(work, { recursive: true })
    await writeFile(join(extra, 'AGENTS.md'), '第一版')
    await writeFile(join(extra, 'src', 'main.ts'), 'main')

    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: {} })
    const agent = { session: session('s1', work) }
    instructions.touch(agent, join(extra, 'src', 'main.ts'))
    ;(await instructions.compose(agent)).commit()

    // 内容没变：compose 有结果但没有消息，commit 之后不重复。
    instructions.touch(agent, join(extra, 'src', 'other.ts'))
    const unchanged = await instructions.compose(agent)
    assert.equal(unchanged.message, undefined)
    unchanged.commit()

    await writeFile(join(extra, 'AGENTS.md'), '第二版')
    instructions.touch(agent, join(extra, 'src', 'other.ts'))
    const changed = await instructions.compose(agent)
    const changedText = textOf(changed.message)
    assert.match(changedText, /Updated instructions from: /)
    assert.match(changedText, /第二版/)
    assert.deepEqual(changed.message.source.changes.map(change => change.action), ['replace'])
    changed.commit()

    await rm(join(extra, 'AGENTS.md'))
    instructions.touch(agent, join(extra, 'src', 'other.ts'))
    const removed = await instructions.compose(agent)
    const removedText = textOf(removed.message)
    assert.match(removedText, /Workspace instructions removed: /)
    assert.match(removedText, /no longer apply/)
    assert.deepEqual(removed.message.source.changes.map(change => change.action), ['remove'])
    removed.commit()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('压缩后重新触碰：已下发的指令按未下发重发全文', async () => {
  const { home, work, extra } = await flatFixture('规则')
  try {
    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: {} })
    const { session: face, append, compact } = visibleSession('s1', work)
    const agent = { session: face }
    const target = join(extra, 'a.ts')

    instructions.touch(agent, target)
    const first = await instructions.compose(agent)
    first.commit()
    append(first.message)
    assert.deepEqual(first.message.source.changes.map(change => change.action), ['set'])

    // 消息还在上下文里：同样的触碰不再下发。
    instructions.touch(agent, target)
    const stillVisible = await instructions.compose(agent)
    assert.equal(stillVisible.message, undefined)
    stillVisible.commit()

    // 压缩把消息移出 surface：模型看不到内容了，再触碰按「首次」重发全文。
    compact()
    instructions.touch(agent, target)
    const replayed = await instructions.compose(agent)
    const text = textOf(replayed.message)
    assert.match(text, /Additional instructions from: .*AGENTS\.md/)
    assert.match(text, /规则/)
    assert.match(text, /These instructions apply to work under `/)
    assert.deepEqual(replayed.message.source.changes.map(change => change.action), ['set'], '压缩后按首次下发')
    replayed.commit()

    // 重发的那条重新可见，之后照常去重。
    append(replayed.message)
    instructions.touch(agent, target)
    assert.equal((await instructions.compose(agent)).message, undefined)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('比较口径忽略首尾空白：只改排版不重发，改内容才出 Updated', async () => {
  const { home, work, extra } = await flatFixture('规则')
  try {
    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: {} })
    const { session: face, append } = visibleSession('s1', work)
    const agent = { session: face }
    const target = join(extra, 'a.ts')

    instructions.touch(agent, target)
    const first = await instructions.compose(agent)
    first.commit()
    append(first.message)

    // 只在首尾加空白：指纹不变，不产生任何消息。
    await writeFile(join(extra, 'AGENTS.md'), '\n\n规则  \n\n')
    instructions.touch(agent, target)
    const padded = await instructions.compose(agent)
    assert.equal(padded.message, undefined)
    padded.commit()

    // 真正改内容：按「已更新」下发。
    await writeFile(join(extra, 'AGENTS.md'), '新规则\n')
    instructions.touch(agent, target)
    const changed = await instructions.compose(agent)
    assert.match(textOf(changed.message), /Updated instructions from: /)
    assert.match(textOf(changed.message), /新规则/)
    changed.commit()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('模型已完整读过附加目录的 AGENTS.md：同一份内容不再注入', async () => {
  const { home, work, extra } = await flatFixture('规则')
  try {
    const target = join(extra, 'a.ts')
    const agents = join(extra, 'AGENTS.md')
    const composeOnce = async (face) => {
      const instructions = supplement({ cwd: work, dirs: [work, extra], budget: {} })
      const agent = { session: face.session }
      instructions.touch(agent, target)
      return instructions.compose(agent)
    }

    // 完整读过同一份内容：不注入。
    const complete = visibleSession('s1', work)
    complete.appendEvent(readEvent(agents, '规则'))
    assert.equal((await composeOnce(complete)).message, undefined)

    // 只读了一段（行数少于总行数）：模型没拿到全文，照常注入。
    const partial = visibleSession('s2', work)
    partial.appendEvent(readEvent(agents, '规则', { lines: [], totalLines: 3 }))
    assert.ok((await composeOnce(partial)).message, '没读全时照常注入')

    // 行被截断：同样不算读完。
    const cut = visibleSession('s3', work)
    cut.appendEvent(readEvent(agents, '规则... (line truncated to 40 chars)'))
    assert.ok((await composeOnce(cut)).message, '行被截断时照常注入')

    // 读完之后文件改了：读到的不是现在的正文，照常注入新内容。
    const stale = visibleSession('s4', work)
    stale.appendEvent(readEvent(agents, '上一版'))
    await writeFile(agents, '新规则')
    const refreshed = await composeOnce(stale)
    assert.match(textOf(refreshed.message), /新规则/)
    assert.deepEqual(refreshed.message.source.changes.map(change => change.action), ['set'])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('压缩把已读证据移走后，同一份内容照常注入', async () => {
  const { home, work, extra } = await flatFixture('规则')
  try {
    const target = join(extra, 'a.ts')
    const face = visibleSession('s1', work)
    face.appendEvent(readEvent(join(extra, 'AGENTS.md'), '规则'))
    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: {} })
    const agent = { session: face.session }

    instructions.touch(agent, target)
    const skipped = await instructions.compose(agent)
    assert.equal(skipped.message, undefined, '读过的内容不重复注入')
    skipped.commit()

    face.compact()
    instructions.touch(agent, target)
    const replayed = await instructions.compose(agent)
    assert.match(textOf(replayed.message), /Additional instructions from: .*AGENTS\.md/)
    assert.match(textOf(replayed.message), /规则/)
    replayed.commit()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('读不到会话面（没有 eventAt）时退回记账：不按空 surface 重发', async () => {
  const { home, work, extra } = await flatFixture('规则')
  try {
    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: {} })
    const agent = { session: { id: 's1', header: { cwd: work }, surface: { nodes: [] } } }
    const target = join(extra, 'a.ts')

    instructions.touch(agent, target)
    ;(await instructions.compose(agent)).commit()

    // 可见性无从判定时以 `seen` 为准：空 surface 不会让同一份内容反复重发。
    instructions.touch(agent, target)
    assert.equal((await instructions.compose(agent)).message, undefined)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('与工作目录有包含关系的目录交给宿主：不记录也不注入', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dshws-instr-'))
  try {
    const work = join(home, 'work')
    const child = join(work, 'sub')
    const parent = home
    await mkdir(child, { recursive: true })
    await writeFile(join(work, 'AGENTS.md'), '宿主负责')
    await writeFile(join(home, 'AGENTS.md'), '祖先目录')
    const instructions = supplement({ cwd: work, dirs: [work, child, parent], budget: {} })
    const agent = { session: session('s1', work) }

    instructions.touch(agent, join(child, 'a.ts'))
    instructions.touch(agent, join(home, 'b.ts'))
    assert.equal(await instructions.compose(agent), undefined, '工作目录的后代与祖先都不由本模块处理')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

/** 两层附加目录：`extra/AGENTS.md` 与 `extra/src/AGENTS.md` 各 400 字节，`src` 下有一个源文件。 */
async function budgetFixture() {
  const home = await mkdtemp(join(tmpdir(), 'dshws-instr-'))
  const work = join(home, 'work')
  const extra = join(home, 'extra')
  await mkdir(join(extra, '.git'), { recursive: true })
  await mkdir(join(extra, 'src'), { recursive: true })
  await mkdir(work, { recursive: true })
  await writeFile(join(extra, 'AGENTS.md'), 'A'.repeat(400))
  await writeFile(join(extra, 'src', 'AGENTS.md'), 'B'.repeat(400))
  await writeFile(join(extra, 'src', 'main.ts'), 'main')
  return { home, work, extra }
}

/** 单层附加目录：只有 `extra/AGENTS.md`（内容由调用方给）与 `extra/a.ts`。 */
async function flatFixture(content) {
  const home = await mkdtemp(join(tmpdir(), 'dshws-instr-'))
  const work = join(home, 'work')
  const extra = join(home, 'extra')
  await mkdir(extra, { recursive: true })
  await mkdir(work, { recursive: true })
  await writeFile(join(extra, 'AGENTS.md'), content)
  await writeFile(join(extra, 'a.ts'), 'a')
  return { home, work, extra }
}

/** 触碰一次并结算；返回消息全文（没有消息时为 undefined）、它的字节数与记录的变更。 */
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

test('预算：超预算先整份省略更宽泛的文件，最具体的一份完整保留', async () => {
  const { home, work, extra } = await budgetFixture()
  try {
    const target = join(extra, 'src', 'main.ts')
    // 先不裁剪地量出两份全文的字节数，再把预算压到「两份放不下」：结论不依赖临时目录的长度。
    const unlimited = await touchOnce(supplement({ cwd: work, dirs: [work, extra], budget: {} }), { session: session('s1', work) }, target)
    const maxBytes = unlimited.bytes - 60
    const { text, bytes, changes } = await touchOnce(
      supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes } }),
      { session: session('s2', work) },
      target,
    )
    assert.match(text, new RegExp(`Workspace instruction budget ${maxBytes} bytes: omitted `), '更宽泛的那份被整份省略')
    assert.ok(!text.includes('truncated'), '最具体的一份完整保留，不截断')
    assert.ok(text.includes('B'.repeat(400)))
    assert.ok(!text.includes('A'.repeat(400)))
    assert.ok(bytes <= maxBytes, `整条消息 ${String(bytes)} 字节应不超过预算 ${String(maxBytes)}`)
    assert.deepEqual(changes.map(change => [change.action, change.path]), [['set', join(extra, 'src', 'AGENTS.md')]])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('预算：只剩最具体的一份仍放不下才截断，按整条消息计、不报假截断', async () => {
  const { home, work, extra } = await flatFixture('A'.repeat(400))
  try {
    const target = join(extra, 'a.ts')
    const unlimited = await touchOnce(supplement({ cwd: work, dirs: [work, extra], budget: {} }), { session: session('s1', work) }, target)
    const maxBytes = unlimited.bytes - 50
    const { text, bytes } = await touchOnce(
      supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes } }),
      { session: session('s2', work) },
      target,
    )
    const cut = /truncated .* from 400 to (\d+) bytes/.exec(text)
    assert.ok(cut !== null, '标记如实报告截断')
    const included = Number(cut[1])
    assert.ok(included > 0 && included < 400, `截断后应介于 0 与 400 字节之间，实际 ${String(included)}`)
    assert.ok(text.includes('A'.repeat(included)) && !text.includes('A'.repeat(included + 1)), '正文正好截到标记报告的长度')
    assert.ok(bytes <= maxBytes, `整条消息 ${String(bytes)} 字节应不超过预算 ${String(maxBytes)}`)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('预算：截断不切断多字节字符', async () => {
  const { home, work, extra } = await flatFixture('中'.repeat(200))
  try {
    const target = join(extra, 'a.ts')
    const unlimited = await touchOnce(supplement({ cwd: work, dirs: [work, extra], budget: {} }), { session: session('s1', work) }, target)
    const { text } = await touchOnce(
      supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes: unlimited.bytes - 100 } }),
      { session: session('s2', work) },
      target,
    )
    const included = Number(/truncated .* from 600 to (\d+) bytes/.exec(text)?.[1])
    assert.ok(included > 0 && included % 3 === 0, `应截在字符边界上，实际 ${String(included)} 字节`)
    assert.ok(text.includes('中'.repeat(included / 3)))
    assert.ok(!text.includes('\uFFFD'), '没有留下半个字符')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('预算裁剪只随结果变化下发一次：省略的那份下次放得下就补发，内容未变不再注入', async () => {
  const { home, work, extra } = await budgetFixture()
  try {
    const target = join(extra, 'src', 'main.ts')
    const unlimited = await touchOnce(supplement({ cwd: work, dirs: [work, extra], budget: {} }), { session: session('s1', work) }, target)
    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes: unlimited.bytes - 60 } })
    const agent = { session: session('s2', work) }

    const first = await touchOnce(instructions, agent, target)
    assert.match(first.text, /Workspace instruction budget .*: omitted /, '首次：更宽泛的那份被省略，带标记下发')

    // 上次被省略的那份这次单独放得下：补发；本批没有裁剪，所以不带标记。
    const second = await touchOnce(instructions, agent, target)
    assert.ok(second.text.includes('A'.repeat(400)), '被省略的那份补发')
    assert.ok(!second.text.includes('Workspace instruction budget'), '补发的一批没有裁剪，不带标记')
    assert.deepEqual(second.changes.map(change => [change.action, change.path]), [['set', join(extra, 'AGENTS.md')]])

    // 回归：此前内容未变的每一次触碰都会再注入一条只有预算标记的消息。
    assert.equal((await touchOnce(instructions, agent, target)).text, undefined, '内容未变：不再注入')
    assert.equal((await touchOnce(instructions, agent, target)).text, undefined)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('预算：小到连标题都放不下时只下发一次标记', async () => {
  const { home, work, extra } = await flatFixture('A'.repeat(400))
  try {
    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes: 260 } })
    const agent = { session: session('s1', work) }
    const target = join(extra, 'a.ts')

    const first = await touchOnce(instructions, agent, target)
    assert.match(first.text, /truncated .* from 400 to 0 bytes/, '只留预算标记')
    assert.ok(!first.text.includes('Additional instructions from'), '标题与正文都发不出')
    assert.ok(first.bytes <= 260)
    assert.deepEqual(first.changes, [], '没有文件进记账')
    assert.equal((await touchOnce(instructions, agent, target)).text, undefined, '同一个标记不重复下发')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('预算省略的是变了内容的文件：不报「已移除」，补发时按「已更新」下发', async () => {
  const { home, work, extra } = await budgetFixture()
  try {
    await writeFile(join(extra, 'a.ts'), 'a')
    const budget = {}
    const instructions = supplement({ cwd: work, dirs: [work, extra], budget })
    const agent = { session: session('s1', work) }

    // 先不裁剪地下发根上那份，再按这一条的长度定预算：一次只放得下一份。
    const rootFile = join(extra, 'AGENTS.md')
    const first = await touchOnce(instructions, agent, join(extra, 'a.ts'))
    budget.maxBytes = first.bytes
    assert.deepEqual(first.changes.map(change => change.action), ['set'])

    // 根上那份改了，同时发现更深的 src：一批放不下两份，变更的那份被省略。
    await writeFile(rootFile, 'Z'.repeat(400))
    const squeezed = await touchOnce(instructions, agent, join(extra, 'src', 'main.ts'))
    assert.ok(!squeezed.text.includes('Workspace instructions removed'), '文件还在，不算移除')
    assert.match(squeezed.text, /omitted /)
    assert.deepEqual(squeezed.changes.map(change => [change.action, change.path]), [['set', join(extra, 'src', 'AGENTS.md')]])

    // 下一次触碰：变更的那份单独放得下，按「已更新」补发。
    const backfilled = await touchOnce(instructions, agent, join(extra, 'src', 'main.ts'))
    assert.match(backfilled.text, /Updated instructions from: /)
    assert.ok(backfilled.text.includes('Z'.repeat(400)))
    assert.deepEqual(backfilled.changes.map(change => [change.action, change.path]), [['replace', rootFile]])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('读不到宿主配置时不裁剪；maxBytes 非正数表示禁用', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dshws-instr-'))
  try {
    const work = join(home, 'work')
    const extra = join(home, 'extra')
    await mkdir(extra, { recursive: true })
    await mkdir(work, { recursive: true })
    const big = 'C'.repeat(4000)
    await writeFile(join(extra, 'AGENTS.md'), big)
    await writeFile(join(extra, 'a.ts'), 'a')

    const unlimited = supplement({ cwd: work, dirs: [work, extra], budget: {} })
    const agent = { session: session('s1', work) }
    unlimited.touch(agent, join(extra, 'a.ts'))
    const composed = await unlimited.compose(agent)
    const text = textOf(composed.message)
    assert.ok(text.includes(big), '无预算时不截断也不省略')
    assert.ok(!text.includes('Workspace instruction budget'))
    composed.commit()

    const disabled = supplement({ cwd: work, dirs: [work, extra], budget: { maxBytes: 0 } })
    const second = { session: session('s2', work) }
    disabled.touch(second, join(extra, 'a.ts'))
    const nothing = await disabled.compose(second)
    assert.equal(nothing.message, undefined, '宿主禁用指令时不注入')
    nothing.commit()
    assert.equal(await disabled.compose(second), undefined, '禁用时待处理项已清空，不每步重扫')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('相对路径按会话工作目录解析；非触碰工具与坏参数被忽略', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dshws-instr-'))
  try {
    const work = join(home, 'work')
    const extra = join(home, 'extra')
    await mkdir(extra, { recursive: true })
    await mkdir(work, { recursive: true })
    await writeFile(join(extra, 'AGENTS.md'), '规则')
    await writeFile(join(extra, 'a.ts'), 'a')

    const instructions = supplement({ cwd: work, dirs: [work, extra], budget: {} })
    const agent = { session: session('s1', work) }
    // 相对路径按会话工作目录解析：`../extra/a.ts` 解析到附加目录里，命中。
    instructions.touch(agent, join('..', 'extra', 'a.ts'))
    const composed = await instructions.compose(agent)
    assert.ok(composed.message, '相对路径解析后落在附加目录里应命中')
    assert.match(textOf(composed.message), /规则/)
    composed.commit()

    // `a.ts` 解析成工作目录里的文件，不属于任何附加目录。
    instructions.touch(agent, 'a.ts')
    assert.equal(await instructions.compose(agent), undefined)

    assert.equal(isFileTouchTool('read'), true)
    assert.equal(isFileTouchTool('write'), true)
    assert.equal(isFileTouchTool('edit'), true)
    assert.equal(isFileTouchTool('bash'), false)
    assert.equal(filePathOf({ arguments: { file_path: ' x ' } }), 'x')
    assert.equal(filePathOf({ arguments: { path: 'x' } }), undefined)
    assert.equal(filePathOf({ arguments: null }), undefined)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('readHostInstructionBudget 从 loader 的 effectiveConfig 读宿主行配置', () => {
  const withConfig = (config) => ({
    get: name => name === 'loader'
      ? {
        entries: () => [
          { options: { name: '@deepseek-ai/dsh-agent-instructions' }, fiber: { effectiveConfig: config } },
        ],
      }
      : undefined,
  })
  assert.deepEqual(
    readHostInstructionBudget(withConfig({ maxBytes: 1234, maxSourceBytes: 567 })),
    { maxBytes: 1234, maxSourceBytes: 567 },
  )
  assert.deepEqual(readHostInstructionBudget({ get: () => undefined }), {})
  assert.deepEqual(readHostInstructionBudget({ get: () => ({ entries: () => [] }) }), {})
})
