import { expect, test } from 'vitest'
import stringWidth from 'string-width'
import cachedStringWidth from '../string-width-cache.mjs'

test('the cached string-width answers as string-width does, asked once or again', () => {
  for (const s of ['', 'abc', '日本', 'é', '\u{10EEEE}', '\x1b[31mred\x1b[39m', '▶ 01:23 / 04:56']) {
    expect(cachedStringWidth(s)).toBe(stringWidth(s))
    expect(cachedStringWidth(s)).toBe(stringWidth(s))
  }
  // options pass through
  expect(cachedStringWidth('\x1b[31m', { countAnsiEscapeCodes: true })).toBe(stringWidth('\x1b[31m', { countAnsiEscapeCodes: true }))
})
