/**
 * 附加目录指令补充的状态机：触碰记账、按可见上下文对账、预算裁剪与提交。
 * @module host/instructions/supplement
 */
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, resolve } from 'node:path'
import { insideDirectory } from '../profiles.ts'
import {
  ancestorChain, applyBudget, budgetMarker, byteLength, frameText, loadChain, pathKey, projectRootWithin,
  recordedCwd, sectionText, sortByDepth, truncateUtf8,
} from './files.ts'
import { matchesReadRecord } from './read-record.ts'
import { visibleContext } from './visible-context.ts'
import {
  INSTRUCTION_SOURCE_KIND, type ComposedSupplement, type InstructionAgentLike, type InstructionBudget,
  type InstructionSessionLike, type InstructionSupplement, type InstructionSupplementOptions, type SeenFile,
  type SessionState, type SupplementChange,
} from './types.ts'

/**
 * 创建指令补充器。
 * @param options - 目录解析、工作目录、诊断与预算来源。
 * @returns 触碰记录与结算面。
 */
export function createInstructionSupplement(options: InstructionSupplementOptions): InstructionSupplement {
  const states = new WeakMap<object, SessionState>()

  const stateFor = (session: object): SessionState => {
    let state = states.get(session)
    if (state === undefined) {
      state = { pending: [], dirs: new Map(), seen: new Map(), markers: new Map() }
      states.set(session, state)
    }
    return state
  }

  /**
   * 该会话可补充的附加目录：目录集合里与工作目录**没有**包含关系的那几条，保持配置顺序。
   * 与工作目录有包含关系的一端由宿主的项目链负责，重复处理会让同一文件出现两次。
   */
  const supplementRoots = (session: InstructionSessionLike, cwd: string): string[] => {
    const roots: string[] = []
    for (const dir of options.directoriesFor(session)) {
      if (dir === '') continue
      if (insideDirectory(dir, cwd) || insideDirectory(cwd, dir)) continue
      roots.push(dir)
    }
    return roots
  }

  const touch = (agent: InstructionAgentLike, rawPath: string): void => {
    try {
      const session = agent.session
      if (session === undefined || session === null) return
      const cwd = options.cwdOf(session) ?? recordedCwd(session)
      if (cwd === undefined) return
      const path = isAbsolute(rawPath) ? resolve(rawPath) : resolve(cwd, rawPath)
      const root = supplementRoots(session, cwd).find(candidate => insideDirectory(path, candidate))
      if (root === undefined) return
      const state = stateFor(session)
      const dir = dirname(path)
      const exists = state.pending.some(item => pathKey(item.dir) === pathKey(dir) && pathKey(item.root) === pathKey(root))
      if (!exists) state.pending.push({ root, dir })
    } catch (error) {
      options.note('instructions touch', error)
    }
  }

  const compose = async (agent: InstructionAgentLike, signal?: AbortSignal): Promise<ComposedSupplement | undefined> => {
    signal?.throwIfAborted()
    const session = agent.session
    if (session === undefined || session === null) return undefined
    const state = stateFor(session)
    if (state.pending.length === 0) return undefined
    const cwd = options.cwdOf(session) ?? recordedCwd(session)
    // 工作目录不可用时不结算：pending 留着，等下一次能判定范围时再处理。
    if (cwd === undefined) return undefined

    let budget: InstructionBudget = {}
    try {
      budget = options.budget?.() ?? {}
    } catch (error) {
      options.note('instructions budget', error)
    }
    const maxBytes = typeof budget.maxBytes === 'number' && Number.isFinite(budget.maxBytes) ? budget.maxBytes : undefined
    const maxSourceBytes = typeof budget.maxSourceBytes === 'number' && Number.isFinite(budget.maxSourceBytes) && budget.maxSourceBytes > 0
      ? budget.maxSourceBytes
      : undefined
    // 宿主用非正数表示「不加载指令」：尊重它，并清掉待处理项，避免每步重扫。
    if (maxBytes !== undefined && maxBytes <= 0) {
      return { commit: () => { state.pending = [] } }
    }

    const rootsInOrder = supplementRoots(session, cwd)
    const knownRoots = new Set(rootsInOrder.map(pathKey))
    const nextDirs = new Map<string, Set<string>>()
    for (const [key, dirs] of state.dirs) {
      // 配置里已经不含的根（解绑、删目录）连同其记账一起丢掉，不发移除通知。
      if (knownRoots.has(key)) nextDirs.set(key, new Set(dirs))
    }
    const touchedByRoot = new Map<string, { root: string; dirs: Set<string> }>()
    for (const pending of state.pending) {
      const key = pathKey(pending.root)
      if (!knownRoots.has(key)) continue
      const entry = touchedByRoot.get(key) ?? { root: pending.root, dirs: new Set<string>() }
      entry.dirs.add(pending.dir)
      touchedByRoot.set(key, entry)
    }
    for (const [key, { root, dirs }] of touchedByRoot) {
      const known = nextDirs.get(key) ?? new Set<string>()
      for (const dir of dirs) {
        // 首次触碰该根：从它自己的项目根找到触碰目录；之后每次触碰只追加新链上的目录。
        const projectRoot = await projectRootWithin(dir, root)
        for (const entry of ancestorChain(projectRoot, dir)) known.add(entry)
      }
      known.add(resolve(root))
      nextDirs.set(key, known)
    }

    const changes: SupplementChange[] = []
    const sections: string[] = []
    const markers: string[] = []
    const nextSeen = new Map<string, SeenFile>()
    const nextMarkers = new Map(state.markers)
    for (const key of [...nextMarkers.keys()]) {
      // 配置里已经不含的附加目录，它的标记记账一并丢掉。
      if (!knownRoots.has(key)) nextMarkers.delete(key)
    }

    // 可见性只在本会话有会话面时成立；读不到就退回纯记账（旧口径）。
    const visible = visibleContext(session)
    for (const root of rootsInOrder) {
      const key = pathKey(root)
      const known = nextDirs.get(key)
      if (known === undefined || known.size === 0) continue
      const chain = sortByDepth(known)
      const files = await loadChain(chain, root, maxSourceBytes)
      signal?.throwIfAborted()
      // 「已下发」以当前上下文可见为准：压缩把消息移出 surface 之后，这些文件按未下发重发；
      // 文件被改后按可见的旧指纹认出「已更新」。读不到 surface 时退回 `seen` 记账。
      const previous = new Map<string, SeenFile & { readonly path: string }>()
      if (visible === undefined) {
        for (const [path, seen] of state.seen) {
          if (pathKey(seen.scope) !== key) continue
          previous.set(pathKey(path), { path, digest: seen.digest, scope: seen.scope })
        }
      } else {
        for (const [path, entry] of visible.files) {
          if (pathKey(entry.scope) !== key) continue
          previous.set(path, entry)
        }
      }
      // 预算只约束本次要下发的文件（新出现的、内容变了的）：已下发的不重发，也不会因为
      // 预算被「撤回」；被省略的保持未下发，下次触碰放得下时再补。比较用去首尾空白的指纹。
      // 模型已整份读过同一份内容（且那次读取仍可见）时也跳过——重复注入只是白占上下文；
      // 行内截断/上限截断按磁盘当前正文的可见前段比对（见 matchesReadRecord）。
      const reads = visible?.reads
      const deliver = files.filter((file) => {
        const path = pathKey(file.path)
        if (previous.get(path)?.digest === file.fingerprint) return false
        const read = reads?.get(path)
        return read === undefined || !matchesReadRecord(read, file.content)
      })
      const { kept, omitted, truncated } = applyBudget(deliver, root, maxBytes)
      const delivered = new Set(kept.map(file => file.path))
      for (const file of kept) {
        const action = previous.has(pathKey(file.path)) ? 'replace' : 'set'
        changes.push({ action, scope: root, path: file.path, digest: file.fingerprint })
        sections.push(action === 'set' ? sectionText(file, root) : `Updated instructions from: ${file.path}\n\n${file.content}`)
        nextSeen.set(file.path, { digest: file.fingerprint, scope: root })
      }
      // 文件还在、只是这次被预算省略：沿用旧记账——不算「已移除」，补发时仍按「已更新」下发。
      for (const file of files) {
        if (delivered.has(file.path)) continue
        const prior = previous.get(pathKey(file.path))
        if (prior !== undefined) nextSeen.set(prior.path, { digest: prior.digest, scope: prior.scope })
      }
      for (const [path, prior] of previous) {
        if (files.some(file => pathKey(file.path) === path)) continue
        changes.push({ action: 'remove', scope: prior.scope, path: prior.path, digest: prior.digest })
        sections.push(
          `Workspace instructions removed: ${prior.path}\n\nThe previously loaded instructions from this file no longer apply.`,
        )
      }
      if (maxBytes !== undefined) {
        let marker = budgetMarker(maxBytes, omitted, truncated)
        // 连标题都放不下、只剩标记时也守预算：标记本身截到放得下。
        if (kept.length === 0 && marker !== '') marker = truncateUtf8(marker, Math.max(0, maxBytes - byteLength(frameText(''))))
        // 标记只随裁剪结果变化下发一次：内容未变的后续触碰不再重复，否则每步多一条空消息；
        // 可见口径下压缩会连标记一起压掉，所以这时按「正文里还能不能找到它」判定。
        const alreadyVisible = visible === undefined ? state.markers.get(key) === marker : visible.text.includes(marker)
        if (marker !== '' && !alreadyVisible) markers.push(marker)
        if (marker === '') nextMarkers.delete(key)
        else nextMarkers.set(key, marker)
      }
    }

    const commit = (): void => {
      state.pending = []
      state.dirs = nextDirs
      state.seen = nextSeen
      state.markers = nextMarkers
    }

    if (sections.length === 0 && markers.length === 0) return { commit }

    return {
      message: {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: frameText([...markers, ...sections].join('\n\n')) }],
        source: { kind: INSTRUCTION_SOURCE_KIND, form: 'instructions', changes },
      },
      commit,
    }
  }

  return { touch, compose }
}
