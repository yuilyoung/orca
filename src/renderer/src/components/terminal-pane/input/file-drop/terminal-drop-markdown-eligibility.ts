export function isSingleMarkdownTerminalDrop(
  altKey: boolean,
  originalPathCount: number,
  paths: readonly string[]
): boolean {
  return altKey && originalPathCount === 1 && paths.length === 1 && /\.md$/i.test(paths[0])
}
