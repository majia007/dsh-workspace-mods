/**
 * 多根工作区配置的磁盘存取（Host 侧）。
 *
 * 状态落在 `$DSH_HOME/workspace-sidebar.json`（`DSH_HOME` 未设置时用 `~/.dsh`），
 * 与侧栏的浏览器存储键无关：后者只存视图状态，配置必须让 Host 在装配时读到。
 * 写入走「临时文件 + rename」并做 400ms 防抖，卸载时冲刷。
 * @module host/state-store
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  persistNow(): void
  persistSoon(): void
  /** 卸载时冲刷未落盘的防抖写入。 */
  flush(): void
}

/** 诊断记录函数（Host 侧 apply 注入；测试可传空实现）。 */
export type NoteFn = (source: string, error: unknown) => void

/**
 * 创建状态存取器。
 * @param note - 诊断记录（读取/写入失败不抛出，只记诊断，配置面保持可用）。
 * @returns 存取器。
 */
export function createProfileStore(note: NoteFn): ProfileStore {
  let state = defaultProfileState()
  let writeTimer: ReturnType<typeof setTimeout> | null = null

  const store: ProfileStore = {
    get state() {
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
    },
    persistNow() {
      try {
        const path = profileStatePath()
        mkdirSync(dirname(path), { recursive: true })
        const temp = `${path}.tmp`
        writeFileSync(temp, JSON.stringify(state, null, 2), 'utf8')
        renameSync(temp, path)
      } catch (error) {
        note('persist', error)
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
