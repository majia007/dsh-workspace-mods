#!/usr/bin/env node
/**
 * 上游同步检查：把本 fork 与 DSH checkout 的 ui-workspace 逐文件对账。
 *
 * 状态全部来自仓库内的 `upstream.json`（fork 基线提交、上次复核提交、文件映射、
 * 已决策的缺口清单），所以「跟踪上游」不依赖记忆或 session：换机器、重新 clone、
 * 过几周再跑，都能从同一份清单继续。
 *
 * 输出三块：
 * 1. 基线 / 上次复核 / 当前检出 HEAD，以及上次复核之后落在 watch 路径里的提交；
 * 2. 每个被 fork 的文件：上游自基线改了多少、fork 落后 HEAD 多少；
 * 3. `backlog`（已记录但尚未决策的上游功能）。
 *
 * 用法：
 *   node scripts/upstream-check.mjs                 # 人读报告
 *   node scripts/upstream-check.mjs --drift         # 连 fork 自身的有意差异一起列
 *   node scripts/upstream-check.mjs --update        # 复核完成后推进 reviewedThrough
 *   node scripts/upstream-check.mjs --json          # 机读
 *   node scripts/upstream-check.mjs --fail-on-drift # 有未复核提交时退出 1（挂 CI/定时任务）
 *
 * checkout 解析顺序：`--checkout` > `DSH_SRC` > `upstream.json` 的 defaultCheckout。
 * @module scripts/upstream-check
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const MANIFEST_PATH = join(ROOT, 'upstream.json')
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.css'])

/** 解析命令行；未知参数直接报错，避免拼错后静默跑成默认行为。 */
function parseArgs(argv) {
  const options = { checkout: undefined, update: false, failOnDrift: false, json: false, help: false, drift: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    switch (arg) {
      case '--checkout':
        index += 1
        options.checkout = argv[index]
        break
      case '--update':
        options.update = true
        break
      case '--fail-on-drift':
        options.failOnDrift = true
        break
      case '--json':
        options.json = true
        break
      case '--drift':
        options.drift = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        throw new Error(`未知参数：${arg}（--help 看用法）`)
    }
  }
  return options
}

/** 跑一条 git；用 spawnSync 是因为 `git diff --no-index` 有差异时退出码为 1 而非失败。 */
function git(repo, args) {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return {
    ok: result.status === 0,
    out: (result.stdout ?? '').trim(),
    err: (result.stderr ?? '').trim(),
    status: result.status,
  }
}

/** 把 numstat 的单行 `added\tremoved\tpath` 解析成计数；二进制记 0。 */
function parseNumstat(text) {
  let added = 0
  let removed = 0
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const [left, right] = line.split('\t')
    added += left === '-' ? 0 : Number(left) || 0
    removed += right === '-' ? 0 : Number(right) || 0
  }
  return { added, removed }
}

/** 递归列出 fork 的源码文件（POSIX 相对路径）。 */
function walkSource(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walkSource(path, out)
    else if (SOURCE_EXTENSIONS.has(extname(entry.name))) out.push(relative(ROOT, path).split(sep).join('/'))
  }
  return out
}

/** fork 相对路径 → 上游相对路径；没有对应文件时返回 undefined。 */
function upstreamPathOf(forkPath, manifest) {
  if (manifest.forkOnly.some(prefix => forkPath === prefix || forkPath.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`))) {
    return undefined
  }
  // 精确改写优先于前缀映射：vendor 下的文件来自别的包。
  if (manifest.overrides[forkPath] !== undefined) return manifest.overrides[forkPath]
  for (const [forkPrefix, upstreamPrefix] of Object.entries(manifest.mapping)) {
    if (forkPath === forkPrefix || forkPath.startsWith(`${forkPrefix}/`)) {
      return `${upstreamPrefix}${forkPath.slice(forkPrefix.length)}`
    }
  }
  return undefined
}

function describe(repo, commit) {
  const result = git(repo, ['describe', '--tags', commit])
  return result.ok ? result.out : undefined
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n/, ''))
    return 0
  }
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
  const checkout = resolve(options.checkout ?? process.env.DSH_SRC ?? manifest.upstream.defaultCheckout)

  const inside = git(checkout, ['rev-parse', '--is-inside-work-tree'])
  if (!inside.ok) throw new Error(`不是 git 仓库：${checkout}\n${inside.err}`)
  const head = git(checkout, ['rev-parse', 'HEAD']).out
  const baseline = manifest.upstream.baselineCommit
  if (!git(checkout, ['cat-file', '-e', `${baseline}^{commit}`]).ok) {
    throw new Error(`checkout 里没有基线提交 ${baseline}；先 git fetch --tags，或改 upstream.json 的 baselineCommit`)
  }
  const reviewed = manifest.upstream.reviewedThrough ?? baseline

  const commitLines = git(checkout, [
    'log', '--format=%H%x09%cs%x09%s', `${reviewed}..${head}`, '--', ...manifest.watch,
  ]).out
  const newCommits = commitLines === ''
    ? []
    : commitLines.split('\n').map((line) => {
      const [sha, date, ...subject] = line.split('\t')
      return { sha, date, subject: subject.join('\t') }
    })

  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-upstream-'))
  const files = []
  try {
    for (const forkPath of walkSource(join(ROOT, 'src', 'client'))) {
      const upstreamPath = upstreamPathOf(forkPath, manifest)
      if (upstreamPath === undefined) continue
      const exists = git(checkout, ['cat-file', '-e', `${head}:${upstreamPath}`]).ok
      if (!exists) {
        files.push({ forkPath, upstreamPath, missingUpstream: true, upstream: { added: 0, removed: 0 }, drift: { added: 0, removed: 0 } })
        continue
      }
      const upstreamDelta = parseNumstat(git(checkout, ['diff', '--numstat', `${baseline}..${head}`, '--', upstreamPath]).out)
      const snapshotPath = join(tempRoot, `${files.length}.upstream`)
      writeFileSync(snapshotPath, spawnSync('git', ['-C', checkout, 'show', `${head}:${upstreamPath}`], { maxBuffer: 64 * 1024 * 1024 }).stdout)
      const drift = parseNumstat(git(checkout, ['diff', '--no-index', '--numstat', '--', snapshotPath, join(ROOT, forkPath)]).out)
      files.push({ forkPath, upstreamPath, upstream: upstreamDelta, drift })
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }

  // 默认只列「上游真的改过」的文件：fork 自身的有意改动（行为改动、裁剪过的
  // vendor 副本）每次都报会让这张表失去信息量；--drift 才把纯本地差异也列出来。
  const drifted = files.filter(file => file.missingUpstream
    || file.upstream.added + file.upstream.removed > 0
    || (options.drift && file.drift.added + file.drift.removed > 0))
  const report = {
    checkout,
    head,
    headDescribe: describe(checkout, head),
    baseline,
    baselineDescribe: manifest.upstream.baselineDescribe,
    baselineDate: manifest.upstream.baselineDate,
    reviewedThrough: reviewed,
    reviewedAt: manifest.upstream.reviewedAt,
    newCommits,
    files: drifted,
    backlog: manifest.backlog,
  }

  if (options.update) {
    manifest.upstream.reviewedThrough = head
    manifest.upstream.reviewedAt = new Date().toISOString().slice(0, 10)
    manifest.upstream.reviewedAtDescribe = report.headDescribe
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  }

  if (options.json) {
    console.log(JSON.stringify({ ...report, updated: options.update }, null, 2))
  } else {
    console.log(`upstream checkout : ${checkout}`)
    console.log(`HEAD              : ${head.slice(0, 10)}  ${report.headDescribe ?? ''}`)
    console.log(`fork 基线         : ${baseline.slice(0, 10)}  ${manifest.upstream.baselineDescribe}  (${manifest.upstream.baselineDate})`)
    console.log(`上次复核          : ${manifest.upstream.reviewedAt ?? '-'} @ ${reviewed.slice(0, 10)}`)
    console.log('')
    console.log(`未复核提交（${reviewed.slice(0, 10)}..HEAD，watch 路径内）：${newCommits.length}`)
    for (const commit of newCommits) console.log(`  ${commit.sha.slice(0, 10)}  ${commit.date}  ${commit.subject}`)
    if (newCommits.length === 0) console.log('  （没有新提交；上游改动都已复核过）')
    console.log('')
    console.log('文件落后表（上游自基线有改动；--drift 连纯本地差异一起列）：')
    if (drifted.length === 0) console.log('  （无）')
    for (const file of drifted) {
      if (file.missingUpstream) {
        console.log(`  ${file.forkPath}  ← 上游已删除 ${file.upstreamPath}`)
        continue
      }
      const upstream = `+${file.upstream.added}/-${file.upstream.removed}`
      const drift = `+${file.drift.added}/-${file.drift.removed}`
      console.log(`  ${file.forkPath.padEnd(44)} 上游 ${upstream.padEnd(12)} fork↔HEAD ${drift}`)
    }
    console.log('')
    console.log(`已记录的缺口（backlog，共 ${manifest.backlog.length} 条）：`)
    for (const item of manifest.backlog) {
      const decision = item.decision === 'undecided' ? '待定' : item.decision === 'observe' ? '观察' : item.decision
      console.log(`  [${decision}] ${item.commit.split(',')[0].slice(0, 10)}  ${item.title}`)
      if (item.note) console.log(`             ${item.note}`)
    }
    console.log('')
    console.log('下一步：git -C <checkout> show <sha> -- ' + manifest.watch.join(' '))
    console.log('       复核后跑 `node scripts/upstream-check.mjs --update` 推进 reviewedThrough；')
    console.log('       决定的缺口改 upstream.json 的 backlog（decision: adopted / rejected / observe）。')
    if (options.update) console.log('\n已把 reviewedThrough 推进到 HEAD。')
  }

  if (options.failOnDrift && newCommits.length > 0) return 1
  return 0
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(`upstream-check: ${error.message}`)
  process.exitCode = 2
}
