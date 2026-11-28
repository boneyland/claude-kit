import { describe, expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { openDecoder, runVideo, videoArgs, type Decoder } from '../src/media/video'
import { fakeSpawn } from './fake-spawn'

const job = { target: '/m/clip.mp4', start: 12.5, width: 4, height: 2, fps: 10 }

describe('videoArgs', () => {
  test('a file: raw RGB frames at the rate and size asked, from the start asked, no sound', () => {
    const args = videoArgs(job)
    expect(args).toContain('--audio=no')
    expect(args).toContain('--start=12.500')
    expect(args).toContain('--hr-seek=yes')
    expect(args).toContain('--ytdl=no')
    expect(args).toContain('--vf=lavfi=[fps=10,scale=4:2:force_original_aspect_ratio=decrease,pad=4:2:-1:-1,format=rgb24]')
    expect(args.slice(-2)).toEqual(['--', '/m/clip.mp4'])
  })
  test('a URL goes through ytdl for a small video-only format, with the client asked for', () => {
    const args = videoArgs({ ...job, target: 'https://youtu.be/abcdefghijk', height: 360, client: 'android' })
    expect(args).toContain('--ytdl=yes')
    expect(args).toContain('--ytdl-format=bv*[height<=360]/b[height<=360]/wv*/w')
    expect(args).toContain('--ytdl-raw-options-append=extractor-args=youtube:player_client=android')
  })
  test('a start before 0 starts at 0', () => {
    expect(videoArgs({ ...job, start: -3 })).toContain('--start=0.000')
  })
})

describe('openDecoder', () => {
  const frame = (n: number) => Buffer.alloc(4 * 2 * 3, n)
  test('reads whole frames as they arrive, null between them', async () => {
    const { spawn, children } = fakeSpawn(() => ({ chunks: [frame(1), frame(2).subarray(0, 5)] }))
    const d = openDecoder(job, { spawn })
    await new Promise(r => setImmediate(r))
    await new Promise(r => setImmediate(r))
    expect(d.read()?.[0]).toBe(1)
    expect(d.read()).toBeNull()
    expect(children[0].args[0]).toBe('--no-config')
    d.kill()
  })
  test('an mpv that ends without a frame has failed; one that sent frames has not', async () => {
    const bad = fakeSpawn(() => ({ chunks: [], code: 2 }))
    const d1 = openDecoder(job, { spawn: bad.spawn })
    const good = fakeSpawn(() => ({ chunks: [frame(1)], code: 0 }))
    const d2 = openDecoder(job, { spawn: good.spawn })
    for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r))
    expect(d1.ended).toBe(true)
    expect(d1.failed).toBe(true)
    expect(d2.failed).toBe(false)
    expect(d2.read()?.[0]).toBe(1)
  })
})

// A decode whose frames are numbered from 0, every one ready at once.
function fakeDecoder(start: number, opened: number[], frames = Infinity) {
  opened.push(start)
  let n = 0
  const d: Decoder & { n: () => number; killed: boolean } = {
    read: () => (n < frames ? Buffer.from([n++ % 256]) : null),
    ended: frames !== Infinity,
    failed: frames === 0,
    killed: false,
    n: () => n,
    kill: () => void (d.killed = true),
  }
  return d
}

function manualTimers() {
  let fn: (() => void) | undefined
  return { timers: { every: (_ms: number, f: () => void) => ((fn = f), () => void (fn = undefined)) }, tick: () => fn?.(), isRunning: () => !!fn }
}

describe('runVideo', () => {
  test('shows the frame for the position, reading past the ones before it and no further', () => {
    const opened: number[] = []
    const decs: ReturnType<typeof fakeDecoder>[] = []
    const shown: number[] = []
    const t = manualTimers()
    let now = { seconds: 5, epoch: 0 }
    runVideo({ open: s => (decs.push(fakeDecoder(s, opened)), decs.at(-1)!), clock: () => now, show: f => shown.push(f[0]), fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick() // opens at 5
    expect(opened).toEqual([5])
    t.tick() // frame 0
    expect(shown).toEqual([0])
    now = { seconds: 5.35, epoch: 0 }
    t.tick() // frame 3: 1 and 2 read and dropped
    expect(shown).toEqual([0, 3])
    expect(decs[0].n()).toBe(4)
    t.tick() // still 3: nothing read
    expect(decs[0].n()).toBe(4)
    expect(shown).toEqual([0, 3])
  })
  test('a jump starts a new decode at the new position', () => {
    const opened: number[] = []
    const decs: ReturnType<typeof fakeDecoder>[] = []
    const t = manualTimers()
    let now = { seconds: 5, epoch: 0 }
    runVideo({ open: s => (decs.push(fakeDecoder(s, opened)), decs.at(-1)!), clock: () => now, show: () => undefined, fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick()
    t.tick()
    now = { seconds: 60, epoch: 1 }
    t.tick()
    expect(opened).toEqual([5, 60])
    expect(decs[0].killed).toBe(true)
  })
  test('a decode far behind the position starts over there', () => {
    const opened: number[] = []
    const t = manualTimers()
    let now = { seconds: 0, epoch: 0 }
    // a decode that has given one frame and has no more yet
    runVideo({ open: s => fakeDecoder(s, opened, 1), clock: () => now, show: () => undefined, fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick()
    t.tick()
    now = { seconds: 30, epoch: 0 }
    t.tick()
    expect(opened).toEqual([0, 30])
  })
  test('nothing known of the position: nothing opens', () => {
    const opened: number[] = []
    const t = manualTimers()
    runVideo({ open: s => fakeDecoder(s, opened), clock: () => undefined, show: () => undefined, fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick()
    expect(opened).toEqual([])
  })
  test('a decode that ends without a frame fails, and the loop stops', () => {
    const t = manualTimers()
    let failed = 0
    runVideo({ open: s => fakeDecoder(s, [], 0), clock: () => ({ seconds: 0, epoch: 0 }), show: () => undefined, fps: 10, onFail: () => failed++, timers: t.timers })
    t.tick()
    t.tick()
    expect(failed).toBe(1)
    expect(t.isRunning()).toBe(false)
  })
  test('a throw while showing stops the video, not the TUI', () => {
    const t = manualTimers()
    let failed = 0
    runVideo({ open: s => fakeDecoder(s, []), clock: () => ({ seconds: 0, epoch: 0 }), show: () => { throw new Error('x') }, fps: 10, onFail: () => failed++, timers: t.timers })
    t.tick()
    expect(() => t.tick()).not.toThrow()
    expect(failed).toBe(1)
  })
  test('stop kills the decode', () => {
    const decs: ReturnType<typeof fakeDecoder>[] = []
    const t = manualTimers()
    const stop = runVideo({ open: s => (decs.push(fakeDecoder(s, [])), decs.at(-1)!), clock: () => ({ seconds: 0, epoch: 0 }), show: () => undefined, fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick()
    stop()
    expect(decs[0].killed).toBe(true)
    expect(t.isRunning()).toBe(false)
  })
})

describe('openDecoder against the real mpv', () => {
  const mpv = (() => {
    try {
      execFileSync('mpv', ['--version'], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  })()
  const ffmpeg = (() => {
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  })()
  test.runIf(mpv && ffmpeg)('decodes a clip into whole frames of the size asked', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srt-video-'))
    const clip = path.join(dir, 'clip.mp4')
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:duration=2', '-pix_fmt', 'yuv420p', clip])
    const d = openDecoder({ target: clip, start: 0.5, width: 64, height: 36, fps: 10 })
    const frames: Buffer[] = []
    const deadline = Date.now() + 10_000
    for (;;) {
      const f = d.read()
      if (f) frames.push(f)
      else if (d.ended || Date.now() > deadline) break
      else await new Promise(r => setTimeout(r, 10))
    }
    d.kill()
    fs.rmSync(dir, { recursive: true, force: true })
    expect(frames.length).toBeGreaterThanOrEqual(14)
    expect(frames.length).toBeLessThanOrEqual(16)
    for (const f of frames) expect(f.length).toBe(64 * 36 * 3)
  }, 20_000)
})
