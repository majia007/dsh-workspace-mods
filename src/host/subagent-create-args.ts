/**
 * `subagent_create` 的参数解析与文本化（纯函数）。
 *
 * 参数解析是触达宿主服务前的第一道门：任何未知字段、类型错误、越界或互斥组合都在这里
 * 报 `SUBAGENT_CREATE_INVALID_ARGS`，保证参数错误零副作用。被忽略参数的 `provided` /
 * `effective` 统一字符串化：字符串原样、布尔用 `String`、对象用 `JSON.stringify`、
 * undefined 写「未设置」。
 * @module host/subagent-create-args
 */
import {
  SUBAGENT_IDENTITY_TEXT_MAX,
  SUBAGENT_NAME_MAX,
  SUBAGENT_PRESET_MAX,
  SUBAGENT_ROUTE_FIELD_MAX,
  type SubagentIdentity,
} from '../subagent-config.ts'
import { fail } from './tool-errors.ts'
import { SUBAGENT_CREATE_PROPERTIES } from './subagent-create-schema.ts'

/** 工具名（错误信息用）。 */
export const SUBAGENT_CREATE_TOOL_NAME = 'subagent_create'
/** 宿主子代理名规则：1–32 位小写字母、数字或连字符，以字母开头。 */
const SUBAGENT_NAME_PATTERN = /^[a-z][a-z0-9-]{0,31}$/
/** 根代理保留名。 */
const RESERVED_AGENT_NAME = 'lead'
/** undefined 值在 ignored 里的固定文本。 */
export const UNSET_VALUE = '未设置'

/** 解析后的工具参数（可选字段为 undefined 表示未提供或空白）。 */
export interface ParsedArgs {
  readonly prompt: string
  readonly configName?: string
  readonly agentPreset?: string
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
  readonly injectAgentsMd?: boolean
  readonly contextProfile?: string
  readonly identity?: string
  readonly identityMode?: 'auto' | 'none'
  readonly name?: string
}

/** 把任意值转成 ignored 里的稳定文本。 */
export function describeValue(value: unknown): string {
  if (value === undefined) return UNSET_VALUE
  if (typeof value === 'string') return value
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (value === null) return 'null'
  try {
    const text = JSON.stringify(value)
    return text === undefined ? String(value) : text
  } catch {
    return String(value)
  }
}

/** 调用方传入的原始值（`provided` 保留原样，仅做文本化）。 */
export function providedValue(args: Record<string, unknown>, field: string): string {
  return describeValue(args[field])
}

/** 配置里的身份说明对象：按固定键序序列化，避免键插入顺序导致文本漂移。 */
export function describeIdentity(identity: SubagentIdentity): string {
  return identity.mode === 'custom'
    ? JSON.stringify({ mode: 'custom', text: identity.text })
    : JSON.stringify({ mode: identity.mode })
}

/** 读取必填文本参数：去空白后非空。 */
function readRequiredText(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw fail(`${field} 必须是字符串且不能为空`, 'SUBAGENT_CREATE_INVALID_ARGS')
  }
  const text = value.trim()
  if (text === '') throw fail(`${field} 不能为空`, 'SUBAGENT_CREATE_INVALID_ARGS')
  return text
}

/** 读取可选文本参数：未传或去空白后为空串都视为省略；超长与类型错误直接报错。 */
function readOptionalText(value: unknown, field: string, max?: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw fail(`${field} 必须是字符串`, 'SUBAGENT_CREATE_INVALID_ARGS')
  const text = value.trim()
  if (text === '') return undefined
  if (max !== undefined && text.length > max) {
    throw fail(`${field} 不能超过 ${max} 个字符`, 'SUBAGENT_CREATE_INVALID_ARGS')
  }
  return text
}

/** 读取可选布尔参数：只接受 boolean 或未传；null 等类型错误也明确拒绝。 */
function readOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw fail(`${field} 必须是布尔值`, 'SUBAGENT_CREATE_INVALID_ARGS')
  return value
}

/** 读取自定义身份说明：去空白后为空串直接报错（与具名配置保存校验同口径）。 */
function readIdentityText(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw fail('identity 必须是字符串', 'SUBAGENT_CREATE_INVALID_ARGS')
  const text = value.trim()
  if (text === '') {
    throw fail('identity 不能为空；不要自定义身份说明时省略它或改用 identity_mode', 'SUBAGENT_CREATE_INVALID_ARGS')
  }
  // 登记里的身份文本上限与具名配置一致；超限会在状态读盘归一化时被丢弃，提前拒绝。
  if (text.length > SUBAGENT_IDENTITY_TEXT_MAX) {
    throw fail(`identity 不能超过 ${String(SUBAGENT_IDENTITY_TEXT_MAX)} 个字符`, 'SUBAGENT_CREATE_INVALID_ARGS')
  }
  return text
}

/** 读取身份模式：只接受 auto / none 或未传。 */
function readIdentityMode(value: unknown): 'auto' | 'none' | undefined {
  if (value === undefined) return undefined
  if (value === 'auto' || value === 'none') return value
  throw fail('identity_mode 只能是 auto 或 none', 'SUBAGENT_CREATE_INVALID_ARGS')
}

/** 读取子代理名：空白视为省略，非空白按宿主规则校验。 */
function readOptionalName(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw fail('name 必须是字符串', 'SUBAGENT_CREATE_INVALID_ARGS')
  const text = value.trim()
  if (text === '') return undefined
  if (text === RESERVED_AGENT_NAME || !SUBAGENT_NAME_PATTERN.test(text)) {
    throw fail('name 必须匹配 ^[a-z][a-z0-9-]{0,31}$ 且不能是 lead（lead 是根代理名）', 'SUBAGENT_CREATE_INVALID_ARGS')
  }
  return text
}

/**
 * 解析并校验全部工具参数；任何类型/组合错误都在触达宿主前报 SUBAGENT_CREATE_INVALID_ARGS。
 * @param raw - 工具调用参数对象。
 * @returns 解析后的参数（未提供字段为 undefined）。
 */
export function parseSubagentCreateArgs(raw: Record<string, unknown>): ParsedArgs {
  const unknown = Object.keys(raw).find(key => !Object.hasOwn(SUBAGENT_CREATE_PROPERTIES, key))
  if (unknown !== undefined) throw fail(`${SUBAGENT_CREATE_TOOL_NAME} 未知参数：${unknown}`, 'SUBAGENT_CREATE_INVALID_ARGS')

  const prompt = readRequiredText(raw['prompt'], 'prompt')
  const configName = readOptionalText(raw['config'], 'config', SUBAGENT_NAME_MAX)
  const agentPreset = readOptionalText(raw['agent_preset'], 'agent_preset', SUBAGENT_PRESET_MAX)
  const provider = readOptionalText(raw['provider'], 'provider', SUBAGENT_ROUTE_FIELD_MAX)
  const model = readOptionalText(raw['model'], 'model', SUBAGENT_ROUTE_FIELD_MAX)
  const reasoningEffort = readOptionalText(raw['reasoning_effort'], 'reasoning_effort', SUBAGENT_ROUTE_FIELD_MAX)
  const injectAgentsMd = readOptionalBoolean(raw['inject_agents_md'], 'inject_agents_md')
  const contextProfile = readOptionalText(raw['context_profile'], 'context_profile', SUBAGENT_ROUTE_FIELD_MAX)
  const identity = readIdentityText(raw['identity'])
  const identityMode = readIdentityMode(raw['identity_mode'])
  const name = readOptionalName(raw['name'])

  if ((provider === undefined) !== (model === undefined)) {
    throw fail('provider 与 model 必须成对给出', 'SUBAGENT_CREATE_INVALID_ARGS')
  }
  if (reasoningEffort !== undefined && provider === undefined) {
    throw fail('reasoning_effort 只能与 provider、model 一起使用', 'SUBAGENT_CREATE_INVALID_ARGS')
  }
  if (identity !== undefined && identityMode !== undefined) {
    throw fail('identity 与 identity_mode 不能同时传', 'SUBAGENT_CREATE_INVALID_ARGS')
  }
  return {
    prompt,
    configName,
    agentPreset,
    provider,
    model,
    reasoningEffort,
    injectAgentsMd,
    contextProfile,
    identity,
    identityMode,
    name,
  }
}
