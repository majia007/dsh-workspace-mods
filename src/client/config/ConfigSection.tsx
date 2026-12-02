/**
 * 组合包详情页里的「侧栏显示」配置分区（`plugins.bundle.config`，key = 包名）。
 *
 * 宿主只给这个槽交 `view:'page'`，不交 `form`；所以本组件直接读写插件自己的配置
 * 路由（`/workspace-sidebar/api/profiles` 的 `display` 动作），与工作组面板共用
 * `profiles/ui.ts` 的模块级快照。保存后模块 store 换上 Host 返回的快照，侧栏的
 * 浏览区随之按新值重算水位——两处看到的是同一份 Host 状态。
 *
 * 交互与 `dsh-ui-mods` / `dsh-web-extract` 一致：字段先改本地草稿，点保存才写回；
 * 「保存」「还原」两个按钮在没有改动时都禁用，保存中两个都禁用。外层是卡片，
 * 按钮在卡片内左对齐。校验在客户端做一次、Host 再做一次（`display.ts` 的
 * `normalizeDisplay`）：非法输入不提交，Host 也不信任提交上来的数字。
 * @module client/config/ConfigSection
 */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DISPLAY_HOURS_MAX, DISPLAY_LIMIT_MAX, displayDraftDiffers } from '../../display.ts'
import { ensureProfilesLoaded, runProfileMutation, useProfilesUi } from '../profiles/ui.ts'
import css from './ConfigSection.module.css'

/**
 * 解析一个整数字段；空串、负数、小数与越界都返回 undefined。
 * @param value - 输入框文本。
 * @param min - 最小合法值（含）。
 * @param max - 最大合法值（含）。
 * @returns 合法整数，或 undefined。
 */
function parseField(value: string, min: number, max: number): number | undefined {
  const text = value.trim()
  if (!/^\d+$/.test(text)) return undefined
  const parsed = Number(text)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return undefined
  return parsed
}

/** 组合包详情页里的显示配置分区。 */
export function ConfigSection(): React.JSX.Element {
  const { snapshot, error } = useProfilesUi()
  const display = snapshot?.display
  const [limit, setLimit] = useState('')
  const [hours, setHours] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  // 详情页可能先于侧栏打开：这里也按需读一份快照，不能等浏览区挂载。
  useEffect(() => { ensureProfilesLoaded() }, [])
  useEffect(() => {
    if (display === undefined) return
    setLimit(String(display.visibleLimit))
    setHours(String(display.collapseHours))
  }, [display?.visibleLimit, display?.collapseHours])

  const dirty = display !== undefined
    && displayDraftDiffers({ visibleLimit: limit, collapseHours: hours }, display)

  const edit = (update: (value: string) => void) => (value: string): void => {
    update(value)
    setStatus(null)
    setInvalid(false)
  }

  const restore = (): void => {
    if (display === undefined) return
    setLimit(String(display.visibleLimit))
    setHours(String(display.collapseHours))
    setStatus(null)
    setInvalid(false)
  }

  const save = async (): Promise<void> => {
    if (display === undefined || !dirty) return
    const visibleLimit = parseField(limit, 1, DISPLAY_LIMIT_MAX)
    const collapseHours = parseField(hours, 0, DISPLAY_HOURS_MAX)
    if (visibleLimit === undefined || collapseHours === undefined) {
      setInvalid(true)
      setStatus('请输入范围内的整数')
      return
    }
    setInvalid(false)
    setSaving(true)
    setStatus(null)
    const result = await runProfileMutation({ action: 'display', visibleLimit, collapseHours })
    setSaving(false)
    setStatus(result.error ?? '已保存')
  }

  return (
    <section className={css.configSection} data-plugin-config="workspace-mods">
      <h2 className={css.configTitle}>侧栏显示</h2>
      <p className={css.configDescription}>
        控制每个工作区/工作组默认画出的会话行。折叠的会话仍留在「展开其余 …」里，不是归档。
      </p>
      <label className={css.configField}>
        <span className={css.configLabel}>默认最多显示</span>
        <span className={css.configControl}>
          <input
            className={css.configInput}
            inputMode="numeric"
            value={limit}
            disabled={saving || display === undefined}
            onChange={event => { edit(setLimit)(event.target.value) }}
            aria-label="默认最多显示的项目数"
          />
          <span className={css.configUnit}>个项目</span>
        </span>
      </label>
      <label className={css.configField}>
        <span className={css.configLabel}>自动折叠早于</span>
        <span className={css.configControl}>
          <input
            className={css.configInput}
            inputMode="numeric"
            value={hours}
            disabled={saving || display === undefined}
            onChange={event => { edit(setHours)(event.target.value) }}
            aria-label="自动折叠的小时数"
          />
          <span className={css.configUnit}>小时的项目</span>
        </span>
      </label>
      <p className={css.configHint}>填 0 关闭自动折叠；时间按小时计，没有分钟级设置。</p>
      {display === undefined && error !== null && (
        <p className={css.configError}>{error}</p>
      )}
      {status !== null && (
        <p className={invalid ? css.configError : css.configStatus}>{status}</p>
      )}
      {status === null && dirty && <p className={css.configHint}>有未保存的改动</p>}
      <div className={css.configActions}>
        <Button
          variant="primary"
          size="sm"
          disabled={saving || display === undefined || !dirty}
          onClick={() => { void save() }}
        >
          {saving ? '保存中…' : '保存'}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={saving || !dirty}
          onClick={restore}
        >
          还原
        </Button>
      </div>
    </section>
  )
}
