import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import type { FileContent } from './editor-panel-content-types'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import { LARGE_MARKDOWN_PREVIEW_MAX_BYTES } from '../markdown-preview/document-worker/markdown-preview-document-types'
import { isSameEditorFileOperationIdentity } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { useAppStore } from '@/store/index'

type PreviewLoad = {
  hostId: ExecutionHostId | undefined
  promise: Promise<boolean>
  isCurrent: () => boolean
  accepts: (args: RuntimeFileReadArgs) => boolean
  beginRead: () => symbol
  readFinished: (token: symbol, result: FileContent) => void
  readFailed: (token: symbol) => void
  previewFinished: (content: string, success: boolean) => void
  finish: (success: boolean) => void
}

const pending = new Map<string, PreviewLoad>()

export function getTerminalMarkdownPreviewLoad(id: string): PreviewLoad | undefined {
  return pending.get(id)
}

export function registerTerminalMarkdownPreviewLoad(
  id: string,
  hostId: ExecutionHostId | undefined,
  isOwnerCurrent: () => boolean,
  accepts: (args: RuntimeFileReadArgs) => boolean
): PreviewLoad | null {
  if (pending.has(id) || useAppStore.getState().openFiles.some((file) => file.id === id)) {
    return null
  }
  let resolve!: (success: boolean) => void
  const promise = new Promise<boolean>((done) => {
    resolve = done
  })
  let original: OpenFile | undefined
  let generation: symbol | undefined
  let content: string | undefined
  let preview: { content: string; success: boolean } | undefined
  const isCurrent = () => {
    const live = useAppStore.getState().openFiles.find((file) => file.id === id)
    if (!original && live) {
      original = live
    }
    return (
      pending.get(id) === load &&
      isOwnerCurrent() &&
      Boolean(original && live && isSameEditorFileOperationIdentity(original, live))
    )
  }
  const settleIfReady = () => {
    if (content !== undefined && preview?.content === content) {
      load.finish(preview.success && isCurrent())
    }
  }
  const load: PreviewLoad = {
    hostId,
    promise,
    isCurrent,
    accepts,
    beginRead() {
      generation = Symbol()
      content = undefined
      return generation
    },
    readFinished(token, result) {
      if (generation !== token || pending.get(id) !== load) {
        return
      }
      if (
        !isCurrent() ||
        result.isBinary ||
        result.loadError ||
        isClipboardTextByteLengthOverLimit(result.content, LARGE_MARKDOWN_PREVIEW_MAX_BYTES)
      ) {
        load.finish(false)
        return
      }
      content = result.content
      settleIfReady()
    },
    readFailed(token) {
      if (generation === token) {
        load.finish(false)
      }
    },
    previewFinished(value, success) {
      if (pending.get(id) !== load || !isCurrent()) {
        return
      }
      preview = { content: value, success }
      settleIfReady()
    },
    finish(success) {
      if (pending.get(id) !== load) {
        return
      }
      pending.delete(id)
      resolve(success)
    }
  }
  pending.set(id, load)
  return load
}
