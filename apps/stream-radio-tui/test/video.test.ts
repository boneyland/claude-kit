import { describe, expect, test, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { killDecoders, lookUpStream, openDecoder, openStream, pickStream, runVideo, START_LEAD_S, TICK_AFTER_DUE, videoArgs, type Decoder } from '../src/media/video'
import { fakeSpawn } from './fake-spawn'

const job = { target: '/m/clip.mp4', start: 12.5, width: 4, height: 2, fps: 10 }

describe('videoArgs', () => {
  test('a file: raw RGB frames at the rate and size asked, from the start asked, no sound', () => {
    const args = videoArgs(job)
    expect(args).toContain('--audio=no')
    expect(args).toContain('--start=12.500')
    expect(args).toContain('--hr-seek=yes')
    expect(args).toContain('--ytdl=no')
    expect(args.find(a => a.startsWith('--vf=lavfi=[fps=10,scale='))).toMatch(/:flags=area,setsar=1,.*,pad=4:2:-1:-1,format=rgb24\]$/)
    expect(args.slice(-2)).toEqual(['--', '/m/clip.mp4'])
  })
  test('a URL goes through ytdl for a small video-only format, with the client asked for', () => {
    const args = videoArgs({ ...job, target: 'https://youtu.be/abcdefghijk', height: 360, client: 'android' })
    expect(args).toContain('--ytdl=yes')
    expect(args).toContain('--ytdl-format=bv*[height<=360]/b[height<=360]/wv*/w')
    expect(args).toContain('--ytdl-raw-options-append=extractor-args=youtube:player_client=android')
  })
  test('a URL for a box taller than 360 pixels asks for up to 480p', () => {
    expect(videoArgs({ ...job, target: 'https://youtu.be/abcdefghijk', height: 480 })).toContain('--ytdl-format=bv*[height<=480]/b[height<=480]/wv*/w')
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
  test('an mpv that ends calls onReady once it has, so a loop waiting on it hears that it failed', async () => {
    const { spawn } = fakeSpawn(() => ({ chunks: [], code: 2 }))
    const d = openDecoder(job, { spawn })
    const failedWhenHeard: boolean[] = []
    d.onReady?.(() => void failedWhenHeard.push(d.failed))
    for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r))
    expect(failedWhenHeard.at(-1)).toBe(true)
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

// A timer run by hand: tick() fires the one waiting; delays() are the waits asked for.
function manualTimers() {
  let fn: (() => void) | undefined
  const asked: number[] = []
  return {
    timers: { after: (ms: number, f: () => void) => ((fn = f), asked.push(ms), () => void (fn = undefined)) },
    tick: () => {
      const f = fn
      fn = undefined
      f?.()
    },
    isRunning: () => !!fn,
    delays: () => asked,
  }
}

describe('openStream', () => {
  const frame = (n: number) => Buffer.alloc(4 * 2 * 3, n)
  const info = (url: string) => JSON.stringify({ url, http_headers: { 'User-Agent': 'UA (X11, like Gecko)', Accept: '*/*' } })
  const settle = async () => {
    for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r))
  }
  const ofCmd = <C extends { cmd: string }>(children: C[], cmd: string) => children.filter(c => c.cmd === cmd)
  test('a URL is looked up once: each decode opens the stream itself, with its headers', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('-J') ? { chunks: [info('https://cdn.example/v1')], code: 0 } : { chunks: [frame(1)] }))
    const target = 'https://youtu.be/once0000001'
    const a = openStream({ ...job, target, client: 'android' }, { spawn })
    await settle()
    const b = openStream({ ...job, target, start: 40, client: 'android' }, { spawn })
    await settle()
    const lookups = ofCmd(children, 'yt-dlp')
    expect(lookups).toHaveLength(1)
    expect(lookups[0].args).toEqual(['-J', '--no-playlist', '--socket-timeout', '20', '-f', 'bv*[height<=240]/b[height<=240]/wv*/w', '--extractor-args', 'youtube:player_client=android', '--', target])
    const decodes = ofCmd(children, 'mpv')
    expect(decodes).toHaveLength(2)
    for (const d of decodes) {
      expect(d.args).toContain('--ytdl=no')
      expect(d.args).toContain('--http-header-fields-append=User-Agent: UA (X11, like Gecko)')
      expect(d.args.slice(-2)).toEqual(['--', 'https://cdn.example/v1'])
    }
    expect(decodes[1].args).toContain('--start=40.000')
    expect(a.read()?.[0]).toBe(1)
    a.kill()
    b.kill()
  })
  test('a stream that ends without a frame (its URL expired) goes through ytdl instead, and the next decode looks it up again', async () => {
    const { spawn, children } = fakeSpawn(args => {
      if (args.includes('-J')) return { chunks: [info('https://cdn.example/old')], code: 0 }
      if (args.includes('--ytdl=yes')) return { chunks: [frame(7)] }
      return { chunks: [], code: 2 }
    })
    const target = 'https://youtu.be/expired0001'
    const d = openStream({ ...job, target }, { spawn })
    await settle()
    expect(ofCmd(children, 'mpv').map(c => c.args.includes('--ytdl=yes'))).toEqual([false, true])
    expect(d.failed).toBe(false)
    expect(d.read()?.[0]).toBe(7)
    openStream({ ...job, target }, { spawn }).kill()
    await settle()
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(2)
    d.kill()
  })
  test('a lookup that fails: the decode goes through ytdl', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('-J') ? { chunks: [], code: 1 } : { chunks: [frame(3)] }))
    const d = openStream({ ...job, target: 'https://youtu.be/nolookup001' }, { spawn })
    await settle()
    const decodes = ofCmd(children, 'mpv')
    expect(decodes).toHaveLength(1)
    expect(decodes[0].args).toContain('--ytdl=yes')
    expect(d.read()?.[0]).toBe(3)
    d.kill()
    // not kept: the next decode looks it up again
    openStream({ ...job, target: 'https://youtu.be/nolookup001' }, { spawn }).kill()
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(2)
  })
  test('a lookup that fails again is kept: later decodes go through ytdl with no yt-dlp', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('-J') ? { chunks: [], code: 1 } : { chunks: [frame(3)] }))
    const target = 'https://youtu.be/failtwice01'
    for (let i = 0; i < 3; i++) {
      const d = openStream({ ...job, target }, { spawn })
      await settle()
      expect(d.read()?.[0]).toBe(3)
      d.kill()
    }
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(2)
  })
  test('a lookup that timed out is kept: the next decode waits on no yt-dlp', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { spawn, children } = fakeSpawn(args => (args.includes('-J') ? {} : { chunks: [frame(4)] }))
      const target = 'https://youtu.be/timedout001'
      const d = openStream({ ...job, target }, { spawn })
      vi.advanceTimersByTime(60_000)
      await settle()
      expect(ofCmd(children, 'yt-dlp')[0].isKilled).toBe(true)
      expect(d.read()?.[0]).toBe(4)
      d.kill()
      const e = openStream({ ...job, target }, { spawn })
      await settle()
      expect(ofCmd(children, 'yt-dlp')).toHaveLength(1)
      expect(e.read()?.[0]).toBe(4)
      e.kill()
    } finally {
      vi.useRealTimers()
    }
  })
  test('a lookup started early, before the first decode, is the one that decode uses', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('-J') ? { chunks: [info('https://cdn.example/v3')], code: 0 } : { chunks: [frame(1)] }))
    const target = 'https://youtu.be/early000001'
    lookUpStream({ ...job, target }, { spawn })
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(1)
    await settle()
    const d = openStream({ ...job, target, start: 3 }, { spawn })
    await settle()
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(1)
    expect(ofCmd(children, 'mpv')[0].args.slice(-2)).toEqual(['--', 'https://cdn.example/v3'])
    d.kill()
  })
  test("an early lookup that has the player's answer first opens that, with no yt-dlp of its own", async () => {
    const { spawn, children } = fakeSpawn(() => ({ chunks: [frame(1)] }))
    const target = 'https://youtu.be/fromplayer1'
    lookUpStream({ ...job, target }, { spawn, first: async () => ({ url: 'https://cdn.example/p1', headers: {} }) })
    await settle()
    const d = openStream({ ...job, target }, { spawn })
    await settle()
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(0)
    expect(ofCmd(children, 'mpv')[0].args.slice(-2)).toEqual(['--', 'https://cdn.example/p1'])
    d.kill()
  })
  test("the player's answer has nothing to use: yt-dlp looks it up", async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('-J') ? { chunks: [info('https://cdn.example/v4')], code: 0 } : { chunks: [frame(1)] }))
    const target = 'https://youtu.be/playernone1'
    lookUpStream({ ...job, target }, { spawn, first: async () => null })
    await settle()
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(1)
  })
  test('given up waiting on the player (the track changed), nothing is looked up and the next decode looks it up itself', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('-J') ? { chunks: [info('https://cdn.example/v5')], code: 0 } : { chunks: [frame(1)] }))
    const target = 'https://youtu.be/gaveup00001'
    lookUpStream({ ...job, target }, { spawn, first: async () => undefined })
    await settle()
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(0)
    const d = openStream({ ...job, target }, { spawn })
    await settle()
    expect(ofCmd(children, 'yt-dlp')).toHaveLength(1)
    d.kill()
  })
  test('an early lookup of a file does nothing', () => {
    const { spawn, children } = fakeSpawn(() => ({ chunks: [] }))
    lookUpStream(job, { spawn })
    expect(children).toHaveLength(0)
  })
  test('a file opens at once, with no lookup', () => {
    const { spawn, children } = fakeSpawn(() => ({ chunks: [] }))
    openStream(job, { spawn }).kill()
    expect(children.map(c => c.cmd)).toEqual(['mpv'])
  })
  test('killed before the lookup answers, it opens no decode', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('-J') ? { chunks: [info('https://cdn.example/v2')], code: 0 } : { chunks: [frame(1)] }))
    const d = openStream({ ...job, target: 'https://youtu.be/killedearly' }, { spawn })
    d.kill()
    await settle()
    expect(ofCmd(children, 'mpv')).toHaveLength(0)
    expect(d.read()).toBeNull()
  })
})

describe('pickStream', () => {
  const f = (format_id: string, height: number, vcodec: string, tbr: number, more: Record<string, unknown> = {}) => ({ format_id, height, fps: 30, vcodec, acodec: 'none', tbr, url: `https://cdn.example/${format_id}`, http_headers: { 'User-Agent': format_id }, ...more })
  const formats = [
    { format_id: '251', vcodec: 'none', acodec: 'opus', url: 'https://cdn.example/251' },
    { format_id: 'sb0', vcodec: 'none', acodec: 'none', protocol: 'mhtml', url: 'https://cdn.example/sb0' },
    f('133', 240, 'avc1.4D4015', 117),
    f('242', 240, 'vp9', 128),
    f('395', 240, 'av01.0.00M.08', 95),
    f('18', 360, 'avc1.42001E', 359, { acodec: 'mp4a.40.2' }),
    f('396', 360, 'av01.0.01M.08', 192),
    f('397', 480, 'av01.0.04M.08', 327),
    f('136', 720, 'avc1.4d401f', 1000),
  ]
  test("as yt-dlp's bv*[height<=cap] picks: the tallest within the cap, then AV1 before VP9 before H.264, with the format's headers", () => {
    expect(pickStream({ formats }, 2)).toEqual({ url: 'https://cdn.example/395', headers: { 'User-Agent': '395' } })
    expect(pickStream({ formats }, 300)?.url).toBe('https://cdn.example/396')
    expect(pickStream({ formats }, 480)?.url).toBe('https://cdn.example/397')
  })
  test('higher fps first, then the higher bitrate', () => {
    expect(pickStream({ formats: [f('a', 240, 'vp9', 100), f('b', 240, 'vp9', 200), f('c', 240, 'vp9', 50, { fps: 60 })] }, 240)?.url).toBe('https://cdn.example/c')
    expect(pickStream({ formats: [f('a', 240, 'vp9', 100), f('b', 240, 'vp9', 200)] }, 240)?.url).toBe('https://cdn.example/b')
  })
  test("none within the cap: the smallest there is; headers from the video's own when the format has none", () => {
    expect(pickStream({ formats: [f('136', 720, 'avc1', 1000), f('137', 1080, 'avc1', 2000, { http_headers: undefined })], http_headers: { A: '1' } }, 2)).toEqual({ url: 'https://cdn.example/136', headers: { 'User-Agent': '136' } })
    expect(pickStream({ formats: [f('137', 1080, 'avc1', 2000, { http_headers: undefined })], http_headers: { A: '1' } }, 2)?.headers).toEqual({ A: '1' })
  })
  test('no picture to use: null', () => {
    expect(pickStream({ formats: formats.slice(0, 2) }, 240)).toBeNull()
    expect(pickStream({}, 240)).toBeNull()
    expect(pickStream(null, 240)).toBeNull()
  })
})

describe('killDecoders', () => {
  test('kills every decode still running, and none that ended', async () => {
    const { spawn, children } = fakeSpawn(args => ({ chunks: [], code: args.includes('/m/ends.mp4') ? 0 : undefined }))
    const a = openDecoder(job, { spawn })
    const b = openDecoder(job, { spawn })
    openDecoder({ ...job, target: '/m/ends.mp4' }, { spawn })
    for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r))
    killDecoders()
    expect(children.map(c => c.isKilled)).toEqual([true, true, false])
    expect(a.read()).toBeNull()
    expect(b.read()).toBeNull()
  })
  test('kills a yt-dlp lookup still running, so the TUI can exit', async () => {
    const { spawn, children } = fakeSpawn(() => ({ chunks: [] }))
    lookUpStream({ ...job, target: 'https://youtu.be/exitlookup1' }, { spawn })
    expect(children.map(c => c.cmd)).toEqual(['yt-dlp'])
    killDecoders()
    expect(children[0].isKilled).toBe(true)
  })
})

describe('runVideo', () => {
  test('shows the frame for the position, reading past the ones before it and no further', () => {
    const opened: number[] = []
    const decs: ReturnType<typeof fakeDecoder>[] = []
    const shown: number[] = []
    const t = manualTimers()
    let now = { seconds: 5, epoch: 0 }
    runVideo({ open: s => (decs.push(fakeDecoder(s, opened)), decs.at(-1)!), clock: () => now, show: f => shown.push(f[0]), fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick() // opens a little ahead, so its first frame is ready on time
    expect(opened).toEqual([5 + START_LEAD_S])
    t.tick() // not due yet
    expect(shown).toEqual([])
    now = { seconds: 5 + START_LEAD_S, epoch: 0 }
    t.tick() // frame 0
    expect(shown).toEqual([0])
    now = { seconds: 5 + START_LEAD_S + 0.35, epoch: 0 }
    t.tick() // frame 3: 1 and 2 read and dropped
    expect(shown).toEqual([0, 3])
    expect(decs[0].n()).toBe(4)
    t.tick() // still 3: nothing read
    expect(decs[0].n()).toBe(4)
    expect(shown).toEqual([0, 3])
  })
  test('frames that come late are caught up as they come, not one a tick', () => {
    const t = manualTimers()
    const shown: number[] = []
    let avail = 0
    let n = 0
    let ready: (() => void) | undefined
    const dec: Decoder = {
      read: () => (n < avail ? Buffer.from([n++]) : null),
      onReady: fn => void (ready = fn),
      ended: false,
      failed: false,
      kill: () => undefined,
    }
    let now = { seconds: 5, epoch: 0 }
    let ms = 0
    runVideo({ open: () => dec, clock: () => now, show: f => shown.push(f[0]), fps: 10, onFail: () => undefined, timers: t.timers, now: () => ms })
    t.tick() // opens at 5 + the lead; mpv is slower than that to start
    now = { seconds: 5 + START_LEAD_S + 0.5, epoch: 0 }
    ms = 300
    t.tick()
    expect(shown).toEqual([])
    avail = 3 // frames come between ticks: read, but too late to show
    ready?.()
    expect(shown).toEqual([])
    avail = 10
    ready?.()
    expect(shown).toEqual([5]) // caught up: shown, with no rush through 0-4
    expect(n).toBe(6) // and no further than the position
  })
  test('a decode that stays behind still shows what it has, now and then', () => {
    const t = manualTimers()
    const shown: number[] = []
    let n = 0
    let avail = 0
    let ms = 0
    let seconds = 10
    // frames come at the rate they play, but 2 s behind the position
    const dec: Decoder = { read: () => (n < avail ? Buffer.from([n++]) : null), ended: false, failed: false, kill: () => undefined }
    runVideo({ open: () => dec, clock: () => ({ seconds, epoch: 0 }), show: f => shown.push(f[0]), fps: 10, onFail: () => undefined, timers: t.timers, now: () => ms })
    t.tick() // opens at 10 + the lead
    for (; ms < 2500; ms += 100) {
      seconds = 10 + START_LEAD_S + 2 + ms / 1000
      avail++
      t.tick()
    }
    expect(shown.length).toBeGreaterThanOrEqual(2)
    expect(shown.length).toBeLessThanOrEqual(3)
  })
  test('the next decode opens ahead by how long the last took to give its first frame', () => {
    const t = manualTimers()
    const opened: number[] = []
    let ms = 0
    let now = { seconds: 5, epoch: 0 }
    let ready = false
    runVideo({ open: s => { opened.push(s); ready = false; return { read: () => (ready ? Buffer.from([0]) : null), ended: false, failed: false, kill: () => undefined } }, clock: () => now, show: () => undefined, fps: 10, onFail: () => undefined, timers: t.timers, now: () => ms })
    t.tick()
    ms = 1200 // mpv took 1.2 s
    now = { seconds: 6.2, epoch: 0 }
    ready = true
    t.tick()
    now = { seconds: 60, epoch: 1 }
    t.tick()
    expect(opened[1]).toBeCloseTo(60 + 1.2 + 0.1)
  })
  test('a first frame ready before its moment is timed when it came, and still shown at its moment', () => {
    const t = manualTimers()
    const opened: number[] = []
    const shown: number[] = []
    let ms = 0
    let now = { seconds: 5, epoch: 0 }
    let ready = false
    let n = 0
    runVideo({ open: s => { opened.push(s); ready = false; n = 0; return { read: () => (ready ? Buffer.from([n++]) : null), ended: false, failed: false, kill: () => undefined } }, clock: () => now, show: f => shown.push(f[0]), fps: 10, onFail: () => undefined, timers: t.timers, now: () => ms })
    t.tick() // opens at 5 + the lead
    ms = 200 // mpv took 0.2 s, well inside the lead
    now = { seconds: 5.2, epoch: 0 }
    ready = true
    t.tick()
    expect(shown).toEqual([]) // not due yet
    ms = 500
    now = { seconds: 5 + START_LEAD_S, epoch: 0 }
    t.tick()
    expect(shown).toEqual([0]) // the frame held since, at its moment
    now = { seconds: 60, epoch: 1 }
    t.tick()
    expect(opened[1]).toBeCloseTo(60 + 0.2 + 0.1)
  })
  test('each tick comes a little after the next frame is due, not on a fixed beat', () => {
    const t = manualTimers()
    let now = { seconds: 5, epoch: 0 }
    runVideo({ open: s => fakeDecoder(s, []), clock: () => now, show: () => undefined, fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick() // opens at 5 + the lead
    now = { seconds: 5 + START_LEAD_S + 0.05, epoch: 0 }
    t.tick() // frame 0 shown; frame 1 is due in 50 ms
    expect(t.delays().at(-1)).toBeCloseTo(50 + 100 * TICK_AFTER_DUE)
    expect(t.isRunning()).toBe(true)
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
    expect(opened[0]).toBe(5 + START_LEAD_S)
    expect(opened[1]).toBeCloseTo(60.2) // its first frame came at once: the least lead
    expect(decs[0].killed).toBe(true)
  })
  test('a decode far behind the position starts over there', () => {
    const opened: number[] = []
    const t = manualTimers()
    let now = { seconds: 0, epoch: 0 }
    // a decode that has given one frame and has no more yet
    runVideo({ open: s => fakeDecoder(s, opened, 1), clock: () => now, show: () => undefined, fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick()
    now = { seconds: START_LEAD_S, epoch: 0 }
    t.tick()
    now = { seconds: 30, epoch: 0 }
    t.tick()
    expect(opened[0]).toBe(START_LEAD_S)
    expect(opened[1]).toBeCloseTo(30.2) // its first frame came at once: the least lead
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
  test('a decode past the end, after frames showed, keeps the picture and starts again at the next jump', () => {
    const opened: number[] = []
    const shown: number[] = []
    const t = manualTimers()
    let failed = 0
    let now = { seconds: 5, epoch: 0 }
    // the first decode plays; one opened at 179.8 (a seek near the end) gives nothing
    runVideo({ open: s => fakeDecoder(s, opened, s > 100 ? 0 : Infinity), clock: () => now, show: f => shown.push(f[0]), fps: 10, onFail: () => failed++, timers: t.timers })
    t.tick()
    now = { seconds: 5 + START_LEAD_S, epoch: 0 }
    t.tick()
    expect(shown).toEqual([0])
    now = { seconds: 179.8, epoch: 1 }
    t.tick()
    t.tick()
    t.tick()
    expect(failed).toBe(0)
    expect(t.isRunning()).toBe(true)
    expect(opened).toHaveLength(2) // no decode opened again and again at the end
    now = { seconds: 60, epoch: 2 }
    t.tick()
    expect(opened).toHaveLength(3)
    expect(opened[2]).toBeLessThan(100)
  })
  test('paused, a jump opens at the position itself and shows the frame there', () => {
    const opened: number[] = []
    const shown: number[] = []
    const t = manualTimers()
    let now: { seconds: number; epoch: number; isPaused?: boolean } = { seconds: 5, epoch: 0 }
    runVideo({ open: s => fakeDecoder(s, opened), clock: () => now, show: f => shown.push(f[0]), fps: 10, onFail: () => undefined, timers: t.timers })
    t.tick()
    now = { seconds: 300, epoch: 1, isPaused: true }
    t.tick()
    expect(opened[1]).toBe(300)
    t.tick()
    expect(shown).toEqual([0])
  })
  test('a throw while showing stops the video, not the TUI', () => {
    const t = manualTimers()
    let failed = 0
    let seconds = 0
    runVideo({ open: s => fakeDecoder(s, []), clock: () => ({ seconds, epoch: 0 }), show: () => { throw new Error('x') }, fps: 10, onFail: () => failed++, timers: t.timers })
    t.tick()
    seconds = START_LEAD_S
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
  // the picture's extent in a frame: columns and rows with anything not black
  const extent = (f: Buffer, w: number, h: number) => {
    const lit = (x: number, y: number) => f[(y * w + x) * 3] + f[(y * w + x) * 3 + 1] + f[(y * w + x) * 3 + 2] > 60
    const cols = [...Array(w).keys()].filter(x => [...Array(h).keys()].some(y => lit(x, y))).length
    const rows = [...Array(h).keys()].filter(y => [...Array(w).keys()].some(x => lit(x, y))).length
    return { cols, rows }
  }
  const firstFrame = async (clip: string, width: number, height: number) => {
    const d = openDecoder({ target: clip, start: 0, width, height, fps: 10 })
    const deadline = Date.now() + 10_000
    for (;;) {
      const f = d.read()
      if (f || d.ended || Date.now() > deadline) return d.kill(), f
      await new Promise(r => setTimeout(r, 10))
    }
  }
  test.runIf(mpv && ffmpeg)('a picture near the box shape fills it, cropped; one far off keeps bars; non-square pixels count', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srt-fill-'))
    const make = (name: string, size: string, vf = 'null') => {
      const p = path.join(dir, name)
      execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=white:size=${size}:rate=10:duration=1`, '-vf', vf, '-pix_fmt', 'yuv420p', p])
      return p
    }
    const wide = make('wide.mp4', '1280x720')
    const square = make('square.mp4', '640x480')
    const dvd = make('dvd.mp4', '720x480', 'setsar=32/27')
    try {
      // a 16:9 picture in a box a little wider than 16:9 (whole rows of cells)
      expect(extent((await firstFrame(wide, 126, 68))!, 126, 68)).toEqual({ cols: 126, rows: 68 })
      // 4:3 in that box: bars at the sides, nothing cut
      expect(extent((await firstFrame(square, 126, 68))!, 126, 68)).toEqual({ cols: 90, rows: 68 })
      // 720×480 shown as 16:9 fills it too
      expect(extent((await firstFrame(dvd, 126, 68))!, 126, 68)).toEqual({ cols: 126, rows: 68 })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000)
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
