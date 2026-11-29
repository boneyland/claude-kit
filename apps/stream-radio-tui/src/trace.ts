import { appendFileSync } from 'node:fs'

// A timing trace for testing the TUI in a real terminal (the tui-kitty-test
// skill reads it): with STREAM_RADIO_TUI_TRACE set to a file, one JSON line
// per event is appended there, each with `k` (what) and `at` (performance.now()
// in ms). Off, it is a no-op that costs a call.
//
// Events: open (a video decode starts), first (its first frame came), frame
// (a video frame was shown), clock (the player answered where it is),
// write (Ink wrote a frame of text).
export type Trace = (k: string, fields?: Record<string, number | string | boolean | null>) => void

export function traceTo(file: string | undefined, append: (file: string, line: string) => void = appendFileSync): Trace {
  if (!file) return () => undefined
  return (k, fields) => {
    try {
      append(file, JSON.stringify({ k, at: Math.round(performance.now() * 100) / 100, ...fields }) + '\n')
    } catch {
      // a trace that can't be written isn't worth stopping the TUI for
    }
  }
}

export const trace: Trace = traceTo(process.env.STREAM_RADIO_TUI_TRACE)
