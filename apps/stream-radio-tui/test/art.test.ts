import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { artSources, cellStrips, cropToCells, cutRows, fitArt, loadArt, resizeRgba, youtubeId } from '../src/media/art'
import { fakeSpawn } from './fake-spawn'

describe('youtubeId', () => {
  test.each([
    ['https://www.youtube.com/watch?v=tRsQsTMvPNg', 'tRsQsTMvPNg'],
    ['https://youtu.be/tRsQsTMvPNg?t=3', 'tRsQsTMvPNg'],
    ['https://www.youtube.com/shorts/tRsQsTMvPNg', 'tRsQsTMvPNg'],
    ['https://www.youtube.com/live/tRsQsTMvPNg', 'tRsQsTMvPNg'],
    ['https://www.youtube.com/embed/tRsQsTMvPNg?start=4', 'tRsQsTMvPNg'],
    ['https://radio.example/stream.mp3', ''],
  ])('%s', (url, id) => expect(youtubeId(url)).toBe(id))
})

describe('artSources', () => {
  const readdir = (async () => ['Folder.JPG', 'notes.txt', 'cover.png']) as unknown as typeof fs.promises.readdir
  test('a song: its own art first, then a cover in its folder (cover before folder)', async () => {
    expect(await artSources({ file: '/m/A/01.flac' }, readdir)).toEqual([
      { kind: 'file', path: '/m/A/01.flac' },
      { kind: 'file', path: '/m/A/cover.png' },
    ])
  })
  test('no cover in the folder: only the song', async () => {
    const none = (async () => ['x.txt']) as unknown as typeof fs.promises.readdir
    expect(await artSources({ file: '/m/A/01.flac' }, none)).toEqual([{ kind: 'file', path: '/m/A/01.flac' }])
  })
  test('a YouTube video: its thumbnail', async () => {
    expect(await artSources({ url: 'https://youtu.be/tRsQsTMvPNg' }, readdir)).toEqual([{ kind: 'url', url: 'https://i.ytimg.com/vi/tRsQsTMvPNg/mqdefault.jpg' }])
  })
  test('a radio stream: nothing', async () => {
    expect(await artSources({ url: 'https://radio.example/stream.mp3' }, readdir)).toEqual([])
  })
})

describe('fitArt', () => {
  const cell = { width: 8, height: 16 }
  test('a wide picture fills the width', () => {
    expect(fitArt({ width: 800, height: 450 }, 40, 30, cell)).toEqual({ cols: 40, rows: 11 })
  })
  test('a tall picture fills the height', () => {
    expect(fitArt({ width: 450, height: 800 }, 40, 30, cell)).toEqual({ cols: 33, rows: 30 })
  })
  test('never nothing', () => {
    expect(fitArt({ width: 4000, height: 10 }, 3, 2, cell)).toEqual({ cols: 3, rows: 1 })
  })
})

describe('cutRows', () => {
  test('strips cover the picture top to bottom', () => {
    const rgba = new Uint8Array(2 * 5 * 4).map((_, i) => i)
    const strips = cutRows({ width: 2, height: 5, rgba }, 2)
    expect(strips.map(s => s.height)).toEqual([2, 3])
    expect([...strips[0].rgba]).toEqual([...rgba.subarray(0, 16)])
    expect([...strips[1].rgba]).toEqual([...rgba.subarray(16)])
  })
})

describe('cropToCells', () => {
  // pixel (x, y) of a w-wide picture holds x in red and y in green
  const grid = (w: number, h: number) => ({
    width: w,
    height: h,
    rgba: new Uint8Array(w * h * 4).map((_, i) => (i % 4 === 0 ? (i / 4) % w : i % 4 === 1 ? Math.floor(i / 4 / w) : 255)),
  })
  const cell = { width: 8, height: 16 }
  test('a picture a little too tall loses rows evenly from top and bottom', () => {
    // 10 cols × 2 rows of 8×16 cells is 80×32 px: 5:2
    const out = cropToCells(grid(100, 44), 10, 2, cell)
    expect([out.width, out.height]).toEqual([100, 40])
    expect(out.rgba[1]).toBe(2) // first row kept is y = 2
  })
  test('a picture a little too wide loses columns evenly from both sides', () => {
    const out = cropToCells(grid(110, 40), 10, 2, cell)
    expect([out.width, out.height]).toEqual([100, 40])
    expect(out.rgba[0]).toBe(5) // first column kept is x = 5
  })
  test('an exact fit is left alone', () => {
    const art = grid(80, 32)
    expect(cropToCells(art, 10, 2, cell)).toBe(art)
  })
})

describe('cellStrips', () => {
  // kitty fits each strip inside its row keeping its shape; strips of
  // unequal heights came out alternately inset and short
  test('every strip is exactly one row of cells in pixels, so kitty scales nothing', () => {
    const art = { width: 600, height: 338, rgba: new Uint8Array(600 * 338 * 4) }
    const strips = cellStrips(art, 33, 9, { width: 10, height: 21 })
    expect(strips).toHaveLength(9)
    for (const s of strips) expect([s.width, s.height, s.rgba.length]).toEqual([330, 21, 330 * 21 * 4])
  })
})

describe('resizeRgba', () => {
  test('a flat colour stays that colour, up or down', () => {
    const src = new Uint8Array(7 * 5 * 4).fill(0).map((_, i) => [10, 20, 30, 255][i % 4])
    for (const [w, h] of [[3, 2], [20, 9]]) {
      const out = resizeRgba(src, 7, 5, w, h)
      expect(out).toHaveLength(w * h * 4)
      expect(new Set(out.filter((_, i) => i % 4 === 0))).toEqual(new Set([10]))
      expect(new Set(out.filter((_, i) => i % 4 === 2))).toEqual(new Set([30]))
    }
  })
  test('halving averages each 2×2 block', () => {
    // red is 0, 100 / 200, 40 in a 2×2 picture
    const src = new Uint8Array([0, 0, 0, 255, 100, 0, 0, 255, 200, 0, 0, 255, 40, 0, 0, 255])
    expect([...resizeRgba(src, 2, 2, 1, 1)]).toEqual([85, 0, 0, 255])
  })
})

describe('loadArt', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sr-art-'))
    for (const f of ['song.flac', 'cover.jpg']) fs.writeFileSync(path.join(dir, f), 'x')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
  const sources = () => [
    { kind: 'file' as const, path: path.join(dir, 'song.flac') },
    { kind: 'file' as const, path: path.join(dir, 'cover.jpg') },
  ]

  test('skips a source without art, scales the next to 600 at most', async () => {
    const { spawn, children } = fakeSpawn(args => {
      const isSong = args.at(-1)!.endsWith('song.flac')
      if (args.includes('--vo=null')) return isSong ? { code: 2 } : { chunks: ['● Image\nSIZE 1200 600\n'], code: 0 }
      return { chunks: [Buffer.alloc(600 * 300 * 4)], code: 0 }
    })
    const art = await loadArt(sources(), { spawn })
    expect(art && { width: art.width, height: art.height, bytes: art.rgba.length }).toEqual({ width: 600, height: 300, bytes: 600 * 300 * 4 })
    expect(children.at(-1)!.args).toEqual(expect.arrayContaining(['--vf=scale=w=600:h=300,format=rgba', '--o=-', '--ytdl=no']))
  })
  test('both mpv runs use the player it is given', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('--vo=null') ? { chunks: ['SIZE 2 2\n'], code: 0 } : { chunks: [Buffer.alloc(16)], code: 0 }))
    await loadArt(sources().slice(1), { spawn, player: 'mpv-git' })
    expect(children.map(c => c.cmd)).toEqual(['mpv-git', 'mpv-git'])
  })
  test('neither mpv run holds the picture before exiting', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('--vo=null') ? { chunks: ['SIZE 2 2\n'], code: 0 } : { chunks: [Buffer.alloc(16)], code: 0 }))
    await loadArt(sources().slice(1), { spawn })
    for (const c of children) expect(c.args).toContain('--image-display-duration=0')
  })
  test('too few bytes back is no art', async () => {
    const { spawn } = fakeSpawn(args => (args.includes('--vo=null') ? { chunks: ['SIZE 100 100\n'], code: 0 } : { chunks: [Buffer.alloc(10)], code: 0 }))
    expect(await loadArt(sources(), { spawn })).toBeUndefined()
  })
  test('a second time comes from the cache', async () => {
    const { spawn, children } = fakeSpawn(args => (args.includes('--vo=null') ? { chunks: ['SIZE 10 4\n'], code: 0 } : { chunks: [Buffer.alloc(10 * 4 * 4, 7)], code: 0 }))
    const cache = path.join(dir, 'cache')
    await loadArt(sources(), { spawn, cache })
    const again = await loadArt(sources(), { spawn, cache })
    expect(again && [again.width, again.height, again.rgba[0]]).toEqual([10, 4, 7])
    expect(children).toHaveLength(2)
  })
  test('the cache keeps art compressed, and gives back the same pixels', async () => {
    const rgba = Buffer.alloc(600 * 300 * 4, 9)
    const { spawn } = fakeSpawn(args => (args.includes('--vo=null') ? { chunks: ['SIZE 600 300\n'], code: 0 } : { chunks: [rgba], code: 0 }))
    const cache = path.join(dir, 'cache')
    await loadArt(sources(), { spawn, cache })
    const [file] = fs.readdirSync(cache)
    expect(fs.statSync(path.join(cache, file)).size).toBeLessThan(rgba.length / 10)
    const again = await loadArt(sources(), { spawn, cache })
    expect(again && Buffer.from(again.rgba).equals(rgba)).toBe(true)
  })

  test('a broken picture moves on instead of throwing', async () => {
    const { spawn } = fakeSpawn(args => (args.includes('--vo=null') ? { chunks: ['SIZE 10 4\n'], code: 0 } : { code: 1 }))
    expect(await loadArt(sources(), { spawn })).toBeUndefined()
  })
})
