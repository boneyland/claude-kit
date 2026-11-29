import { deflateSync } from 'node:zlib'

// The Kitty graphics protocol, as this TUI uses it: images are sent once and
// given a virtual placement (U=1), and the screen shows them through
// placeholder cells, U+10EEEE, in the text Ink draws. The art and waveform
// are an image per row of cells, with no diacritics; kitty counts the columns
// itself. A video frame is one image over many rows: each row's first cell
// carries its row mark (placeholderRowOf), which ink-width-fix keeps in that
// cell. q=2: no replies.

const PLACEHOLDER = '\u{10EEEE}'
const CHUNK = 4096

// The ids each part of the screen draws with.
export const ART_IDS = { first: 1, last: 200 }
export const WAVE_IDS = { first: 201, last: 210 }
export const VIDEO_IDS = { first: 301, last: 500 }

const apc = (control: string, payload = '') => `\x1b_G${control}${payload ? `;${payload}` : ''}\x1b\\`

// `rgba` (width × height × 4 bytes), compressed and sent as image `id`.
export function transmitRgba(id: number, width: number, height: number, rgba: Uint8Array): string {
  return transmitDeflated(id, width, height, deflateSync(rgba))
}

// The same, from pixels already deflated (as screen.ts does off the main thread):
// RGBA (f=32), or RGB (f=24) for a video frame.
export function transmitDeflated(id: number, width: number, height: number, deflated: Uint8Array, format: 24 | 32 = 32): string {
  const data = Buffer.from(deflated.buffer, deflated.byteOffset, deflated.byteLength).toString('base64')
  const chunks: string[] = []
  for (let i = 0; i < data.length; i += CHUNK) chunks.push(data.slice(i, i + CHUNK))
  if (chunks.length === 0) chunks.push('')
  return chunks
    .map((chunk, i) => {
      const more = i < chunks.length - 1 ? 1 : 0
      return i === 0 ? apc(`a=t,q=2,f=${format},o=z,s=${width},v=${height},i=${id},m=${more}`, chunk) : apc(`m=${more}`, chunk)
    })
    .join('')
}

// RGB pixels the terminal reads itself from the POSIX shared memory object
// `name` (t=s), which it then unlinks: a few bytes on the pty however big the
// picture. Only a terminal on this machine can.
export const transmitShm = (id: number, width: number, height: number, name: string): string =>
  apc(`a=t,q=2,f=24,t=s,s=${width},v=${height},S=${width * height * 3},i=${id}`, Buffer.from(name).toString('base64'))

// Image `id` shown wherever its placeholder cells are, scaled to cols × rows cells.
export const placeVirtual = (id: number, cols: number, rows: number): string => apc(`a=p,U=1,q=2,i=${id},c=${cols},r=${rows}`)

// Image `id` and its data gone.
export const deleteImage = (id: number): string => apc(`a=d,d=I,q=2,i=${id}`)

// `cols` placeholder cells of image `id`. The id rides in the foreground
// colour, written as raw SGR so no colour-depth guess can round it.
export function placeholderRow(id: number, cols: number): string {
  const [r, g, b] = [(id >> 16) & 255, (id >> 8) & 255, id & 255]
  return `\x1b[38;2;${r};${g};${b}m${PLACEHOLDER.repeat(cols)}\x1b[39m`
}

// The marks that say which row of an image a placeholder cell is: the first
// 100 of kitty's rowcolumn-diacritics.txt (the combining marks kitty, Ghostty
// and Rio read), the nth for row n. Zero columns wide; ink-width-fix joins each
// to its placeholder's cell.
const ROW_MARKS = [...'\u0305\u030d\u030e\u0310\u0312\u033d\u033e\u033f\u0346\u034a\u034b\u034c\u0350\u0351\u0352\u0357\u035b\u0363\u0364\u0365\u0366\u0367\u0368\u0369\u036a\u036b\u036c\u036d\u036e\u036f\u0483\u0484\u0485\u0486\u0487\u0592\u0593\u0594\u0595\u0597\u0598\u0599\u059c\u059d\u059e\u059f\u05a0\u05a1\u05a8\u05a9\u05ab\u05ac\u05af\u05c4\u0610\u0611\u0612\u0613\u0614\u0615\u0616\u0617\u0657\u0658\u0659\u065a\u065b\u065d\u065e\u06d6\u06d7\u06d8\u06d9\u06da\u06db\u06dc\u06df\u06e0\u06e1\u06e2\u06e4\u06e7\u06e8\u06eb\u06ec\u0730\u0732\u0733\u0735\u0736\u073a\u073d\u073f\u0740\u0741\u0743\u0745\u0747\u0749\u074a']

// The most rows one image can span here.
export const MAX_IMAGE_ROWS = ROW_MARKS.length

// Row `row` of image `id` across `cols` cells: the first cell names its row,
// and kitty takes each cell after it as the next column of the same row. One
// image over many rows is scaled once, as a whole; strips scaled one by one
// blend their edges and leave faint lines between the rows.
export function placeholderRowOf(id: number, row: number, cols: number): string {
  const [r, g, b] = [(id >> 16) & 255, (id >> 8) & 255, id & 255]
  return `\x1b[38;2;${r};${g};${b}m${PLACEHOLDER}${ROW_MARKS[row] ?? ''}${PLACEHOLDER.repeat(Math.max(0, cols - 1))}\x1b[39m`
}
