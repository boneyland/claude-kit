import { expect, test } from 'vitest'
import { traceTo } from '../src/trace'

test('a trace writes one JSON line per event, with what and when', () => {
  const lines: string[] = []
  const t = traceTo('/x/trace.jsonl', (file, line) => void lines.push(file + ' ' + line))
  t('frame', { idx: 3 })
  expect(lines).toHaveLength(1)
  const [file, json] = lines[0].split(' ')
  expect(file).toBe('/x/trace.jsonl')
  expect(JSON.parse(json)).toMatchObject({ k: 'frame', idx: 3 })
  expect(typeof JSON.parse(json).at).toBe('number')
})
test('no file: nothing is written; a failed write is let go', () => {
  let n = 0
  traceTo(undefined, () => void n++)('frame')
  expect(n).toBe(0)
  expect(() => traceTo('/x', () => { throw new Error('full') })('frame')).not.toThrow()
})
