import nodeFs from 'node:fs'

// Where Linux keeps POSIX shared memory: the object shm_open("/x") opens is
// the file /dev/shm/x, so plain file writes make one (no native addon).
export const SHM_DIR = '/dev/shm'

type Fs = Pick<typeof nodeFs, 'writeFileSync' | 'unlinkSync'>

// Video frames handed to the terminal through shared memory, one object per
// strip. The terminal unlinks each object it reads; one it never reads (a
// placement gone, a terminal that dropped the command) would stay in RAM, so
// only the newest `maxBytes` of them live: each new one unlinks the oldest
// past that. close() unlinks the rest.
export type ShmRing = { put(data: Uint8Array): string; close(): void }

export function shmRing(maxBytes: number, opts: { dir?: string; prefix?: string; fs?: Fs } = {}): ShmRing {
  const { dir = SHM_DIR, prefix = `srt-${process.pid}-`, fs = nodeFs } = opts
  const live: { name: string; size: number }[] = []
  let bytes = 0
  let n = 0
  const unlink = (name: string) => {
    try {
      fs.unlinkSync(`${dir}${name}`)
    } catch {
      // read and unlinked by the terminal already
    }
  }
  return {
    put(data) {
      const name = `/${prefix}${n++}`
      // readable by this user alone: frames can be anything on screen
      fs.writeFileSync(`${dir}${name}`, data, { mode: 0o600 })
      live.push({ name, size: data.length })
      bytes += data.length
      while (bytes > maxBytes && live.length > 1) {
        const old = live.shift()!
        bytes -= old.size
        unlink(old.name)
      }
      return name
    },
    close() {
      for (const { name } of live.splice(0)) unlink(name)
      bytes = 0
    },
  }
}

// A 1×1 RGB object for the startup probe to name, and its removal (the
// terminal unlinks it when it reads it; one that doesn't, or never answers,
// leaves it to this). undefined when there is no /dev/shm to write to: not
// Linux, or a sandbox.
export function probeObject(opts: { dir?: string; fs?: Fs } = {}): { name: string; remove(): void } | undefined {
  const { dir = SHM_DIR, fs = nodeFs } = opts
  const name = `/srt-${process.pid}-probe`
  try {
    fs.writeFileSync(`${dir}${name}`, new Uint8Array(3), { mode: 0o600 })
  } catch {
    return undefined
  }
  return {
    name,
    remove() {
      try {
        fs.unlinkSync(`${dir}${name}`)
      } catch {
        // the terminal read it
      }
    },
  }
}
