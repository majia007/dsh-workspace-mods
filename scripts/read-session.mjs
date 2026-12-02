/**
 * DSH 会话记录速查:解压 v4 JSONL(zstd 多帧)并按 source.kind 列出消息。
 *
 * 为什么需要它:
 * - 会话文件是 `session.v4.jsonl.zstd`,每次追加都会新起一个 zstd frame;
 *   Node 的 `zstdDecompressSync` / `createZstdDecompress` 只解第一帧,直接解会
 *   得到 200 字节左右的会话头,看起来像"日志是空的"。
 * - 排查档位/通道问题时,先看会话记录里的 system 文本长度、user 消息的
 *   source.kind、request/header 的 tools 数量,能直接判断"配置有没有生效",
 *   比反复重启试快得多。
 *
 * 用法:
 *   node scripts/read-session.mjs --latest
 *   node scripts/read-session.mjs --session session-<id>
 *   node scripts/read-session.mjs --session <path/to/session.v4.jsonl.zstd>
 *   node scripts/read-session.mjs --latest --full
 *   node scripts/read-session.mjs --latest --source time-context
 *
 * 选项:
 *   --session <id|path>  会话 id(可只写前缀)或 .zstd 文件路径
 *   --latest             取 $DSH_HOME/sessions 下最近修改的会话
 *   --home <dir>         DSH_HOME(默认取环境变量,其次 ~/.dsh)
 *   --full               不截断消息文本(默认每条 240 字符)
 *   --source <kind>      只看指定 source.kind 的 user/message
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const SESSION_FILE = 'session.v4.jsonl.zstd'

function parseArgs(argv) {
  const args = { full: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    // pnpm 会把显式写的 `--` 原样传给脚本;跳过它,两种调用方式都能用。
    if (arg === '--') continue
    if (arg === '--full') args.full = true
    else if (arg === '--latest') args.latest = true
    else if (arg === '--session') args.session = argv[++index]
    else if (arg === '--home') args.home = argv[++index]
    else if (arg === '--source') args.source = argv[++index]
    else if (arg === '--help' || arg === '-h') args.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return args
}

/**
 * 按 zstd frame magic 切帧逐个解压。
 * 极端情况下压缩数据内部也可能出现同字节序列,这里按"能解就拼接、解失败就跳过"
 * 处理;对 DSH 会话日志(每帧几 KB 的 JSONL)实测稳定。
 */
function decompressFrames(file) {
  const buffer = readFileSync(file)
  const offsets = []
  for (let index = buffer.indexOf(ZSTD_MAGIC); index >= 0; index = buffer.indexOf(ZSTD_MAGIC, index + 1)) {
    offsets.push(index)
  }
  if (offsets.length === 0) throw new Error(`not a zstd file: ${file}`)
  const chunks = []
  for (let index = 0; index < offsets.length; index += 1) {
    const end = index + 1 < offsets.length ? offsets[index + 1] : buffer.length
    try {
      chunks.push(zstdDecompressSync(buffer.subarray(offsets[index], end)))
    } catch (error) {
      console.error(`frame ${index} at ${offsets[index]} skipped: ${error.message}`)
    }
  }
  return Buffer.concat(chunks).toString('utf8')
}

function listSessionFiles(home) {
  const files = []
  const walk = (dir) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.name === SESSION_FILE) files.push(path)
    }
  }
  walk(join(home, 'sessions'))
  return files
}

function resolveSessionFile(args) {
  const home = args.home ?? process.env.DSH_HOME ?? join(homedir(), '.dsh')
  if (args.session && args.session.endsWith('.zstd')) return { file: args.session, home }
  if (args.session) {
    const needle = args.session
    const match = listSessionFiles(home)
      .filter((file) => {
        const directory = basename(dirname(file))
        return directory === needle || directory === `session-${needle}` || directory.includes(needle)
      })
      .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0]
    if (!match) throw new Error(`no session matching ${JSON.stringify(needle)} under ${join(home, 'sessions')}`)
    return { file: match, home }
  }
  if (!args.latest) throw new Error('pass --latest or --session <id|path>')
  const latest = listSessionFiles(home).sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs)[0]
  if (!latest) throw new Error(`no ${SESSION_FILE} under ${join(home, 'sessions')}`)
  return { file: latest, home }
}

function readProfile(home, sessionId) {
  try {
    const state = JSON.parse(readFileSync(join(home, 'session-context-config.json'), 'utf8'))
    const profileId = state.sessions?.[sessionId]
    if (!profileId) return null
    const profile = state.profiles?.find((entry) => entry.id === profileId)
    return { profileId, profile, baseline: state.baseline }
  } catch {
    return null
  }
}

function textOf(content) {
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block?.type === 'text' ? String(block.text ?? '') : block?.type === 'reasoning' ? '' : ''))
    .join('')
}

function preview(text, full) {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (full) return oneLine
  return oneLine.length > 240 ? `${oneLine.slice(0, 240)}…` : oneLine
}

function summarize(file, home, args) {
  const events = decompressFrames(file)
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return null
      }
    })
    .filter(Boolean)
  const header = events.find((event) => event.type === 'session')
  const sessionId = header?.id ?? basename(dirname(file))
  const profile = readProfile(home, sessionId)

  console.log(`session: ${sessionId}`)
  console.log(`file:    ${file}`)
  if (header) {
    console.log(`cwd:     ${header.cwd ?? ''}`)
    console.log(`preset:  ${header.agentPreset ?? ''}  created: ${new Date(header.createdAt).toLocaleString()}`)
  }
  if (profile) {
    const channels = Object.entries(profile.profile?.channels ?? {}).map(([key, value]) => `${key}=${value}`)
    const contexts = Object.entries(profile.profile?.contexts ?? {}).filter(([, value]) => value === false).map(([key]) => key)
    const prompt = profile.profile?.prompt ?? {}
    console.log(`profile: ${profile.profileId} (${profile.profile?.name ?? ''})`)
    // v4 起 prompt 是 prefix/suffix 两个独立槽位(各 enabled/override/text);
    // 旧扁平 mode/text 形状仅作迁移入口,一并兼容显示。
    const slotOf = (slot) => {
      if (!slot || typeof slot !== 'object') return '(unset)'
      const state = `${slot.enabled ? 'on' : 'off'}${slot.override ? '/override' : ''}`
      return `${state} ${JSON.stringify(preview(String(slot.text ?? ''), args.full))}`
    }
    if (prompt.prefix !== undefined || prompt.suffix !== undefined) {
      console.log(`  prompt.prefix: ${slotOf(prompt.prefix)}`)
      console.log(`  prompt.suffix: ${slotOf(prompt.suffix)}`)
    } else {
      console.log(`  prompt: ${prompt.mode ?? '?'} ${JSON.stringify(preview(String(prompt.text ?? ''), args.full))}`)
    }
    console.log(`  channels off: ${channels.length > 0 ? channels.join(', ') : '(none)'}`)
    console.log(`  contexts off: ${contexts.length > 0 ? contexts.join(', ') : '(none)'}`)
    console.log(`  baseline: ${JSON.stringify(profile.baseline ?? '(none)')}`)
  } else {
    console.log('profile: (no session-context-config record for this session)')
  }

  const counts = new Map()
  for (const event of events) {
    const type = String(event.type)
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  console.log('')
  for (const event of events) {
    if (event.type === 'system/message') {
      const message = event.data?.message
      const text = textOf(message?.content)
      console.log(`[${event.seq}] system  ${message?.content?.length ? `${text.length} chars` : '(empty)'}  ${preview(text, args.full)}`)
      continue
    }
    if (event.type === 'user/message') {
      const kind = event.data?.source?.kind ?? '?'
      if (args.source && kind !== args.source) continue
      const text = textOf(event.data?.content)
      const sections = event.data?.source?.sections?.map((section) => section.name).filter(Boolean)
      const form = event.data?.source?.form ? `/${event.data.source.form}` : ''
      console.log(`[${event.seq}] user    ${kind}${form}  ${text.length} chars${sections?.length ? `  sections=[${sections.join(',')}]` : ''}  ${preview(text, args.full)}`)
      continue
    }
    if (event.type === 'request/header') {
      const config = event.data?.header?.config ?? {}
      const tools = event.data?.header?.tools?.length ?? 0
      console.log(`[${event.seq}] header  ${config.provider ?? '?'}/${config.model ?? '?'}  tools=${tools}`)
      continue
    }
    if (event.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content)
      console.log(`[${event.seq}] assistant  ${text.length} chars  ${preview(text, args.full)}`)
      continue
    }
    if (event.type === 'turn/start' || event.type === 'step/start' || event.type === 'turn/end' || event.type === 'step/end') {
      const data = event.data ?? {}
      console.log(`[${event.seq}] ${event.type}  turn=${data.turn}${data.step === undefined ? '' : ` step=${data.step}`}`)
    }
  }
  console.log('')
  console.log('event counts: ' + [...counts.entries()].sort((left, right) => right[1] - left[1]).map(([type, count]) => `${type}=${count}`).join('  '))
}

const USAGE = `usage: node scripts/read-session.mjs --latest [--full] [--source <kind>]
       node scripts/read-session.mjs --session <id|path> [--full] [--source <kind>]
       --home <dir>  DSH_HOME (default: $DSH_HOME or ~/.dsh)`

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log(USAGE)
} else {
  const { file, home } = resolveSessionFile(args)
  summarize(file, home, args)
}
