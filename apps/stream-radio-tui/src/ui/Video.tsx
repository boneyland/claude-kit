import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Box } from 'ink'
import { RawText } from './Text'
import type { Host } from '@core/host'
import { mpv } from '@core/player'
import { MAX_IMAGE_ROWS, placeholderRowOf, VIDEO_IDS } from '../gfx/kitty'
import type { Graphics } from '../gfx/screen'
import { fitArt, youtubeId } from '../media/art'
import { decodeSize, lookUpStream, openStream, pickStream, runVideo, type Clock, type Decoder, type Stream, type VideoJob } from '../media/video'
import { useHeld, useIsSettling } from './hooks'
import { trace } from '../trace'

// What the playing thing's picture is, for the art panel: none (a song, a
// radio stream: the art shows), or a video and its shape (width / height).
export type VideoTrack = { has: false } | { has: true; aspect: number }

// A YouTube video's shape when the player, which fetches its sound alone,
// can't say: what nearly every one is.
const YOUTUBE_ASPECT = 16 / 9

type MpvTrack = { type?: unknown; albumart?: unknown; image?: unknown; 'demux-w'?: unknown; 'demux-h'?: unknown; 'demux-par'?: unknown }

// The first track of mpv's track-list that is moving pictures: not a cover
// image (albumart), not a still. undefined when there is none.
export function videoTrack(list: unknown): VideoTrack | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined
  const t = (list as MpvTrack[]).find(t => t?.type === 'video' && t.albumart !== true && t.image !== true)
  if (!t) return { has: false }
  const [w, h, par] = [t['demux-w'], t['demux-h'], t['demux-par']]
  if (!(typeof w === 'number' && typeof h === 'number' && w > 0 && h > 0)) return { has: true, aspect: YOUTUBE_ASPECT }
  // its shape on screen: pixels that aren't square (a DVD's) stretch it
  return { has: true, aspect: (w / h) * (typeof par === 'number' && par > 0 ? par : 1) }
}

// Whether what plays has a video, asked of the player once per title: a
// YouTube URL has one (the player's track list has its sound alone); for
// anything else its track list says. A list still empty (mpv opening the
// file) is asked again at each position tick.
export function useVideoTrack(h: Host, track: { file?: string; url?: string }, playing: string, elapsed: number, isOn: boolean): VideoTrack {
  const key = track.file ?? track.url ?? ''
  const isYoutube = !!track.url && !!youtubeId(track.url)
  const [known, setKnown] = useState<{ key: string; playing: string; video: VideoTrack }>()
  const isKnown = known?.key === key && known.playing === playing
  useEffect(() => {
    if (!isOn || !key || !playing || isYoutube || isKnown) return
    let isLive = true
    mpv(h, ['get_property', 'track-list'])
      .then(reply => {
        const video = videoTrack(reply?.data)
        if (isLive && video) setKnown({ key, playing, video })
      })
      .catch(() => undefined)
    return () => {
      isLive = false
    }
  }, [h, key, playing, elapsed, isOn, isYoutube, isKnown])
  if (!isOn || !key || !playing) return { has: false }
  if (isYoutube) return { has: true, aspect: YOUTUBE_ASPECT }
  return isKnown ? known.video : { has: false }
}

// How often the player is asked where it is; between answers the clock runs
// on by itself.
const POLL_MS = 500
// An answer this far from where the clock had got to is a jump: a seek, or
// the same song from the start.
const JUMP_S = 1
// Answers wobble by 10-30 ms (the sound's buffer, an answer read late), and
// a clock set to each would step back and forth across frames, skipping
// one. A difference under SNAP_S is eased in, CLOCK_EASE of it per answer;
// a bigger one is taken at once.
const SNAP_S = 0.1
export const CLOCK_EASE = 0.25

// Where the clock goes on an answer from the player, given where it had got to.
export function heard(was: { seconds: number; epoch: number } | undefined, answer: number): { seconds: number; epoch: number } {
  if (!was) return { seconds: answer, epoch: 0 }
  const d = answer - was.seconds
  if (Math.abs(d) > JUMP_S) return { seconds: answer, epoch: was.epoch + 1 }
  if (Math.abs(d) > SNAP_S) return { seconds: answer, epoch: was.epoch }
  return { seconds: was.seconds + d * CLOCK_EASE, epoch: was.epoch }
}

// The player's position as the video loop reads it (see Clock), asked of mpv
// every POLL_MS and run on from the last answer while playing. A pause stops
// it where it is. Off, or at a new track (`key`), it forgets where it was and
// is unknown until the player answers again, so a new decode never opens at
// the last track's position. Stable for the life of the component.
export function usePlayerClock(h: Host, isPaused: boolean, isOn: boolean, key: string): Clock {
  const state = useRef<{ seconds: number; at: number; epoch: number; isPaused: boolean } | undefined>(undefined)
  const paused = useRef(isPaused)
  paused.current = isPaused
  const clock = useMemo<Clock>(
    () => () => {
      const s = state.current
      if (!s) return undefined
      return { seconds: s.isPaused ? s.seconds : s.seconds + (performance.now() - s.at) / 1000, epoch: s.epoch, isPaused: s.isPaused }
    },
    [],
  )
  // a pause or resume holds the clock at where it got to
  useEffect(() => {
    const now = clock()
    if (now && state.current) state.current = { ...state.current, seconds: now.seconds, at: performance.now(), isPaused }
  }, [clock, isPaused])
  useEffect(() => {
    if (!isOn) return
    let isLive = true
    const ask = () => {
      const sent = performance.now()
      return mpv(h, ['get_property', 'time-pos'])
        .then(reply => {
          if (!isLive || typeof reply?.data !== 'number') return
          // the answer is where the player was about halfway through the
          // round trip, not when it was read (later, if the TUI was busy)
          const at = (sent + performance.now()) / 2
          const s = state.current
          const was = s && { seconds: s.isPaused ? s.seconds : s.seconds + (at - s.at) / 1000, epoch: s.epoch }
          trace('clock', { answer: reply.data, diffMs: was ? Math.round((reply.data - was.seconds) * 10000) / 10 : null })
          state.current = { ...heard(was, reply.data), at, isPaused: paused.current }
        })
        .catch(() => undefined)
    }
    void ask()
    const timer = setInterval(() => void ask(), POLL_MS)
    return () => {
      isLive = false
      clearInterval(timer)
      state.current = undefined
    }
  }, [h, isOn, clock, key])
  return clock
}

// A command to the player, as mpv() sends it.
export type Ask = (command: readonly unknown[]) => Promise<{ data: unknown } | undefined>

// The player's ytdl hook keeps yt-dlp's answer for the file playing here
// (mpv 0.38 on), every format of the video in it, the pictures too.
const YTDL_RESULT = 'user-data/mpv/ytdl/json-subprocess-result'
const PLAYER_POLL_MS = 250
const PLAYER_WAIT_MS = 60_000

// The stream to decode, from the player's own yt-dlp lookup, so the video
// needs none of its own (seconds, and two cores, while the player does the
// same). Asked until the player has looked this video up: a stream to use,
// or null (not YouTube, an mpv that doesn't keep the answer, a lookup that
// failed: yt-dlp looks it up), or undefined once no longer wanted.
export async function playerStream(ask: Ask, target: string, height: number, o: { isLive(): boolean; wait?(ms: number): Promise<void>; now?(): number }): Promise<Stream | null | undefined> {
  const { isLive, wait = ms => new Promise(r => setTimeout(r, ms)), now = () => performance.now() } = o
  const id = youtubeId(target)
  if (!id) return null
  const until = now() + PLAYER_WAIT_MS
  // null, unless it went unwanted while the player answered: then no yt-dlp
  // starts after the TUI has killed its children on the way out
  const forYtDlp = () => (isLive() ? null : undefined)
  for (;;) {
    if (!isLive()) return undefined
    const reply = await ask(['get_property', YTDL_RESULT]).catch(() => undefined)
    const out = (reply?.data as { stdout?: unknown } | null | undefined)?.stdout
    if (typeof out === 'string') {
      let info: { id?: unknown } | null
      try {
        info = JSON.parse(out)
      } catch {
        return forYtDlp()
      }
      // else the last track's, not cleared yet: wait for this one's
      if (info?.id === id) return pickStream(info, height) ?? forYtDlp()
    } else if (typeof (await ask(['get_property', 'time-pos']).catch(() => undefined))?.data === 'number') {
      // playing, and no answer to read
      return forYtDlp()
    }
    if (now() > until) return forYtDlp()
    await wait(PLAYER_POLL_MS)
  }
}

type Props = {
  graphics: Graphics
  cols: number
  rows: number
  target: string
  aspect: number
  clock: Clock
  player?: string
  client?: string
  // asks the player, for its yt-dlp lookup of the video (see playerStream)
  ask?: Ask
  // the decode ended without a frame: the art shows instead
  onFail(): void
  // what shows until the first frame comes
  waiting?: React.ReactNode
  // tests: a fake decode
  open?: (job: VideoJob) => Decoder
}

// The video in a cols × rows box, as large as fits in its own shape, in step
// with the player. Until its first frame, `waiting` (the art).
export function Video({ graphics, cols, rows, target, aspect, clock, player, client, ask, onFail, waiting, open }: Props) {
  const box = useHeld({ cols, rows }, !useIsSettling())
  // as many rows as one image can span
  const fit = fitArt({ width: aspect, height: 1 }, box.cols, Math.min(box.rows, MAX_IMAGE_ROWS), graphics.cell)
  const { width, height } = decodeSize(fit.cols, fit.rows, graphics.cell, graphics.video)
  const { fps } = graphics.video
  const [hasFrame, setHasFrame] = useState(false)
  const failed = useRef(onFail)
  failed.current = onFail
  // mounted: a new target is a new Video (keyed by it), so a wait on the
  // player for this one ends here, not at a resize
  const isMounted = useRef(true)
  useEffect(() => () => void (isMounted.current = false), [])
  useEffect(() => {
    const openJob = open ?? ((job: VideoJob) => openStream(job, { player }))
    // the URL's lookup starts now, alongside the player's, not at the first decode
    if (!open) lookUpStream({ target, start: 0, width, height, fps, client }, { first: ask && (() => playerStream(ask, target, height, { isLive: () => isMounted.current })) })
    // a new size: the terminal's placement keeps the old one's cells until
    // this decode's first frame, so the art shows till then rather than a
    // picture cropped or part blank
    setHasFrame(false)
    let isFirst = true
    const stop = runVideo({
      open: start => openJob({ target, start, width, height, fps, client }),
      clock,
      fps,
      show: rgb => {
        graphics.frame(VIDEO_IDS.first, { width, height, rgb }, fit.cols, fit.rows)
        if (isFirst) setHasFrame(true)
        isFirst = false
      },
      onFail: () => failed.current(),
    })
    return stop
  }, [graphics, target, width, height, fps, fit.rows, fit.cols, clock, player, client, ask, open])
  useEffect(() => () => graphics.drop(VIDEO_IDS.first, 0), [graphics])
  if (!hasFrame) return <>{waiting ?? null}</>
  if (fit.cols > cols || fit.rows > rows) return <Box height={Math.min(fit.rows, rows)} />
  return (
    <Box flexDirection="column" width={cols} alignItems="center">
      {[...Array(fit.rows).keys()].map(i => (
        <RawText key={i}>{placeholderRowOf(VIDEO_IDS.first, i, fit.cols)}</RawText>
      ))}
    </Box>
  )
}
