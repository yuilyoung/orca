import { beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ openFiles: [] as Record<string, unknown>[] }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => store } }))

import { registerTerminalMarkdownPreviewLoad } from './terminal-markdown-preview-load'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

const file = {
  id: 'preview',
  filePath: '/a.md',
  relativePath: 'a.md',
  worktreeId: 'source',
  mode: 'markdown-preview',
  runtimeEnvironmentId: null
} as OpenFile

describe('terminal Markdown preview load', () => {
  beforeEach(() => {
    store.openFiles = []
  })

  it('waits for both the first read and the matching rendered content', async () => {
    const load = registerTerminalMarkdownPreviewLoad(
      'preview',
      'local',
      () => true,
      () => true
    )!
    store.openFiles = [{ ...file }]
    const token = load.beginRead()
    load.previewFinished('old', true)
    load.readFinished(token, { content: '# New', isBinary: false })
    let settled = false
    void load.promise.then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)
    load.previewFinished('# New', true)
    await expect(load.promise).resolves.toBe(true)
  })

  it('rejects a renamed or deleted file even after the read completed', async () => {
    const load = registerTerminalMarkdownPreviewLoad(
      'preview',
      'local',
      () => true,
      () => true
    )!
    store.openFiles = [{ ...file }]
    const token = load.beginRead()
    load.readFinished(token, { content: '# New', isBinary: false })
    store.openFiles = [{ ...file, filePath: '/renamed.md' }]
    load.previewFinished('# New', true)
    load.finish(false)
    await expect(load.promise).resolves.toBe(false)
  })

  it('ignores stale reads and fails the current read', async () => {
    const load = registerTerminalMarkdownPreviewLoad(
      'preview',
      'local',
      () => true,
      () => true
    )!
    store.openFiles = [{ ...file }]
    const old = load.beginRead()
    const current = load.beginRead()
    load.readFailed(old)
    load.readFailed(current)
    await expect(load.promise).resolves.toBe(false)
  })

  it('does not accept binary or oversized data', async () => {
    const load = registerTerminalMarkdownPreviewLoad(
      'preview',
      'local',
      () => true,
      () => true
    )!
    store.openFiles = [{ ...file }]
    load.readFinished(load.beginRead(), { content: '', isBinary: true })
    await expect(load.promise).resolves.toBe(false)
    store.openFiles = []
    const next = registerTerminalMarkdownPreviewLoad(
      'preview',
      'local',
      () => true,
      () => true
    )!
    store.openFiles = [{ ...file }]
    next.readFinished(next.beginRead(), {
      content: 'x'.repeat(8 * 1024 * 1024 + 1),
      isBinary: false
    })
    await expect(next.promise).resolves.toBe(false)
  })
})
