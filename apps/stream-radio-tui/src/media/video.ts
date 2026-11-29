import { spawn as nodeSpawn } from 'node:child_process'
import type { Readable } from 'node:stream'
import { spawnBackground, type Spawn } from './mpv-child'
import type { Cell } from '../gfx/probe'
import type { VideoLimits } from '../gfx/screen'
import { trace as defaultTrace, type Trace } from '../trace'

// Video for the art panel: an mpv of the TUI's own decodes the playing thing's
// picture, small, while the player plays its sound. It writes raw RGB frames at
// a fixed rate to a pipe, as fast as the pipe takes them; the loop below reads
// the frame for the player's position and no further, so mpv waits on the
// pipe and the memory held is a frame or two, however long the video.

// What decodes, from where, into a width × height box, `fps` frames a second.
export type VideoJob = { target: string; start: number; width: number; height: number; fps: number; client?: string; stream?: Stream }

// A URL's stream, looked up once with yt-dlp: the media URL itself and the
// HTTP headers to fetch it with. A decode given one opens it straight, with
// no ytdl of its own.
export type Stream = { url: string; headers: Record<string, string> }

// The YouTube format to decode: video alone (the player has the sound), no
// bigger than needed, else whatever there is.
const capOf = (height: number) => (height <= 240 ? 240 : height <= 360 ? 360 : 480)
const ytdlFormat = (height: number) => {
  const cap = capOf(height)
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

const isUrl = (target: string) => /^[a-z][\w+.-]*:\/\//i.test(target)

export function videoArgs(job: VideoJob): string[] {
  const { target, start, width, height, fps, client } = job
  return [
    '--audio=no',
    '--sub=no',
    // --start lands on the frame asked for, not the keyframe before it
    '--hr-seek=yes',
    `--start=${Math.max(0, start).toFixed(3)}`,
    ...(job.stream
      ? ['--ytdl=no', ...Object.entries(job.stream.headers).map(([k, v]) => `--http-header-fields-append=${k}: ${v}`)]
      : isUrl(target)
        ? ['--ytdl=yes', `--ytdl-format=${ytdlFormat(height)}`, ...(client ? [`--ytdl-raw-options-append=extractor-args=youtube:player_client=${client}`] : [])]
        : ['--ytdl=no']),
    `--vf=lavfi=[${frameFilter(width, height, fps)}]`,
    '--o=-',
    '--of=rawvideo',
    '--ovc=rawvideo',
    '--really-quiet',
    '--',
    job.stream?.url ?? target,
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

// Every decode, and every yt-dlp lookup, still running. Each is its own
// process group (spawnBackground), so a closed terminal's hangup doesn't
// reach it; the TUI's ways out kill these.
const running = new Set<{ kill(): void }>()

// Kills every decode and lookup still running: for the TUI's exits, which go
// before React has run the cleanups that would, and which wait for any child
// still running before the shell has its prompt back.
export function killDecoders(): void {
  for (const dec of [...running]) dec.kill()
}

export function openDecoder(job: VideoJob, opts: { player?: string; spawn?: Spawn } = {}): Decoder {
  const { player = 'mpv', spawn = nodeSpawn } = opts
  const bytes = job.width * job.height * 3
  // a late frame is skipped, a late sound is heard: in the background
  const { child, kill: killGroup } = spawnBackground(player, ['--no-config', ...videoArgs(job)], spawn)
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
      killGroup()
      out.destroy()
      running.delete(decoder)
    },
  }
  running.add(decoder)
  // a loop waiting on frames hears that there will be none
  const end = () => {
    if (isEnded) return
    isEnded = true
    running.delete(decoder)
    if (!isKilled) ready()
  }
  child.on('error', end)
  child.on('close', end)
  return decoder
}

// Each URL's stream, by URL, format and client: a seek starts a new decode,
// and yt-dlp looking the URL up again each time cost more than the decode.
// Kept for the last few, as a lookup in flight or what it found. One that
// failed is forgotten once (see openStream), so the next decode tries again;
// failed twice, or timed out, it is kept, and later decodes go to mpv's ytdl
// straight rather than wait on yt-dlp failing again.
const streams = new Map<string, Promise<Stream | null>>()
const STREAMS_KEPT = 4
const LOOKUP_TIMEOUT_MS = 60_000
// yt-dlp waiting on a connection gives up past this, of itself: a lookup
// left behind when the TUI is killed outright (its timer gone with it) ends
const LOOKUP_SOCKET_TIMEOUT_S = 20
// the lookups that timed out, and the keys already tried again
const timedOut = new WeakSet<Promise<Stream | null>>()
const triedAgain = new Set<string>()
// yt-dlp's answer is one video's JSON, a few hundred KB; past this it is cut off
const LOOKUP_MAX_BYTES = 16 << 20

function lookUp(job: VideoJob, spawn: Spawn): Promise<Stream | null> {
  let isTimedOut = false
  const found = new Promise<Stream | null>(resolve => {
    const args = ['-J', '--no-playlist', '--socket-timeout', String(LOOKUP_SOCKET_TIMEOUT_S), '-f', ytdlFormat(job.height), ...(job.client ? ['--extractor-args', `youtube:player_client=${job.client}`] : []), '--', job.target]
    let started: ReturnType<typeof spawnBackground>
    try {
      // at the usual priority: the picture waits on it
      started = spawnBackground('yt-dlp', args, spawn, false)
    } catch {
      return resolve(null)
    }
    const { child, kill } = started
    const lookup = { kill }
    running.add(lookup)
    const chunks: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => {
      isTimedOut = true
      kill()
    }, LOOKUP_TIMEOUT_MS)
    child.stdout?.on('data', (c: Buffer) => {
      size += c.length
      if (size > LOOKUP_MAX_BYTES) kill()
      else chunks.push(c)
    })
    child.on('error', () => undefined)
    child.on('close', (code: number | null) => {
      clearTimeout(timer)
      running.delete(lookup)
      if (isTimedOut) timedOut.add(found)
      if (code !== 0) return resolve(null)
      try {
        const info = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const url = info.url ?? info.requested_formats?.[0]?.url
        const headers = (info.http_headers ?? info.requested_formats?.[0]?.http_headers ?? {}) as Record<string, string>
        resolve(typeof url === 'string' ? { url, headers } : null)
      } catch {
        resolve(null)
      }
    })
  })
  return found
}

// A decode of a URL that yt-dlp looks up once (see `streams`): every decode of
// it after the first opens the stream straight. Should the lookup fail, or a
// decode of the stream end without a frame (its URL expired, hours on), the
// decode goes through mpv's ytdl as before, and the next one looks it up
// again (a failed lookup, once: see `streams`). A file opens as openDecoder does.
const streamKey = (job: VideoJob) => `${job.target}\n${ytdlFormat(job.height)}\n${job.client ?? ''}`

// The URL's stream: the lookup kept for it, or a new one. `first`, tried
// before yt-dlp: a stream (used), null (yt-dlp looks it up), or undefined
// (given up: nothing is looked up, and the next decode starts afresh).
function streamOf(job: VideoJob, spawn: Spawn, first?: () => Promise<Stream | null | undefined>): Promise<Stream | null> {
  const key = streamKey(job)
  let found = streams.get(key)
  if (!found) {
    const mine: Promise<Stream | null> = !first
      ? lookUp(job, spawn)
      : first()
          .catch(() => null)
          .then(stream => {
            if (stream) return stream
            if (stream === null) return lookUp(job, spawn)
            if (streams.get(key) === mine) streams.delete(key)
            return null
          })
    found = mine
    streams.set(key, found)
    while (streams.size > STREAMS_KEPT) streams.delete(streams.keys().next().value as string)
  }
  return found
}

// yt-dlp's -J answer's format to decode, as ytdlFormat would have it chosen:
// the tallest picture within the cap, then the higher frame rate, then AV1,
// VP9, HEVC, H.264 in yt-dlp's order, then the higher bitrate; none within the
// cap, the smallest. With the format's headers, else the video's. null: no
// picture in it.
const CODECS = ['avc1', 'h264', 'hev1', 'hvc1', 'h265', 'vp9', 'vp09', 'av01']
const codecRank = (vcodec: string) => CODECS.findIndex(c => vcodec.toLowerCase().startsWith(c))
type Format = { vcodec?: unknown; height?: unknown; fps?: unknown; tbr?: unknown; url?: unknown; protocol?: unknown; http_headers?: unknown }
export function pickStream(info: unknown, height: number): Stream | null {
  const all = (info as { formats?: unknown } | null)?.formats
  if (!Array.isArray(all)) return null
  const num = (v: unknown) => (typeof v === 'number' ? v : 0)
  const pictures = (all as Format[]).filter(f => typeof f?.url === 'string' && typeof f.vcodec === 'string' && f.vcodec !== 'none' && num(f.height) > 0 && f.protocol !== 'mhtml')
  if (pictures.length === 0) return null
  const cap = capOf(height)
  const within = pictures.filter(f => num(f.height) <= cap)
  const better = (a: Format, b: Format) => num(b.height) - num(a.height) || num(b.fps) - num(a.fps) || codecRank(String(b.vcodec)) - codecRank(String(a.vcodec)) || num(b.tbr) - num(a.tbr)
  const best = within.length > 0 ? within.sort(better)[0] : pictures.sort((a, b) => num(a.height) - num(b.height) || num(a.tbr) - num(b.tbr))[0]
  const headers = best.http_headers ?? (info as { http_headers?: unknown }).http_headers ?? {}
  return { url: best.url as string, headers: headers as Record<string, string> }
}

// Starts a URL's lookup now, for the decodes to come. The first decode opens
// only once the player says where it is, which is once the sound plays; its
// lookup (seconds: yt-dlp solving YouTube's challenge) then held the picture
// that long behind the sound. Started as the track starts, it runs alongside
// the player's own. A file: nothing to look up.
// `first`: where to find it before yt-dlp (the player's own lookup; see streamOf).
export function lookUpStream(job: VideoJob, opts: { spawn?: Spawn; first?: () => Promise<Stream | null | undefined> } = {}): void {
  if (isUrl(job.target)) void streamOf(job, opts.spawn ?? nodeSpawn, opts.first)
}

// A lookup of `key` failed: forgotten the first time, so the next decode
// tries again, unless it timed out (see `streams`).
function forgetFailed(key: string): void {
  const failed = streams.get(key)
  if (!failed || timedOut.has(failed) || triedAgain.has(key)) return
  streams.delete(key)
  triedAgain.add(key)
  while (triedAgain.size > STREAMS_KEPT * 4) triedAgain.delete(triedAgain.values().next().value as string)
}

export function openStream(job: VideoJob, opts: { player?: string; spawn?: Spawn } = {}): Decoder {
  if (!isUrl(job.target)) return openDecoder(job, opts)
  const { spawn = nodeSpawn } = opts
  const key = streamKey(job)
  const lookup = streamOf(job, spawn)
  let inner: Decoder | undefined
  let isDirect = false
  let isKilled = false
  let ready = () => undefined as void
  // the stream gave nothing: forget it, and decode through ytdl instead
  const check = () => {
    if (!inner || !isDirect || !inner.failed || isKilled) return
    if (streams.get(key) === lookup) streams.delete(key)
    begin(undefined)
  }
  const begin = (stream: Stream | undefined) => {
    inner?.kill()
    isDirect = !!stream
    inner = openDecoder({ ...job, stream }, opts)
    inner.onReady?.(() => {
      check()
      ready()
    })
    ready()
  }
  const decoder: Decoder = {
    onReady(fn) {
      ready = fn
    },
    read() {
      check()
      return isKilled ? null : (inner?.read() ?? null)
    },
    get ended() {
      return !!inner?.ended && !(isDirect && inner.failed)
    },
    get failed() {
      check()
      return !!inner?.failed && !isDirect
    },
    kill() {
      isKilled = true
      inner?.kill()
      running.delete(decoder)
    },
  }
  // until it has a decode of its own, killDecoders stops it here
  running.add(decoder)
  void lookup.then(stream => {
    running.delete(decoder)
    if (!stream && streams.get(key) === lookup) forgetFailed(key)
    if (!isKilled) begin(stream ?? undefined)
  })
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
  // its first frame, taken as soon as it comes so how long mpv took is timed
  // then, not when the frame is due; held until it is
  let held: Buffer | null = null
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
    held = null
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
    if (read === 0 && !held) {
      held = dec.read()
      if (held) {
        lead = Math.min(LEAD_BOUNDS_S[1], Math.max(LEAD_BOUNDS_S[0], (ms() - openedAt) / 1000 + LEAD_MARGIN_S))
        trace('first', { tookMs: Math.round(ms() - openedAt) })
      }
    }
    let last: Buffer | null = null
    while (read <= want) {
      const frame = read === 0 ? held : dec.read()
      if (!frame) break
      if (read === 0) held = null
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
    } else if (!last && !held && dec.failed) {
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
