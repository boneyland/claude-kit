import { expect, mock, test } from 'claude-code/testing'

const PLUGIN = 'savvy-progress'
const pane = (bodyColumns: number) => ({ title: '', isFocused: false, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} }) as const

// The stats line used to leave the step report no room at the panel's usual
// width, so the desktop card dropped it: it now has a line of its own.
for (const cols of [40, 60, 112]) {
  test(`desktop, ${cols} columns: each agent card shows its worker's current step`, async ($, on) => {
    mock.clock(on, { now: 1_000_000 })
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('agent.list', () => ({ value: [] as never }))
    await $.command.run({ command: 'agents-info', args: 'demo' } as never)

    const ui = await $.ui.mount({ plugin: PLUGIN, surface: 'desktop', component: 'Pane', requestId: 'savvy-agents', props: pane(cols) })
    const sources = (await ui.findAll({ type: 'Svg' })).map(s => String(s.props.source))
    expect(sources.some(s => s.includes('3/6 · scoring recency'))).toBe(true)
    expect(sources.some(s => s.includes('2/5 · writing tests'))).toBe(true)
    // A card's drawing sets no size of its own: the surface fits it to the slot,
    // keeping the markup's proportions, so the step line is never cut off.
    for (const s of (await ui.findAll({ type: 'Svg' })).filter(s => String(s.props.source).includes('scoring recency'))) {
      expect(s.props.width).toBe(undefined)
      expect(s.props.height).toBe(undefined)
    }
    await ui.unmount()
  })
}
