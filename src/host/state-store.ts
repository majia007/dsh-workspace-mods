/**
 * 工作组配置的磁盘存取（Host 侧）。
 *
 * 状态落在 `$DSH_HOME/workspace-sidebar.json`（`DSH_HOME` 未设置时用 `~/.dsh`），
 * 与侧栏的浏览器存储键无关：后者只存视图状态，配置必须让 Host 在装配时读到。
 * 同步写入走「临时文件 + rename」。另有防抖入口，卸载时冲刷。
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

/** 配置文件绝对路径。 */
export function profileStatePath(): string {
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
        state = normalizeProfileState(JSON.parse(readFileSync(profileStatePath(), 'utf8')))
      } catch (error) {
        if ((error as { code?: unknown })?.code !== 'ENOENT') {
          note('load', error)
          state = defaultProfileState()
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
        state = normalizeProfileState(JSON.parse(readFileSync(profileStatePath(), 'utf8')))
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
}
