import { toast } from 'sonner'

import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { captureTerminalDropTarget, getCurrentTerminalDropTransport } from './terminal-drop-target'
import { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { resolveAgentStagingWorktreePath } from '@/runtime/files/imports/agent-file-staging'
import { getLocalWslDropTarget } from './terminal-drop-local-wsl'
import { deliverNativeTerminalFileDrop } from './terminal-native-file-drop'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'
import { tryOpenTerminalMarkdownDrop } from './terminal-drop-markdown-preview'

export type NativeTerminalFileDropArgs = {
  manager: PaneManager
  paneTransports: Map<number, PtyTransport>
  worktreeId: string
  tabId: string
  cwd: string | undefined
  pane: { id: number; leafId: string }
  paths: string[]
}

/** Capture before preparation so asynchronous work cannot choose a replacement PTY. */
export function captureNativeTerminalFileDrop(
  args: Omit<NativeTerminalFileDropArgs, 'paths'>,
  markdownDrop?: { altKey: boolean; originalPathCount: number; isDestinationCurrent: () => boolean }
): (paths: string[]) => Promise<void> {
  try {
    return captureNativeTerminalFileDropDestination(args, markdownDrop)
  } catch (err) {
    toast.error(terminalFileDropErrorMessage(err, 'drop'))
    return async () => undefined
  }
}

export async function handleNativeTerminalFileDrop(
  args: NativeTerminalFileDropArgs
): Promise<void> {
  await captureNativeTerminalFileDrop(args)(args.paths)
}

function captureNativeTerminalFileDropDestination(
  args: Omit<NativeTerminalFileDropArgs, 'paths'>,
  markdownDrop?: { altKey: boolean; originalPathCount: number; isDestinationCurrent: () => boolean }
): (paths: string[]) => Promise<void> {
  const { manager, paneTransports, worktreeId, tabId, cwd, pane } = args
  const transport = paneTransports.get(pane.id)
  if (!transport) {
    return async () => undefined
  }
  const dropTarget = captureTerminalDropTarget(pane, transport)
  const state = useAppStore.getState()
  const owner = captureTerminalDropTransportOwner(transport)
  const worktreePath = resolveAgentStagingWorktreePath(
    worktreeId,
    owner?.runtimeEnvironmentId ? undefined : cwd,
    owner?.executionHostId,
    owner?.runtimeEnvironmentId
  )
  if (!worktreePath) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.drop.handler.ce8248b835',
        'Worktree path not available.'
      )
    )
    return async () => undefined
  }
  const localWslDrop = getLocalWslDropTarget(state, worktreeId, worktreePath)
  return async (paths) => {
    if (!paths.length || !getCurrentTerminalDropTransport(manager, paneTransports, dropTarget)) {
      return
    }
    const deliverFallback = async () => {
      owner?.assertCurrent()
      if (
        (markdownDrop && !markdownDrop.isDestinationCurrent()) ||
        !getCurrentTerminalDropTransport(manager, paneTransports, dropTarget)
      ) {
        return
      }
      await deliverNativeTerminalFileDrop({
        manager,
        paneTransports,
        worktreeId,
        tabId,
        pane,
        dataPaths: paths,
        dropTarget,
        owner,
        worktreePath,
        localWslDrop
      })
    }
    try {
      owner?.assertCurrent()
      if (markdownDrop?.altKey) {
        const outcome = await tryOpenTerminalMarkdownDrop({
          ...markdownDrop,
          paths,
          destinationWorkspaceId: worktreeId,
          tabId,
          onLateFallback: () => {
            void deliverFallback().catch((err) =>
              toast.error(terminalFileDropErrorMessage(err, 'drop'))
            )
          },
          isCurrent: () => {
            if (
              !markdownDrop.isDestinationCurrent() ||
              !getCurrentTerminalDropTransport(manager, paneTransports, dropTarget)
            ) {
              return false
            }
            try {
              owner?.assertCurrent()
              return true
            } catch {
              return false
            }
          }
        })
        if (outcome !== 'fallback') {
          return
        }
      }
      await deliverFallback()
    } catch (err) {
      toast.error(terminalFileDropErrorMessage(err, 'drop'))
    }
  }
}
