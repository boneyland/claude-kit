// string-width with its answers kept, put in its place for everything bundled
// (build.mjs). Ink measures every line of the screen at each redraw (Yoga's
// measure, widest-line, wrap-ansi, its output), and string-width is slow
// (it segments and matches emoji). Most lines are the same from one redraw to
// the next, so a full-screen redraw took long enough to show a video frame
// late. Same answers; only calls with no options are kept.

import stringWidth from 'string-width'

const widths = new Map()
// enough for several screens of lines; past it the lot is dropped and refilled
const MAX = 4096

export default function cachedStringWidth(string, options) {
  if (options !== undefined || typeof string !== 'string') return stringWidth(string, options)
  let width = widths.get(string)
  if (width === undefined) {
    if (widths.size >= MAX) widths.clear()
    width = stringWidth(string)
    widths.set(string, width)
  }
  return width
}
