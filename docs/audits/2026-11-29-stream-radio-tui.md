# Audit: stream-radio-tui

- Date: 2026-11-29
- Commit: 2abd0bd
- Components: stream-radio-tui (8256)
- Checklists: correctness, security, efficiency, consistency, cleanups, docs-drift, repo-rules
- Audited by: 1 subagent
- Findings: 10 (0 security, 2 bug, 3 drift, 5 cleanup); 0 dropped at verify

## Bug

### 1. The TUI doesn't see `youtube.com/embed/ID` as a YouTube video; the core does
- Where: `apps/stream-radio-tui/src/media/art.ts:21`
- Area: consistency #1
- What: `youtubeId` matches `watch?…v=`, `/shorts/`, `/live/` and `youtu.be/` only. The core's `videoOf` (`plugins/stream-radio/core/expand.ts:229`) also takes `/embed/ID` on youtube.com. The TUI uses `youtubeId` to decide whether there's a thumbnail (`art.ts:47`) and whether something is a YouTube video (`ui/Video.tsx`, `useVideoTrack`).
- Fails when: you play `https://www.youtube.com/embed/<id>`. `artSources` returns `[]`, so the ♪ placeholder shows instead of the thumbnail. `useVideoTrack` falls back to the player's track list, which has only the sound (`--ytdl-format=bestaudio/best`, `player.ts:917`), so no video shows. The same video as a `watch?v=` link gets both. (The core's own comment above `videoOf` also leaves out `/embed/`.)
- Verdict: confirmed
- Seen before: new

### 2. A yt-dlp lookup still running keeps the TUI's process alive after q
- Where: `apps/stream-radio-tui/src/media/video.ts:194`
- Area: correctness #8
- What: `lookUp` spawns yt-dlp without `detached` and doesn't track it in `running`. Its 60 s `setTimeout` isn't unref'd, so `killDecoders()` doesn't stop it. After q, `main()` returns (`main.tsx:93-95`) without calling `process.exit`. Node then waits for the child's pipe and the timer to finish.
- Fails when: you press q while `yt-dlp -J` is still running. Since `2abd0bd`, that happens only when the player's own answer is missing or unusable (an mpv before 0.38, a failed lookup). The screen goes back to normal, but the shell prompt returns only when yt-dlp exits: seconds later, up to 60 s. On the timeout, SIGKILL reaches yt-dlp itself but not its deno child.
- Verdict: confirmed
- Seen before: new

## Drift

### 3. The comment says a failed stream lookup is retried; the code keeps the failure
- Where: `apps/stream-radio-tui/src/media/video.ts:222`
- Area: docs-drift #1
- What: The comment says that if the lookup fails, "the next one looks it up again". `streamOf` keeps the promise that resolved to `null`, and `openStream`'s `check()` (line 295) forgets an entry only when the stream was found (`isDirect`).
- Fails when: one lookup fails, for example a network blip or the timeout. From then on, every seek of that video goes through mpv's ytdl, which runs yt-dlp again each time, until four other URLs push the entry out. That repeated yt-dlp is the cost the cache exists to avoid. Either the code or the comment needs to change.
- Verdict: confirmed
- Seen before: new

### 4. The `S` help line promises "as queued" on every tab; Files never reaches it
- Where: `apps/stream-radio-tui/src/help.ts:19`
- Area: docs-drift #2
- What: In `KEY_HELP` (every tab), `S` is "sort by the next field; after the last, as queued", and `README.md:56` says the same. `FILES_KEY_HELP` has no `S` line of its own. On Files, `sortNext` cycles through `FILES_SORTS` (`App.tsx:538`) and never reaches "as queued". Playlists has its own line (`help.ts:63`).
- Fails when: you press `?` on the Files tab. The only `S` line describes a step Files doesn't have.
- Verdict: confirmed
- Seen before: new

### 5. `goTo`'s comment says success returns ''; a YouTube playlist returns a message
- Where: `apps/stream-radio-tui/src/files/useFiles.ts:46`
- Area: docs-drift #1
- What: The contract says "'' when it became the root, else why not". The YouTube-playlist branch makes the playlist the root and returns `` `${n} videos in ${title}.` `` (line 264).
- Fails when: a caller follows the comment and treats non-'' as failure. Today the only caller (`App.tsx:655`) just shows the text, so nothing breaks yet.
- Verdict: confirmed
- Seen before: new

## Cleanup

### 6. `Text.tsx` copies the core's control-character filter
- Where: `apps/stream-radio-tui/src/ui/Text.tsx:8`
- Area: consistency #1
- What: `CONTROL` and `clean` are the same as `CONTROL` and `plain` in `plugins/stream-radio/core/nowplaying.ts:55-58`, which the TUI already imports from. They match today. Exporting `plain` would keep the sanitizer in one place.
- Fails when: one copy is tightened (say, to strip bidi controls) and the other isn't.
- Verdict: confirmed
- Seen before: new

### 7. `library/remember.ts` keeps its own copy of the sort fields
- Where: `apps/stream-radio-tui/src/library/remember.ts:14`
- Area: consistency #2
- What: `FIELDS` repeats the unexported `FIELDS` in `queue/sort.ts:4`. `loadSorts` uses it to decide which saved sorts are valid. Exporting it from `sort.ts` would keep them in step.
- Fails when: a field is added to `sort.ts` only. A playlist sorted by that field then loses its sort on every restart.
- Verdict: confirmed
- Seen before: new

### 8. `arrowAt` is exported but nothing uses it
- Where: `apps/stream-radio-tui/src/ui/FilesView.tsx:40`
- Area: cleanups #2
- What: Nothing imports it, tests included. A click anywhere on a folder row toggles it. It can be deleted.
- Fails when: n/a (dead code)
- Verdict: confirmed
- Seen before: new

### 9. `openDecoder` repeats `runMpv`'s background-spawn code
- Where: `apps/stream-radio-tui/src/media/video.ts:105`
- Area: cleanups #1
- What: It repeats `mpv-child.ts`'s `BACKGROUND_PRIORITY = 10`, the detached `--no-config` spawn, the `os.setPriority` try, and the process-group SIGKILL with a fallback. One helper exported from `mpv-child.ts` could serve both.
- Fails when: n/a
- Verdict: confirmed
- Seen before: new

### 10. The `Player` component carries the whole Add-to-playlist checklist inline
- Where: `apps/stream-radio-tui/src/ui/App.tsx:144`
- Area: cleanups #6
- What: `Player` is about 890 lines (88-982). The checklist (`checkRef`, `newNameRef`, open/close, `remark`, the mtime poll, `toggleRow`, `submitNewName`, `handleChecklist`, around lines 144 and 380-480) is self-contained. It could become a `useChecklist` hook, as `usePlaylistsTab` already is for the Playlists tab.
- Fails when: n/a
- Verdict: confirmed
- Seen before: new

## Not covered
- `apps/stream-radio-tui/test/**`: read only for intent. `app.test.tsx` (2875 lines), `queue-edit.test.ts` and `queue-store.test.ts` weren't read in full, so docs-drift #6 was checked only for the tests that were read.
- `apps/stream-radio-tui/package-lock.json`: generated, not read.
