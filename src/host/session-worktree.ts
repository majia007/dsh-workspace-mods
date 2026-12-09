/**
 * 会话工具 `session_worktree`：把一个会话迁进 Git worktree，或切回源目录。
 *
 * 与 `session_create` 的 `worktree` 参数共用 `host/worktree.ts` 的同一个例程——两个入口
 * 只差「目标会话从哪来」：创建时是新会话，这里可以是调用方自己、也可以是任意主会话。
 *
 * 迁移只改会话的工作目录投影，不改 header.cwd：会话仍属于源工作区，工作组绑定、侧栏
 * 行位置、可写根都按原规则继续生效。对运行中的其他会话拒绝（换目录会让在跑轮次的相对
 * 路径假设失效），对冷会话先恢复（与 `session_send` 同路径）。
 * @module host/session-worktree
 */
import { fail } from './tool-errors.ts'
import type { ToolDefinition, ToolExecution } from './recall/types.ts'
import { worktreeExit, worktreeIntoMany, type WorktreeExitResult, type WorktreeHost, type WorktreeManyResult } from './worktree.ts'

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

const DESCRIPTION = [
  '在 Git worktree 与源目录之间切换会话的工作目录。',
  'action=enter（默认）：在绑定工作组的目录（未绑定时是会话所属工作区）上进入或创建检出并切过去；',
  '同名分支已有检出时直接切回它。source 省略时取该会话全部可用的 Git 仓库目录（组里每个仓库各一条），',
  '子仓库随父检出自动跟随。',
  'action=exit：切回记录的源目录。',
  'session_id 省略或给 current 表示调用方自己；name 省略由宿主生成分支名，from 省略从 HEAD 起。',
  '只改工作目录：不提交、不删除检出，工作区归属不变；创建与切回都由本插件自己跑 git。',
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
          description: 'enter（默认）进入或创建工作树检出；exit 切回记录的源目录。',
        },
        session_id: {
          type: 'string',
          description: '目标主会话 id；省略或给 current 表示调用方自己。',
        },
        source: {
          type: 'string',
          description: '可用目录的绝对路径（绑定工作组的组目录，或未绑定时的工作区目录）；省略时取该会话全部可用的 Git 仓库目录（工作组里每个仓库各一条）。',
        },
        name: {
          type: 'string',
          description: '分支名（也是检出目录名）；省略由宿主按前缀生成。该分支已存在时直接检出它。',
        },
        from: {
          type: 'string',
          description: '基准：本地 commit、分支或 tag；省略使用源仓库的 HEAD。',
        },
      },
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
        return {
          action: 'exit',
          session_id: sessionId,
          path: left.path,
          branch: left.branch,
          base_commit: left.baseCommit,
          repository_root: left.repositoryRoot,
          source: left.source,
          message: `已把会话 ${sessionId} 从 worktree 检出（分支 ${left.branch}）切回源目录 ${left.path}。`
            + (left.dirty === 0 ? '' : `检出里还有 ${left.dirty} 个未提交文件，仍留在原检出里。`)
            + '检出与分支保留。',
        }
      }
      const source = readText(args?.['source'], 'source')
      const name = readText(args?.['name'], 'name')
      const from = readText(args?.['from'], 'from')
      let result: WorktreeManyResult
      try {
        result = await worktreeIntoMany(host, sessionId, {
          sources: source === undefined ? [] : [source],
          ...name === undefined ? {} : { name },
          ...from === undefined ? {} : { from },
        }, exec)
      } catch (error) {
        // 已带错误码的失败原样上抛；其余包装成 WORKTREE_FAILED 并保留原文。
        if (error instanceof Error && 'code' in error) throw error
        throw fail(`迁移到 worktree 失败：${messageOf(error)}`, 'WORKTREE_FAILED')
      }
      const primary = result.primary
      const notes = [
        ...result.failures.map(failure => `${failure.source} 没建成：${failure.message}`),
        ...result.warnings,
      ]
      return {
        action: 'enter',
        session_id: sessionId,
        path: primary.path,
        branch: primary.branch,
        base_commit: primary.baseCommit,
        repository_root: primary.repositoryRoot,
        source: primary.source,
        message: `已把会话 ${sessionId} 迁到 worktree ${primary.path}（分支 ${primary.branch}，源仓库 ${primary.repositoryRoot}）。`
          + (notes.length === 0 ? '' : ` ${notes.join('；')}。`)
          + '会话的工作区归属与工作组绑定不变。',
      }
    },
  }
}
