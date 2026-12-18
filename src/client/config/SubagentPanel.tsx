/**
 * 「子代理」页签：默认描述信息与具名子代理列表编辑（已创建条目默认折叠、新建条目默认展开）。
 *
 * 纯渲染组件：草稿、校验、保存状态机在 `page-model.ts` 与 `ConfigPage.tsx`；这里只把
 * 字段编辑（name/description/contextPrompt/preset/route/inject/profile）映射成 `onPatch`/`onChange`。
 * @module client/config/SubagentPanel
 */
import { useState, type ReactElement } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { SUBAGENT_IDENTITY_TEXT_MAX, SUBAGENT_NAME_MAX, type SubagentOptions } from '../../subagent-config.ts'
import { Card, PanelActions, SelectControl, type PanelProps } from './ConfigControls.tsx'
import {
  CONTEXT_PROMPT_OPTIONS, DESCRIPTION_MODE_OPTIONS, effortSelectOptions, emptySubagentDraftItem, IDENTITY_FALLBACK_OPTIONS,
  INJECT_AGENTS_MD_OPTIONS, modelSelectOptions, modelsUnavailableReason, presetSelectOptions,
  presetsUnavailableReason, profileSelectOptions, profilesUnavailableReason, providerSelectOptions,
  routeAfterModelChange, routeAfterProviderChange,
  type SubagentItemDraft, type SubagentsDraft,
} from './page-model.ts'
import css from './ConfigPage.module.css'

/** 一条具名子代理的编辑块。 */
export function SubagentItemEditor({ index, expanded, item, options, presetReason, modelsReason, profileReason, onPatch, onRemove, onToggleExpand }: {
  readonly index: number
  /** 是否展开编辑区（已创建条目默认折叠、新建条目默认展开，由面板按基线判定）。 */
  readonly expanded: boolean
  readonly item: SubagentItemDraft
  readonly options: SubagentOptions
  readonly presetReason: string | null
  readonly modelsReason: string | null
  readonly profileReason: string | null
  readonly onPatch: (patch: Partial<SubagentItemDraft>) => void
  readonly onRemove: () => void
  readonly onToggleExpand: () => void
}): ReactElement {
  const presetOptions = presetSelectOptions(options.presets, item.preset)
  const providerOptions = providerSelectOptions(options.models, item.provider)
  const modelOptions = modelSelectOptions(options, item.provider, item.model)
  const effortOptions = effortSelectOptions(options, item.provider, item.model, item.reasoningEffort)
  const profileOptions = profileSelectOptions(options.profiles, item.contextProfile)
  const presetDisabled = !options.presets.available
  const modelsDisabled = !options.models.available
  const providerEmpty = item.provider.trim() === ''
  const modelEmpty = item.model.trim() === ''
  const modelDisabled = modelsDisabled || providerEmpty
  const effortDisabled = modelsDisabled || providerEmpty || modelEmpty
  const profileDisabled = !options.profiles.available
  const title = item.name.trim() === '' ? `子代理 ${index + 1}` : `子代理 ${index + 1} · ${item.name.trim()}`
  const descriptionModeHint = DESCRIPTION_MODE_OPTIONS.find(option => option.value === item.descriptionMode)?.title ?? ''
  const contextPromptHint = CONTEXT_PROMPT_OPTIONS.find(option => option.value === item.contextPromptMode)?.title ?? ''
  return (
    <div className={css.configPageSubagentItem} data-subagent-index={index}>
      <div className={css.configPageSubagentHead}>
        <button
          type="button"
          className={css.configPageSubagentTitleButton}
          aria-expanded={expanded}
          aria-label={expanded ? `收起第 ${index + 1} 个具名子代理的编辑区` : `展开第 ${index + 1} 个具名子代理开始编辑`}
          onClick={onToggleExpand}
        >
          <span className={css.configPageSubagentTitle}>{title}</span>
        </button>
        <span className={css.configPageSubagentActions}>
          <button
            type="button"
            className={css.configPageItemToggle}
            aria-expanded={expanded}
            aria-label={expanded ? `收起第 ${index + 1} 个具名子代理的编辑区` : `展开第 ${index + 1} 个具名子代理开始编辑`}
            onClick={onToggleExpand}
          >
            {expanded ? '收起' : '编辑'}
          </button>
          <button
            type="button"
            className={css.configPageRemoveItem}
            data-action="remove-subagent"
            data-index={index}
            aria-label={`删除第 ${index + 1} 个具名子代理`}
            onClick={onRemove}
          >
            删除
          </button>
        </span>
      </div>
      {expanded && (
        <>
      <label className={css.configPageSubagentInlineRow}>
        <span className={`${css.configPageFieldLabel} ${css.configPageSubagentInlineLabel}`}>名称</span>
        <input
          className={`${css.configPageInput} ${css.configPageSubagentInlineFieldWidth}`}
          type="text"
          value={item.name}
          aria-label={`第 ${index + 1} 个具名子代理的名称`}
          data-field={`subagents.item.${index}.name`}
          placeholder={`1–${SUBAGENT_NAME_MAX} 个字符，名称唯一`}
          onChange={event => { onPatch({ name: event.target.value }) }}
        />
      </label>
      <div className={css.configPageSubagentInlineRow}>
        <span className={`${css.configPageFieldLabel} ${css.configPageSubagentInlineLabel}`}>描述信息</span>
        <div className={css.configPageControl}>
          <SelectControl
            className={css.configPageSubagentInlineFieldWidth}
            field={`subagents.item.${index}.descriptionMode`}
            label={`第 ${index + 1} 个具名子代理的描述信息`}
            value={item.descriptionMode}
            options={DESCRIPTION_MODE_OPTIONS}
            onChange={value => { onPatch({ descriptionMode: value === 'custom' || value === 'auto' || value === 'none' ? value : '' }) }}
          />
          <span className={css.configPageHint}>{descriptionModeHint}</span>
        </div>
        {item.descriptionMode === 'custom' && (
          <textarea
            className={`${css.configPageTextarea} ${css.configPageSubagentFill} ${css.configPageSubagentInlineControl}`}
            value={item.descriptionText}
            rows={4}
            aria-label={`第 ${index + 1} 个具名子代理的自定义描述信息`}
            data-field={`subagents.item.${index}.descriptionText`}
            placeholder={`1–${SUBAGENT_IDENTITY_TEXT_MAX} 个字符；保存时去掉首尾空白后校验`}
            onChange={event => { onPatch({ descriptionText: event.target.value }) }}
          />
        )}
      </div>
      <div className={css.configPageSubagentInlineRow}>
        <span className={`${css.configPageFieldLabel} ${css.configPageSubagentInlineLabel}`}>上下文提示</span>
        <div className={css.configPageControl}>
          <SelectControl
            className={css.configPageSubagentInlineFieldWidth}
            field={`subagents.item.${index}.contextPromptMode`}
            label={`第 ${index + 1} 个具名子代理的上下文提示`}
            value={item.contextPromptMode}
            options={CONTEXT_PROMPT_OPTIONS}
            onChange={value => { onPatch({ contextPromptMode: value === 'none' || value === 'custom' ? value : '' }) }}
          />
          <span className={css.configPageHint}>{contextPromptHint}</span>
        </div>
        {item.contextPromptMode === 'custom' && (
          <textarea
            className={`${css.configPageTextarea} ${css.configPageSubagentFill} ${css.configPageSubagentInlineControl}`}
            value={item.contextPromptText}
            rows={4}
            aria-label={`第 ${index + 1} 个具名子代理的自定义上下文提示`}
            data-field={`subagents.item.${index}.contextPromptText`}
            placeholder={`1–${SUBAGENT_IDENTITY_TEXT_MAX} 个字符；保存时去掉首尾空白后校验`}
            onChange={event => { onPatch({ contextPromptText: event.target.value }) }}
          />
        )}
      </div>
      <div className={css.configPageField}>
        <div className={css.configPageSubagentGrid3}>
          <label className={css.configPageField}>
            <span className={css.configPageFieldLabel}>提供方</span>
            <SelectControl
              className={css.configPageSubagentFill}
              field={`subagents.item.${index}.provider`}
              label={`第 ${index + 1} 个具名子代理的模型提供方`}
              value={item.provider}
              options={providerOptions}
              disabled={modelsDisabled}
              onChange={value => { onPatch(routeAfterProviderChange(options, item, value)) }}
            />
          </label>
          <label className={css.configPageField}>
            <span className={css.configPageFieldLabel}>模型</span>
            <SelectControl
              className={css.configPageSubagentFill}
              field={`subagents.item.${index}.model`}
              label={`第 ${index + 1} 个具名子代理的模型`}
              value={item.model}
              options={modelOptions}
              disabled={modelDisabled}
              onChange={value => { onPatch(routeAfterModelChange(options, item.provider, item.reasoningEffort, value)) }}
            />
          </label>
          <label className={css.configPageField}>
            <span className={css.configPageFieldLabel}>思考等级</span>
            <SelectControl
              className={css.configPageSubagentFill}
              field={`subagents.item.${index}.reasoningEffort`}
              label={`第 ${index + 1} 个具名子代理的思考等级`}
              value={item.reasoningEffort}
              options={effortOptions}
              disabled={effortDisabled}
              onChange={value => { onPatch({ reasoningEffort: value }) }}
            />
          </label>
        </div>
        {modelsReason !== null && (
          <span className={css.configPageFieldReason} data-reason="models">不可用：{modelsReason}</span>
        )}
        <span className={css.configPageHint}>
          提供方与模型必须成对；留空表示继承父会话。思考等级留空 = 该模型默认档。切换提供方后会按目录联动模型与思考等级，
          不在目录里的当前值会标成「（当前值）」保留，避免静默丢失。
        </span>
      </div>
      <div className={css.configPageSubagentGrid3}>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>agent 预设</span>
          <SelectControl
            className={css.configPageSubagentFill}
            field={`subagents.item.${index}.preset`}
            label={`第 ${index + 1} 个具名子代理的 agent 预设`}
            value={item.preset}
            options={presetOptions}
            disabled={presetDisabled}
            onChange={value => { onPatch({ preset: value }) }}
          />
          {presetReason !== null && (
            <span className={css.configPageFieldReason} data-reason="presets">不可用：{presetReason}</span>
          )}
        </label>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>注入 AGENTS.md</span>
          <SelectControl
            className={css.configPageSubagentFill}
            field={`subagents.item.${index}.injectAgentsMd`}
            label={`第 ${index + 1} 个具名子代理是否注入 AGENTS.md`}
            value={item.injectAgentsMd}
            options={INJECT_AGENTS_MD_OPTIONS}
            onChange={value => { onPatch({ injectAgentsMd: value === 'true' ? 'true' : value === 'false' ? 'false' : '' }) }}
          />
        </label>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>档位</span>
          <SelectControl
            className={css.configPageSubagentFill}
            field={`subagents.item.${index}.contextProfile`}
            label={`第 ${index + 1} 个具名子代理的档位`}
            value={item.contextProfile}
            options={profileOptions}
            disabled={profileDisabled}
            onChange={value => { onPatch({ contextProfile: value }) }}
          />
          {profileReason !== null && (
            <span className={css.configPageFieldReason} data-reason="profiles">不可用：{profileReason}</span>
          )}
        </label>
      </div>
        </>
      )}
    </div>
  )
}

/** 子代理页签：默认描述信息 + 具名列表增删改（已保存条目默认折叠、新建条目默认展开）。 */
export function SubagentsPanel({ active, draft, options, savedNames, dirty, saving, saveBlocked = false, message, onChange, onSave, onRestore }: PanelProps<SubagentsDraft> & {
  readonly options: SubagentOptions
  /** 基线里已保存条目的名称（与草稿条目按名称比对）：命不中的草稿条目视为新建、默认展开。
   *  纯 UI 判定，名称随编辑而变时以显式展开记录为准（见 `expandedByIndex`）。 */
  readonly savedNames: readonly string[]
}): ReactElement {
  const presetReason = presetsUnavailableReason(options.presets)
  const modelsReason = modelsUnavailableReason(options.models)
  const profileReason = profilesUnavailableReason(options.profiles)
  // 展开记录（按条目 index 存显式值）：无记录时按基线判定——名称非空且基线有同名条目 →
  // 已创建 → 默认折叠；未命名或基线无此名 → 新建 → 默认展开。删除时同步重映射记录，
  // 免得其后条目的展开态串位。纯 UI 状态，收起只藏字段区、不丢草稿。
  const [expandedByIndex, setExpandedByIndex] = useState<Readonly<Record<number, boolean>>>({})
  const isExpanded = (index: number, name: string): boolean => {
    const recorded = expandedByIndex[index]
    if (recorded !== undefined) return recorded
    const trimmed = name.trim()
    return trimmed === '' || !savedNames.includes(trimmed)
  }
  const toggleExpanded = (index: number, name: string): void => {
    setExpandedByIndex(prev => {
      const recorded = prev[index]
      const current = recorded ?? (name.trim() === '' || !savedNames.includes(name.trim()))
      return { ...prev, [index]: !current }
    })
  }
  const updateItem = (index: number, patch: Partial<SubagentItemDraft>): void => {
    onChange({
      ...draft,
      items: draft.items.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
    })
  }
  const removeItem = (index: number): void => {
    onChange({ ...draft, items: draft.items.filter((_, itemIndex) => itemIndex !== index) })
    setExpandedByIndex(prev => {
      const next: Record<number, boolean> = {}
      for (const [key, value] of Object.entries(prev)) {
        const at = Number(key)
        if (at < index) next[at] = value
        else if (at > index) next[at - 1] = value
      }
      return next
    })
  }
  return (
    <div
      className={css.configPagePanel}
      role="tabpanel"
      id="workspace-mods-panel-subagents"
      aria-labelledby="workspace-mods-tab-subagents"
      hidden={!active}
    >
      <Card
        title="默认描述信息"
        description="具名子代理没有单独配置描述信息时采用这里的默认行为。"
      >
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>未配置描述信息时的默认行为</span>
          <SelectControl
            field="subagents.identityFallback"
            label="默认描述信息"
            value={draft.identityFallback}
            options={IDENTITY_FALLBACK_OPTIONS}
            onChange={value => { onChange({ ...draft, identityFallback: value === 'none' ? 'none' : 'auto' }) }}
          />
          <span className={css.configPageHint}>
            「默认生成描述」按已设置字段自动拼一行描述、不调用模型；「不生成描述」不向调用方提供描述信息。
            具名子代理的「描述信息」选「跟随默认」时使用这里的设置；上下文提示选「使用描述信息」时，注入内容也按同一设置渲染。
          </span>
        </label>
      </Card>
      <Card
        title="具名子代理"
        description="这里保存的是具名配置，不会创建子代理；session_spawn 的 config 参数按名称引用它们。"
      >
        {draft.items.length === 0 && (
          <p className={css.configPageEmpty}>还没有具名子代理。点「添加子代理」新建一个。</p>
        )}
        {draft.items.map((item, index) => (
          <SubagentItemEditor
            key={index}
            index={index}
            item={item}
            options={options}
            presetReason={presetReason}
            modelsReason={modelsReason}
            profileReason={profileReason}
            onPatch={patch => { updateItem(index, patch) }}
            onRemove={() => { removeItem(index) }}
            expanded={isExpanded(index, item.name)}
            onToggleExpand={() => { toggleExpanded(index, item.name) }}
          />
        ))}
        <div className={css.configPageListActions}>
          <Button variant="outline" size="sm" onClick={() => { onChange({ ...draft, items: [...draft.items, emptySubagentDraftItem()] }) }}>
            添加子代理
          </Button>
        </div>
      </Card>
      <PanelActions dirty={dirty} saving={saving} saveBlocked={saveBlocked} message={message} onSave={onSave} onRestore={onRestore} />
    </div>
  )
}
