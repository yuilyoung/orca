import { describe, expect, it } from 'vitest'
import { isSingleMarkdownTerminalDrop } from './terminal-drop-markdown-eligibility'

describe('Markdown terminal drop eligibility', () => {
  it('accepts a single Markdown file only with Alt', () => {
    expect(isSingleMarkdownTerminalDrop(true, 1, ['/tmp/README.MD'])).toBe(true)
    expect(isSingleMarkdownTerminalDrop(false, 1, ['/tmp/README.MD'])).toBe(false)
    expect(isSingleMarkdownTerminalDrop(true, 1, ['/tmp/README.txt'])).toBe(false)
  })

  it('rejects a multiple selection even when preparation leaves one file', () => {
    expect(isSingleMarkdownTerminalDrop(true, 2, ['/tmp/README.md'])).toBe(false)
    expect(isSingleMarkdownTerminalDrop(true, 1, [])).toBe(false)
    expect(isSingleMarkdownTerminalDrop(true, 1, ['/a.md', '/b.md'])).toBe(false)
  })
})
