import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import { getConnectionIdForWorktreeCopy } from '@/lib/workspace/ownership/connection-owner-resolution'
import { resolveWorkspaceDirectory } from '@/lib/workspace/paths/workspace-directory'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { resolveMarkdownPreviewTarget } from '@/store/slices/editor/file-ids/editor-file-ids'
import { registerTerminalMarkdownPreviewLoad } from '../../../editor/loading/terminal-markdown-preview-load'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import { useAppStore } from '@/store/index'
import { parseRoutableExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { isSingleMarkdownTerminalDrop } from './terminal-drop-markdown-eligibility'
import {
  afterPendingTab,
  hasPendingEntityTab,
  isPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { isSameEditorFileOperationIdentity } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

export type TerminalMarkdownDropOutcome = 'opened' | 'fallback' | 'cancelled' | 'deferred'

const PREVIEW_DEADLINE_MS = 20_000
const CLOSE_DEADLINE_MS = 3_000

async function withinDeadline<T>(operation: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms)
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

async function retireCreatedPreview(
  tabId: string,
  fileId: string,
  workspaceId: string,
  groupId: string,
  original: OpenFile | undefined
): Promise<boolean> {
  const removeUnreferencedFile = () => {
    const state = useAppStore.getState()
    const referenced = Object.values(state.unifiedTabsByWorktree)
      .flat()
      .some((tab) => tab.entityId === fileId)
    if (
      !referenced &&
      !hasPendingEntityTab(null, fileId) &&
      original &&
      state.openFiles.some((file) => isSameEditorFileOperationIdentity(original, file))
    ) {
      state.closeFile(fileId, { captureRecentlyClosed: false })
    }
  }
  const state = useAppStore.getState()
  const tab = state.unifiedTabsByWorktree[workspaceId]?.find((entry) => entry.id === tabId)
  if (isPendingTab(tabId)) {
    await new Promise<void>((resolve) => afterPendingTab(tabId, () => resolve()))
    return retireCreatedPreview(tabId, fileId, workspaceId, groupId, original)
  }
  if (!tab) {
    removeUnreferencedFile()
    return true
  }
  if (tab.entityId !== fileId || tab.groupId !== groupId) {
    return false
  }
  try {
    state.closeUnifiedTab(tabId, { recordClose: 'cleanup', recordInteraction: false })
    return await new Promise<boolean>((resolve) => {
      afterPendingTab(tabId, (outcome) => {
        const live = useAppStore.getState().unifiedTabsByWorktree[workspaceId]
        const removed = outcome !== null && !live?.some((entry) => entry.id === tabId)
        if (removed) {
          removeUnreferencedFile()
        }
        resolve(removed)
      })
    })
  } catch {
    return false
  }
}

/** Native paths are client-local. Internal paths retain their explicitly named source host. */
export async function tryOpenTerminalMarkdownDrop({
  altKey,
  originalPathCount,
  paths,
  destinationWorkspaceId,
  tabId,
  source,
  isCurrent,
  onLateFallback
}: {
  altKey: boolean
  originalPathCount: number
  paths: readonly string[]
  destinationWorkspaceId: string
  tabId: string
  source?: WorkspaceFileDragSource
  isCurrent: () => boolean
  onLateFallback?: () => void
}): Promise<TerminalMarkdownDropOutcome> {
  if (!isSingleMarkdownTerminalDrop(altKey, originalPathCount, paths)) {
    return 'fallback'
  }
  if (!isCurrent()) {
    return 'cancelled'
  }
  const initial = useAppStore.getState()
  const groupId = initial.unifiedTabsByWorktree[destinationWorkspaceId]?.find(
    (tab) => tab.id === tabId && tab.contentType === 'terminal'
  )?.groupId
  if (!groupId) {
    return 'cancelled'
  }
  const filePath = paths[0]
  try {
    const worktreeId = source?.workspaceId ?? destinationWorkspaceId
    const host = parseRoutableExecutionHostId(source?.executionHostId ?? 'local')
    if (
      !host ||
      (host.kind === 'runtime' &&
        source?.runtimeEnvironmentId &&
        source.runtimeEnvironmentId !== host.environmentId) ||
      (host.kind === 'local' && source?.runtimeEnvironmentId)
    ) {
      return 'fallback'
    }
    const runtimeEnvironmentId = source
      ? (source.runtimeEnvironmentId ?? (host.kind === 'runtime' ? host.environmentId : null))
      : null
    const connection = source ? getConnectionIdForWorktreeCopy(initial, worktreeId, host.id) : null
    if (connection === undefined || (host.kind === 'ssh' && connection !== host.targetId)) {
      return 'fallback'
    }
    const connectionId =
      host.kind === 'ssh' && !runtimeEnvironmentId ? (connection ?? undefined) : undefined
    const worktreePath = source
      ? (resolveWorkspaceDirectory(initial, worktreeId, host.id) ?? undefined)
      : undefined
    if (source && !worktreePath) {
      return 'fallback'
    }
    const target = source
      ? requireRuntimeTargetForFileOwner(initial, worktreeId, runtimeEnvironmentId)
      : { kind: 'local' as const }
    const provenance = source
      ? captureEditorFileOperationProvenance(
          initial,
          worktreeId,
          runtimeEnvironmentId,
          true,
          host.id
        )
      : undefined
    const ownerCurrent = (): boolean => {
      if (!isCurrent()) {
        return false
      }
      const state = useAppStore.getState()
      const terminal = state.unifiedTabsByWorktree[destinationWorkspaceId]?.find(
        (tab) => tab.id === tabId
      )
      if (!terminal || terminal.groupId !== groupId || terminal.contentType !== 'terminal') {
        return false
      }
      try {
        if (source && provenance) {
          assertEditorFileOperationCurrent(state, worktreeId, provenance)
          return (
            resolveWorkspaceDirectory(state, worktreeId, host.id) === worktreePath &&
            getConnectionIdForWorktreeCopy(state, worktreeId, host.id) === connection &&
            JSON.stringify(
              requireRuntimeTargetForFileOwner(state, worktreeId, runtimeEnvironmentId)
            ) === JSON.stringify(target)
          )
        }
        return true
      } catch {
        return false
      }
    }
    if (!ownerCurrent()) {
      return 'cancelled'
    }
    const stat = await withinDeadline(
      statUserOpenedPath({ target, worktreeId, worktreePath, connectionId }, filePath),
      PREVIEW_DEADLINE_MS
    )
    if (!ownerCurrent()) {
      return 'cancelled'
    }
    if (!stat || stat.isDirectory) {
      return 'fallback'
    }
    const relativePath =
      stat.escapesWorktree || !worktreePath
        ? filePath
        : (getRelativePathInsideWorktree(worktreePath, filePath) ?? filePath)
    const outside = relativePath === filePath
    const file = {
      filePath,
      relativePath,
      worktreeId,
      runtimeEnvironmentId,
      language: 'markdown',
      externalSshTargetId: outside ? connectionId : undefined,
      readOnly: !source,
      operationProvenance: provenance
    }
    const state = useAppStore.getState()
    const { id } = resolveMarkdownPreviewTarget(state, file, runtimeEnvironmentId)
    if (state.openFiles.some((open) => open.id === id) || hasPendingEntityTab(null, id)) {
      return 'fallback'
    }
    const load = registerTerminalMarkdownPreviewLoad(
      id,
      source ? host.id : undefined,
      ownerCurrent,
      (args) =>
        args.filePath === filePath &&
        args.relativePath === relativePath &&
        args.worktreeId === worktreeId &&
        args.connectionId === connectionId &&
        JSON.stringify(args.target) === JSON.stringify(target)
    )
    if (!load) {
      return 'fallback'
    }
    const proposedTabId = createNonSecureContextUuid()
    let original: OpenFile | undefined
    let abandoned = false
    let retirementOwnsPlacement = false
    let unsubscribe = () => {}
    let poll: ReturnType<typeof setInterval> | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    let opened = false
    try {
      let settlePlacement!: (tabId: string | null) => void
      const placement = new Promise<string | null>((resolve) => {
        settlePlacement = resolve
      })
      let abort!: () => void
      const aborted = new Promise<null>((resolve) => {
        abort = () => resolve(null)
      })
      deadline = setTimeout(abort, PREVIEW_DEADLINE_MS)
      poll = setInterval(() => {
        if (!ownerCurrent() || (original && !load.isCurrent())) {
          abort()
        }
      }, 100)
      const accepted = state.openMarkdownPreview(file, {
        placementWorkspaceId: destinationWorkspaceId,
        targetGroupId: groupId,
        requestedTabId: proposedTabId,
        onSettled: (result) => {
          settlePlacement(result)
          if (abandoned && !retirementOwnsPlacement && result === proposedTabId) {
            void retireCreatedPreview(proposedTabId, id, destinationWorkspaceId, groupId, original)
          }
        }
      })
      original = useAppStore.getState().openFiles.find((entry) => entry.id === id)
      if (!accepted || !original || !load.isCurrent()) {
        abort()
      }
      unsubscribe = useAppStore.subscribe(() => {
        if (!load.isCurrent()) {
          abort()
        }
      })
      void load.promise.then((success) => {
        if (!success) abort()
      })
      const result = await Promise.race([Promise.all([placement, load.promise]), aborted])
      if (result) {
        const [placed, loaded] = result
        const live = useAppStore.getState()
        const placedTab = live.unifiedTabsByWorktree[destinationWorkspaceId]?.find(
          (entry) => entry.id === placed && entry.entityId === id && entry.groupId === groupId
        )
        opened = Boolean(
          placedTab &&
          loaded &&
          ownerCurrent() &&
          original &&
          live.openFiles.some((entry) => isSameEditorFileOperationIdentity(original!, entry))
        )
      }
      if (opened) {
        return 'opened'
      }
    } catch {
      // The open can throw after publishing the file or creating its tab.
      original ??= useAppStore
        .getState()
        .openFiles.find(
          (entry) =>
            entry.id === id &&
            entry.filePath === filePath &&
            entry.worktreeId === worktreeId &&
            entry.mode === 'markdown-preview' &&
            entry.runtimeEnvironmentId === runtimeEnvironmentId
        )
    } finally {
      abandoned = !opened
      unsubscribe()
      if (poll !== undefined) {
        clearInterval(poll)
      }
      if (deadline !== undefined) {
        clearTimeout(deadline)
      }
      load.finish(false)
    }
    retirementOwnsPlacement =
      isPendingTab(proposedTabId) ||
      Boolean(useAppStore.getState().unifiedTabsByWorktree[destinationWorkspaceId]?.some(
        (tab) => tab.id === proposedTabId
      ))
    const retirement = retireCreatedPreview(
      proposedTabId,
      id,
      destinationWorkspaceId,
      groupId,
      original
    )
    const cleaned = await withinDeadline(retirement, CLOSE_DEADLINE_MS)
    if (cleaned === null && onLateFallback && ownerCurrent()) {
      // Main may still own the open or close. Paste only after its matching view is gone.
      void retirement.then((removed) => {
        if (removed && ownerCurrent()) {
          onLateFallback()
        }
      })
      return 'deferred'
    }
    return cleaned && ownerCurrent() ? 'fallback' : 'cancelled'
  } catch {
    return isCurrent() ? 'fallback' : 'cancelled'
  }
}
