/**
 * 「隐藏空项目」开关的本机记录。
 *
 * 为什么不放进查看 store：侧栏的查看 store 属于宿主 `ui-workspace` 的注册项——本 fork 换的
 * 是那个注册项的组件，store 的 spec 与 actions 在实例创建时就被烘焙成固定方法表，插件往里
 * 加字段或动作在运行时没有任何效果（点菜单项只会调用一个不存在的 action，事件里直接抛错）。
 * 所以这条开关与草稿、异常中止已读记录同口径，只记本机浏览器：值为 '1' 表示隐藏，缺键、
 * 坏值或删键都读作关闭；读写失败只损失记忆，不影响渲染。
 * @module hide-empty
 */

/** 浏览器存储键：值为 '1' 表示隐藏空项目。 */
export const HIDE_EMPTY_PROJECTS_KEY = 'dsh-workspace-sidebar:hide-empty-projects'

/**
 * 取浏览器存储；离线测试或隐私模式下可能不存在或抛错。
 * @returns the storage, or null when unavailable.
 */
function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/**
 * 读「隐藏空项目」。
 * @param store - storage to read; defaults to the browser's localStorage.
 * @returns 是否隐藏画不出会话行的项目行。
 */
export function readHideEmptyProjects(store: Storage | null = browserStorage()): boolean {
  if (store === null) return false
  try {
    return store.getItem(HIDE_EMPTY_PROJECTS_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 写「隐藏空项目」；关闭时删掉键，让缺省状态回到「不隐藏」。
 * @param hide - 是否隐藏空项目。
 * @param store - storage to write; defaults to the browser's localStorage.
 */
export function writeHideEmptyProjects(hide: boolean, store: Storage | null = browserStorage()): void {
  if (store === null) return
  try {
    if (hide) store.setItem(HIDE_EMPTY_PROJECTS_KEY, '1')
    else store.removeItem(HIDE_EMPTY_PROJECTS_KEY)
  } catch {
    // 存储失败（配额、隐私模式）只损失记忆，不影响渲染。
  }
}
