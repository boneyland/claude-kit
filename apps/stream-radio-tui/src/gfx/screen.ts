import { deflate } from 'node:zlib'
import type { Art } from '../media/art'
import { deleteImage, placeVirtual, transmitDeflated, transmitShm } from './kitty'
import type { Cell } from './probe'
import type { ShmRing } from './shm'
import { MOUSE_OFF } from '../mouse/sgr'

// How video is drawn: through shared memory, where size costs the pty
// nothing, or compressed on the pty (a terminal elsewhere, over ssh), smaller
// and slower so a frame stays tens of KB.
export type VideoLimits = { via: 'shm' | 'pty'; maxWidth: number; maxHeight: number; fps: number }
export const VIDEO_SHM: VideoLimits = { via: 'shm', maxWidth: 640, maxHeight: 360, fps: 24 }
export const VIDEO_PTY: VideoLimits = { via: 'pty', maxWidth: 320, maxHeight: 180, fps: 12 }

// One video frame, RGB, to show as `rows` strips (one per row of cells).
export type Frame = { width: number; height: number; rows: number; rgb: Uint8Array }

// The frame's strips, top to bottom: a view into its pixels each.
export function frameStrips(f: Frame): { height: number; rgb: Uint8Array }[] {
  const line = f.width * 3
  return [...Array(f.rows).keys()].map(i => {
    const from = Math.floor((i * f.height) / f.rows)
    const to = Math.floor(((i + 1) * f.height) / f.rows)
    return { height: to - from, rgb: f.rgb.subarray(from * line, to * line) }
  })
}

// The pictures on screen: each part (the art, the waveform) owns a run of
// image ids from `firstId`, one image per row of cells.
export type Graphics = {
  cell: Cell
  // Resolves once the strips are written, or passed over for a later show or drop.
  show(firstId: number, strips: Art[], cols: number): Promise<void>
  drop(firstId: number, count: number): void
  dropAll(): void
  // How big and how often video frames go.
  video: VideoLimits
  // A video frame on image ids from `firstId`, each strip `cols` wide. Through
  // the pty, a frame that comes while the last is still compressing is passed
  // over: frames never queue.
  frame(firstId: number, frame: Frame, cols: number): void
}

// A frame is a strip image per row: without this, a terminal can repaint
// part-way through one and show rows of two frames at once. Synchronized
// output (mode 2026) holds the repaint until the frame is whole; a terminal
// without it ignores the mode.
export const whole = (s: string) => `\x1b[?2026h${s}\x1b[?2026l`

// `stdout` with each write wrapped in synchronized output, for Ink. Ink
// erases every line and writes the whole screen again at each render (a
// second's tick of the progress bar is one); a terminal that repaints
// part-way through blanks the rows still to come, the pictures' among them,
// and a video stutters. Everything else is stdout's own.
export function syncedStdout(stdout: NodeJS.WriteStream): NodeJS.WriteStream {
  const write = (chunk: unknown, ...rest: unknown[]) =>
    (stdout.write as (...a: unknown[]) => boolean)(typeof chunk === 'string' && chunk ? whole(chunk) : chunk, ...rest)
  return new Proxy(stdout, {
    get(target, key) {
      if (key === 'write') return write
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

const deflated = (rgba: Uint8Array) =>
  new Promise<Buffer>((resolve, reject) => deflate(rgba, (error, out) => (error ? reject(error) : resolve(out))))

// Pictures through the Kitty graphics protocol. Each write is a whole escape
// sequence that moves no cursor, so it is safe between Ink's frames.
//
// The pixels are compressed in libuv's pool, not on the thread that reads the
// keys: a cover's worth takes tens of ms. A show still compressing when a later
// show or drop of the same ids comes is never written, so the screen ends as
// the last call left it.
//
// `shm`: where video frames go when the terminal reads shared memory.
export function kittyGraphics(write: (s: string) => void, cell: Cell, shm?: ShmRing): Graphics {
  const shown = new Map<number, number>() // firstId → rows shown
  const latest = new Map<number, number>() // firstId → the call that counts
  let calls = 0
  let isPacking = false // a pty frame compressing
  const drop = (firstId: number, from: number, to: number) => {
    let out = ''
    for (let i = from; i < to; i++) out += deleteImage(firstId + i)
    if (out) write(out)
  }
  // Rows shown now `rows`: the ones past it deleted.
  const shownNow = (firstId: number, rows: number) => {
    drop(firstId, rows, shown.get(firstId) ?? 0)
    shown.set(firstId, rows)
  }
  return {
    cell,
    video: shm ? VIDEO_SHM : VIDEO_PTY,
    frame(firstId, frame, cols) {
      const strips = frameStrips(frame)
      if (shm) {
        latest.set(firstId, ++calls)
        let out: string
        try {
          out = strips.map((s, i) => transmitShm(firstId + i, frame.width, s.height, shm.put(s.rgb)) + placeVirtual(firstId + i, cols, 1)).join('')
        } catch {
          // /dev/shm full or gone: this frame is passed over
          return
        }
        write(whole(out))
        return shownNow(firstId, strips.length)
      }
      if (isPacking) return
      isPacking = true
      const call = ++calls
      latest.set(firstId, call)
      Promise.all(strips.map(s => deflated(s.rgb)))
        .then(packed => {
          if (latest.get(firstId) !== call) return
          write(whole(strips.map((s, i) => transmitDeflated(firstId + i, frame.width, s.height, packed[i], 24) + placeVirtual(firstId + i, cols, 1)).join('')))
          shownNow(firstId, strips.length)
        })
        .catch(() => undefined)
        .finally(() => (isPacking = false))
    },
    async show(firstId, strips, cols) {
      const call = ++calls
      latest.set(firstId, call)
      let packed: Buffer[]
      try {
        packed = await Promise.all(strips.map(s => deflated(s.rgba)))
      } catch {
        return
      }
      if (latest.get(firstId) !== call) return
      let out = ''
      strips.forEach((s, i) => (out += transmitDeflated(firstId + i, s.width, s.height, packed[i]) + placeVirtual(firstId + i, cols, 1)))
      write(out)
      shownNow(firstId, strips.length)
    },
    drop(firstId, count) {
      latest.set(firstId, ++calls)
      drop(firstId, 0, Math.max(count, shown.get(firstId) ?? 0))
      shown.delete(firstId)
    },
    dropAll() {
      for (const firstId of latest.keys()) latest.set(firstId, ++calls)
      for (const [firstId, count] of shown) drop(firstId, 0, count)
      shown.clear()
      shm?.close()
    },
  }
}

const LEAVE_ALT = '\x1b[?1049l'

// Back to the normal screen, the pictures deleted first so none stay behind,
// and the mouse reports off (harmless when they were never on).
export function leaveScreen(graphics: Graphics | undefined, write: (s: string) => void): void {
  graphics?.dropAll()
  write(MOUSE_OFF + LEAVE_ALT)
}
