/**
 * 带筛选的下拉（公共组件）。
 *
 * 触发器是一个长得像单行输入的按钮（显示当前值），点开是一个按量算坐标投到
 * `document.body` 的浮层：顶部一条筛选框，下面是被筛过的选项列表。浮层必须 portal
 * ——宿主 `Modal` 的卡片是 `overflow: hidden`，留在对话框里的浮层会被裁掉。
 *
 * **为什么自己拼而不是直接用宿主组件**：运行基线的 `ui-primitives` 没有 Select /
 * Combobox；`Menu` 的 `search` 筛选从 DSH 0.2.3-alpha.1 才有（本机桌面 0.2.2-rc.5 的
 * `Menu` 没有它，也没有 `maxVisibleRows`）。所以这里只用基线里就有、形状稳定的零件：
 * 卡片用宿主 `MenuSurface`（菜单材质 + macOS backing），外部点击关闭用宿主
 * `useDismissOnOutsidePointer`，图标与 token 照抄宿主菜单——不做一套自造的观感。
 *
 * **键盘**：打开后焦点进筛选框（键盘打开即可直接输入），ArrowUp/ArrowDown/Home/End
 * 走位（跳过不可选行、两端环绕），Enter 选中高亮行，Escape 收起并把焦点交回触发器。
 * Tab 也收起：选项行不是可聚焦元素，焦点留在浮层里只会掉到 `body` 上；交回触发器后
 * 再按一次 Tab 才继续离开。检索框是 `role="combobox"` + `aria-activedescendant`，
 * 焦点全程不离开输入框。
 * @module client/ui/FilterSelect
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  IconCheckOutlineRegular, IconChevronsUpDownOutlineRegular, IconSearchOutlineRegular,
  MenuSurface, useDismissOnOutsidePointer,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { FilterCardPlacement, FilterSelectOption } from './filter-select.ts'
import {
  edgeActiveIndex, filterSelectOptions, initialActiveIndex, placeFilterCard, samePlacement, stepActiveIndex,
} from './filter-select.ts'
import css from './FilterSelect.module.css'

/** 组件 props。 */
export interface FilterSelectProps {
  /** 当前值；空串表示未选。 */
  readonly value: string
  /** 全部候选项（顺序即展示顺序；调用方负责排除已用的项）。 */
  readonly options: readonly FilterSelectOption[]
  /** 触发器的可访问名（`aria-label`）与浮层列表的名字。 */
  readonly label: string
  /** 未选时触发器上的占位文字。 */
  readonly placeholder: string
  /** 筛选框的占位与可访问名。 */
  readonly searchLabel: string
  /** 筛不出任何选项时的提示。 */
  readonly emptyLabel: string
  /** 禁用（不可展开）；`options` 为空时也自动禁用。 */
  readonly disabled?: boolean
  /** 附加到根元素上的类名（用来定宽/占位，例如 flex 行里的 `flex: 1 1 0`）。 */
  readonly className?: string | undefined
  /** 选中一项（永远是候选项里的值，不含占位）。 */
  readonly onChange: (value: string) => void
}

/**
 * 渲染带筛选的单选下拉。
 * @param props - 当前值、候选、文案与变更回调。
 * @returns 触发器按钮与（展开时的）浮层。
 */
export function FilterSelect({
  value, options, label, placeholder, searchLabel, emptyLabel, disabled = false, className, onChange,
}: FilterSelectProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const [box, setBox] = useState<FilterCardPlacement | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const filtered = useMemo(() => filterSelectOptions(options, query), [options, query])
  const chosen = options.find(option => option.value === value)
  const usable = !disabled && options.length > 0
  const triggerText = chosen?.label ?? (value === '' ? placeholder : value)

  const close = useCallback((refocus: boolean): void => {
    setOpen(false)
    setQuery('')
    setActive(-1)
    if (refocus) triggerRef.current?.focus({ preventScroll: true })
  }, [])

  const dismiss = useCallback((): void => { close(false) }, [close])
  useDismissOnOutsidePointer(rootRef, open, dismiss, cardRef)

  // 触发器变得不可用（来源被清空、控件被禁用）时收起：留一个没有内容的浮层只会挡视线。
  useEffect(() => { if (!usable) close(false) }, [usable, close])

  // 高亮行滚进可视区：键盘一路按到底时列表要跟着走，否则高亮走出视野。
  useEffect(() => {
    if (!open || active < 0) return
    cardRef.current?.querySelector<HTMLElement>(`[data-filter-option="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  useLayoutEffect(() => {
    if (!open) {
      setBox(null)
      return
    }
    const update = (): void => {
      const trigger = triggerRef.current
      if (trigger === null) return
      const rect = trigger.getBoundingClientRect()
      const next = placeFilterCard(
        { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width },
        { width: window.innerWidth, height: window.innerHeight },
      )
      // 「先量后放」必须带同值 bail：滚动与缩放时每次事件都量一遍，坐标没变就不提交新对象，
      // 否则每轮 setState → 重渲染 → 再量，滚轮和拖动窗口都会发卡。
      setBox(previous => samePlacement(previous, next) ? previous : next)
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open])

  // 挂载即聚焦（而不是「open 变化时聚焦」）：卡片要等坐标算完才挂载，用 ref 对象
  // 会在这两个时刻之间落空一次。
  const attachInput = useCallback((node: HTMLInputElement | null): void => {
    node?.focus({ preventScroll: true })
  }, [])

  const choose = (next: string): void => {
    onChange(next)
    close(true)
  }

  const moveActive = (next: number): void => {
    if (next >= 0) setActive(next)
  }

  const changeQuery = (next: string): void => {
    setQuery(next)
    setActive(edgeActiveIndex(filterSelectOptions(options, next), 'first'))
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    const key: string = event.key
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      moveActive(stepActiveIndex(filtered, active, key === 'ArrowDown' ? 1 : -1))
      return
    }
    if (key === 'Home' || key === 'End') {
      event.preventDefault()
      moveActive(edgeActiveIndex(filtered, key === 'Home' ? 'first' : 'last'))
      return
    }
    if (key === 'Enter') {
      event.preventDefault()
      const option = filtered[active]
      if (option !== undefined && option.disabled !== true) choose(option.value)
      return
    }
    // Escape 只收浮层，不连带关掉外面的对话框：宿主 Modal 的 Escape 监听挂在 document 上，
    // 看到 defaultPrevented 就不接管。
    if (key === 'Escape') {
      event.preventDefault()
      close(true)
      return
    }
    if (key === 'Tab') {
      event.preventDefault()
      close(true)
    }
  }

  const toggle = (): void => {
    if (!usable) return
    if (open) {
      close(false)
      return
    }
    setOpen(true)
    setQuery('')
    setActive(initialActiveIndex(options, value))
  }

  const activeOptionId = active >= 0 ? `${listId}-${active}` : undefined

  const card = open && box !== null && createPortal((
    <MenuSurface
      ref={cardRef}
      className={css.filterSelectCard}
      style={{
        position: 'fixed',
        left: box.left,
        width: box.width,
        maxHeight: box.maxHeight,
        ...box.top === null ? { bottom: box.bottom ?? 0 } : { top: box.top },
      }}
      phase="enter"
      onKeyDown={onKeyDown}
    >
      <div className={css.filterSelectSearch}>
        <IconSearchOutlineRegular size={14} />
        <input
          ref={attachInput}
          className={css.filterSelectInput}
          type="text"
          value={query}
          placeholder={searchLabel}
          aria-label={searchLabel}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          spellCheck={false}
          onChange={event => { changeQuery(event.target.value) }}
        />
      </div>
      <div className={css.filterSelectList} id={listId} role="listbox" aria-label={label}>
        {filtered.length === 0 && <div className={css.filterSelectEmpty} role="status">{emptyLabel}</div>}
        {filtered.map((option, index) => {
          const selected = option.value === value
          const rowClass = [
            css.filterSelectRow,
            index === active ? css.filterSelectRowActive : '',
            option.disabled === true ? css.filterSelectRowDisabled : '',
          ].filter(part => part !== '').join(' ')
          return (
            <div
              key={option.value}
              id={`${listId}-${index}`}
              data-filter-option={index}
              role="option"
              aria-selected={selected}
              aria-disabled={option.disabled === true ? true : undefined}
              className={rowClass}
              onPointerEnter={() => { if (option.disabled !== true) setActive(index) }}
              onClick={() => { if (option.disabled !== true) choose(option.value) }}
            >
              <span className={css.filterSelectOptionLabel} title={option.title ?? option.label}>{option.label}</span>
              {selected
                ? <IconCheckOutlineRegular size={14} className={css.filterSelectCheck} />
                : <span className={css.filterSelectCheck} aria-hidden="true" />}
            </div>
          )
        })}
      </div>
    </MenuSurface>
  ), document.body)

  return (
    <div ref={rootRef} className={className === undefined ? css.filterSelect : `${css.filterSelect} ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        className={css.filterSelectTrigger}
        disabled={!usable}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={chosen?.title ?? chosen?.label ?? triggerText}
        onClick={toggle}
      >
        <span className={css.filterSelectValue}>{triggerText}</span>
        <IconChevronsUpDownOutlineRegular size={14} className={css.filterSelectChevron} />
      </button>
      {card}
    </div>
  )
}
