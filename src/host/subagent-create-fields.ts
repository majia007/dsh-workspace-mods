/**
 * `session_spawn` 的具名配置/参数解析与 `ignored` 汇总。
 * @module host/subagent-create-fields
 */
import { renderDescriptionBody, type NamedSubagent, type SubagentsConfig } from '../subagent-config.ts'
import { fail } from './tool-errors.ts'
import {
  describeIdentity,
  describeValue,
  providedValue,
  type ParsedArgs,
} from './subagent-create-args.ts'
import {
  DEFAULT_LABEL,
  LABEL_MAX_LENGTH,
  UNASSIGNED_PROFILE,
  type EffectiveIdentity,
  type EffectiveRequestFields,
  type EffectiveRoute,
  type ProfileFailure,
  type ProfileSummary,
  type ResolvedConfig,
  type SubagentCreateReceipt,
} from './subagent-create-types.ts'

/** 按名称精确匹配具名配置；找不到时列出当前配置名或「（无）」。 */
export function resolveNamedConfig(config: SubagentsConfig, requested: string | undefined): ResolvedConfig {
  if (requested === undefined) return { configName: undefined, configItem: undefined }
  const items = Array.isArray(config.items) ? config.items : []
  const item = items.find(entry => entry.name === requested)
  if (item === undefined) {
    const names = items
      .map(entry => entry.name)
      .filter((name): name is string => typeof name === 'string' && name !== '')
    throw fail(
      names.length === 0
        ? `具名子代理配置「${requested}」不存在；当前没有具名配置（无）`
        : `具名子代理配置「${requested}」不存在；现有配置：${names.join('、')}`,
      'SESSION_SPAWN_UNKNOWN_CONFIG',
    )
  }
  return { configName: item.name, configItem: item }
}

/** `label`：用配置时取配置名，否则取 prompt 首行去空白后截 80 字符。 */
export function labelOf(configName: string | undefined, prompt: string): string {
  if (configName !== undefined) return configName
  const firstLine = prompt.split(/\r?\n/, 1)[0]?.trim() ?? ''
  const clipped = firstLine.slice(0, LABEL_MAX_LENGTH)
  return clipped === '' ? DEFAULT_LABEL : clipped
}

/**
 * 解析生效注入身份：上下文提示（自定义/不注入）> 使用描述信息（按描述正文渲染，登记只存正文、
 * `你是{name}` 的组装在渲染时做）> 工具参数 > 默认。
 * 描述与提示都未设置时：工具 identity 原文直注、identity_mode=auto 按生效字段拼标准格式正文。
 */
function resolveIdentity(
  configItem: NamedSubagent | undefined,
  parsed: ParsedArgs,
  fallback: SubagentsConfig['identityFallback'],
  profileNameOf: ((profileId: string) => string | undefined) | undefined,
  autoBody: string,
): EffectiveIdentity {
  const configPrompt = configItem?.contextPrompt
  if (configPrompt?.mode === 'custom') return { mode: 'custom', source: 'config', text: configPrompt.text }
  if (configPrompt?.mode === 'none') return { mode: 'none', source: 'config' }
  if (configPrompt?.mode === 'description' || configItem?.description !== undefined) {
    const body = configItem === undefined ? '' : renderDescriptionBody(configItem, fallback, profileNameOf)
    return { mode: 'auto', source: 'config', text: body }
  }
  if (parsed.identity !== undefined) return { mode: 'custom', source: 'tool', text: parsed.identity }
  if (parsed.identityMode === 'none') return { mode: 'none', source: 'tool' }
  if (parsed.identityMode === 'auto') return { mode: 'auto', source: 'tool', text: autoBody }
  return fallback === 'none'
    ? { mode: 'none', source: 'default' }
    : { mode: 'auto', source: 'default', text: autoBody }
}

/** 字段解析：具名配置字段已设置 → 用配置值并忽略工具参数；未设置 → 工具参数；否则默认。 */
export function resolveEffectiveFields(
  configName: string | undefined,
  configItem: NamedSubagent | undefined,
  parsed: ParsedArgs,
  fallback: SubagentsConfig['identityFallback'],
  profileNameOf?: (profileId: string) => string | undefined,
): EffectiveRequestFields {
  const configPreset = configItem?.preset
  const configRoute = configItem?.route
  const configInject = configItem?.injectAgentsMd
  const configProfile = configItem?.contextProfile
  const configDescription = configItem?.description
  const configPrompt = configItem?.contextPrompt
  const preset = configPreset ?? parsed.agentPreset
  const route: EffectiveRoute | undefined = configRoute !== undefined
    ? {
        provider: configRoute.provider,
        model: configRoute.model,
        ...(configRoute.reasoningEffort === undefined ? {} : { reasoningEffort: configRoute.reasoningEffort }),
      }
    : parsed.provider !== undefined && parsed.model !== undefined
      ? {
          provider: parsed.provider,
          model: parsed.model,
          ...(parsed.reasoningEffort === undefined ? {} : { reasoningEffort: parsed.reasoningEffort }),
        }
      : undefined
  const requestedInject = configInject ?? parsed.injectAgentsMd ?? true
  const explicitProfileId = configProfile ?? parsed.contextProfile
  // 工具 auto / 默认回落时按本次生效字段拼标准格式正文（与配置描述无关，注入渲染时统一组装）。
  const autoBody = renderDescriptionBody({
    name: configItem?.name ?? '',
    preset,
    route,
    injectAgentsMd: requestedInject,
    contextProfile: explicitProfileId,
    description: { mode: 'auto' },
  }, fallback, profileNameOf)
  return {
    configName,
    configPreset,
    configRoute,
    configInject,
    configProfile,
    configDescription,
    configPrompt,
    preset,
    route,
    requestedInject,
    explicitProfileId,
    identity: resolveIdentity(configItem, parsed, fallback, profileNameOf, autoBody),
  }
}

/**
 * 汇总被忽略的工具参数（字段顺序固定：agent_preset → 路由 → inject → 档位 → 身份）。
 * 档位失败与配置覆盖合并成单条 context_profile（不再同时出现两条矛盾记录）。
 */
export function collectIgnored(
  rawArgs: Record<string, unknown>,
  fields: EffectiveRequestFields,
  parsed: ParsedArgs,
  effectiveInject: boolean,
  assignedProfile: ProfileSummary | undefined,
  profileFailure: ProfileFailure | undefined,
): SubagentCreateReceipt['ignored'] {
  const ignored: SubagentCreateReceipt['ignored'] = []
  if (fields.configPreset !== undefined && parsed.agentPreset !== undefined) {
    ignored.push({
      field: 'agent_preset',
      provided: providedValue(rawArgs, 'agent_preset'),
      effective: fields.configPreset,
    })
  }
  if (fields.configRoute !== undefined) {
    if (parsed.provider !== undefined) {
      ignored.push({ field: 'provider', provided: providedValue(rawArgs, 'provider'), effective: fields.configRoute.provider })
    }
    if (parsed.model !== undefined) {
      ignored.push({ field: 'model', provided: providedValue(rawArgs, 'model'), effective: fields.configRoute.model })
    }
    if (parsed.reasoningEffort !== undefined) {
      ignored.push({
        field: 'reasoning_effort',
        provided: providedValue(rawArgs, 'reasoning_effort'),
        // 配置 route 未设思考等级时按模型默认档；这里用稳定文本「未设置」表示显式清空继承。
        effective: describeValue(fields.configRoute.reasoningEffort),
      })
    }
  }
  const injectOverriddenByConfig = fields.configInject !== undefined && parsed.injectAgentsMd !== undefined
  const injectOffByProfile = fields.requestedInject !== effectiveInject
    && (fields.configInject !== undefined || parsed.injectAgentsMd !== undefined)
  if (injectOverriddenByConfig || injectOffByProfile) {
    ignored.push({
      field: 'inject_agents_md',
      provided: fields.configInject !== undefined && parsed.injectAgentsMd === undefined
        ? String(fields.configInject)
        : providedValue(rawArgs, 'inject_agents_md'),
      effective: String(effectiveInject),
      ...(fields.configInject !== effectiveInject ? { reason: '档位关闭了工作区指令，最终不注入' } : {}),
    })
  }
  const configOverridesProfile = fields.configProfile !== undefined && parsed.contextProfile !== undefined
  if (configOverridesProfile || profileFailure !== undefined) {
    ignored.push({
      field: 'context_profile',
      provided: configOverridesProfile
        ? providedValue(rawArgs, 'context_profile')
        : profileFailure?.provided ?? fields.explicitProfileId ?? '',
      effective: assignedProfile === undefined ? UNASSIGNED_PROFILE : assignedProfile.id,
      ...(profileFailure === undefined ? {} : { reason: profileFailure.reason }),
    })
  }
  if (fields.configDescription !== undefined || fields.configPrompt !== undefined) {
    const effectiveIdentity = describeIdentity(fields.identity)
    if (parsed.identity !== undefined) {
      ignored.push({ field: 'identity', provided: providedValue(rawArgs, 'identity'), effective: effectiveIdentity })
    }
    if (parsed.identityMode !== undefined) {
      ignored.push({ field: 'identity_mode', provided: providedValue(rawArgs, 'identity_mode'), effective: effectiveIdentity })
    }
  }
  return ignored
}
