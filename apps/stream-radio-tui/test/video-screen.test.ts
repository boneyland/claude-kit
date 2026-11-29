import { afterAll, describe, expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import { deleteImage, MAX_IMAGE_ROWS, placeholderRowOf, placeVirtual, transmitShm } from '../src/gfx/kitty'
import { parseProbeReply, probeQuery } from '../src/gfx/probe'
import { kittyGraphics, syncedStdout, VIDEO_PTY, VIDEO_SHM } from '../src/gfx/screen'
import { EventEmitter } from 'node:events'
import { probeObject, shmRing } from '../src/gfx/shm'
import { CLOCK_EASE, heard, videoTrack } from '../src/ui/Video'
import { decodeSize } from '../src/media/video'
import { keyAction, NO_KEY } from '../src/keys'

const made: string[] = []
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'srt-shm-'))
  made.push(dir)
  return dir
}
afterAll(() => made.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })))
const ESC_RE = /\x1b_G([^;\x1b]*);?([^\x1b]*)\x1b\\/g
const escapes = (s: string) => [...s.matchAll(ESC_RE)].map(m => [m[1], m[2]] as const)

describe('transmitShm', () => {
  test('names the object in base64, RGB, with its size', () => {
    expect(transmitShm(301, 4, 2, '/srt-1-0')).toBe(`\x1b_Ga=t,q=2,f=24,t=s,s=4,v=2,S=24,i=301;${Buffer.from('/srt-1-0').toString('base64')}\x1b\\`)
  })
})

describe('shmRing', () => {
  test('writes each object readable by this user alone, and keeps no more than its bytes', () => {
    const dir = tmp()
    const ring = shmRing(10, { dir, prefix: 'x-' })
    const a = ring.put(new Uint8Array(4))
    const b = ring.put(new Uint8Array(4))
    expect(fs.statSync(dir + a).mode & 0o777).toBe(0o600)
    ring.put(new Uint8Array(4)) // 12 bytes: the oldest goes
    expect(fs.existsSync(dir + a)).toBe(false)
    expect(fs.existsSync(dir + b)).toBe(true)
    ring.close()
    expect(fs.readdirSync(dir)).toEqual([])
  })
  test('an object the terminal already unlinked is no error', () => {
    const dir = tmp()
    const ring = shmRing(4, { dir, prefix: 'x-' })
    const a = ring.put(new Uint8Array(4))
    fs.unlinkSync(dir + a)
    expect(() => ring.put(new Uint8Array(4))).not.toThrow()
    expect(() => ring.close()).not.toThrow()
  })
  test('a name already there (a file or a link put there first) is never written through', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'x-0'), 'theirs', { mode: 0o666 })
    const ring = shmRing(1000, { dir, prefix: 'x-' })
    expect(() => ring.put(new Uint8Array(4))).toThrow()
    expect(fs.readFileSync(path.join(dir, 'x-0'), 'utf8')).toBe('theirs')
    expect(ring.put(new Uint8Array(4))).toBe('/x-1')
  })
  test('the default names have a part no one else can guess', () => {
    const dir = tmp()
    const a = shmRing(1000, { dir }).put(new Uint8Array(1))
    const b = shmRing(1000, { dir }).put(new Uint8Array(1))
    expect(a).toMatch(new RegExp(`^/srt-${process.pid}-[0-9a-f]{12}-0$`))
    expect(a).not.toBe(b)
  })
  test('the probe object is one RGB pixel, and goes when removed', () => {
    const dir = tmp()
    const o = probeObject({ dir })!
    expect(fs.statSync(dir + o.name).size).toBe(3)
    o.remove()
    expect(fs.readdirSync(dir)).toEqual([])
    expect(probeObject({ dir: path.join(dir, 'missing') })).toBeUndefined()
  })
})

describe('the shared-memory probe', () => {
  const OK = '\x1b_Gi=31;OK\x1b\\'
  const DA1 = '\x1b[?62;22c'
  test('asks about the object by name only when there is one', () => {
    expect(probeQuery()).not.toContain('i=32')
    expect(probeQuery('/srt-1-probe')).toContain(`i=32,s=1,v=1,a=q,t=s,f=24,S=3;${Buffer.from('/srt-1-probe').toString('base64')}`)
  })
  test('an OK for it means shared memory', () => {
    expect(parseProbeReply(OK + '\x1b_Gi=32;OK\x1b\\' + DA1)).toEqual({ kitty: true, shm: true, isDone: true })
  })
  test('an error for it, or no answer, means none', () => {
    expect(parseProbeReply(OK + '\x1b_Gi=32;EBADF:x\x1b\\' + DA1).shm).toBeUndefined()
    expect(parseProbeReply(OK + DA1).shm).toBeUndefined()
  })
})

describe('frames on screen', () => {
  const frame = { width: 2, height: 4, rgb: new Uint8Array(2 * 4 * 3).map((_, i) => i) }
  const capture = () => {
    const out: string[] = []
    return { out, write: (s: string) => void out.push(s), text: () => out.join('') }
  }
  test('through shared memory: the frame is one object, named on the pty, placed over the whole box', () => {
    const dir = tmp()
    const c = capture()
    const g = kittyGraphics(c.write, { width: 8, height: 16 }, shmRing(1000, { dir, prefix: 'f-' }))
    expect(g.video).toBe(VIDEO_SHM)
    g.frame(301, frame, 5, 3)
    const parts = escapes(c.text())
    expect(parts.map(p => p[0])).toEqual(['a=t,q=2,f=24,t=s,s=2,v=4,S=24,i=301', 'a=p,U=1,q=2,i=301,c=5,r=3'])
    const name = Buffer.from(parts[0][1], 'base64').toString()
    expect([...fs.readFileSync(dir + name)]).toEqual([...frame.rgb])
  })
  test('each frame is written whole, inside synchronized output', async () => {
    const c = capture()
    const g = kittyGraphics(c.write, { width: 8, height: 16 }, shmRing(1000, { dir: tmp(), prefix: 'f-' }))
    g.frame(301, frame, 5, 3)
    const p = capture()
    const gp = kittyGraphics(p.write, { width: 8, height: 16 })
    gp.frame(301, frame, 5, 3)
    await new Promise(r => setTimeout(r, 50))
    for (const out of [c.out[0], p.out[0]]) {
      expect(out.startsWith('\x1b[?2026h')).toBe(true)
      expect(out.endsWith('\x1b[?2026l')).toBe(true)
    }
  })
  test('a frame whose shared memory cannot be written is passed over', () => {
    const c = capture()
    const g = kittyGraphics(c.write, { width: 8, height: 16 }, shmRing(1000, { dir: '/nonexistent-srt', prefix: 'f-' }))
    expect(() => g.frame(301, frame, 5, 3)).not.toThrow()
    expect(c.text()).toBe('')
  })
  test('through the pty: compressed RGB, and a frame that comes while one compresses is passed over', async () => {
    const c = capture()
    const g = kittyGraphics(c.write, { width: 8, height: 16 })
    expect(g.video).toBe(VIDEO_PTY)
    g.frame(301, frame, 5, 3)
    g.frame(301, { ...frame, rgb: new Uint8Array(24).fill(9) }, 5, 3)
    await new Promise(r => setTimeout(r, 50))
    const parts = escapes(c.text())
    expect(parts.filter(p => p[0].startsWith('a=t'))).toHaveLength(1)
    expect(parts[0][0]).toBe('a=t,q=2,f=24,o=z,s=2,v=4,i=301,m=0')
    expect([...inflateSync(Buffer.from(parts[0][1], 'base64'))]).toEqual([...frame.rgb])
    expect(c.text()).toContain(placeVirtual(301, 5, 3))
  })
  test('dropAll deletes the video and the objects still alive', () => {
    const dir = tmp()
    const c = capture()
    const g = kittyGraphics(c.write, { width: 8, height: 16 }, shmRing(1000, { dir, prefix: 'f-' }))
    g.frame(301, frame, 5, 3)
    c.out.length = 0
    g.dropAll()
    expect(c.text()).toBe(deleteImage(301))
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

describe('placeholderRowOf', () => {
  const P = '\u{10EEEE}'
  test("the row's first cell carries its row mark; the rest are bare, for kitty to number", () => {
    const row = placeholderRowOf(0x010203, 2, 4)
    expect(row).toBe(`\x1b[38;2;1;2;3m${P}̎${P}${P}${P}\x1b[39m`)
    expect(placeholderRowOf(1, 0, 1)).toContain(`${P}̅`)
  })
  test('one image spans up to 100 rows, each with its own mark', () => {
    expect(MAX_IMAGE_ROWS).toBe(100)
    const marks = [...Array(MAX_IMAGE_ROWS).keys()].map(i => [...placeholderRowOf(1, i, 1)].at(-6))
    expect(new Set(marks).size).toBe(100)
  })
})

describe('syncedStdout', () => {
  test("wraps each of Ink's writes in synchronized output, and is stdout otherwise", () => {
    const written: unknown[] = []
    const fake = Object.assign(new EventEmitter(), { columns: 120, rows: 34, isTTY: true, write: (s: unknown) => (written.push(s), true) }) as unknown as NodeJS.WriteStream
    const out = syncedStdout(fake)
    out.write('screen')
    expect(written).toEqual(['\x1b[?2026hscreen\x1b[?2026l'])
    expect(out.columns).toBe(120)
    expect(out.rows).toBe(34)
    let resized = 0
    out.on('resize', () => resized++)
    fake.emit('resize')
    expect(resized).toBe(1)
  })
})

describe('videoTrack', () => {
  test('a moving-picture track, with its shape', () => {
    expect(videoTrack([{ type: 'audio' }, { type: 'video', 'demux-w': 1280, 'demux-h': 720 }])).toEqual({ has: true, aspect: 1280 / 720 })
  })
  test('pixels that are not square change its shape', () => {
    expect(videoTrack([{ type: 'video', 'demux-w': 720, 'demux-h': 480, 'demux-par': 32 / 27 }])).toEqual({ has: true, aspect: 16 / 9 })
  })
  test('a cover image or a still is not a video', () => {
    expect(videoTrack([{ type: 'audio' }, { type: 'video', albumart: true }])).toEqual({ has: false })
    expect(videoTrack([{ type: 'video', image: true }])).toEqual({ has: false })
  })
  test('a list not there yet is not known', () => {
    expect(videoTrack([])).toBeUndefined()
    expect(videoTrack(undefined)).toBeUndefined()
  })
})

describe('decodeSize', () => {
  const cell = { width: 10, height: 20 }
  test('the box in pixels when it fits the limits', () => {
    expect(decodeSize(30, 9, cell, VIDEO_SHM)).toEqual({ width: 300, height: 180 })
  })
  test('scaled down to the limits, each strip a whole number of pixel rows', () => {
    const s = decodeSize(80, 22, cell, VIDEO_PTY)
    expect(s.height % 22).toBe(0)
    expect(s.width).toBeLessThanOrEqual(VIDEO_PTY.maxWidth)
    expect(s.height).toBeLessThanOrEqual(VIDEO_PTY.maxHeight)
    expect(s.width / s.height).toBeCloseTo((80 * 10) / (22 * 20), 1)
  })
})

describe('the v key', () => {
  test('switches video in the list, and types a v in a text line', () => {
    expect(keyAction('v', NO_KEY, 'list')).toEqual({ kind: 'video' })
    expect(keyAction('v', NO_KEY, 'filter')).toEqual({ kind: 'lineEdit', edit: { kind: 'insert', text: 'v' } })
  })
})

describe('the player clock', () => {
  test('a first answer is taken as it is', () => {
    expect(heard(undefined, 12)).toEqual({ seconds: 12, epoch: 0 })
  })
  test('a small difference is eased in, so the picture does not lurch at every answer', () => {
    const next = heard({ seconds: 10, epoch: 2 }, 10.02)
    expect(next.epoch).toBe(2)
    expect(next.seconds).toBeCloseTo(10 + 0.02 * CLOCK_EASE)
  })
  test('a bigger one is taken at once, and a jump starts a new epoch', () => {
    expect(heard({ seconds: 10, epoch: 2 }, 10.5)).toEqual({ seconds: 10.5, epoch: 2 })
    expect(heard({ seconds: 10, epoch: 2 }, 40)).toEqual({ seconds: 40, epoch: 3 })
  })
})
