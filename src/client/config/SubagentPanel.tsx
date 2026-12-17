/**
 * 「子代理」页签：默认身份说明、具名子代理列表编辑与工作组管理入口。
 *
 * 纯渲染组件：草稿、校验、保存状态机在 `page-model.ts` 与 `ConfigPage.tsx`；这里只把
 * 字段编辑（name/preset/route/inject/profile/identity）映射成 `onPatch`/`onChange`。
 * @module client/config/SubagentPanel
 */
import type { ReactElement } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { SUBAGENT_IDENTITY_TEXT_MAX, SUBAGENT_NAME_MAX, type SubagentOptions } from '../../subagent-config.ts'
import { Card, PanelActions, SelectControl, type PanelProps } from './ConfigControls.tsx'
import {
  effortSelectOptions, emptySubagentDraftItem, IDENTITY_FALLBACK_OPTIONS, IDENTITY_MODE_OPTIONS,
  INJECT_AGENTS_MD_OPTIONS, modelSelectOptions, modelsUnavailableReason, presetSelectOptions,
  presetsUnavailableReason, profileSelectOptions, profilesUnavailableReason, providerSelectOptions,
  routeAfterModelChange, routeAfterProviderChange,
  type SubagentItemDraft, type SubagentsDraft,
} from './page-model.ts'
import css from './ConfigPage.module.css'

/** 一条具名子代理的编辑块。 */
export function SubagentItemEditor({ index, item, options, presetReason, modelsReason, profileReason, onPatch, onRemove }: {
  readonly index: number
  readonly item: SubagentItemDraft
  readonly options: SubagentOptions
  readonly presetReason: string | null
  readonly modelsReason: string | null
  readonly profileReason: string | null
  readonly onPatch: (patch: Partial<SubagentItemDraft>) => void
  readonly onRemove: () => void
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
  return (
    <div className={css.configPageSubagentItem} data-subagent-index={index}>
      <div className={css.configPageSubagentHead}>
        <span className={css.configPageSubagentTitle}>{title}</span>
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
      </div>
      <div className={css.configPageFieldGrid}>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>名称</span>
          <input
            className={css.configPageInput}
            type="text"
            value={item.name}
            aria-label={`第 ${index + 1} 个具名子代理的名称`}
            data-field={`subagents.item.${index}.name`}
            placeholder={`1–${SUBAGENT_NAME_MAX} 个字符，名称唯一`}
            onChange={event => { onPatch({ name: event.target.value }) }}
          />
        </label>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>agent 预设</span>
          <SelectControl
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
      </div>
      <div className={css.configPageField}>
        <span className={css.configPageFieldLabel}>模型路由</span>
        <div className={css.configPageRouteRow}>
          <label className={css.configPageRouteField}>
            <span className={css.configPageRouteLabel}>提供方</span>
            <SelectControl
              field={`subagents.item.${index}.provider`}
              label={`第 ${index + 1} 个具名子代理的模型提供方`}
              value={item.provider}
              options={providerOptions}
              disabled={modelsDisabled}
              onChange={value => { onPatch(routeAfterProviderChange(options, item, value)) }}
            />
          </label>
          <label className={css.configPageRouteField}>
            <span className={css.configPageRouteLabel}>模型</span>
            <SelectControl
              field={`subagents.item.${index}.model`}
              label={`第 ${index + 1} 个具名子代理的模型`}
              value={item.model}
              options={modelOptions}
              disabled={modelDisabled}
              onChange={value => { onPatch(routeAfterModelChange(options, item.provider, item.reasoningEffort, value)) }}
            />
          </label>
          <label className={css.configPageRouteField}>
            <span className={css.configPageRouteLabel}>思考等级</span>
            <SelectControl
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
      <div className={css.configPageFieldGrid}>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>注入 AGENTS.md</span>
          <SelectControl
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
      <div className={css.configPageField}>
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>身份说明</span>
          <SelectControl
            field={`subagents.item.${index}.identityMode`}
            label={`第 ${index + 1} 个具名子代理的身份说明`}
            value={item.identityMode}
            options={IDENTITY_MODE_OPTIONS}
            onChange={value => { onPatch({ identityMode: value === 'custom' || value === 'auto' || value === 'none' ? value : '' }) }}
          />
        </label>
        {item.identityMode === 'custom' && (
          <textarea
            className={css.configPageTextarea}
            value={item.identityText}
            rows={4}
            aria-label={`第 ${index + 1} 个具名子代理的自定义身份说明`}
            data-field={`subagents.item.${index}.identityText`}
            placeholder={`1–${SUBAGENT_IDENTITY_TEXT_MAX} 个字符；保存时去掉首尾空白后校验`}
            onChange={event => { onPatch({ identityText: event.target.value }) }}
          />
        )}
        <span className={css.configPageHint}>
          「跟随默认」按上方的默认身份说明；「自定义」写一段固定文本（{SUBAGENT_IDENTITY_TEXT_MAX} 字符以内）；
          「默认生成」用确定性模板、不调用模型；「不携带」不给子代理注入身份说明上下文。
        </span>
      </div>
    </div>
  )
}

/** 子代理页签：默认身份说明 + 具名列表增删改 + 工作组管理入口。 */
export function SubagentsPanel({ active, draft, options, dirty, saving, saveBlocked = false, message, onChange, onSave, onRestore, onOpenWorkgroups }: PanelProps<SubagentsDraft> & {
  readonly options: SubagentOptions
  readonly onOpenWorkgroups: () => void
}): ReactElement {
  const presetReason = presetsUnavailableReason(options.presets)
  const modelsReason = modelsUnavailableReason(options.models)
  const profileReason = profilesUnavailableReason(options.profiles)
  const updateItem = (index: number, patch: Partial<SubagentItemDraft>): void => {
    onChange({
      ...draft,
      items: draft.items.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
    })
  }
  const removeItem = (index: number): void => {
    onChange({ ...draft, items: draft.items.filter((_, itemIndex) => itemIndex !== index) })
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
        title="默认身份说明"
        description="具名子代理没有单独配置身份说明时采用这里的默认行为。"
      >
        <label className={css.configPageField}>
          <span className={css.configPageFieldLabel}>未配置身份说明时的默认行为</span>
          <SelectControl
            field="subagents.identityFallback"
            label="默认身份说明"
            value={draft.identityFallback}
            options={IDENTITY_FALLBACK_OPTIONS}
            onChange={value => { onChange({ ...draft, identityFallback: value === 'none' ? 'none' : 'auto' }) }}
          />
          <span className={css.configPageHint}>
            「默认生成」按子代理名与具名配置名生成固定模板、不调用模型；「不携带身份上下文」不给子代理注入身份说明。
            具名子代理的「身份说明」选「跟随默认」时使用这里的设置。
          </span>
        </label>
      </Card>
      <Card
        title="具名子代理"
        description="这里保存的是具名配置，不会创建子代理；subagent_create 的 config 参数按名称引用它们。"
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
          />
        ))}
        <div className={css.configPageListActions}>
          <Button variant="outline" size="sm" onClick={() => { onChange({ ...draft, items: [...draft.items, emptySubagentDraftItem()] }) }}>
            添加子代理
          </Button>
        </div>
      </Card>
      <div className={css.configPageWorkgroupRow}>
        <span className={css.configPageHint}>工作组的目录、别名与绑定在独立的工作组管理对话框里维护。</span>
        <Button variant="outline" size="sm" onClick={onOpenWorkgroups} title="打开工作组管理对话框">
          工作组管理…
        </Button>
      </div>
      <PanelActions dirty={dirty} saving={saving} saveBlocked={saveBlocked} message={message} onSave={onSave} onRestore={onRestore} />
    </div>
  )
}
