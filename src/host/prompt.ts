/**
 * 工作组配置的模型侧文本（Host 侧）。
 *
 * 注入点为运行时上下文（`systemPrompt.context`），与 `working-directory:current`
 * 同层：它进的是每个请求的 user 角色快照，不改进系统提示前缀，所以改配置不会
 * 让整段系统提示的缓存失效。
 *
 * 文本按**会话实际工作目录**渲染：会话可以以组里任何一条目录为工作区（绑定只要求
 * 包含），所以不能断言「主目录就是工作目录」——那样命中的是附加目录时，提示与沙箱
 * 边界会互相矛盾。
 *
 * **别名表覆盖组里每一条目录**：目录落在工作目录下（相等或在其下）时相对路径可达，
 * 但别名是命名信息、不是路径信息——只列「工作目录之外」的目录会让模型不知道自己的
 * 目录在组里叫什么（用户反馈：绑定后会话认不出自己工作区的别名）。可达性只影响下面
 * 那句解析纪律：工作目录之外的目录才要求展开成绝对路径。
 *
 * 只写「别名 → 绝对路径」与解析纪律：工具的相对路径仍按会话工作目录解析，
 * 因此跨目录引用必须由模型自己展开成绝对路径——宿主明确不允许改写工具参数
 * （见 checkout `docs/subsystems/tools.md` 的 PreToolDecision）。
 * @module host/prompt
 */
import { insideDirectory, type WorkspaceProfile } from './profiles.ts'

/** 运行时上下文名字；`session-context-config` 的档位开关按这个名字列出。 */
export const PROFILE_CONTEXT_NAME = 'workspace-sidebar:profiles'

/**
 * 上下文排序位置：紧随 `working-directory:current`（100）、先于
 * `sandbox:policy`（110），让「当前目录 → 其余目录 → 沙箱边界」连成一段。
 */
export const PROFILE_CONTEXT_ORDER = 105

/** 两个路径是否同一个目录：`insideDirectory` 双向成立即相等（含 win32 大小写与分隔符归一）。 */
function sameDirectory(left: string, right: string): boolean {
  return insideDirectory(left, right) && insideDirectory(right, left)
}

/** 映射键：分隔符归一，win32 才忽略大小写（posix 大小写敏感，不能整体小写）。 */
function sourceKey(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * 渲染一份配置的模型可见文本。
 *
 * 已绑定就总有内容：别名表本身就是要告诉模型的信息（含会话自己那条目录），
 * 不因目录都落在工作目录下而省略。
 *
 * `effective` 是「源目录 → 会话实际应操作的检出目录」映射（worktree 记录）：
 * 命中的行直接指向检出并标注源，按别名展开路径即落在检出上，不会写回源目录。
 * @param profile - 命中当前会话的配置。
 * @param cwd - 会话当前工作目录；拿不到时不标「当前工作目录」、解析纪律也不提相对路径。
 * @param effective - 源目录到检出目录的对应（无记录时为空）。
 * @returns 注入文本。
 */
export function renderProfileContext(
  profile: WorkspaceProfile,
  cwd?: string,
  effective: ReadonlyArray<{ readonly source: string; readonly path: string }> = [],
): string {
  const dirs = [
    { alias: profile.rootAlias, path: profile.root },
    ...profile.extras.map(extra => ({ alias: extra.alias, path: extra.path })),
  ]
  const bySource = new Map(effective.map(entry => [sourceKey(entry.source), entry.path]))
  const resolved = dirs.map(dir => {
    const path = bySource.get(sourceKey(dir.path)) ?? dir.path
    return { alias: dir.alias, path, source: path === dir.path ? undefined : dir.path }
  })
  // 标题固定叫「工作组」：叫「工作区」会与宿主的单目录工作区同名（模型会把工作组名填进
  // session_create 的 workspace）；不写目录数量，单目录的工作组（会话 cd 到工作组外）也成立。
  const header = `工作组「${profile.name}」的目录`
  const lines = [
    cwd === undefined ? `${header}：` : `${header}（当前工作目录：${cwd}）：`,
    ...resolved.map(dir => {
      const current = cwd !== undefined && sameDirectory(dir.path, cwd)
      // 未被检出覆盖的源目录行：cwd 落在其下时标「在其下」，避免模型以为自己不在任何
      // 工作组的目录里（手动 cd 进源仓库子目录的情形）。
      const below = !current && cwd !== undefined && dir.source === undefined && insideDirectory(cwd, dir.path)
      const marks: string[] = []
      if (current) marks.push('当前工作目录')
      else if (below) marks.push('当前工作目录在其下')
      if (dir.source !== undefined) marks.push(`源 ${dir.source}`)
      const mark = marks.length === 0 ? '' : `（${marks.join('；')}）`
      return `- ${dir.alias} → ${dir.path}${mark}`
    }),
  ]
  // 解析纪律只针对需要展开绝对路径的目录：全都在工作目录下时这句话没有约束对象。
  const hasOutside = cwd === undefined || resolved.some(dir => !insideDirectory(dir.path, cwd))
  if (hasOutside) {
    lines.push(cwd === undefined
      ? '提到这些目录时按别名对应到绝对路径，引用一律使用绝对路径，不要猜测未列出的路径。'
      : '提到不在当前工作目录下的目录时按别名对应到绝对路径，引用一律使用绝对路径，不要猜测未列出的路径；相对路径仍以当前工作目录为基准。')
  }
  return lines.join('\n')
}
