import { beforeEach, describe, expect, it, vi } from 'vitest'

const deps = vi.hoisted(() => ({
  state: null as any,
  stat: vi.fn(),
  connection: vi.fn(),
  target: vi.fn(),
  directory: vi.fn(),
  subscribe: vi.fn(() => () => {})
}))

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => deps.state, subscribe: deps.subscribe }
}))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: deps.stat }))
vi.mock('@/lib/workspace/ownership/connection-owner-resolution', () => ({
  getConnectionIdForWorktreeCopy: deps.connection
}))
vi.mock('@/lib/files/access/file-owner-runtime-target', () => ({
  requireRuntimeTargetForFileOwner: deps.target
}))
vi.mock('@/lib/workspace/paths/workspace-directory', () => ({
  resolveWorkspaceDirectory: deps.directory
}))
vi.mock('@/lib/editor/file-operations/editor-file-operation-provenance', () => ({
  captureEditorFileOperationProvenance: () => ({}),
  assertEditorFileOperationCurrent: () => {}
}))
vi.mock('@/store/slices/editor/file-ids/editor-file-ids', () => ({
  resolveMarkdownPreviewTarget: () => ({ id: 'preview', sourceFileId: 'source' })
}))
vi.mock('@/runtime/files/runtime-file-routing', () => ({
  getRelativePathInsideWorktree: (_root: string, _file: string) => 'a.md'
}))

import { beginPendingTab, _resetPendingTabsForTests } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { captureTerminalDropTarget, getCurrentTerminalDropTransport } from './terminal-drop-target'
import { getTerminalMarkdownPreviewLoad } from '../../../editor/loading/terminal-markdown-preview-load'
import { tryOpenTerminalMarkdownDrop } from './terminal-drop-markdown-preview'

function openDrop() {
  return tryOpenTerminalMarkdownDrop({
    altKey: true,
    originalPathCount: 1,
    paths: ['/source/a.md'],
    destinationWorkspaceId: 'destination',
    tabId: 'terminal',
    source: { workspaceId: 'source', executionHostId: 'local' },
    isCurrent: () => true
  })
}

describe('terminal Markdown drop placement', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    deps.state = {
      openFiles: [],
      unifiedTabsByWorktree: {
        destination: [{ id: 'terminal', groupId: 'group', contentType: 'terminal' }]
      },
      closeUnifiedTab: (id: string) => {
        deps.state.unifiedTabsByWorktree.destination =
          deps.state.unifiedTabsByWorktree.destination.filter(
            (tab: { id: string }) => tab.id !== id
          )
      },
      closeFile: (id: string) => {
        deps.state.openFiles = deps.state.openFiles.filter((file: { id: string }) => file.id !== id)
      }
    }
    deps.connection.mockReturnValue(null)
    deps.target.mockReturnValue({ kind: 'local' })
    deps.directory.mockReturnValue('/source')
    deps.stat.mockResolvedValue({ isDirectory: false, escapesWorktree: false })
  })

  it('removes the provisional view and file when opening throws after placement', async () => {
    deps.state.openMarkdownPreview = (file: object, options: { requestedTabId?: string }) => {
      deps.state.openFiles.push({
        ...file,
        id: 'preview',
        mode: 'markdown-preview',
        isDirty: false
      })
      deps.state.unifiedTabsByWorktree.destination.push({
        id: options.requestedTabId ?? 'created',
        entityId: 'preview',
        groupId: 'group',
        contentType: 'editor'
      })
      throw new Error('placement failed')
    }
    await expect(openDrop()).resolves.toBe('fallback')
    expect(
      deps.state.unifiedTabsByWorktree.destination.map((tab: { id: string }) => tab.id)
    ).toEqual(['terminal'])
    expect(deps.state.openFiles).toEqual([])
    expect(getTerminalMarkdownPreviewLoad('preview')).toBeUndefined()
  })

  function place(
    file: object,
    options: { requestedTabId: string; onSettled: (id: string | null) => void }
  ) {
    deps.state.openFiles.push({ ...file, id: 'preview', mode: 'markdown-preview', isDirty: false })
    deps.state.unifiedTabsByWorktree.destination.push({
      id: options.requestedTabId,
      entityId: 'preview',
      groupId: 'group',
      contentType: 'editor'
    })
    options.onSettled(options.requestedTabId)
  }

  it('opens only after the matching read and preview have both completed', async () => {
    deps.state.openMarkdownPreview = (file: object, options: any) => {
      place(file, options)
      const load = getTerminalMarkdownPreviewLoad('preview')!
      const read = load.beginRead()
      queueMicrotask(() => {
        load.readFinished(read, { content: '# Ready', isBinary: false })
        load.previewFinished('# Ready', true)
      })
      return true
    }
    await expect(openDrop()).resolves.toBe('opened')
    expect(deps.state.unifiedTabsByWorktree.destination).toHaveLength(2)
  })

  it.each(['read failure', 'worker failure', 'renamed', 'deleted'])(
    'cleans the created view after %s',
    async (failure) => {
      deps.state.openMarkdownPreview = (file: object, options: any) => {
        place(file, options)
        const load = getTerminalMarkdownPreviewLoad('preview')!
        const read = load.beginRead()
        queueMicrotask(() => {
          if (failure === 'read failure') {
            load.readFailed(read)
          } else if (failure === 'worker failure') {
            load.readFinished(read, { content: '# Ready', isBinary: false })
            load.previewFinished('# Ready', false)
          } else {
            if (failure === 'renamed')
              deps.state.openFiles = [{ ...deps.state.openFiles[0], filePath: '/renamed.md' }]
            else deps.state.openFiles = []
            load.readFinished(read, { content: '# Ready', isBinary: false })
          }
        })
        return true
      }
      const result = await openDrop()
      expect(result).toBe('fallback')
      expect(
        deps.state.unifiedTabsByWorktree.destination.map((tab: { id: string }) => tab.id)
      ).toEqual(['terminal'])
      // A renamed file belongs to the new identity and must not be removed.
      expect(deps.state.openFiles).toHaveLength(failure === 'renamed' ? 1 : 0)
    }
  )

  it('keeps an existing view when the layout reuses it', async () => {
    deps.state.openMarkdownPreview = (file: object, options: any) => {
      deps.state.openFiles.push({
        ...file,
        id: 'preview',
        mode: 'markdown-preview',
        isDirty: false
      })
      deps.state.unifiedTabsByWorktree.destination.push({
        id: 'existing-view',
        entityId: 'preview',
        groupId: 'group',
        contentType: 'editor'
      })
      options.onSettled('existing-view')
      getTerminalMarkdownPreviewLoad('preview')!.finish(false)
      return true
    }
    await expect(openDrop()).resolves.toBe('fallback')
    expect(
      deps.state.unifiedTabsByWorktree.destination.map((tab: { id: string }) => tab.id)
    ).toEqual(['terminal', 'existing-view'])
    expect(deps.state.openFiles).toHaveLength(1)
  })

  it.each([false, true])('retires a pending placement before fallback (PTY replaced: %s)', async (replacePty) => {
    vi.useFakeTimers()
    const pty = { id: 'original', connected: true, writes: [] as string[] }
    const transport = {
      getPtyId: () => pty.id,
      isConnected: () => pty.connected
    } as unknown as Parameters<typeof captureTerminalDropTarget>[1]
    const pane = { id: 1, leafId: 'leaf' }
    const manager = { getPanes: () => [pane] } as unknown as Parameters<typeof getCurrentTerminalDropTransport>[0]
    const transports = new Map([[pane.id, transport]])
    const target = captureTerminalDropTarget(pane, transport)
    const isCurrent = () => Boolean(getCurrentTerminalDropTransport(manager, transports, target))
    let settle!: (id: string | null) => void
    let show!: () => void
    deps.state.openMarkdownPreview = (file: object, options: any) => {
      deps.state.openFiles.push({ ...file, id: 'preview', mode: 'markdown-preview', isDirty: false })
      settle = beginPendingTab(options.requestedTabId, 'destination', 'preview', {
        kind: 'open', groupId: 'group'
      })
      show = () => {
        deps.state.unifiedTabsByWorktree.destination.push({
          id: options.requestedTabId, entityId: 'preview', groupId: 'group', contentType: 'editor'
        })
        settle(options.requestedTabId)
        options.onSettled(options.requestedTabId)
      }
      return true
    }
    try {
      const result = tryOpenTerminalMarkdownDrop({
        altKey: true, originalPathCount: 1, paths: ['/source/a.md'],
        destinationWorkspaceId: 'destination', tabId: 'terminal',
        source: { workspaceId: 'source', executionHostId: 'local' },
        isCurrent,
        onLateFallback: () => { if (isCurrent()) pty.writes.push('/source/a.md') }
      })
      await vi.advanceTimersByTimeAsync(23_001)
      await expect(result).resolves.toBe('deferred')
      expect(pty.writes).toEqual([])
      if (replacePty) pty.id = 'replacement'
      show()
      await vi.runAllTimersAsync()
      expect(pty.writes).toEqual(replacePty ? [] : ['/source/a.md'])
      expect(deps.state.unifiedTabsByWorktree.destination.map((tab: { id: string }) => tab.id))
        .toEqual(['terminal'])
      expect(deps.state.openFiles).toEqual([])
    } finally {
      _resetPendingTabsForTests()
      vi.useRealTimers()
    }
  })

  it.each([false, true])('waits for the main-owned close before fallback (refused: %s)', async (refused) => {
    vi.useFakeTimers()
    const writes: string[] = []
    let finishClose!: () => void
    deps.state.closeUnifiedTab = (id: string) => {
      const settle = beginPendingTab(id, 'destination', 'preview', { kind: 'close' })
      finishClose = () => {
        if (!refused) {
          deps.state.unifiedTabsByWorktree.destination =
            deps.state.unifiedTabsByWorktree.destination.filter((tab: { id: string }) => tab.id !== id)
        }
        settle(refused ? null : id)
      }
    }
    deps.state.openMarkdownPreview = (file: object, options: any) => {
      place(file, options)
      return true
    }
    try {
      const result = tryOpenTerminalMarkdownDrop({
        altKey: true, originalPathCount: 1, paths: ['/source/a.md'],
        destinationWorkspaceId: 'destination', tabId: 'terminal',
        source: { workspaceId: 'source', executionHostId: 'local' },
        isCurrent: () => true,
        onLateFallback: () => { writes.push('/source/a.md') }
      })
      await vi.advanceTimersByTimeAsync(23_001)
      await expect(result).resolves.toBe('deferred')
      expect(writes).toEqual([])
      finishClose()
      await vi.runAllTimersAsync()
      expect(writes).toEqual(refused ? [] : ['/source/a.md'])
      expect(deps.state.unifiedTabsByWorktree.destination).toHaveLength(refused ? 2 : 1)
    } finally {
      _resetPendingTabsForTests()
      vi.useRealTimers()
    }
  })

  it('bounds a missing preview signal and cleans a late created view', async () => {
    vi.useFakeTimers()
    let late!: () => void
    deps.state.openMarkdownPreview = (file: object, options: any) => {
      deps.state.openFiles.push({
        ...file,
        id: 'preview',
        mode: 'markdown-preview',
        isDirty: false
      })
      late = () => {
        deps.state.unifiedTabsByWorktree.destination.push({
          id: options.requestedTabId,
          entityId: 'preview',
          groupId: 'group',
          contentType: 'editor'
        })
        options.onSettled(options.requestedTabId)
      }
      return true
    }
    const result = openDrop()
    await vi.advanceTimersByTimeAsync(20_001)
    await expect(result).resolves.toBe('fallback')
    late()
    await vi.runAllTimersAsync()
    expect(
      deps.state.unifiedTabsByWorktree.destination.map((tab: { id: string }) => tab.id)
    ).toEqual(['terminal'])
    vi.useRealTimers()
  })

  it('cancels when the original terminal is replaced while loading', async () => {
    vi.useFakeTimers()
    let current = true
    deps.state.openMarkdownPreview = (file: object, options: any) => {
      place(file, options)
      current = false
      return true
    }
    const result = tryOpenTerminalMarkdownDrop({
      altKey: true,
      originalPathCount: 1,
      paths: ['/source/a.md'],
      destinationWorkspaceId: 'destination',
      tabId: 'terminal',
      source: { workspaceId: 'source', executionHostId: 'local' },
      isCurrent: () => current
    })
    await vi.advanceTimersByTimeAsync(101)
    await expect(result).resolves.toBe('cancelled')
    expect(
      deps.state.unifiedTabsByWorktree.destination.map((tab: { id: string }) => tab.id)
    ).toEqual(['terminal'])
    vi.useRealTimers()
  })

  it('refuses ambiguous host ownership before any local read', async () => {
    deps.connection.mockReturnValue(undefined)
    await expect(openDrop()).resolves.toBe('fallback')
    expect(deps.stat).not.toHaveBeenCalled()
  })

  it('uses the named remote host even when the destination is local', async () => {
    deps.connection.mockReturnValue('remote')
    await tryOpenTerminalMarkdownDrop({
      altKey: true,
      originalPathCount: 1,
      paths: ['/source/a.md'],
      destinationWorkspaceId: 'destination',
      tabId: 'terminal',
      source: { workspaceId: 'source', executionHostId: 'ssh:remote' },
      isCurrent: () => true
    })
    expect(deps.stat).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'source', connectionId: 'remote' }),
      '/source/a.md'
    )
  })

  it('refuses inconsistent runtime stamps and never reads locally', async () => {
    await expect(
      tryOpenTerminalMarkdownDrop({
        altKey: true,
        originalPathCount: 1,
        paths: ['/source/a.md'],
        destinationWorkspaceId: 'destination',
        tabId: 'terminal',
        source: {
          workspaceId: 'source',
          executionHostId: 'runtime:one',
          runtimeEnvironmentId: 'two'
        },
        isCurrent: () => true
      })
    ).resolves.toBe('fallback')
    expect(deps.stat).not.toHaveBeenCalled()
  })
})
