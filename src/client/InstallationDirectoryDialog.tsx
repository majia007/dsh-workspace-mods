/**
 * 安装目录确认对话框（移植自宿主 ui-workspace 0.4.1 的 InstallationDirectoryDialog）。
 * 应用更新会整体替换 DSH 安装目录，确认后才允许在其中登记工作区。
 */
import type { ReactElement } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkspacePickerProps } from './contract/slots.ts'

/**
 * @param props - 文案座位、对话框标题、是否提供「重新选择」以及用户的应答。
 * @returns 对话框元素。
 */
export function InstallationDirectoryDialog({ t, title, chooseAgain, flowAvailable, onProceed, onChooseAgain, onDecline }: {
  t: WorkspacePickerProps['t']
  /** 被询问的操作（按所属界面措辞）。 */
  title: string
  /** 目录是否由目录流刚选出，是则把「重新选择」作为主操作。 */
  chooseAgain: boolean
  /** 目录流是否有占位者可以重新打开。 */
  flowAvailable: boolean
  /** 用户仍要添加。 */
  onProceed: () => void
  /** 用户重新选择目录。 */
  onChooseAgain: () => void
  /** 用户关闭对话框，或在不提供「重新选择」时取消。 */
  onDecline: () => void
}): ReactElement {
  return (
    <Modal
      open
      onClose={onDecline}
      closeLabel={t('close')}
      title={title}
      description={t('installationDirectory.body')}
      footer={(
        <>
          <Button variant='outline' onClick={onProceed}>{t('installationDirectory.proceed')}</Button>
          {chooseAgain
            ? (
              <Button variant='primary' disabled={!flowAvailable} onClick={onChooseAgain}>
                {t('folderError.retry')}
              </Button>
            )
            : <Button variant="primary" onClick={onDecline}>{t('cancel')}</Button>}
        </>
      )}
    />
  )
}
