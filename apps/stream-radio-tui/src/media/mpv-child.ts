import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import os from 'node:os'

// The nice level of the TUI's own mpvs (0 is the usual, 19 the lowest).
const BACKGROUND_PRIORITY = 10

export type Spawn = typeof nodeSpawn

// A child of the TUI's own, stdout piped, in its own process group, so a kill
// takes its children too (ytdl's yt-dlp, yt-dlp's deno) and a closed
// terminal's hangup doesn't reach it. Only the TUI's own kill stops it: a TUI
// killed outright (SIGKILL, the OOM killer) leaves it to end of itself, as mpv
// does once its pipe has no reader and yt-dlp at its --socket-timeout.
// isBelow: at BACKGROUND_PRIORITY, behind the player and the TUI, so neither
// stutters while it runs.
export function spawnBackground(cmd: string, args: string[], spawn: Spawn, isBelow = true): { child: ChildProcess; kill(): void } {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
  if (isBelow && child.pid)
    try {
      os.setPriority(child.pid, BACKGROUND_PRIORITY)
    } catch {
      // gone already, or not allowed: it runs at the usual priority
    }
  const kill = () => {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL')
      else child.kill('SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
  return { child, kill }
}

type Options = {
  signal?: AbortSignal
  timeoutMs: number
  // stdout kept past this kills mpv (Infinity when it is passed on instead)
  maxBytes: number
  // stdout passed on as it comes, not kept
  onData?: (chunk: Buffer) => void
  // the mpv to run: the config's `player`
  player?: string
  spawn?: Spawn
}

// A short-lived mpv of the TUI's own (decoding art or audio; not the player).
// It never runs past its timeout, its byte cap or an abort: any of those kills
// it and its process group at once. The person's mpv config is skipped, so a
// script or profile there can't change the output.
export function runMpv(args: string[], opts: Options): Promise<{ code: number | null; stdout: Buffer }> {
  const { signal, timeoutMs, maxBytes, onData, player = 'mpv', spawn = nodeSpawn } = opts
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('mpv: aborted'))
    // a waveform decodes as fast as a core allows: in the background
    const { child, kill: killGroup } = spawnBackground(player, ['--no-config', ...args], spawn)
    const kept: Buffer[] = []
    let size = 0
    let failure: Error | undefined
    const kill = (why: string) => {
      if (failure) return
      failure = new Error(`mpv: ${why}`)
      killGroup()
    }
    const timer = setTimeout(() => kill(`timed out after ${timeoutMs} ms`), timeoutMs)
    const onAbort = () => kill('aborted')
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout?.on('data', (chunk: Buffer) => {
      if (failure) return
      if (onData) return onData(chunk)
      size += chunk.length
      if (size > maxBytes) return kill(`more than ${maxBytes} bytes`)
      kept.push(chunk)
    })
    const done = (code: number | null, error?: Error) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      if (failure || error) reject(failure ?? error)
      else resolve({ code, stdout: Buffer.concat(kept) })
    }
    child.on('error', error => done(null, error))
    child.on('close', code => done(code))
  })
}
