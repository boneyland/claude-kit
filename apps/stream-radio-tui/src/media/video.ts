import { spawn as nodeSpawn } from 'node:child_process'
import os from 'node:os'
import type { Readable } from 'node:stream'
import type { Spawn } from './mpv-child'
import type { Cell } from '../gfx/probe'
import type { VideoLimits } from '../gfx/screen'
import { trace as defaultTrace, type Trace } from '../trace'

// Video for the art panel: an mpv of the TUI's own decodes the playing thing's
// picture, small, while the player plays its sound. It writes raw RGB frames at
// a fixed rate to a pipe, as fast as the pipe takes them; the loop below reads
// the frame for the player's position and no further, so mpv waits on the
// pipe and the memory held is a frame or two, however long the video.

// What decodes, from where, into a width × height box, `fps` frames a second.
export type VideoJob = { target: string; start: number; width: number; height: number; fps: number; client?: string }

// The YouTube format to decode: video alone (the player has the sound), no
// bigger than needed, else whatever there is.
const ytdlFormat = (height: number) => {
  const cap = height <= 240 ? 240 : height <= 360 ? 360 : 480
  return `bv*[height<=${cap}]/b[height<=${cap}]/wv*/w`
}

// How near the picture's shape must be to the box's for it to fill the box,
// its edges cropped as the art's are. The box is whole rows of cells, so it
// is seldom the picture's exact shape; bars there would draw the video a row
// or so smaller than the art before it. A shape further off (a 4:3 video in
// a 16:9 box) is fitted inside with bars, so nothing that matters is cut.
const FILL_WITHIN = 0.12

// The picture scaled to fill or fit width × height by its display shape
// (dar: square pixels or not), cropped to the box, padded to it.
//
// Scaled with swscale's area filter: as sharp as its default (bicubic) at
// these sizes, and the scale is most of this mpv's work besides decoding.
// Against bicubic, measured on a 720p and a 1080p clip: 15-19% less CPU at
// 648×360 and 26-28% less at 854×480. bilinear costs about the same as area
// and blurs text; fast_bilinear is cheaper still but jagged shrinking 3×.
const SCALER = 'area'
export function frameFilter(width: number, height: number, fps: number): string {
  const box = (width / height).toFixed(6)
  // by height: filling a box narrower than the picture, or fitting one wider
  const byHeight = `eq(lt(abs(dar-${box})/${box}\,${FILL_WITHIN})\,gt(dar\,${box}))`
  const even = (e: string) => `trunc(${e}/2)*2`
  return [
    `fps=${fps}`,
    `scale=w='${even(`if(${byHeight}\,${height}*dar\,${width})`)}':h='${even(`if(${byHeight}\,${height}\,${width}/dar)`)}':flags=${SCALER}`,
    'setsar=1',
    `crop='min(iw\,${width})':'min(ih\,${height})'`,
    `pad=${width}:${height}:-1:-1`,
    'format=rgb24',
  ].join(',')
}

export function videoArgs(job: VideoJob): string[] {
  const { target, start, width, height, fps, client } = job
  const isUrl = /^[a-z][\w+.-]*:\/\//i.test(target)
  return [
    '--audio=no',
    '--sub=no',
    // --start lands on the frame asked for, not the keyframe before it
    '--hr-seek=yes',
    `--start=${Math.max(0, start).toFixed(3)}`,
    ...(isUrl ? ['--ytdl=yes', `--ytdl-format=${ytdlFormat(height)}`] : ['--ytdl=no']),
    ...(client ? [`--ytdl-raw-options-append=extractor-args=youtube:player_client=${client}`] : []),
    `--vf=lavfi=[${frameFilter(width, height, fps)}]`,
    '--o=-',
    '--of=rawvideo',
    '--ovc=rawvideo',
    '--really-quiet',
    '--',
    target,
  ]
}

// The decode's size for a cols × rows box: the box's shape, as large as the
// box in pixels or the limits allow. A whole number of pixels per row of
// cells, rounded down across, so the terminal scales it to fill the box's
// height and its width to within a pixel.
export function decodeSize(cols: number, rows: number, cell: Cell, limits: VideoLimits): { width: number; height: number } {
  const across = cols * cell.width
  let k = Math.min(cell.height, Math.floor(limits.maxHeight / rows), Math.floor((limits.maxWidth * cell.height) / across))
  k = Math.max(1, k)
  return { width: Math.max(2, Math.floor((across * k) / cell.height)), height: rows * k }
}

// A running decode. read(): the next frame, or null when none is ready yet;
// onReady: called when more has come after a read found none. ended: mpv is
// gone; failed, when it went without a frame.
export type Decoder = { read(): Buffer | null; onReady?(fn: () => void): void; readonly ended: boolean; readonly failed: boolean; kill(): void }

// Below the player and the TUI, as the art and waveform decodes are: a late
// frame is skipped, a late sound is heard.
const BACKGROUND_PRIORITY = 10

// Every decode still running. Each is its own process group (below), so a
// closed terminal's hangup doesn't reach it; the TUI's ways out kill these.
const running = new Set<Decoder>()

// Kills every decode still running: for the TUI's exits, which go before
// React has run the cleanups that would.
export function killDecoders(): void {
  for (const dec of [...running]) dec.kill()
}

export function openDecoder(job: VideoJob, opts: { player?: string; spawn?: Spawn } = {}): Decoder {
  const { player = 'mpv', spawn = nodeSpawn } = opts
  const bytes = job.width * job.height * 3
  // its own process group, so a kill takes ytdl's children too
  const child = spawn(player, ['--no-config', ...videoArgs(job)], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
  if (child.pid)
    try {
      os.setPriority(child.pid, BACKGROUND_PRIORITY)
    } catch {
      // gone already, or not allowed
    }
  const out = child.stdout as Readable
  let frames = 0
  let isEnded = false
  let isKilled = false
  let ready = () => undefined as void
  // read() pulls; the stream stays in paused mode, filling to a frame
  out.on('readable', () => ready())
  out.on('error', () => undefined)
  const decoder: Decoder = {
    onReady(fn) {
      ready = fn
    },
    read() {
      if (isKilled) return null
      const frame = out.read(bytes) as Buffer | null
      // the stream's last bytes come whole even when short: not a frame
      if (!frame || frame.length !== bytes) return null
      frames++
      return frame
    },
    get ended() {
      return isEnded
    },
    get failed() {
      return isEnded && frames === 0 && out.readableLength < bytes
    },
    kill() {
      if (isKilled) return
      isKilled = true
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
      out.destroy()
      running.delete(decoder)
    },
  }
  running.add(decoder)
  const end = () => {
    isEnded = true
    running.delete(decoder)
  }
  child.on('error', end)
  child.on('close', end)
  return decoder
}

// The player's position, as the loop reads it: `seconds` now, and `epoch`,
// which changes at every jump (a seek, the song again) so the loop starts over
// there; isPaused, when it stands still. undefined while it isn't known.
export type Clock = () => { seconds: number; epoch: number; isPaused?: boolean } | undefined

type Timers = { after(ms: number, fn: () => void): () => void }
const realTimers: Timers = {
  after(ms, fn) {
    const id = setTimeout(fn, ms)
    return () => clearTimeout(id)
  },
}

// A tick comes this much of a frame after the next frame is due. A fixed
// beat drifts against the frames (33 ms against 33.3), and where it lands on
// the moment a frame is due, a tick a little late skips that frame. A
// quarter of a frame after leaves room either side.
export const TICK_AFTER_DUE = 0.25

// Further behind than this, the decode starts over at the position rather
// than decoding its way there.
const MAX_BEHIND_S = 10

// mpv takes a moment to give its first frame (0.3-0.5 s for a local file,
// more for a URL). A decode opens this far ahead of the position, so that
// frame is ready when it's due rather than late. After the first decode, the
// lead is how long the last one took, plus LEAD_MARGIN_S, within the bounds.
export const START_LEAD_S = 0.5
const LEAD_MARGIN_S = 0.1
const LEAD_BOUNDS_S = [0.2, 3] as const

// Behind the position, frames are read but not shown until the picture has
// caught up, so it doesn't rush through them. A decode that stays behind
// still shows what it has this often.
const BEHIND_SHOW_MS = 1000

// Shows, at each tick, the frame for the player's position: frames before it
// are read and dropped, frames after it wait in the pipe. A decode opens a
// little ahead of the position (see START_LEAD_S), so its first frame is on
// time. Behind anyway (a busy moment), frames are read as they come rather
// than one a tick, and the picture holds until it has caught up. Paused, the
// clock stands still and so does the picture. A jump, or a decode too far
// behind, starts a new decode at the position; paused, it opens at the
// position itself, so the frame there shows while the player waits. A decode
// that ends without a frame calls onFail and the loop stops, unless an
// earlier one showed frames: then it began past the end (a seek near the
// end), so the last picture stays until the next jump. Returns the stop.
export function runVideo(o: { open(start: number): Decoder; clock: Clock; show(frame: Buffer): void; fps: number; onFail(): void; timers?: Timers; now?: () => number; trace?: Trace }): () => void {
  const { open, clock, show, fps, onFail, timers = realTimers, now: ms = () => performance.now(), trace = defaultTrace } = o
  let dec: Decoder | undefined
  let start = 0
  let read = 0 // frames read from this decode
  let epoch = -1
  let isStopped = false
  let lead = START_LEAD_S
  let openedAt = 0
  let shownAt = -Infinity
  let hasShown = false // a frame of any decode
  let isSpent = false // this decode ended without a frame, after others showed
  let cancel = () => undefined as void
  const restart = (at: number, isPaused = false) => {
    dec?.kill()
    // paused, the clock won't reach a frame further on: open at the position
    start = isPaused ? at : at + lead
    dec = open(start)
    read = 0
    isSpent = false
    openedAt = ms()
    shownAt = openedAt
    trace('open', { start, lead })
    const mine = dec
    mine.onReady?.(() => {
      if (dec === mine) safely(pump)
    })
  }
  const stop = () => {
    if (isStopped) return
    isStopped = true
    cancel()
    dec?.kill()
  }
  const tick = () => {
    const now = clock()
    if (!now || isStopped) return
    if (!dec || now.epoch !== epoch) {
      epoch = now.epoch
      return restart(now.seconds, now.isPaused)
    }
    if (isSpent) return
    const want = Math.floor((now.seconds - start) * fps)
    // behind what is shown (a seek back the clock missed), or far ahead
    if (read > 0 && (want < read - 1 - fps || want - read > MAX_BEHIND_S * fps)) return restart(now.seconds, now.isPaused)
    pump()
  }
  // reads to the frame for the position, and shows it
  const pump = () => {
    const now = clock()
    if (!now || !dec || isStopped || isSpent) return
    const want = Math.floor((now.seconds - start) * fps)
    let last: Buffer | null = null
    while (read <= want) {
      const frame = dec.read()
      if (!frame) break
      if (read === 0) {
        lead = Math.min(LEAD_BOUNDS_S[1], Math.max(LEAD_BOUNDS_S[0], (ms() - openedAt) / 1000 + LEAD_MARGIN_S))
        trace('first', { tookMs: Math.round(ms() - openedAt) })
      }
      read++
      last = frame
    }
    // the frame due now, or, behind, now and then
    if (last && (read - 1 >= want || ms() - shownAt >= BEHIND_SHOW_MS)) {
      shownAt = ms()
      hasShown = true
      show(last)
      // late: how far past its planned moment (TICK_AFTER_DUE after due) it was shown
      trace('frame', { idx: read - 1, pos: now.seconds, start, fps, lateMs: Math.round(((now.seconds - start) * fps - (read - 1) - TICK_AFTER_DUE) * (1000 / fps) * 10) / 10 })
    } else if (!last && dec.failed) {
      if (hasShown) {
        // began past the end: the video has played here, so it isn't broken
        isSpent = true
        trace('spent', { start })
        return
      }
      stop()
      onFail()
    }
  }
  // a throw in a timer would take the whole TUI down: the video stops instead
  const safely = (fn: () => void) => {
    try {
      fn()
    } catch {
      stop()
      onFail()
    }
  }
  // the wait to the next tick: to a little after the next frame is due, at
  // most a frame (a frame not coming yet, a pause), at least a few ms
  const frameMs = 1000 / fps
  const untilNext = () => {
    const now = clock()
    if (!now || !dec) return frameMs
    const due = (start + read / fps - now.seconds) * 1000 + TICK_AFTER_DUE * frameMs
    return Math.min(frameMs, Math.max(4, due))
  }
  const loop = () => {
    safely(tick)
    if (!isStopped) cancel = timers.after(untilNext(), loop)
  }
  cancel = timers.after(0, loop)
  return stop
}
