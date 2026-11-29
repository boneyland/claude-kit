import { useEffect } from 'react'
import type { Host } from '@core/host'
import type { Song } from '@core/library'
import { checklistRows, toggleIn, type ChecklistRow } from '@core/library-actions'
import { createPlaylist, listMtime } from '@core/libraryFile'
import type { Action, Mode } from '../keys'
import { useRefState } from '../ui/hooks'
import { edit, type Line } from '../ui/lineEdit'
import type { Turns } from '../ui/turns'
import { POLL_MS } from './useLibrary'

// Add to playlist's checklist, open (or under its name prompt, for + New
// playlist…): the songs it was opened on, its rows, the row chosen, and the
// list row it opened from (a place in the tab's rows).
export type Check = { songs: readonly Song[]; rows: ChecklistRow[]; choice: number; at: number }

export type ChecklistUi = {
  mode(): Mode
  setMode(m: Mode): void
  // a playlist's file changed: what shows it reads it again
  libraryChanged(name: string): void
}

export type Checklist = {
  check: Check | undefined
  // the new playlist's name, being typed (mode name)
  newName: Line | undefined
  // opens on the songs `songsOf` finds, from list row `at`; with none, says why
  open(at: number, songsOf: () => Promise<{ songs: readonly Song[]; note: string; none: string }>): void
  close(): void
  // ticks or unticks row i; past the rows, + New playlist…
  toggleRow(i: number): void
  // the keys while it, or its name prompt, is open; false for one it leaves
  handle(a: Action): boolean
}

export function useChecklist(h: Host, { act, inTurn }: Turns, ui: ChecklistUi): Checklist {
  const [checkRef, setCheck] = useRefState<Check | undefined>(undefined)
  const [newNameRef, setNewName] = useRefState<Line | undefined>(undefined)

  // opened on a target's songs, its marks read from the list files
  const open: Checklist['open'] = (at, songsOf) =>
    act(() =>
      inTurn(async () => {
        const { songs, note, none } = await songsOf()
        if (!songs.length) return note || none
        const rows = await checklistRows(h, songs)
        // a key pressed meanwhile (a filter, another menu) keeps its mode
        if (ui.mode() !== 'list') return note
        setCheck({ songs, rows, choice: 0, at })
        ui.setMode('checklist')
        return note
      }),
    )
  const close = () => {
    setCheck(undefined)
    setNewName(undefined)
  }
  // The marks again, from the files as they are now; choice: the row to choose.
  const remark = async (songs: readonly Song[], choice?: (rows: ChecklistRow[]) => number) => {
    const rows = await checklistRows(h, songs)
    const c = checkRef.current
    if (!c || c.songs !== songs) return
    const at = choice ? choice(rows) : c.choice
    setCheck({ ...c, rows, choice: Math.max(0, Math.min(at, rows.length)) })
  }
  // While it is open its lists' files are looked at every POLL_MS; the
  // marks are read again when one moved (a list edited elsewhere).
  const checkSongs = checkRef.current?.songs
  useEffect(() => {
    if (!checkSongs) return
    let isLive = true
    let times = new Map<string, number>()
    const look = async (isBaseline: boolean) => {
      const c = checkRef.current
      if (!c || c.songs !== checkSongs) return
      const now = new Map(await Promise.all(c.rows.map(async r => [r.name, await listMtime(h, r.name)] as const)))
      const isMoved = [...now].some(([name, t]) => times.get(name) !== t)
      times = now
      if (isMoved && !isBaseline && isLive) await remark(checkSongs)
    }
    void look(true).catch(() => undefined)
    const timer = h.every(POLL_MS, () => void look(false).catch(() => undefined))
    return () => {
      isLive = false
      timer.cancel()
    }
  }, [checkSongs, h])
  const toggleRow = (i: number) => {
    const c = checkRef.current
    if (!c) return
    setCheck({ ...c, choice: i })
    const row = c.rows[i]
    if (!row) {
      // + New playlist…
      setNewName({ text: '', at: 0 })
      return ui.setMode('name')
    }
    act(() =>
      inTurn(async () => {
        const said = await toggleIn(h, row.name, c.songs)
        ui.libraryChanged(row.name)
        await remark(c.songs)
        return said
      }),
    )
  }
  const submitNewName = () => {
    const c = checkRef.current
    const name = (newNameRef.current?.text ?? '').trim()
    setNewName(undefined)
    ui.setMode(c ? 'checklist' : 'list')
    if (!c) return
    act(() =>
      inTurn(async () => {
        const said = await createPlaylist(h, name, c.songs)
        if (said) return said
        ui.libraryChanged(name)
        await remark(c.songs, rows => rows.findIndex(r => r.name === name))
        return `Made the playlist "${name}".`
      }),
    )
  }
  const handle = (a: Action): boolean => {
    const c = checkRef.current
    if (!c) return false
    if (ui.mode() === 'name') {
      const line = newNameRef.current
      if (!line) return false
      if (a.kind === 'lineEdit') setNewName(edit(line, a.edit))
      else if (a.kind === 'submit') submitNewName()
      else if (a.kind === 'cancel') {
        setNewName(undefined)
        ui.setMode('checklist')
      } else return false
      return true
    }
    const count = c.rows.length + 1
    switch (a.kind) {
      case 'up':
      case 'down':
        setCheck({ ...c, choice: (c.choice + (a.kind === 'up' ? -1 : 1) + count) % count })
        return true
      case 'submit':
        toggleRow(c.choice)
        return true
      case 'cancel':
        close()
        ui.setMode('list')
        return true
    }
    return false
  }
  return { check: checkRef.current, newName: newNameRef.current, open, close, toggleRow, handle }
}
