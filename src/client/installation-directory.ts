/**
 * 安装目录确认：0.4.1 起 Host 以 `workspace/installation-directory` 拒绝
 * 安装目录内的新工作区，要求调用方确认后带 `acceptInstallationDirectory` 重试。
 * 错误按 name 匹配（各 client bundle 各带一份 WorkspaceCreateError 类）。
 */

/** 工作区创建入参（沿用宿主 WorkspaceCreateRequest 的用到字段）。 */
export interface WorkspaceCreateInput {
  path: string
  acceptInstallationDirectory?: boolean
}

/** 用户明确拒绝在安装目录内创建工作区（调用方据此跳过回退）。 */
export class InstallationDirectoryDeclinedError extends Error {
  constructor() {
    super('未确认使用安装目录，已取消创建工作区')
    this.name = 'InstallationDirectoryDeclinedError'
  }
}

/** 判断错误是否为用户明确拒绝安装目录确认。 */
export function isInstallationDirectoryDeclined(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'InstallationDirectoryDeclinedError'
}

/** 判断失败是否在要求确认安装目录。 */
export function awaitsInstallationDirectoryAcceptance(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'WorkspaceCreateError'
    && (reason as { rpcError?: { code?: unknown } }).rpcError?.code === 'workspace/installation-directory'
}

type ConfirmListener = () => void
let pendingConfirm: { path: string; resolve: (accepted: boolean) => void } | null = null
const confirmListeners = new Set<ConfirmListener>()

function notifyConfirm(): void {
  for (const listener of confirmListeners) listener()
}

/** 请求一次安装目录确认，由浏览区挂载的确认对话框应答；无挂载时按拒绝处理。 */
export function requestInstallationDirectoryConfirm(path: string): Promise<boolean> {
  if (confirmListeners.size === 0) return Promise.resolve(false)
  pendingConfirm?.resolve(false)
  return new Promise((resolve) => {
    pendingConfirm = { path, resolve }
    notifyConfirm()
  })
}

/** 当前等待确认的目录；无请求时为 null。 */
export function pendingInstallationDirectoryConfirm(): string | null {
  return pendingConfirm?.path ?? null
}

/** 订阅确认请求变化（供 useSyncExternalStore）。 */
export function subscribeInstallationDirectoryConfirm(listener: ConfirmListener): () => void {
  confirmListeners.add(listener)
  return () => { confirmListeners.delete(listener) }
}

/** 应答当前确认请求。 */
export function answerInstallationDirectoryConfirm(accepted: boolean): void {
  const current = pendingConfirm
  pendingConfirm = null
  notifyConfirm()
  current?.resolve(accepted)
}

/**
 * 创建工作区；遇到安装目录拒绝先请求确认，确认后带 accept 重试。
 * 取消返回 undefined，其他失败原样抛出。
 */
export async function createWorkspaceAcceptingInstallation<T>(
  create: (input: WorkspaceCreateInput) => Promise<T>,
  path: string,
): Promise<T | undefined> {
  try {
    return await create({ path })
  } catch (error) {
    if (!awaitsInstallationDirectoryAcceptance(error)) throw error
    if (!(await requestInstallationDirectoryConfirm(path))) return undefined
    return await create({ path, acceptInstallationDirectory: true })
  }
}
