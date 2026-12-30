/**
 * Workspace pick/add flow. WorkspacePickFlow is the reusable core (menu +
 * path error dialog) consumed directly by WorkspaceBrowser (same package) and
 * wrapped by WorkspacePicker for the conversation empty-state slot
 * registration. Directory picking itself lives in the composed flow package's
 * slot occupant (see the contract module doc): this core only opens the flow,
 * adopts the picked path, and owns the error surface. Adding a workspace has
 * exactly one route — pick a host directory, new or existing — because the
 * occupant's own create-folder affordance already covers creating one.
 */
import type { ReactElement, ReactNode, RefObject } from 'react'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import {
  Button, IconFolderCloseRegular, IconPlusOutlineRegular, Menu, Modal, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from './vendor/default-workspace.ts'
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots'
import type { DirectoryFlowOwnerProps, WorkspacePickerProps } from './contract/slots.ts'
import { distinguishingPathSuffixes } from './path-suffix.ts'
import css from './WorkspacePicker.module.css'
import { InstallationDirectoryDialog } from './InstallationDirectoryDialog.tsx'
import { awaitsInstallationDirectoryAcceptance, type WorkspaceCreateInput } from './installation-directory.ts'

const ADD_WORKSPACE = '::add-workspace'
const VISIBLE_WORKSPACE_ROWS = 6

/** 选择流程句柄：供浏览区标题栏动作槽位复用目录接纳与错误弹窗。 */
export interface WorkspacePickFlowHandle {
  /**
   * 接纳调用方自己取得的目录（与目录流选中的路径走同一套创建与错误展示）。
   * @param path - 宿主绝对路径。
   * @returns 成功选中工作区为 true；失败已展示或与进行中的流程冲突被拒为 false。
   */
  adopt: (path: string) => Promise<boolean>
}

/** Core flow props: the owner supplies popover control and pick semantics. */
export interface WorkspacePickFlowProps {
  /** The standard locale seat, forwarded by whichever slot entry hosts the flow. */
  t: WorkspacePickerProps['t']
  /** Popover visibility (anchor button toggle state, owner-local). */
  open: boolean
  /** The anchor button element — the popover's placement anchor. */
  anchorRef?: RefObject<HTMLElement | null> | undefined
  /** Selector hook over the workspace list (framework standard hook). */
  useWorkspaces: <S>(selector: (state: WorkspaceSnapshot) => S) => S
  /** Adopt a picked host directory as a real Workspace. */
  createWorkspace: (input: WorkspaceCreateInput) => Promise<WorkspaceView>
  /** Bound occupancy selector hook for this surface's directory-flow hole (empty leaves the surface with no add action). */
  useDirectoryFlow: SnapshotSelectorHook<boolean>
  /** Render this surface's directory-flow hole with the owner conversation (the entry's narrowed renderSlot). */
  renderDirectoryFlow: (owner: DirectoryFlowOwnerProps) => ReactNode
  /** A real Workspace was picked or created. */
  onPick: (workspaceId: WorkspaceId) => void
  /** Close the popover (outside click / Escape / post-pick). */
  onClose: () => void
  /** Report the picking interaction and adoption occupancy. */
  onBusyChange?: (busy: boolean) => void
  /** Only offer the add action, hide existing workspaces. */
  addOnly?: boolean
  /** Menu opening direction relative to the anchor. */
  side?: 'bottom' | 'top' | 'right'
  /** Currently active workspace (trailing check in the picker list). */
  selectedId?: WorkspaceId | undefined
}

/** 被 Host 拒绝、等待用户确认安装目录归属的一次接纳。 */
interface InstallationDirectoryPrompt {
  /** 该目录是否由目录流选出，是则「重新选择」可重开目录流。 */
  readonly pickedInFlow: boolean
  /** 接受位置后重跑接纳；结果与原接纳相同。 */
  readonly accept: () => Promise<boolean>
}

/**
 * 一次等待应答的安装目录接纳：确认后重试创建，或重新选择/拒绝。
 * @param props - 文案座位、被拒绝的接纳与流程应答。
 * @returns 确认对话框。
 */
function AdoptionPrompt({ t, prompt, flowAvailable, onAnswer, onChooseAgain }: {
  t: WorkspacePickerProps['t']
  prompt: InstallationDirectoryPrompt
  /** 目录流是否有占位者可重新打开。 */
  flowAvailable: boolean
  /** 关闭对话框并把接纳结果交给等待方。 */
  onAnswer: (added: boolean | Promise<boolean>) => void
  /** 重开目录流。 */
  onChooseAgain: () => void
}): ReactElement {
  const decline = useCallback((): void => { onAnswer(false) }, [onAnswer])
  const accept = useCallback((): void => { onAnswer(prompt.accept()) }, [onAnswer, prompt])
  const chooseAgain = useCallback((): void => {
    onAnswer(false)
    onChooseAgain()
  }, [onAnswer, onChooseAgain])
  return (
    <InstallationDirectoryDialog
      t={t}
      title={t('installationDirectory.title')}
      chooseAgain={prompt.pickedInFlow}
      flowAvailable={flowAvailable}
      onProceed={accept}
      onChooseAgain={chooseAgain}
      onDecline={decline}
    />
  )
}

/**
 * Render the pick menu plus the adoption dialogs: the folder-error dialog and
 * the dialog that asks before adding a folder inside the Host installation directory.
 * @param props - owner-controlled flow props.
 * @param ref - optional handle letting the surrounding surface adopt a directory obtained outside the flow.
 * @returns menu + dialog elements.
 */
export const WorkspacePickFlow = forwardRef<WorkspacePickFlowHandle, WorkspacePickFlowProps>(function WorkspacePickFlow({
  t,
  open,
  anchorRef,
  useWorkspaces,
  createWorkspace,
  useDirectoryFlow,
  renderDirectoryFlow,
  onPick,
  onClose,
  addOnly = false,
  onBusyChange,
  side = 'bottom',
  selectedId,
}, ref) {
  // Without an owner-provided anchor, the menu remains hidden.
  const absentAnchor = useRef<HTMLElement>(null)
  const workspaceSnapshot = useWorkspaces(state => state)
  const workspaces = workspaceSnapshot.items
  const [errorOpen, setErrorOpen] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)
  // 「重新选择」会重开目录流：只有目录流选出的路径失败才提供它（外部传入的目录重选不回来）。
  const [errorRetryable, setErrorRetryable] = useState(true)
  const [installationPrompt, setInstallationPrompt] = useState<InstallationDirectoryPrompt | null>(null)
  // Settles the adoption that waits on the installation-directory dialog.
  const promptAnswer = useRef<((added: boolean | Promise<boolean>) => void) | undefined>(undefined)
  const [flowOpen, setFlowOpen] = useState(false)
  const [pickingFolder, setPickingFolder] = useState(false)
  // One picking interaction at a time: while the flow is open (native chooser
  // pending, browse dialog up) or its pick is being adopted, every other
  // menu action stays disabled — a late outcome must not race a concurrent
  // selection or adoption.
  const flowBusy = flowOpen || pickingFolder
  useEffect(() => { onBusyChange?.(flowBusy) }, [flowBusy, onBusyChange])
  // 与请求同时置位：第二次请求可能在「第一次已显示为 busy」的渲染之前到达。
  const adopting = useRef(false)

  // The occupied hole gates the picking affordance: with no composed flow the
  // entry simply is not there (the seam's documented no-flow default). The
  // framework-bound hook keeps occupancy live: flow plugins activate (and
  // HMR-reload) independently of this menu's renders.
  const flowAvailable = useDirectoryFlow(occupied => occupied)
  // An occupant that unloads mid-interaction leaves nobody to cancel: an
  // open flow over an empty hole withdraws so the menu actions come back.
  // flowOpen is a dependency because the flow can also OPEN over an already
  // empty hole (Choose again after the occupant unloaded with the error
  // dialog up) — that transition must snap back too, not just occupancy loss.
  useEffect(() => {
    if (flowOpen && !flowAvailable) setFlowOpen(false)
  }, [flowOpen, flowAvailable])
  const addEntries: MenuEntry[] = flowAvailable
    ? [{ id: ADD_WORKSPACE, label: t('menu.addWorkspace'), icon: <IconPlusOutlineRegular size={16} />, disabled: flowBusy }]
    : []
  // With workspaces listed, the add action pins below the scroll region
  // (divider + always visible); otherwise it IS the menu.
  const pinAdd = !addOnly && workspaces.length > 0
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = t('workspace.defaultName')
  const listed = useMemo(() => {
    if (!pinAdd) return []
    const rows = workspaces.map(workspace => ({
      id: workspace.workspaceId,
      title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
      path: workspace.path,
    }))
    const suffixes = distinguishingPathSuffixes(rows)
    return rows.map(row => ({ ...row, suffix: suffixes.get(row.id) }))
  }, [pinAdd, workspaces, defaultWorkspaceName])
  const items: MenuEntry[] = pinAdd
    ? listed.map(({ id, title, path, suffix }) => ({
      id,
      // The title gives way first, so the suffix that tells the rows apart
      // stays visible; the native tooltip carries the full path.
      label: suffix === undefined
        ? title
        : (
          <span className={css.disambiguated} title={path}>
            <span className={css.title}>{title}</span>
            {' '}
            <span className={css.pathSuffix}>{suffix}</span>
          </span>
        ),
      icon: <IconFolderCloseRegular size={16} />,
      disabled: flowBusy,
    }))
    : addEntries
  // Nothing listed and nothing to add with (a composition that mounts this
  // package without any directory-picker): an empty popover would claim a
  // choice that does not exist, so the anchor gesture shows nothing at all.
  const menuIsEmpty = !pinAdd && addEntries.length === 0

  const closeModal = useCallback((): void => {
    setErrorOpen(false)
    setModalError(null)
  }, [])

  /**
   * 接纳一个目录：Host 应答前维持 busy；失败落进目录错误弹窗，只有目录流选出的
   * 路径失败才允许「重新选择」；被 Host 以安装目录拒绝时先弹安装目录确认，
   * 确认后带 acceptInstallationDirectory 重试，确认期间接纳保持 busy。
   * @param path - 宿主绝对路径。
   * @param pickedInFlow - 该目录是否由目录流选出。
   * @param accepted - 已获用户确认接受安装目录。
   * @returns 是否选中了工作区。
   */
  const adoptDirectory = (path: string, pickedInFlow: boolean, accepted = false): Promise<boolean> => {
    adopting.current = true
    setPickingFolder(true)
    return createWorkspace(accepted ? { path, acceptInstallationDirectory: true } : { path }).then((workspace) => {
      setFlowOpen(false)
      onPick(workspace.workspaceId)
      return true
    }).catch((reason: unknown) => {
      setFlowOpen(false)
      if (!accepted && awaitsInstallationDirectoryAcceptance(reason)) {
        setInstallationPrompt({ pickedInFlow, accept: () => adoptDirectory(path, pickedInFlow, true) })
        return new Promise<boolean>((settle) => { promptAnswer.current = settle })
      }
      setModalError(reason instanceof Error ? reason.message : String(reason))
      setErrorRetryable(pickedInFlow)
      setErrorOpen(true)
      return false
    }).finally(() => {
      adopting.current = false
      setPickingFolder(false)
    })
  }
  useImperativeHandle(ref, () => ({
    adopt: path => flowOpen || adopting.current ? Promise.resolve(false) : adoptDirectory(path, false),
  }))

  const openDirectoryFlow = useCallback((): void => {
    onClose()
    setErrorOpen(false)
    setModalError(null)
    setFlowOpen(true)
  }, [onClose])

  /** 关闭安装目录确认对话框，并把接纳结果交给等待方。 */
  const answerInstallationPrompt = useCallback((added: boolean | Promise<boolean>): void => {
    setInstallationPrompt(null)
    promptAnswer.current?.(added)
    promptAnswer.current = undefined
  }, [])
  // 对话框打开期间卸载时仍要给等待方一个结果。
  useEffect(() => () => { promptAnswer.current?.(false) }, [])

  // A menu exists to disambiguate between targets. With no workspaces listed
  // and the add action the only entry left, the anchor gesture IS that action:
  // a one-row popover would cost a click and offer nothing to choose between.
  // The owner's open request is consumed the same way selecting the entry
  // would consume it (close the popover, raise the flow). An empty list is
  // only final once the baseline lands — until then the menu stays up with its
  // loading status instead of jumping into a flow the arriving list would have
  // made unnecessary; the add-only surface lists nothing and never waits.
  const listSettled = addOnly || workspaceSnapshot.phase === 'ready'
  const addIsTheOnlyEntry = !pinAdd && listSettled && addEntries.length === 1
  // `flowBusy` gates this exactly as it disables the equivalent menu entry: a
  // pick still being adopted owns the surface until it settles.
  useEffect(() => {
    if (open && addIsTheOnlyEntry && !flowBusy) openDirectoryFlow()
  }, [open, addIsTheOnlyEntry, flowBusy, openDirectoryFlow])

  /** Owner side of the flow conversation: adopt keeps the flow open (busy) until the Host answers. */
  const flowOwner: DirectoryFlowOwnerProps = {
    open: flowOpen,
    busy: pickingFolder,
    onPicked: (path) => { void adoptDirectory(path, true) },
    onCancel: () => { setFlowOpen(false) },
    onError: (message) => {
      setFlowOpen(false)
      setModalError(message)
      setErrorRetryable(true)
      setErrorOpen(true)
    },
  }

  const handleSelect = (id: string): void => {
    if (id === ADD_WORKSPACE) {
      openDirectoryFlow()
      return
    }
    onPick(id as WorkspaceId)
  }

  return (
    <>
      <Menu
        open={open && !addIsTheOnlyEntry && !menuIsEmpty}
        anchor={null}
        items={items}
        {...pinAdd ? { footer: addEntries } : {}}
        selectedId={selectedId}
        maxVisibleRows={pinAdd ? VISIBLE_WORKSPACE_ROWS : undefined}
        onSelect={handleSelect}
        onClose={onClose}
        side={side}
        portal
        anchorRef={anchorRef ?? absentAnchor}
      />
      {open && !addIsTheOnlyEntry && !menuIsEmpty && workspaceSnapshot.phase === 'pending' && <div className={css.menuStatus} role="status">{t('picker.loading')}</div>}
      {renderDirectoryFlow(flowOwner)}
      <Modal
        open={errorOpen}
        onClose={closeModal}
        closeLabel={t('close')}
        title={t('folderError.title')}
        footer={(
          <>
            <Button variant="outline" onClick={closeModal}>{t('cancel')}</Button>
            {/* Retrying needs an occupant to serve the flow and a failure of
              * the flow itself; a directory obtained elsewhere cannot be re-picked
              * by reopening the flow. */}
            {errorRetryable && (
              <Button variant="primary" disabled={!flowAvailable} onClick={openDirectoryFlow}>{t('folderError.retry')}</Button>
            )}
          </>
        )}
      >
        <div className={css.modalError} role="alert">{modalError}</div>
      </Modal>
      {installationPrompt !== null && (
        <AdoptionPrompt
          t={t}
          prompt={installationPrompt}
          flowAvailable={flowAvailable}
          onAnswer={answerInstallationPrompt}
          onChooseAgain={openDirectoryFlow}
        />
      )}
    </>
  )
})

/**
 * The conversation empty-state registration: adapts the owner share to the
 * core flow (all state and semantics live in the flow / the owner).
 * @param props - empty-state slot props (owner share + injected creation callback).
 * @returns the flow element.
 */
export function WorkspacePicker({
  open,
  anchorRef,
  useWorkspaces,
  selectedId,
  onPick,
  onClose,
  createWorkspace,
  useDirectoryFlow,
  renderSlot,
  t,
}: WorkspacePickerProps) {
  return (
    <WorkspacePickFlow
      t={t}
      open={open}
      anchorRef={anchorRef}
      useWorkspaces={useWorkspaces}
      createWorkspace={createWorkspace}
      useDirectoryFlow={useDirectoryFlow}
      renderDirectoryFlow={owner => renderSlot('conversation.hero.workspace.directoryFlow', owner)}
      selectedId={selectedId}
      onPick={onPick}
      onClose={onClose}
    />
  )
}
