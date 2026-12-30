/**
 * 工作组配置（Host 侧纯逻辑）。
 *
 * 一份配置（界面上叫「工作组」）= 自定名称 + 一组目录，每个目录都有别名，其中一个是
 * 默认主目录（「从工作组新建会话」的落地目录）。名称与目录名脱钩：同一默认主目录可以有多份
 * 工作组，它们互相独立，不靠「哪份优先」去裁决。
 *
 * 会话与工作组的关系只有一种：**显式绑定**（`sessions`）。绑定要求目录集合**包含**
 * 会话所属工作区（相等，不是「位于其下」——子目录是独立工作区）。新建、继承与面板
 * 改绑都显式写入。目录相同不会自动认领——两个工作组共用同一默认主目录时目录匹配
 * 必然只能挑一个，那正是「建了第二个却只见到第一个」的成因。
 *
 * 本文件不碰文件系统与 cordis：存取、注入、可写根在相邻模块，测试直读本文件。
 * @module host/profiles
 */
import { randomUUID } from 'node:crypto'
import { posix, win32 } from 'node:path'
import { DEFAULT_DISPLAY, normalizeDisplay, type DisplayConfig } from '../display.ts'
import { DEFAULT_MESSAGING, normalizeMessaging, type MessagingConfig } from '../messaging.ts'
import { DEFAULT_WORKTREE, normalizeWorktree, type WorktreeConfig } from '../worktree-config.ts'
import { DEFAULT_REFERENCE, normalizeReference, type ReferenceConfig } from '../reference-config.ts'
import {
  DEFAULT_SUBAGENTS_CONFIG,
  normalizeSubagentSessions,
  normalizeSubagentsConfig,
  type SubagentSessionRegistry,
  type SubagentsConfig,
} from '../subagent-config.ts'

/** 一个目录：模型看到的别名与真实绝对路径。 */
export interface WorkspaceExtra {
  /** 别名（如 `harness`），模型按它认目录；不参与路径解析。 */
  readonly alias: string
  /** 绝对目录路径。 */
  readonly path: string
}

/** 一份工作组配置。 */
export interface WorkspaceProfile {
  /** 稳定 id，与路径和名称都无关（改名、移动目录都不换 id）。 */
  readonly id: string
  /** 展示名，用户自定，不取目录名。 */
  readonly name: string
  /** 默认主目录：从工作组新建会话的默认落地目录；会话可以以组内任何一条目录为工作区。 */
  readonly root: string
  /** 默认主目录的别名（与附加目录同一套规则）。 */
  readonly rootAlias: string
  /** 其余目录，顺序即编辑器里的顺序。 */
  readonly extras: readonly WorkspaceExtra[]
}

/**
 * 一条会话绑定：工作组 id + 该会话的主目录。
 *
 * 创建/绑定时取会话工作区（不是 cwd 投影，worktree 检出不是工作区），分叉则复制父会话
 * 的有效主目录。旧数据没有这一项，读取时按工作组默认主目录解释，不反写。它决定工作树
 * 主检出与无参新会话的落点，不改变已有会话的工作区——header.cwd 不可变。
 */
export interface SessionBinding {
  /** 绑定的工作组 id。 */
  readonly profileId: string
  /** 会话主目录（绝对路径）；缺省时读取方按工作组默认主目录解释。 */
  readonly mainDir?: string
}

/** 一条检出（主检出或附加检出）：检出目录、分支名、源目录。 */
export interface WorkspaceWorktreeCheckout {
  /** 检出目录（绝对路径）。 */
  readonly path: string
  /** 该源目录上检出的分支名；不同源目录可以不同（server 用 `dev/`、admin 用 `feature/`）。 */
  readonly branch: string
  /** 源目录：绑定工作组/会话工作区里被选中的那条（退出时回到这里）。 */
  readonly source: string
}

/**
 * 一条 worktree 记录：主检出（会话 cwd 所在，可空）+ 附加检出。
 *
 * 只有**会话主目录**（未绑定时取所属工作区，再退会话头 cwd）的检出会把
 * 会话 cwd 切进检出；其余源目录的检出只登记为附加项——它们进可写根与 `@` 补全，但
 * 不动 cwd，所以宿主的「工作目录变了」通知与根 `AGENTS.md` 重发只在主目录切换时发生。
 */
export interface WorkspaceWorktreeRecord {
  /** 主检出：会话工作目录切过去的那一个；只登记了附加检出（cwd 未动）时为 null。 */
  readonly primary: WorkspaceWorktreeCheckout | null
  /** 创建时间（ISO）；只用于展示与诊断。 */
  readonly createdAt: string
  /** 其余源目录的检出：可写根、`@` 补全与工作组说明都按它们展开，但 cwd 不跟着走。 */
  readonly extras: readonly WorkspaceWorktreeCheckout[]
}

/** 持久化状态；`sessions` 是会话 → 显式绑定（工作组 + 会话主目录）。 */
export interface WorkspaceProfileState {
  readonly version: 4
  readonly profiles: readonly WorkspaceProfile[]
  readonly sessions: Readonly<Record<string, SessionBinding>>
  /**
   * 会话 → worktree 记录。只记本插件建的检出（不走上游的 `plugin:worktree/created`：
   * 读那条记录要 import 宿主运行时包，会破坏本包 `lib/index.js` 自包含）。
   */
  readonly worktrees: Readonly<Record<string, WorkspaceWorktreeRecord>>
  /** 侧栏显示配置（默认条数 / 自动折叠小时）；与工作组同一份文件、同一份快照。 */
  readonly display: DisplayConfig
  /** 会话间消息的限流配置（窗口秒数 / 窗口内条数）；同一份文件、同一份快照。 */
  readonly messaging: MessagingConfig
  /** Git 工作树配置（池目录 / 子仓库递归深度）；同一份文件、同一份快照。 */
  readonly worktree: WorktreeConfig
  /** `@` 补全配置（相对搜索根的额外匹配目录与每目录条目预算）；同一份文件、同一份快照。 */
  readonly reference: ReferenceConfig
  /** 子代理配置（具名子代理列表、描述信息/上下文提示与默认描述信息）。 */
  readonly subagents: SubagentsConfig
  /** 子代理会话登记（sessionId → 创建时生效的快照）；有界。 */
  readonly subagentSessions: SubagentSessionRegistry
}

/** 空状态。 */
export function defaultProfileState(): WorkspaceProfileState {
  return {
    version: 4,
    profiles: [],
    sessions: {},
    worktrees: {},
    display: DEFAULT_DISPLAY,
    messaging: DEFAULT_MESSAGING,
    worktree: DEFAULT_WORKTREE,
    reference: DEFAULT_REFERENCE,
    subagents: DEFAULT_SUBAGENTS_CONFIG,
    subagentSessions: {},
  }
}

/** 生成一份新配置的 id。 */
export function newProfileId(): string {
  return `ws_${randomUUID()}`
}

/**
 * 路径是否等于 `root` 或位于其下。
 * @param candidate - 被判断的绝对路径。
 * @param root - 待比较的根目录。
 * @param platform - 可注入平台，便于确定性测试。
 * @returns 包含关系；Windows 下大小写不敏感。
 */
export function insideDirectory(candidate: string, root: string, platform: NodeJS.Platform = process.platform): boolean {
  const api = platform === 'win32' ? win32 : posix
  const norm = (value: string): string => rootKey(api.resolve(value), platform)
  const child = norm(candidate)
  const parent = norm(root)
  if (child === parent) return true
  // 根目录自身的尾分隔符已在上一步剥掉；盘符根（`c:`）补分隔符后仍能正确判前缀。
  return child.startsWith(parent.endsWith(api.sep) ? parent : `${parent}${api.sep}`)
}

/**
 * 一份配置的目录集合（默认主目录在前，不随会话主目录重排）。
 * @param profile - 配置。
 * @returns 所有目录的绝对路径。
 */
export function profileDirectories(profile: WorkspaceProfile): readonly string[] {
  return [profile.root, ...profile.extras.map(extra => extra.path)]
}

/**
 * 会话所属工作区是否属于这份配置：目录集合里**有一条等于它**。
 *
 * 用相等而不是 `insideDirectory`：工作组里的其他目录若位于该工作区之下，仍然不是这个
 * 工作区；会话的工作区归属按目录 identity 算。
 * @param profile - 配置。
 * @param directory - 会话所属工作区的目录。
 * @param platform - 可注入平台，便于确定性测试。
 * @returns 是否属于这份配置。
 */
export function profileContainsDirectory(
  profile: WorkspaceProfile,
  directory: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return profileDirectoryOf(profile, directory, platform) !== undefined
}

/** 返回命中的配置路径：同目录的大小写、分隔符与点段只用于比较，不把调用方的写法带进绑定和后续操作。 */
export function profileDirectoryOf(
  profile: WorkspaceProfile,
  directory: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!isAbsolutePath(directory, platform)) return undefined
  const key = rootKey(directory, platform)
  return profileDirectories(profile).find(path => rootKey(path, platform) === key)
}

/**
 * 会话应使用哪份配置：只认显式绑定。
 *
 * 解析不再看会话目录——同一默认主目录下并存多份工作时，目录匹配只能挑一份，另一份就
 * 永远空着（且哪份被挑中取决于数组顺序）。会话属于哪个工作组由用户决定：从工作组
 * 新建，或在面板里「用于此会话」。绑定指向已删除的配置时视为未绑定。
 * @param state - 当前状态。
 * @param sessionId - 会话 id。
 * @returns 绑定的配置，或 `undefined`（不注入任何东西）。
 */
export function resolveProfile(
  state: WorkspaceProfileState,
  sessionId: string | undefined,
): WorkspaceProfile | undefined {
  if (sessionId === undefined) return undefined
  const binding = state.sessions[sessionId]
  if (binding === undefined) return undefined
  return state.profiles.find(profile => profile.id === binding.profileId)
}

/**
 * 校验并归一化一份待保存的配置。
 * @param input - 面板/路由收到的原始对象。
 * @param platform - 可注入平台。
 * @returns 归一化后的配置，或失败原因。
 */
export function normalizeProfileInput(
  input: unknown,
  platform: NodeJS.Platform = process.platform,
): { ok: true; profile: WorkspaceProfile } | { ok: false; error: string } {
  if (typeof input !== 'object' || input === null) return { ok: false, error: '配置必须是对象' }
  const record = input as Record<string, unknown>
  const id = typeof record['id'] === 'string' && record['id'].trim() !== '' ? record['id'].trim() : newProfileId()
  const name = typeof record['name'] === 'string' ? record['name'].trim() : ''
  if (name === '') return { ok: false, error: '名称不能为空' }
  if (name.length > 80) return { ok: false, error: '名称不能超过 80 个字符' }
  const root = typeof record['root'] === 'string' ? record['root'].trim() : ''
  if (root === '') return { ok: false, error: '默认主目录不能为空' }
  if (!isAbsolutePath(root, platform)) return { ok: false, error: `默认主目录必须是绝对路径：${root}` }
  const extras: WorkspaceExtra[] = []
  const aliases = new Set<string>()
  const paths = new Set<string>([rootKey(root, platform)])
  const rawExtras = Array.isArray(record['extras']) ? record['extras'] : []
  for (const raw of rawExtras) {
    if (typeof raw !== 'object' || raw === null) return { ok: false, error: '附加目录必须是对象' }
    const item = raw as Record<string, unknown>
    const alias = typeof item['alias'] === 'string' ? item['alias'].trim() : ''
    const path = typeof item['path'] === 'string' ? item['path'].trim() : ''
    if (alias === '') return { ok: false, error: '附加目录的别名不能为空' }
    if (!/^[^\s\\/:]+$/.test(alias)) return { ok: false, error: `别名不能包含空白或路径分隔符：${alias}` }
    if (path === '') return { ok: false, error: `附加目录 ${alias} 的路径不能为空` }
    if (!isAbsolutePath(path, platform)) return { ok: false, error: `附加目录 ${alias} 必须是绝对路径：${path}` }
    if (aliases.has(alias)) return { ok: false, error: `别名重复：${alias}` }
    const key = rootKey(path, platform)
    if (paths.has(key)) return { ok: false, error: `目录重复：${path}` }
    aliases.add(alias)
    paths.add(key)
    extras.push({ alias, path })
  }
  // 默认主目录别名：新配置一定带；旧文件（v1）没有这一项，按目录尾段补一个合法值——
  // 手写的缺字段不该让整份配置消失，补出来的别名与附加目录冲突时再退让一个后缀。
  const declared = typeof record['rootAlias'] === 'string' ? record['rootAlias'].trim() : ''
  let rootAlias = declared
  if (rootAlias === '') rootAlias = uniqueAlias(derivedAlias(root), aliases)
  else if (!/^[^\s\\/:]+$/.test(rootAlias)) return { ok: false, error: `默认主目录别名不能包含空白或路径分隔符：${rootAlias}` }
  else if (aliases.has(rootAlias)) return { ok: false, error: `别名重复：${rootAlias}` }
  return { ok: true, profile: { id, name, root, rootAlias, extras } }
}

/** 目录比较键：分隔符归一、去尾分隔符、Windows 下忽略大小写。 */
function rootKey(value: string, platform: NodeJS.Platform): string {
  // POSIX 的反斜杠可以是目录名的一部分，不能把 /app\ 认作 /app。
  return platform === 'win32'
    ? win32.normalize(value).replace(/\\+$/, '').toLowerCase()
    : posix.normalize(value).replace(/\/+$/, '')
}

/** 从目录路径推一个默认别名：末段、空白与分隔符换 `-`（与对话框的 `aliasOfPath` 同规则）。 */
export function derivedAlias(path: string): string {
  const segments = path.split(/[\\/]+/).filter(segment => segment !== '')
  const last = (segments[segments.length - 1] ?? '').replace(/\s+/g, '-').replace(/[\\/:]/g, '-')
  return last === '' ? 'root' : last
}

/** 别名去重：冲突时追加 `-2`、`-3`……（只用于补出来的别名，用户填的冲突要报错）。 */
function uniqueAlias(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * 从磁盘内容还原状态：坏字段静默丢弃，坏配置整份丢弃（不让一条坏数据毁掉面板）。
 * 读入接受 v1–v4（不按 `version` 分支，缺字段补默认、未知字段丢弃）：v1 没有
 * `rootAlias`、多一个 `default` 字段，别名按目录尾段补；v2 绑定是字符串；v3 加了配置段；
 * v4 新增 `reference` 匹配目录、子代理配置与会话登记，旧文件缺这些段时补空段、不改任何既有值。输出恒为 v4。
 * @param raw - `JSON.parse` 后的值。
 * @param platform - 可注入平台。
 * @returns 归一化状态。
 */
export function normalizeProfileState(raw: unknown, platform: NodeJS.Platform = process.platform): WorkspaceProfileState {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const profiles: WorkspaceProfile[] = []
  const ids = new Set<string>()
  for (const candidate of Array.isArray(record['profiles']) ? record['profiles'] : []) {
    const result = normalizeProfileInput(candidate, platform)
    if (!result.ok) continue
    const profile = result.profile
    if (ids.has(profile.id)) continue
    ids.add(profile.id)
    profiles.push(profile)
  }
  const sessions: Record<string, SessionBinding> = {}
  const rawSessions = typeof record['sessions'] === 'object' && record['sessions'] !== null
    ? record['sessions'] as Record<string, unknown>
    : {}
  for (const [sessionId, value] of Object.entries(rawSessions)) {
    if (sessionId === '') continue
    // v2 的绑定是一个字符串；v3 起是 `{ profileId, mainDir? }`。两种都读得懂。
    const raw = typeof value === 'string' ? { profileId: value } : value
    if (typeof raw !== 'object' || raw === null) continue
    const binding = raw as Record<string, unknown>
    const profileId = binding['profileId']
    if (typeof profileId !== 'string' || !ids.has(profileId)) continue
    const declared = typeof binding['mainDir'] === 'string' ? binding['mainDir'].trim() : ''
    sessions[sessionId] = declared !== '' && isAbsolutePath(declared, platform)
      ? { profileId, mainDir: declared }
      : { profileId }
  }
  return {
    version: 4,
    profiles,
    sessions,
    worktrees: normalizeWorktrees(record['worktrees'], platform),
    display: normalizeDisplay(record['display']),
    messaging: normalizeMessaging(record['messaging']),
    worktree: normalizeWorktree(record['worktree']),
    reference: normalizeReference(record['reference']),
    subagents: normalizeSubagentsConfig(record['subagents']),
    subagentSessions: normalizeSubagentSessions(record['subagentSessions']),
  }
}

/**
 * 还原一条检出：字段不完整或路径不是绝对路径的整条丢弃（坏记录不该让面板报错，
 * 也不该让它显示一个不存在的检出）。
 * @param value - 文件里的检出对象。
 * @param platform - 可注入平台。
 * @returns 归一化后的检出，或 `undefined`（丢掉）。
 */
function normalizeCheckout(value: unknown, platform: NodeJS.Platform): WorkspaceWorktreeCheckout | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const item = value as Record<string, unknown>
  const path = typeof item['path'] === 'string' ? item['path'].trim() : ''
  const branch = typeof item['branch'] === 'string' ? item['branch'].trim() : ''
  const sourceDir = typeof item['source'] === 'string' ? item['source'].trim() : ''
  if (!isAbsolutePath(path, platform) || !isAbsolutePath(sourceDir, platform) || branch === '') return undefined
  return { path, branch, source: sourceDir }
}

/**
 * 还原 worktree 记录：主检出可空（只登记了附加检出），旧版本把主检出写在顶层
 * `path`/`branch`/`source`，这里按同一形状读入并升级。
 * @param raw - 文件里的 `worktrees` 段。
 * @param platform - 可注入平台。
 * @returns 归一化后的记录表。
 */
function normalizeWorktrees(raw: unknown, platform: NodeJS.Platform): Record<string, WorkspaceWorktreeRecord> {
  const source = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const worktrees: Record<string, WorkspaceWorktreeRecord> = {}
  for (const [sessionId, value] of Object.entries(source)) {
    if (sessionId === '' || typeof value !== 'object' || value === null) continue
    const item = value as Record<string, unknown>
    const createdAt = typeof item['createdAt'] === 'string' ? item['createdAt'] : ''
    const primary = 'primary' in item ? normalizeCheckout(item['primary'], platform) ?? null : normalizeCheckout(item, platform) ?? null
    const extras: WorkspaceWorktreeCheckout[] = []
    for (const rawExtra of Array.isArray(item['extras']) ? item['extras'] : []) {
      const extra = normalizeCheckout(rawExtra, platform)
      if (extra !== undefined) extras.push(extra)
    }
    if (primary === null && extras.length === 0) continue
    worktrees[sessionId] = { primary, createdAt, extras }
  }
  return worktrees
}

/** 把一份配置写回状态：同 id 覆盖并保持原位，新配置追加到末尾。 */
export function upsertProfile(state: WorkspaceProfileState, profile: WorkspaceProfile): WorkspaceProfileState {
  const existingIndex = state.profiles.findIndex(item => item.id === profile.id)
  if (existingIndex < 0) return { ...state, profiles: [...state.profiles, profile] }
  const profiles = state.profiles.map(item => item.id === profile.id ? profile : item)
  return { ...state, profiles }
}

/** 删除配置并清掉指向它的会话绑定。 */
export function removeProfile(state: WorkspaceProfileState, id: string): WorkspaceProfileState {
  const sessions = Object.fromEntries(
    Object.entries(state.sessions).filter(([, binding]) => binding.profileId !== id),
  )
  return { ...state, profiles: state.profiles.filter(profile => profile.id !== id), sessions }
}

/**
 * 写入/清除一份会话绑定（清除或指向未知配置时直接删掉那条记录）。
 * @param mainDir - 会话主目录；省略表示「按工作组默认主目录解释」（旧数据与未落地主目录的绑定）。
 */
export function bindSession(
  state: WorkspaceProfileState,
  sessionId: string,
  profileId: string | null,
  mainDir?: string,
): WorkspaceProfileState {
  const sessions = { ...state.sessions }
  if (profileId === null || !state.profiles.some(profile => profile.id === profileId)) delete sessions[sessionId]
  else sessions[sessionId] = mainDir === undefined || mainDir === ''
    ? { profileId }
    : { profileId, mainDir }
  return { ...state, sessions }
}

/** 与宿主 fullyQualifiedWorkspacePath 一致：win32.isAbsolute 会放过依赖当前盘符的 `\work`。 */
export function isAbsolutePath(path: string, platform: NodeJS.Platform = process.platform): boolean {
  if (path.includes('\0')) return false
  if (platform !== 'win32') return posix.isAbsolute(path)
  const root = win32.parse(path).root
  return win32.isAbsolute(path) && root !== '\\' && root !== '/'
}
