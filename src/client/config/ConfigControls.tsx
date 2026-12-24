/**
 * 「工作台配置」配置页的公共控件：卡片、下拉与页签底部动作/状态行。
 *
 * 配置页所有下拉（含子代理页签的预设/提供方/模型/思考等级/档位目录）统一用原生
 * `<select>`：本页不需要搜索，原生控件在无障碍与键盘行为上最稳；配置页之外的搜索型
 * 长列表（如工作组对话框的目录下拉）用公共 `FilterSelect`（规范见 docs/build-and-styles.md 样式约定）。
 * 页面壳与各页签共享这些小组件。
 * @module client/config/ConfigControls
 */
import type { ReactElement, ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SelectOption, TabMessage } from './page-model.ts'
import css from './ConfigPage.module.css'

/** 卡片：页头（标题 + 可选描述）与正文之间画 0.5px 分隔线；卡本体不带内距。 */
export function Card({ title, description, children }: {
  readonly title: string
  readonly description?: string
  readonly children: ReactNode
}): ReactElement {
  return (
    <section className={css.configPageCard}>
      <div className={css.configPageCardHead}>
        <h2 className={css.configPageCardTitle}>{title}</h2>
        {description !== undefined && <p className={css.configPageCardDesc}>{description}</p>}
      </div>
      <div className={css.configPageCardBody}>{children}</div>
    </section>
  )
}

/** 原生 select 的受控封装：统一带 `aria-label` 与稳定的 `data-field`（真机/冒烟锚点）。`className` 叠在本页基础类之后（子代理条目的满宽变体同特异性后声明胜出）。 */
export function SelectControl({ field, label, value, options, disabled = false, className, onChange }: {
  readonly field: string
  readonly label: string
  readonly value: string
  readonly options: readonly SelectOption[]
  readonly disabled?: boolean
  readonly className?: string
  readonly onChange: (value: string) => void
}): ReactElement {
  return (
    <select
      className={className === undefined ? css.configPageSelect : `${css.configPageSelect} ${className}`}
      data-field={field}
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={event => { onChange(event.target.value) }}
    >
      {options.map(option => (
        <option key={option.value === '' ? '__empty__' : option.value} value={option.value} title={option.title}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

/** 页签公共 props：草稿、脏判定、保存中状态、状态行与动作都按页签隔离。 */
export interface PanelProps<T> {
  readonly active: boolean
  readonly draft: T
  readonly dirty: boolean
  readonly saving: boolean
  /** 宿主快照版本不匹配时禁止保存（仍可还原/重新读取）。 */
  readonly saveBlocked?: boolean
  readonly message: TabMessage | null
  readonly onChange: (draft: T) => void
  readonly onSave: () => void
  readonly onRestore: () => void
}

/** 页签底部动作行：保存 / 还原 + 状态行（未保存提示 / 已保存 / 校验与 Host 原文错误）。 */
export function PanelActions({ dirty, saving, saveBlocked = false, message, onSave, onRestore }: {
  readonly dirty: boolean
  readonly saving: boolean
  readonly saveBlocked?: boolean
  readonly message: TabMessage | null
  readonly onSave: () => void
  readonly onRestore: () => void
}): ReactElement {
  const kind = message !== null ? message.kind : dirty ? 'info' : 'ok'
  const text = message !== null ? message.text : dirty ? '有未保存的改动' : '已保存'
  return (
    <div className={css.configPagePanelActions}>
      <div className={css.configPageActions}>
        <Button
          variant="primary"
          size="sm"
          disabled={saving || !dirty || saveBlocked}
          onClick={onSave}
          title={saveBlocked ? '宿主版本不匹配，先重新加载插件或重启桌面后再保存' : undefined}
        >
          {saving ? '保存中…' : '保存'}
        </Button>
        <Button variant="outline" size="sm" disabled={saving || !dirty} onClick={onRestore}>
          还原
        </Button>
      </div>
      <p
        className={css.configPageStatusText}
        data-kind={kind}
        role={kind === 'error' ? 'alert' : 'status'}
      >
        {text}
      </p>
    </div>
  )
}
