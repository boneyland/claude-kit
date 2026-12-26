import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

const PLUGIN = 'savvy-progress'
const STEP = 'mcp__savvy-progress__step'
const OFF = { options: { terminalSteps: 'off' } }
const BAND = { component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 120 } as never } as const
const pane = { title: '', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as const

type Surface = 'terminal' | 'desktop'

// Starts a session on `surface`; returns the names of the tools the mod registered
// and the briefs its workers were spawned with.
async function session($: Engine, on: On, surface: Surface) {
  const tools: string[] = []
  const briefs: string[] = []
  mock.clock(on, { now: Date.parse('2026-12-26T02:00:00Z') })
  mock.env(on, { LANG: 'en_US.UTF-8' })
  on('settings.read', async () => ({ value: {} }) as never)
  on('session.start', async () => ({ cwd: '/repo' }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('agent.list', () => ({ value: [] as never }))
  on('tool.register', async (_$, e) => {
    const { name } = e as unknown as { name: string }
    tools.push(name)
    return { value: { name: `mcp__savvy-progress__${name}` } } as never
  })
  on('agent.spawn', async (_$, e) => {
    briefs.push(e.prompt)
    return { agentId: 'w1', model: 'claude-sonnet-5-6' } as never
  })
  on('tool.call', async () => ({ result: 'ok' }) as never)
  await $.session.start({ source: 'startup', cwd: '/repo', surface, isInteractive: true } as never)
  return { tools, briefs }
}

const spawn = ($: Engine) =>
  $.agent.spawn({ tool_use_id: 't1', subagentType: 'savvy-medium', description: 'Build it', prompt: 'Build it.' } as never)

async function drawn($: Engine, surface: Surface, target: object) {
  const ui = await $.ui.mount({ plugin: PLUGIN, surface, ...target } as never)
  const texts = (await ui.findAll({ type: 'Text' })).map(n => String((n as { text?: string }).text ?? ''))
  const svgs = (await ui.findAll({ type: 'Svg' })).map(n => String(n.props.source))
  const crew = (await ui.find({ key: 'savvy-agents' }))?.props.label
  await ui.unmount()
  return { all: [...texts, ...svgs].join('\n'), crew }
}

const flow = ($: Engine) =>
  $.tool.call({
    tool: 'mcp__savvy-progress__progress', title: 'Ship it', total: 4, done: 1, phase: 'delegate',
    tasks: [{ title: 'Write the parser', tier: 'light' }],
  } as never)
const bash = ($: Engine) => $.tool.call({ tool: 'Bash', command: 'bun test', description: 'Run the tests' } as never)
const PANE = { component: 'Pane', requestId: 'savvy-agents', props: pane }

test('off, terminal: Claude is not offered the step tool, and workers are not asked for steps', OFF, async ($, on) => {
  const { tools, briefs } = await session($, on, 'terminal')
  await spawn($)
  expect(tools).toContain('progress')
  expect(tools).not.toContain('step')
  expect(briefs).toEqual(['Build it.'])
})

test('off, desktop: the step tool and the brief stay', OFF, async ($, on) => {
  const { tools, briefs } = await session($, on, 'desktop')
  await spawn($)
  expect(tools).toContain('step')
  expect(briefs[0]).toContain(STEP)
})

test('on by default, terminal: the step tool and the brief stay', async ($, on) => {
  const { tools, briefs } = await session($, on, 'terminal')
  await spawn($)
  expect(tools).toContain('step')
  expect(briefs[0]).toContain(STEP)
})

test('off: a flow draws only the activity and the crew in the terminal, its bar on the desktop', OFF, async ($, on) => {
  await session($, on, 'terminal')
  await flow($)
  await bash($)
  const term = await drawn($, 'terminal', BAND)
  expect(term.all).toContain('Run the tests')
  expect(term.all).not.toMatch(/Ship it|1\/4|25%/)
  // The planned task still counts, as it does in the bar.
  expect(term.crew).toBe('×1')
  expect((await drawn($, 'desktop', BAND)).all).toMatch(/1\/4/)
})

test('off: Claude Code\'s own task list draws no bar in the terminal', OFF, async ($, on) => {
  await session($, on, 'terminal')
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'Parse', activeForm: 'Parsing', status: 'in_progress' }, { content: 'Test', activeForm: 'Testing', status: 'pending' }] } as never)
  await bash($)
  const term = await drawn($, 'terminal', BAND)
  expect(term.all).toContain('Run the tests')
  expect(term.all).not.toMatch(/Parsing|0\/2/)
})

test('off: agent rows drop the step report in the terminal and keep it on the desktop', OFF, async ($, on) => {
  await session($, on, 'terminal')
  await $.command.run({ command: 'agents-info', args: 'demo' } as never)
  const term = await drawn($, 'terminal', PANE)
  expect(term.all).toContain('Design the ranking model')
  expect(term.all).toMatch(/46%/)
  expect(term.all).not.toMatch(/3\/6|scoring recency/)
  expect((await drawn($, 'desktop', PANE)).all).toContain('3/6 · scoring recency')
})
