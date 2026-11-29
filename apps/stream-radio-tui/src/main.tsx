import React from 'react'
import { render } from 'ink'
import { openSession } from './session'
import { FALLBACK_CELL, graphicsOn, probeTerminal, type Cell } from './gfx/probe'
import { App } from './ui/App'
import { usage } from './help'
import { iconsFor, IconsContext } from './ui/icons'
import { termuxFontHasIcons } from './fonts'
import { nodeMedia } from './media'
import { kittyGraphics, leaveScreen, syncedStdout, VIDEO_SHM, type Graphics } from './gfx/screen'
import { probeObject, shmRing } from './gfx/shm'
import { killDecoders } from './media/video'
import { mouseInput } from './mouse/input'
import { MOUSE_OFF, MOUSE_ON } from './mouse/sgr'

// Set by build.mjs; absent under vitest or tsx.
declare const __VERSION__: string | undefined
const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : 'dev'



// Whether to draw pictures, the cell size to draw them at, and whether the
// terminal reads shared memory (video frames go that way). The terminal is
// asked only when the setting leaves it open, and before Ink takes stdin.
async function pictures(setting: 'auto' | 'on' | 'off'): Promise<{ isOn: boolean; cell: Cell; shm: boolean }> {
  if (setting === 'off') return { isOn: false, cell: FALLBACK_CELL, shm: false }
  const object = probeObject()
  const probe = await probeTerminal(process.stdin, process.stdout, undefined, object?.name)
  object?.remove()
  return { isOn: graphicsOn(process.env, setting, probe), cell: probe.cell ?? FALLBACK_CELL, shm: probe.shm === true }
}

// Shared memory alive at once: four of the largest frames, so a frame the
// terminal is slow to read is still there, and RAM holds no more than that.
const SHM_KEEP = 4 * VIDEO_SHM.maxWidth * VIDEO_SHM.maxHeight * 3

const ENTER_ALT = '\x1b[?1049h'
// The pictures on screen, for the last-resort exit below main.
let shown: Graphics | undefined

async function main(argv: string[]) {
  if (argv.includes('--version')) return console.log(`stream-radio-tui ${VERSION}`)
  if (argv.includes('--help') || argv.includes('-h')) return console.log(usage(iconsFor(process.env, 'auto', await termuxFontHasIcons(process.env))))

  const listeners = new Set<() => void>()
  const subscribe = (fn: () => void) => {
    listeners.add(fn)
    return () => void listeners.delete(fn)
  }
  const session = await openSession(argv, { onChange: () => listeners.forEach(fn => fn()) })
  const display = await pictures(session.config.graphics)
  const icons = iconsFor(process.env, session.config.icons, session.config.icons === 'auto' && (await termuxFontHasIcons(process.env)))
  const write = (s: string) => void process.stdout.write(s)
  const graphics = display.isOn ? kittyGraphics(write, display.cell, display.shm ? shmRing(SHM_KEEP) : undefined) : undefined
  shown = graphics

  // Every way out deletes the pictures, then leaves the alternate screen.
  let isOnAlt = true
  const leave = () => {
    killDecoders()
    if (isOnAlt) leaveScreen(graphics, write)
    isOnAlt = false
  }
  process.stdout.write(ENTER_ALT)
  // Clicks come out of stdin before Ink reads it; Ink gets the keys.
  const input = session.config.mouse === 'on' ? mouseInput(process.stdin, () => write(MOUSE_OFF)) : undefined
  if (input) write(MOUSE_ON)
  const app = render(
    <IconsContext.Provider value={icons}>
      <App session={session} subscribe={subscribe} media={nodeMedia(process.env, session.config.player)} graphics={graphics} mouse={input?.subscribe} />
    </IconsContext.Provider>,
    { exitOnCtrlC: false, stdin: input?.stdin ?? process.stdin, stdout: syncedStdout(process.stdout) },
  )
  // Lets go of the player (it plays on), puts the terminal back, and goes.
  const bail = (code: number, error?: unknown) => {
    session.close()
    try {
      app.unmount()
    } catch {
      // already gone
    }
    leave()
    if (error !== undefined) console.error(error)
    process.exit(code)
  }
  process.on('SIGINT', () => bail(130))
  process.on('SIGTERM', () => bail(143))
  process.on('SIGHUP', () => bail(129))
  process.on('uncaughtException', error => bail(1, error))
  process.on('unhandledRejection', error => bail(1, error))

  await app.waitUntilExit()
  leave()
  input?.close()
}

main(process.argv.slice(2)).catch(error => {
  killDecoders()
  leaveScreen(shown, s => void process.stdout.write(s))
  console.error(error)
  process.exit(1)
})
