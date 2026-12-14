import { expect, test } from 'claude-code/testing'

const NOW = Date.parse('2026-11-20T10:00:00Z')

const band = (surface: 'terminal' | 'desktop', bodyColumns: number) =>
  ({
    plugin: 'turn-gauge',
    component: 'AbovePrompt',
    surface,
    props: { hasSurvey: false, isWorking: false, maxRows: 3, bodyColumns, scroll: { offset: 0, bodyRows: 3 }, isCollapsed: false, view: {} },
  }) as never

type On = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

const seed = (on: On, env: Record<string, string>) => {
  const state: Record<string, unknown> = {
    stats: { turn: 12, speed: 80, turnCost: 0.12, total: 4.5, context: 40, costAtStart: 4.38, recentCosts: [0.1, 0.2, 0.3] },
    cache: { expiresAt: NOW + 50 * 60_000, secondsLeft: 3000 },
    isHidden: false,
    limits: [],
    tokens: { input: 1_200_000, output: 34_000, turn: { uncached: 0, read: 0, write: 0, output: 0, missed: 0 }, last: null, prevContext: null, prevModel: null, cause: null, lastCause: null, dismissedTurn: -1 },
    cellPixels: { width: 9, height: 18 },
  }
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: 1 } }))
  on('clock.now', () => ({ value: NOW }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('env.get', (_, e) => ({ value: env[e.name] }))
}

test('in kitty the icons and the context bar are pictures, sized to the cells', async ($, on: On) => {
  seed(on, { KITTY_WINDOW_ID: '1', TERM: 'xterm-kitty' })
  const ui = await $.ui.mount(band('terminal', 160))
  const images = await ui.findAll({ type: 'Image' })
  const keys = images.map(i => i.key).sort()
  expect(keys).toEqual(['context-bar', 'icon-cache', 'icon-context', 'icon-cost', 'icon-speed'])
  const icon = images.find(i => i.key === 'icon-speed')!
  expect(icon.props).toMatchObject({ columns: 2, rows: 1, source: { width: 18, height: 18 } })
  // Each picture holds the RGBA bytes of its size.
  const bytes = Uint8Array.from(atob((icon.props.source as { rgba: string }).rgba), c => c.charCodeAt(0))
  expect(bytes.length).toBe(18 * 18 * 4)
  expect(bytes.some((v, i) => i % 4 === 3 && v === 255)).toBe(true)
  const bar = images.find(i => i.key === 'context-bar')!
  expect(bar.props).toMatchObject({ columns: 10, rows: 1, source: { width: 90, height: 18 } })
  // No emoji drawn beside them.
  expect(await ui.find({ type: 'Text', text: '⚡' })).toBeUndefined()
  await ui.unmount()
})

test('a terminal that shows no images keeps the emoji and the text bar', async ($, on: On) => {
  seed(on, { TERM: 'xterm-256color' })
  const ui = await $.ui.mount(band('terminal', 160))
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: '⚡' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /█/ })).toBeDefined()
  await ui.unmount()
})
