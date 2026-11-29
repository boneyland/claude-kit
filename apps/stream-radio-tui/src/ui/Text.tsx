import React from 'react'
import { Text as InkText, type TextProps } from 'ink'
import { plain } from '@core/nowplaying'

// Text with C0 and C1 control characters taken out (plain: the core's one
// filter), ESC among them. Ink passes them through to the terminal, so a
// song's tags, a file's name or a video's title could carry an escape
// sequence: OSC 52, which sets the clipboard, or one that asks the terminal
// to answer into stdin.
const cleaned = (node: React.ReactNode): React.ReactNode =>
  typeof node === 'string' ? plain(node) : Array.isArray(node) ? node.map(cleaned) : node

// Ink's Text, its strings cleaned: what every part of the screen draws text with.
export function Text({ children, ...props }: TextProps) {
  return <InkText {...props}>{cleaned(children)}</InkText>
}

// Ink's own Text, for strings that carry escape sequences on purpose: the
// placeholder cells that show kitty pictures.
export const RawText = InkText
