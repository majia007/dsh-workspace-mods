/**
 * 工作组附加目录的工作区指令补充（Host 侧）。
 *
 * 宿主的 `agent-instructions` 把「项目指令链」定义成**从项目根到会话工作目录**的祖先链，
 * 触碰发现也只在工作目录的后代里展开（`descendantDirsBetween` 对 `..` 直接返回空）。
 * 工作组把组里其余目录变成可写根、提示与 `@` 补全的范围，唯独没让它们拥有自己的
 * `AGENTS.md`——于是跨仓库改代码时读不到该仓库的约定。
 *
 * 本模块补这一块，规则按工作组的语义扩展、不碰宿主：
 *
 * - **只在触碰时发现**：不预载。`read`/`write`/`edit` 第一次碰到某个附加目录下的文件，
 *   才扫「该附加目录自己的项目根 → 触碰目录」这条链（项目根各自找 `.git`，且不越出该附加目录）。
 * - **交给宿主的边界不重复**：与工作目录有包含关系的目录（工作目录本身、其祖先、其后代）
 *   一律跳过——宿主的项目链已经覆盖，重复注入会让同一份文件出现两次。
 * - **预算复用宿主配置**：每次注入前从 loader 读 `@deepseek-ai/dsh-agent-instructions`
 *   行的 `maxBytes`/`maxSourceBytes`；读不到就不做任何预算裁剪。预算按**每个附加目录本次下发的
 *   那一段**计（渲染后的整条消息），所以附加目录之间不会互相挤占；取舍与宿主同一套——先从最
 *   宽泛的开始整份省略，只剩最具体的一份仍放不下才截断它。
 * - **只下发变化**：内容没变的文件不重发；比较口径是去掉首尾空白后的指纹，纯排版改动不产生
 *   「已更新」。被预算省略的不进记账，下次触碰放得下时补发；预算标记只在裁剪结果变化时补发。
 * - **以「当前上下文可见」记账**：`seen` 只在读不到会话面时兜底。压缩（surface replace）会把
 *   已下发的消息移出 `surface.nodes`，模型从此看不到那些指令——之后的触碰按「没下发过」重发，
 *   与宿主 `agent-instructions` 的 `visibleInstructionChanges` 同一判据。
 * - **整份读过就不再注入**：模型用 `read` 整份读过某个指令文件（`offset` 从 1 起、行号连续；
 *   完整覆盖全部行，或因单行/字节/行数上限只返回前段——后者要求这次调用没显式 `limit` 到
 *   部分行），且那次读取仍在可见面里时，同一份内容不再重复下发。行内截断（长行带
 *   `... (line truncated to N chars)` 标记）不算没读完：比对时把磁盘正文按同一上限重渲染；
 *   被上限截断时只比已读前段并要求当前文件总行数不变。只读了一段、读完之后文件又改过、
 *   或未读尾部增删行都不算——判据取自 `tool/result` 的 `meta`（从 `sourceEventSeqs`
 *   回查 `tool/call` 确认调用是 `read` 并取显式 `limit`；结果裁剪器的替换事件会顺着
 *   `sourceEventSeqs` 递归追到原调用，查不到参数时上限前段不剪，宁可按未读重发）。与
 *   `@jia-tools/dsh-session-context-config` 的 `dedupeReadInstructions` 同口径（独立仓库各自
 *   保有实现，改一侧同步另一侧）。此项没有配置项，始终生效。
 * - **完整路径**：附加目录不在会话工作目录的投影根下，相对路径没有稳定含义，所以显示
 *   与 scope 都用绝对路径（工作组的提示段本来也要求跨目录用绝对路径）。
 *
 * 注入走 `agent/pre-step`（折进本步的批次，下一步立刻可见），消息是普通带来源的
 * user/message，因此可回放、可压缩。
 *
 * 实现按职责拆在 `host/instructions/`：类型面（`types.ts`）、文件发现/渲染/预算（`files.ts`）、
 * `read` 窗口判据（`read-record.ts`）、可见上下文（`visible-context.ts`）、状态机
 * （`supplement.ts`）与触碰工具/宿主预算读取（`tools.ts`）。本文件是对外公开面的稳定入口。
 * @module host/instructions
 */
export { createInstructionSupplement } from './instructions/supplement.ts'
export { filePathOf, isFileTouchTool, readHostInstructionBudget } from './instructions/tools.ts'
export { INSTRUCTION_SOURCE_KIND } from './instructions/types.ts'
export type {
  ComposedSupplement,
  InstructionAgentLike,
  InstructionBudget,
  InstructionSessionLike,
  InstructionSupplement,
  InstructionSupplementOptions,
  SupplementChange,
  SupplementMessage,
} from './instructions/types.ts'
