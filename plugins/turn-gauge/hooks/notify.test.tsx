import { expect, test } from 'claude-code/testing'

const DEMO = { command: 'turn-gauge', args: 'demo 5', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } } as const

type On = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

const NOW = Date.parse('2026-11-20T10:00:00Z')

// An engine whose PushNotification answers `pushed`, and whose notify-send exits `posted`.
const engine = (on: On, pushed: Record<string, unknown>, posted: number) => {
  const state: Record<string, unknown> = {}
  const ran: string[][] = []
  const toasts: string[] = []
  let version = 1
  on('state.get', (_, e) => ({ value: { value: state[e.key], version: state[e.key] === undefined ? 0 : version } }))
  on('state.set', (_, e) => ((state[e.key] = e.value), { value: { isSet: true, version: ++version } }))
  on('clock.now', () => ({ value: NOW }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'turn-gauge' } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: 200_000 }, rateLimits: [] } }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('store.delete', () => ({ value: undefined }))
  on('store.keys', () => ({ value: [] }))
  on('env.get', () => ({ value: undefined }))
  on('fs.exists', () => ({ value: false }))
  on('session.id', () => ({ value: 'engine-id' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.cwd', () => ({ value: '/home/me/repo' }))
  on('tool.call', { tool: 'PushNotification' }, () => ({ result: { message: '', ...pushed } }))
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    const exitCode = e.argv[0] === 'notify-send' ? posted : 128
    return { value: { exitCode, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.toast', (_, e) => (toasts.push(e.text), { value: undefined }))
  return { notified: () => ran.filter(a => a[0] === 'notify-send'), toasts }
}

test('PushNotification skipped as the terminal is active: notify-send posts it, and no toast', async ($, on) => {
  const { notified, toasts } = engine(on, { disabledReason: 'user_present' }, 0)
  await $.session.start({ cwd: '/home/me/repo', surface: 'terminal', isInteractive: true })
  await $.command.run(DEMO)

  expect(notified()).toHaveLength(1)
  expect(notified()[0]?.slice(-2)).toEqual(['repo', 'Prompt cache expires in 5 min'])
  expect(toasts).toEqual([])
})

test('PushNotification sent: no notify-send', async ($, on) => {
  const { notified, toasts } = engine(on, { localSent: true }, 0)
  await $.session.start({ cwd: '/home/me/repo', surface: 'terminal', isInteractive: true })
  await $.command.run(DEMO)

  expect(notified()).toEqual([])
  expect(toasts).toEqual([])
})

test('neither PushNotification nor notify-send delivers: a toast says it', async ($, on) => {
  const { toasts } = engine(on, { disabledReason: 'no_transport' }, 1)
  await $.session.start({ cwd: '/home/me/repo', surface: 'terminal', isInteractive: true })
  await $.command.run(DEMO)

  expect(toasts).toEqual(['⏳ repo: Prompt cache expires in 5 min'])
})
