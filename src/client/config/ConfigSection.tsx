/**
 * 组合包详情页里的「侧栏与协作」配置分区（`plugins.bundle.config`，key = 包名）。
 *
 * 宿主只给这个槽交 `view:'page'`，不交 `form`；所以本组件直接读写插件自己的配置
 * 路由（`/workspace-sidebar/api/profiles`），与工作组面板共用 `profiles/ui.ts` 的
 * 模块级快照。保存后模块 store 换上 Host 返回的快照，侧栏的浏览区随之按新值重算
 * 水位，`session_send` 也立即按新的限流配置判定——两处看到的是同一份 Host 状态。
 *
 * 交互与 `dsh-ui-mods` / `dsh-web-extract` 一致：字段先改本地草稿，点保存才写回；
 * 「保存」「还原」两个按钮在没有改动时都禁用，保存中两个都禁用。外层是卡片，
 * 按钮在卡片内左对齐。校验在客户端做一次、Host 再做一次（`display.ts` /
 * `messaging.ts` 的 normalize*）：非法输入不提交，Host 也不信任提交上来的数字。
 * @module client/config/ConfigSection
 */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { DISPLAY_HOURS_MAX, DISPLAY_LIMIT_MAX, displayDraftDiffers } from '../../display.ts'
import {
  MESSAGING_MAX_MAX,
  MESSAGING_MAX_MIN,
  MESSAGING_WINDOW_MAX,
  MESSAGING_WINDOW_MIN,
  messagingDraftDiffers,
} from '../../messaging.ts'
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

/** 组合包详情页里的侧栏显示与会话消息配置分区。 */
export function ConfigSection(): React.JSX.Element {
  const { snapshot, error } = useProfilesUi()
  const display = snapshot?.display
  const messaging = snapshot?.messaging
  const [limit, setLimit] = useState('')
  const [hours, setHours] = useState('')
  const [windowSeconds, setWindowSeconds] = useState('')
  const [maxMessages, setMaxMessages] = useState('')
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
  useEffect(() => {
    if (messaging === undefined) return
    setWindowSeconds(String(messaging.windowSeconds))
    setMaxMessages(String(messaging.maxMessages))
  }, [messaging?.windowSeconds, messaging?.maxMessages])

  const displayDirty = display !== undefined
    && displayDraftDiffers({ visibleLimit: limit, collapseHours: hours }, display)
  const messagingDirty = messaging !== undefined
    && messagingDraftDiffers({ windowSeconds, maxMessages }, messaging)
  const dirty = displayDirty || messagingDirty

  const edit = (update: (value: string) => void) => (value: string): void => {
    update(value)
    setStatus(null)
    setInvalid(false)
  }

  const restore = (): void => {
    if (display !== undefined) {
      setLimit(String(display.visibleLimit))
      setHours(String(display.collapseHours))
    }
    if (messaging !== undefined) {
      setWindowSeconds(String(messaging.windowSeconds))
      setMaxMessages(String(messaging.maxMessages))
    }
    setStatus(null)
    setInvalid(false)
  }

  const save = async (): Promise<void> => {
    if (display === undefined || messaging === undefined || !dirty) return
    let visibleLimit: number | undefined
    let collapseHours: number | undefined
    let windowLimit: number | undefined
    let messageLimit: number | undefined
    if (displayDirty) {
      visibleLimit = parseField(limit, 1, DISPLAY_LIMIT_MAX)
      collapseHours = parseField(hours, 0, DISPLAY_HOURS_MAX)
      if (visibleLimit === undefined || collapseHours === undefined) {
        setInvalid(true)
        setStatus('侧栏显示：请输入范围内的整数')
        return
      }
    }
    if (messagingDirty) {
      windowLimit = parseField(windowSeconds, MESSAGING_WINDOW_MIN, MESSAGING_WINDOW_MAX)
      messageLimit = parseField(maxMessages, MESSAGING_MAX_MIN, MESSAGING_MAX_MAX)
      if (windowLimit === undefined || messageLimit === undefined) {
        setInvalid(true)
        setStatus('会话间消息：请输入范围内的整数')
        return
      }
    }
    setInvalid(false)
    setSaving(true)
    setStatus(null)
    // 两块各自有改动才提交：只改一项时不会把另一项按旧值重写一遍。
    if (displayDirty) {
      const result = await runProfileMutation({ action: 'display', visibleLimit, collapseHours })
      if (result.error !== null) {
        setSaving(false)
        setStatus(result.error)
        return
      }
    }
    if (messagingDirty) {
      const result = await runProfileMutation({
        action: 'messaging',
        windowSeconds: windowLimit,
        maxMessages: messageLimit,
      })
      if (result.error !== null) {
        setSaving(false)
        setStatus(result.error)
        return
      }
    }
    setSaving(false)
    setStatus('已保存')
  }

  return (
    <section className={css.configSection} data-plugin-config="workspace-mods">
      <h2 className={css.configTitle}>侧栏与协作</h2>
      <p className={css.configDescription}>
        控制侧栏默认画出的会话行，以及主会话之间互发消息的限流口径。
      </p>

      <h3 className={css.configSubtitle}>侧栏显示</h3>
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

      <div className={css.configGroup}>
        <h3 className={css.configSubtitle}>会话间消息</h3>
        <label className={css.configField}>
          <span className={css.configLabel}>限流窗口</span>
          <span className={css.configControl}>
            <input
              className={css.configInput}
              inputMode="numeric"
              value={windowSeconds}
              disabled={saving || messaging === undefined}
              onChange={event => { edit(setWindowSeconds)(event.target.value) }}
              aria-label="限流窗口的秒数"
            />
            <span className={css.configUnit}>秒</span>
          </span>
        </label>
        <label className={css.configField}>
          <span className={css.configLabel}>窗口内最多互发</span>
          <span className={css.configControl}>
            <input
              className={css.configInput}
              inputMode="numeric"
              value={maxMessages}
              disabled={saving || messaging === undefined}
              onChange={event => { edit(setMaxMessages)(event.target.value) }}
              aria-label="窗口内允许互发的条数"
            />
            <span className={css.configUnit}>条</span>
          </span>
        </label>
        <p className={css.configHint}>
          只防两个会话来回对刷的极端情况，不是配额；正常协作远达不到。超过后单次发送被拒绝，等窗口滑过即可恢复。
        </p>
      </div>

      {snapshot === undefined && error !== null && (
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
          disabled={saving || snapshot === undefined || !dirty}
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
