/**
 * 触碰工具识别与宿主 `agent-instructions` 预算读取。
 * @module host/instructions/tools
 */
import type { InstructionBudget } from './types.ts'

/** 触发发现的第一方文件工具。 */
const FILE_TOUCH_TOOLS = new Set(['read', 'write', 'edit'])

/** 只认字符串 `file_path` 参数。 */
export function filePathOf(exec: { readonly arguments?: unknown }): string | undefined {
  const args = exec.arguments
  if (typeof args !== 'object' || args === null) return undefined
  const value = (args as Record<string, unknown>)['file_path']
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

/** 工具名是否属于触碰类。 */
export function isFileTouchTool(name: unknown): boolean {
  return typeof name === 'string' && FILE_TOUCH_TOOLS.has(name)
}

/**
 * 从 loader 读宿主 `agent-instructions` 行的预算配置。
 *
 * 预算属于部署配置（宿主行的 `maxBytes`/`maxSourceBytes`），本插件不复制一份常量：
 * 读得到就复用，读不到（没有 loader、该行被禁用、宿主未挂载）就返回空对象，
 * 调用方据此完全不裁剪。
 * @param ctx - Host 上下文（这里只取 `loader`）。
 * @returns 预算；字段缺失表示对应项不限制。
 */
export function readHostInstructionBudget(ctx: { get(name: string): unknown }): InstructionBudget {
  try {
    const loader = ctx.get('loader') as
      | { entries?(): Iterable<{ options?: { name?: unknown }; fiber?: { effectiveConfig?: unknown } }> }
      | undefined
    if (loader?.entries === undefined) return {}
    for (const entry of loader.entries()) {
      if (entry.options?.name !== '@deepseek-ai/dsh-agent-instructions') continue
      const config = entry.fiber?.effectiveConfig
      if (typeof config !== 'object' || config === null) continue
      const record = config as Record<string, unknown>
      const maxBytes = typeof record['maxBytes'] === 'number' ? record['maxBytes'] : undefined
      const maxSourceBytes = typeof record['maxSourceBytes'] === 'number' ? record['maxSourceBytes'] : undefined
      return {
        ...maxBytes === undefined ? {} : { maxBytes },
        ...maxSourceBytes === undefined ? {} : { maxSourceBytes },
      }
    }
  } catch {
    // loader 缺失或结构不符都按「读不到」处理：不裁剪，而不是把补充功能整个关掉。
  }
  return {}
}
