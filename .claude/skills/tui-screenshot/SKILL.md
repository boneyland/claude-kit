---
name: tui-screenshot
description: Take screenshots of stream-radio-tui running in a real kitty window, to see what it draws, pictures included (album art, waveform, video). Use to check a visual change, measure what's on screen, or show the user the app. Runs the built TUI with throwaway state, so the person's queue, playlists and player are never touched; can press keys between shots.
---

# Screenshot stream-radio-tui

`screenshot.py` in this folder opens the built TUI in a new kitty window,
takes PNG screenshots (and the screen's text) at the times you ask, presses
keys in between if you ask, and cleans up after itself.

The TUI's pictures are drawn by the terminal through the kitty graphics
protocol. The text that Ink renders only contains placeholder cells, so tests
and `kitty @ get-text` can't show them. A real screenshot is the only way to
see the art, the waveform or the video.

## Run it

1. Build first; the script runs `apps/stream-radio-tui/dist`:
   `cd apps/stream-radio-tui && npm run build`
2. Run with the **sandbox off** from the start (it needs the display and kitty's
   sockets):

   ```
   python3 .claude/skills/tui-screenshot/screenshot.py [TARGET] --out DIR --shot 4 --shot 8 --key 6:v
   ```

   - `TARGET`: what to play (a file, folder, playlist or URL). Leave it out to
     start idle. For a video, make a clip with ffmpeg. It needs an audio
     track: the player runs `--no-video`, and a file with no audio makes it exit.
     `ffmpeg -f lavfi -i testsrc2=size=1280x720:rate=30:duration=40 -f lavfi -i anullsrc=r=48000:cl=stereo -t 40 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -shortest clip.mp4`
   - `--shot S`: a screenshot S seconds after start (repeatable; default 6).
     Allow about 2 s for the TUI to start and a video's first frame to come.
   - `--key AT:KEYS`: type KEYS at AT seconds (`4:v`, `2:down`; names: enter,
     esc, space, tab, up, down, left, right).
   - `--cols`, `--rows`: window size in cells (default 120×34; the wide
     layout, with the art panel, needs 80 or more columns).
   - `--config JSON`: the TUI's config.json for this run, e.g. `'{"video":"off"}'`.
   - `--out DIR`: where `shot-<S>s.png` and `shot-<S>s.txt` go. Use the
     scratchpad. The default is a new temp folder, and the script prints it.

   - `--for S`: run S seconds, then quit the TUI with q. No screenshot is
     taken unless `--shot` is also given.
   - `--trace`, `--profile` (needs `--for`), `--cpu`: record the TUI's timing
     trace, a CPU profile, and CPU use. To read them, see the
     `tui-kitty-test` skill.
   - `--env KEY=VALUE`: add to the TUI's environment.

   It prints JSON: the files it wrote, the lowest free memory it saw, and why it
   stopped early, if it did. Its exit status is 1 if any shot is missing.

3. Look at a PNG with Read, and give the user its full absolute path. To
   measure something (a picture's extent, lines between rows), load it with
   PIL. The screenshot includes kitty's title bar, about 37 px at the top.

## What it handles for you

- **Your state stays out of it.** `XDG_STATE_HOME`, `XDG_CONFIG_HOME` and
  `XDG_CACHE_HOME` point at a throwaway folder, so the run gets its own player,
  queue and cache.
- **Short socket paths.** That folder is under `$XDG_RUNTIME_DIR`. Unix socket
  paths are limited to 107 bytes, and under the long scratchpad path the
  player's IPC socket can't be created. The TUI then shows no position, no
  video and no track info, and gives no error.
- **The detached player.** The player is deliberately detached so it outlives
  the TUI. The script kills it, finding it by the throwaway folder in its
  arguments. Without this, a test player keeps looping its clip in the
  background, silent if the clip is silent.
- **Capturing the window.** Under Wayland, nothing outside the compositor can
  capture a window. The script runs kitty as an X11 client
  (`linux_display_server=x11`, through XWayland) and captures it by its title
  with ImageMagick's `import`.
- **Memory.** A watchdog kills everything if `MemAvailable` drops below
  2200 MB, and after `--timeout` (60 s). Run one instance at a time.

## Limits

- **Only kitty.** Ghostty and Rio aren't installed here.
- **The window pops up on the user's screen** for the length of the run. Say
  so before running it.
- **Local files only.** yt-dlp isn't on PATH inside the sandbox, so test
  YouTube only with the sandbox off and when the user expects network use.
- **Video frames move.** Two shots of a video never match pixel for pixel. To
  check the layout or the picture's extent, use a solid-colour clip
  (`color=white:size=1280x720`); faint lines or bars stand out against it.
