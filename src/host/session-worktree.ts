/**
 * 会话工具 `session_worktree`：把一个会话迁进某条源目录上已存在分支的
 * Git worktree，或退出。一次调用只负责一个源目录；要给多个仓库建检出，
 * 多调几次（只有主目录的检出切换会话工作目录，其它源目录只登记为附加检出）。
 *
 * 与 `session_create` 的 `worktree` 参数共用 `host/worktree.ts` 的进入例程——
 * 工具只用已建分支、不建分支、不选基准；创建时是新会话，这里是已有会话。
 *
 * 迁移只改会话的工作目录投影，不改 header.cwd：会话仍属于源工作区，工作组绑定、
 * 侧栏行位置都按原规则继续生效。对运行中的其他会话拒绝（换目录会让在跑轮次的
 * 相对路径假设失效），对冷会话先恢复（与 `session_send` 同路径）。
 * @module host/session-worktree
 */
import { fail } from './tool-errors.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import { worktreeExit, worktreeInto, type WorktreeExitResult, type WorktreeHost, type WorktreeManyResult } from './worktree.ts'

/** 工具返回：目标会话、动作、检出/源目录、分支与源仓库。 */
export interface SessionWorktreeResult {
  action: 'enter' | 'exit'
  session_id: string
  path: string
  branch: string
  base_commit: string
  repository_root: string
  source: string
  message: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 读取可选文本参数：空白串视为省略。 */
function readText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw fail(`${field} 必须是字符串`, 'SESSION_WORKTREE_INVALID_ARGS')
  const text = value.trim()
  return text.length === 0 ? undefined : text
}

/** 读取动作：缺省 enter，其余只接受 enter/exit。 */
function readAction(value: unknown): 'enter' | 'exit' {
  if (value === undefined || value === null) return 'enter'
  if (value === 'enter' || value === 'exit') return value
  throw fail('action 必须是 enter 或 exit', 'SESSION_WORKTREE_INVALID_ARGS')
}

// 描述只留 schema 表达不了的东西（规范见 docs/session-tools.md「工具定义描述规范」）：
// 各参数的缺省与取值范围都在参数说明里，谁来跑 git 是实现，模型不需要知道。
const DESCRIPTION = [
  '进入或创建 Git worktree 检出，或退出（主目录的检出切换会话工作目录，其它源目录只登记为附加检出、不动工作目录）。',
  '只改工作目录与检出记录：不提交、不删除检出，工作区归属不变。',
].join('')

/**
 * 构造 `session_worktree` 工具定义。
 * @param host - 宿主面（服务现取 + 本插件运行时的会话视图）。
 * @returns 宿主 `tools.register` 接受的工具定义。
 */
export function createSessionWorktreeTool(host: WorktreeHost): ToolDefinition<SessionWorktreeResult> {
  return {
    name: 'session_worktree',
    description: DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['enter', 'exit'],
          description: 'enter（默认）在一条源目录上检出已存在的分支；exit 清掉记录并把会话工作目录切回源目录（只登记过附加检出时工作目录不动）。',
        },
        session_id: {
          type: 'string',
          description: '目标主会话 id；省略或给 current 表示调用方自己。',
        },
        source: {
          type: 'string',
          description: '一条源目录的绝对路径（绑定工作组时取工作组的目录，未绑定时取会话所属工作区）；省略时取该会话的主目录，不看当前工作目录。一次调用只负责一个目录，要给多个仓库建检出就多调几次。',
        },
        name: {
          type: 'string',
          description: '原始分支名（不要预先 URL 编码；检出目录名对中文原样保留，只转义路径分隔符与 Windows 非法字符）。分支须事先在该仓库存在，工具不建分支。同一源目录已有别的分支的检出时须先 exit；不同源目录可以用各自的分支名。主目录的检出会成为会话工作目录，其它源目录只登记为附加检出。',
        },
      },
      required: ['name'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string' },
          session_id: { type: 'string' },
          path: { type: 'string' },
          branch: { type: 'string' },
          base_commit: { type: 'string' },
          repository_root: { type: 'string' },
          source: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['session_id', 'path', 'branch', 'base_commit', 'repository_root', 'source', 'message'],
      },
      render: (_args, value) => [{ type: 'text', text: value.message }],
    },
    // 迁移工作目录是写操作，不能与其他调用并行。
    isConcurrencySafe: () => false,
    async execute(args: Record<string, unknown> | undefined, exec: ToolExecution | undefined): Promise<SessionWorktreeResult> {
      exec?.signal?.throwIfAborted()
      const caller = exec?.agent?.session
      if (!caller || typeof caller.id !== 'string') {
        throw fail('session_worktree 需要一个调用会话（exec.agent）', 'SESSION_WORKTREE_MISSING_AGENT')
      }
      const requested = readText(args?.['session_id'], 'session_id')
      const sessionId = requested === undefined || requested === 'current' ? caller.id : requested
      if (readAction(args?.['action']) === 'exit') {
        let left: WorktreeExitResult
        try {
          left = await worktreeExit(host, sessionId, exec)
        } catch (error) {
          if (error instanceof Error && 'code' in error) throw error
          throw fail(`切回源目录失败：${messageOf(error)}`, 'WORKTREE_RESTORE_FAILED')
        }
        const leftPath = left.path ?? left.source
        const branchSummary = (left.branches.length > 0 ? left.branches : [left.branch]).join('、')
        const extraNote = left.moved && left.attached > 0 ? `并清掉 ${left.attached} 条附加检出记录。` : ''
        const lead = left.moved
          ? `已把会话 ${sessionId} 从 worktree 检出（分支 ${left.branch}）切回源目录 ${leftPath}。${extraNote}`
          : `已清掉会话 ${sessionId} 的 ${left.attached} 条附加检出记录（分支 ${branchSummary}）；会话工作目录未动。`
        return {
          action: 'exit',
          session_id: sessionId,
          path: leftPath,
          branch: left.branch,
          base_commit: left.baseCommit,
          repository_root: left.repositoryRoot,
          source: left.source,
          message: lead
            + (left.dirty === 0 ? '' : `检出里还有 ${left.dirty} 个未提交文件，仍留在原检出里。`)
            + '检出与分支保留。',
        }
      }
      const source = readText(args?.['source'], 'source')
      const name = readText(args?.['name'], 'name')
      if (name === undefined) {
        throw fail('enter 必须给出分支名（name）；分支须事先在目标仓库存在', 'SESSION_WORKTREE_INVALID_ARGS')
      }
      let result: WorktreeManyResult
      try {
        result = await worktreeInto(host, sessionId, {
          ...source === undefined ? {} : { source },
          name,
        }, exec)
      } catch (error) {
        // 已带错误码的失败原样上抛；其余包装成 WORKTREE_FAILED 并保留原文。
        if (error instanceof Error && 'code' in error) throw error
        throw fail(`迁移到 worktree 失败：${messageOf(error)}`, 'WORKTREE_FAILED')
      }
      const entered = result.entered
      const notes = [
        ...result.failures.map(failure => failure.message),
        ...result.warnings,
      ]
      // 回执按「是否切了 cwd」分流：附加检出不动 cwd，别把它说成迁移。
      const lead = result.becamePrimary === true
        ? `已把会话 ${sessionId} 迁到 worktree ${entered.path}（分支 ${entered.branch}，源仓库 ${entered.repositoryRoot}）。`
        : `已把源目录 ${entered.source} 的检出 ${entered.path}（分支 ${entered.branch}）登记为附加检出；会话工作目录未动（只有主目录的检出会切换 cwd）。`
      return {
        action: 'enter',
        session_id: sessionId,
        path: entered.path,
        branch: entered.branch,
        base_commit: entered.baseCommit,
        repository_root: entered.repositoryRoot,
        source: entered.source,
        message: lead
          + (notes.length === 0 ? '' : ` ${notes.join('；')}。`)
          + '会话的工作区归属与工作组绑定不变。',
      }
    },
  }
}
