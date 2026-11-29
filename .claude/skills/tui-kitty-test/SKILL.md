---
name: tui-kitty-test
description: Test stream-radio-tui in a real kitty window and measure it - video smoothness (skipped or late frames), sync with the sound, start-up delay, lines between rows, layout at other window sizes, and what holds up the TUI's thread (CPU profile, CPU use). Use after a change to the video, the pictures, Ink rendering or anything that could slow a redraw, or when the user reports stutter, lag, sync or drawing problems. Tests can't see these; this runs the built app with throwaway state.
---

# Test stream-radio-tui in kitty

Unit tests check the logic. They can't see how the app behaves in a real
terminal: frame pacing, redraw stalls, what kitty draws. This skill runs the
built TUI in a real kitty and measures it. It uses three scripts:

- `../tui-screenshot/screenshot.py`: the runner. It opens kitty with the
  TUI, takes screenshots, presses keys, and can record a trace, a CPU
  profile and CPU use. Its SKILL.md covers the basics: throwaway state, the
  short socket path, cleanup, the memory watchdog.
- `clips.py`: makes test videos with ffmpeg.
- `analyse.py`: turns a trace or a CPU profile into numbers.

## Before a run

1. Build the app: `cd apps/stream-radio-tui && npm run build`. The runner
   uses `dist/`. To test a variant without touching `dist/`, build with
   `STREAM_RADIO_TUI_OUT=<scratchpad>/x.mjs node build.mjs` and pass
   `--app <scratchpad>/x.mjs`.
2. Use the **sandbox off** for the runner, `clips.py` (for a user's file
   outside the repo) and `analyse.py`.
3. A kitty window pops up on the user's screen for the length of the run.
   Mute it with `--config '{"volume":0}'`, or the user's video plays out
   loud.
4. One run at a time.

## Test videos

```
python3 .claude/skills/tui-kitty-test/clips.py scroll white silent --out <scratchpad>/clips
```

| kind | for |
|---|---|
| `scroll` | smooth scrolling text, like a screen recording of a long page. Late frames show here first. |
| `motion` | ffmpeg's moving test pattern |
| `white` | lines between rows, black bars, how far the picture reaches |
| `silent` | no audio track: the player must play it, not skip it |
| `dvd` | non-square pixels (720x480 at 32:27), which should show as 16:9 |
| `tall` | 9:16, fitted with bars |

When the user names a file of theirs that shows the problem, use it: copy
nothing, pass its path. Check its streams first with `ffprobe` (no audio
track? odd frame rate? huge resolution?).

## Recipes

Paths below are from the repo root. `R` is
`python3 .claude/skills/tui-screenshot/screenshot.py` and `A` is
`python3 .claude/skills/tui-kitty-test/analyse.py`.

**Video smoothness and sync.** Use full screen, which is the hardest case:
the most text to redraw.

```
R CLIP --cols 210 --rows 52 --for 15 --trace --cpu --config '{"volume":0}' --out <scratchpad>/run
A trace <scratchpad>/run/trace.jsonl
```

What good looks like on this laptop (30 fps, kitty, shared memory):
- frames skipped 0
- shown later than planned: p99 under about 6 ms, at most a few frames
  over 8 ms
- gaps between frames: p50 33.3 ms
- picture behind the player clock: about 8 ms (a quarter frame, on
  purpose)

Try a smaller window too (the default is 120x34). A problem that only shows
at full screen is the redraw's cost. One that also shows small is in the
video loop or the clock.

**What holds up the thread.** Add a profile to the same run:

```
R CLIP --cols 210 --rows 52 --for 15 --trace --profile --config '{"volume":0}' --out <scratchpad>/run
A profile <scratchpad>/run/CPU.*.cpuprofile
```

It lists the busy stretches longer than 20 ms (`--over`) and what was in
them. A stretch longer than about 25 ms shows a frame late, and one longer
than about 58 ms skips one. Function names are from the bundle. The line
number is a line in the built file (`dist/stream-radio-tui.mjs`, or your
`--app`), so look there to see which package it is. Known costs so far:
- `string-width` (cached since; see `string-width-cache.mjs`)
- Ink's output (`styledCharsToString`, `diffAnsiCodes`)
- garbage collection
- the waveform image (`waveRgba`)

**Start-up delay and seeks.** In `A trace`, `DECODES` shows how long each
decode took to give its first frame and the lead it opened with. Press keys
to seek (`--key 6:f` forward, `b` back) or turn the video off and on
(`--key 8:v --key 10:v`).
Each seek or toggle should start a new decode, and its first frames should
come on time, not in a burst.

**Lines between rows, bars, the picture's extent.** Use the `white` clip and
take a screenshot (`--shot 6`). Measure the PNG with PIL: brightness down a
column through the picture, and where it starts and ends. The screenshot
includes kitty's title bar, about 37 px at the top.

**Layout at sizes.** Take screenshots at `--cols 80 --rows 24`, the
narrowest wide layout, and at `--cols 79`, which drops the art panel. Also
try very wide sizes. Read the PNG, and `shot-*.txt` for the text.

**A file that won't play.** Run it with `--trace`. No `open` event means the
TUI never started a decode: video off, the window too narrow, or the track
list had no video. If decodes `open` but no `first` comes, the decode failed
(`mpv --no-config` against the same file shows why). If the player skips
the file, see `plugins/stream-radio/core/player.ts` and the hook in its
script (`core/history.ts`).

## The trace

The app writes it when `STREAM_RADIO_TUI_TRACE` names a file (`--trace`
sets it), as one JSON line per event (see `apps/stream-radio-tui/src/trace.ts`):

| event | fields | written |
|---|---|---|
| `open` | `start`, `lead` | a video decode starts |
| `first` | `tookMs` | its first frame came |
| `frame` | `idx`, `pos`, `start`, `fps`, `lateMs` | a frame was shown |
| `clock` | `answer`, `diffMs` | the player said where it is |
| `write` | `bytes` | Ink wrote a redraw |

`at` is `performance.now()` in ms. To measure something new, add an event
there rather than patching the source for one run.

## Limits

- **Only kitty.** Ghostty and Rio aren't installed here. The pty path (no
  shared memory, 12 fps) is used only where shared memory fails, so it isn't
  tested here.
- **The trace stops at the app.** It can't see kitty drawing or the screen's
  refresh. A frame written on time can still land one refresh late.
- **YouTube** needs the sandbox off and network use the user expects.
- **A user's own file** may be private. Read only what the test needs:
  streams, timing.
