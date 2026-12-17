/**
 * 工作组配置的磁盘存取（Host 侧）。
 *
 * 状态落在 `$DSH_HOME/workspace-mods.json`（`DSH_HOME` 未设置时用 `~/.dsh`），
 * 与侧栏的浏览器存储键无关：后者只存视图状态，配置必须让 Host 在装配时读到。
 * 首次启动若新文件不存在而旧 `workspace-sidebar.json` 存在，读入归一化后写新文件并把
 * 旧文件改名 `.migrated`（保留原文件内容作回滚备份）。同步写入走「临时文件 + rename」。
 * 另有防抖入口，卸载时冲刷。
 * @module host/state-store
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultProfileState, normalizeProfileState, type WorkspaceProfileState } from './profiles.ts'

/** `DSH_HOME`（部署可覆盖）或 `~/.dsh`。 */
function dshHome(): string {
  return process.env['DSH_HOME'] || join(homedir(), '.dsh')
}

/** 配置文件绝对路径（v4 起改名到插件名）。 */
export function profileStatePath(): string {
  return join(dshHome(), 'workspace-mods.json')
}

/** 改名前的旧状态文件，只在迁移时读一次。 */
export function legacyProfileStatePath(): string {
  return join(dshHome(), 'workspace-sidebar.json')
}

/** 状态存取面：apply 层经此读写，不直接碰文件。 */
export interface ProfileStore {
  get state(): WorkspaceProfileState
  set state(next: WorkspaceProfileState)
  /** 磁盘读入；文件不存在时用默认状态，坏内容记诊断后回落默认。 */
  load(): void
  /**
   * 磁盘副本变了就重新读入。热重载会留下多份插件 runtime（HTTP 路由与工具落点不同），
   * 同一文件被几个实例各写各的；读状态前先跟一次盘，工具侧就能看到路由侧刚写的绑定。
   * @param force - 写操作前传 true，跳过节流窗口以防覆盖别的实例刚落盘的写入。
   */
  syncFromDisk(force?: boolean): void
  /** 显式修改组或绑定时须把落盘错误交回调用方，不能只写一条诊断。 */
  persistNow(throwOnFailure?: boolean): void
  persistSoon(): void
  /** 卸载时冲刷未落盘的防抖写入。 */
  flush(): void
}

/** 诊断记录函数（Host 侧 apply 注入；测试可传空实现）。 */
export type NoteFn = (source: string, error: unknown) => void

/** 两次 mtime 检查的最小间隔：装配期会高频读 state，别每次字段读都 stat 一次。 */
const SYNC_INTERVAL_MS = 50
/** 当前状态文件版本（与 profiles.ts 的 normalizeProfileState 输出的 version 同步）。 */
const CURRENT_STATE_VERSION = 4

/** 读到更高版本的状态文件时留诊断：未知字段会被归一化丢掉，不能静默降级。 */
function warnFutureStateVersion(parsed: unknown, note: NoteFn, source: string): void {
  const version = (parsed as { version?: unknown } | null | undefined)?.version
  if (typeof version === 'number' && Number.isFinite(version) && version > CURRENT_STATE_VERSION) {
    note(source, new Error(`状态文件版本 ${version} 高于当前支持的 ${CURRENT_STATE_VERSION}，未知字段将被忽略`))
  }
}

/**
 * 创建状态存取器。
 * @param note - 诊断记录（后台跟盘、冲刷失败不抛出）。
 * @returns 存取器。
 */
export function createProfileStore(note: NoteFn): ProfileStore {
  let state = defaultProfileState()
  let writeTimer: ReturnType<typeof setTimeout> | null = null
  let lastStamp = ''
  let lastCheck = 0

  /** 磁盘文件快照标识（mtime + 字节数）；读不到返回空串。 */
  const fileStamp = (): string => {
    try {
      const info = statSync(profileStatePath())
      return `${info.mtimeMs}:${info.size}`
    } catch {
      return ''
    }
  }

  const store: ProfileStore = {
    get state() {
      // 读之前跟一次盘：别的插件实例刚写进去的绑定/检出记录要能被读到，
      // 内存只当缓存（文件是唯一真源）。
      store.syncFromDisk()
      return state
    },
    set state(next) {
      state = next
    },
    load() {
      try {
        const parsed: unknown = JSON.parse(readFileSync(profileStatePath(), 'utf8'))
        warnFutureStateVersion(parsed, note, 'load')
        state = normalizeProfileState(parsed)
      } catch (error) {
        if ((error as { code?: unknown })?.code !== 'ENOENT') {
          note('load', error)
          state = defaultProfileState()
        } else {
          state = migrateLegacyState()
        }
      }
      lastStamp = fileStamp()
      lastCheck = Date.now()
    },
    syncFromDisk(force = false) {
      if (writeTimer !== null) {
        // 本实例还有没落盘的改动：先落盘（保住自己的写入），下一轮再跟盘。
        clearTimeout(writeTimer)
        writeTimer = null
        store.persistNow()
        return
      }
      const now = Date.now()
      if (!force && now - lastCheck < SYNC_INTERVAL_MS) return
      lastCheck = now
      const stamp = fileStamp()
      if (stamp === '' || stamp === lastStamp) return
      try {
        // 跟盘与启动首次 load 不同：Windows 并发 rename 瞬间可能出现 EBUSY/EPERM 或
        // 瞬态内容，失败时只记诊断并保留现有内存态，不把合法配置清回默认值，也不
        // 推进 lastStamp（下一次读会再试）。
        const parsed: unknown = JSON.parse(readFileSync(profileStatePath(), 'utf8'))
        warnFutureStateVersion(parsed, note, 'sync')
        state = normalizeProfileState(parsed)
        lastStamp = stamp
      } catch (error) {
        if ((error as { code?: unknown })?.code !== 'ENOENT') {
          note('sync', error)
        }
      }
    },
    persistNow(throwOnFailure = false) {
      const path = profileStatePath()
      // 独立临时文件名：多实例并发写盘时不共用同一个 `.tmp`，避免互相截断或 rename 撞车。
      const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
      try {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8')
        renameSync(temp, path)
        lastStamp = fileStamp()
        lastCheck = Date.now()
      } catch (error) {
        try {
          rmSync(temp, { force: true })
        } catch {
          // 清理临时文件失败不掩盖写入错误。
        }
        note('persist', error)
        if (throwOnFailure) throw error
      }
    },
    persistSoon() {
      if (writeTimer) clearTimeout(writeTimer)
      writeTimer = setTimeout(() => {
        writeTimer = null
        store.persistNow()
      }, 400)
    },
    flush() {
      if (writeTimer) {
        clearTimeout(writeTimer)
        writeTimer = null
        store.persistNow()
      }
    },
  }
  return store

  /**
   * 旧文件迁移：读入、归一化为 v4、写新文件，再把旧文件改名 `.migrated`。
   * 顺序保证中途失败最坏只是留下旧文件，既有配置不丢；旧文件损坏时记诊断后回落默认。
   */
  function migrateLegacyState(): WorkspaceProfileState {
    const legacy = legacyProfileStatePath()
    let migrated: WorkspaceProfileState
    try {
      migrated = normalizeProfileState(JSON.parse(readFileSync(legacy, 'utf8')))
    } catch (error) {
      if ((error as { code?: unknown })?.code !== 'ENOENT') note('load legacy', error)
      return defaultProfileState()
    }
    try {
      const path = profileStatePath()
      mkdirSync(dirname(path), { recursive: true })
      const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
      writeFileSync(temp, JSON.stringify(migrated, null, 2), 'utf8')
      renameSync(temp, path)
    } catch (error) {
      note('migrate persist', error)
      return migrated
    }
    try {
      renameSync(legacy, `${legacy}.migrated`)
    } catch (error) {
      note('migrate rename', error)
    }
    return migrated
  }
}
