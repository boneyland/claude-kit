#!/usr/bin/env python3
"""Screenshot stream-radio-tui in a real kitty window.

Runs the built TUI (apps/stream-radio-tui/dist) in a new kitty window under
XWayland, with its own throwaway state, config and cache, so the person's
queue, playlists and player are never touched. Takes PNG screenshots, and the
screen's text, at the times asked; can press keys in between. Cleans up
everything it started, the detached player included.

Needs the sandbox off (a display, kitty's sockets), kitty, ImageMagick's
`import`, and XWayland. See SKILL.md.
"""
import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
APP = os.path.join(REPO, 'apps', 'stream-radio-tui')
DIST = os.path.join(APP, 'dist', 'stream-radio-tui.mjs')
# Below this much free memory everything started is killed: this laptop
# freezes rather than OOM-kills (see ~/.claude/CLAUDE.md).
MEM_FLOOR_MB = 2200


def mem_available_mb() -> int:
    with open('/proc/meminfo') as f:
        for line in f:
            if line.startswith('MemAvailable:'):
                return int(line.split()[1]) // 1024
    return 1 << 30


class CpuSampler:
    """CPU use, four times a second, of kitty and everything under it (the TUI,
    its video decodes and their yt-dlp) and of the run's player (detached,
    found by the throwaway folder in its arguments) and its children. Named by
    what each is.

    A decode lives a moment when the video is sought, so a process is counted
    from 0 when it starts between samples, and when one has ended, what it used
    after the last sample is read from its parent's reaped-children time
    (cutime + cstime). A process that starts and ends between two samples is
    counted that way too, as `<parent>: ended child`."""

    INTERVAL = 0.25

    def __init__(self, kitty_pid: int, root: str):
        self.kitty, self.root = kitty_pid, root
        self.hz = os.sysconf('SC_CLK_TCK')
        # pid -> (name, ppid, own ticks, reaped-children ticks)
        self.last: dict[int, tuple[str, int, int, int]] = {}
        self.at = 0.0
        self.start = 0.0
        self.got: dict[str, list[float]] = {}
        self.ticks: dict[str, float] = {}
        self.series: list[dict] = []

    def _name(self, pid: int, cmd: str, chain: list[str]) -> str:
        exe = os.path.basename(cmd.split(' ')[0]) if cmd else '?'
        is_ytdl = 'yt-dlp' in cmd or 'youtube-dl' in cmd
        if pid == self.kitty:
            return 'kitty'
        if 'player' in chain:
            if self.root in cmd and exe.startswith('mpv'):
                return 'player (mpv)'
            return 'player: yt-dlp' if is_ytdl else f'player: {exe}'
        if '--o=-' in cmd:
            return 'video decode (mpv)'
        if 'decode' in chain:
            return 'video decode: yt-dlp' if is_ytdl else f'video decode: {exe}'
        if exe == 'node' or cmd.startswith('node'):
            return 'TUI (node)'
        return f'other: {exe}'

    def _procs(self) -> dict[int, tuple[str, int, int, int]]:
        stats: dict[int, tuple[int, int, int, str]] = {}
        for p in os.listdir('/proc'):
            if not p.isdigit():
                continue
            try:
                with open(f'/proc/{p}/stat') as f:
                    s = f.read()
                with open(f'/proc/{p}/cmdline', 'rb') as f:
                    cmd = f.read().replace(b'\0', b' ').decode(errors='replace').strip()
            except OSError:
                continue
            rest = s[s.rindex(')') + 2:].split()
            # ppid, utime+stime, cutime+cstime
            stats[int(p)] = (int(rest[1]), int(rest[11]) + int(rest[12]), int(rest[13]) + int(rest[14]), cmd)
        roots = {self.kitty: 'kitty'}
        for pid, (_, _, _, cmd) in stats.items():
            if self.root in cmd and os.path.basename(cmd.split(' ')[0]).startswith('mpv'):
                roots[pid] = 'player'
        # every process under a root, with the kinds of its ancestors
        kinds: dict[int, list[str]] = {pid: [k] for pid, k in roots.items()}
        changed = True
        while changed:
            changed = False
            for pid, (ppid, _, _, cmd) in stats.items():
                if ppid in kinds and pid not in kinds:
                    kinds[pid] = kinds[ppid] + (['decode'] if '--o=-' in cmd else [])
                    changed = True
        return {pid: (self._name(pid, stats[pid][3], chain), stats[pid][0], stats[pid][1], stats[pid][2]) for pid, chain in kinds.items()}

    def sample(self) -> None:
        now = time.time()
        if now - self.at < self.INTERVAL:
            return
        procs = self._procs()
        if self.at:
            per: dict[str, float] = {}

            def add(name: str, ticks: float) -> None:
                if ticks > 0:
                    per[name] = per.get(name, 0) + ticks

            gone = {pid: v for pid, v in self.last.items() if pid not in procs}
            for pid, (name, _, own, child) in procs.items():
                was = self.last.get(pid)
                if was is None:
                    add(name, own + child)  # started since the last sample
                    continue
                add(name, own - was[2])
                # children reaped since: what they used after they were last seen
                reaped = child - was[3]
                ended = [g for g in gone.values() if g[1] == pid]
                if reaped > 0:
                    rest = reaped - sum(g[2] + g[3] for g in ended)
                    kinds = {g[0] for g in ended}
                    add(kinds.pop() if len(kinds) == 1 else f'{name}: ended child', rest)
            secs = now - self.at
            for n, t in per.items():
                self.ticks[n] = self.ticks.get(n, 0) + t
                self.got.setdefault(n, []).append(t / self.hz / secs * 100)
            self.series.append({'t': round(now - self.start, 2), 'pct': {n: round(t / self.hz / secs * 100, 1) for n, t in per.items()}})
        else:
            self.start = now
        self.last = procs
        self.at = now

    def summary(self) -> dict[str, dict[str, float]]:
        out = {}
        for n, v in self.got.items():
            s = sorted(v)
            out[n] = {'median': round(s[len(s) // 2], 1), 'max': round(s[-1], 1), 'cpuSeconds': round(self.ticks[n] / self.hz, 2)}
        return out


def parse_keys(spec: list[str]) -> list[tuple[float, str]]:
    """'3:v' -> press v at 3 s. Names: enter, esc, space, tab, up, down, left, right."""
    names = {'enter': '\r', 'esc': '\x1b', 'space': ' ', 'tab': '\t', 'up': '\x1b[A', 'down': '\x1b[B', 'right': '\x1b[C', 'left': '\x1b[D'}
    out = []
    for item in spec:
        at, _, keys = item.partition(':')
        out.append((float(at), names.get(keys, keys)))
    return sorted(out)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('target', nargs='?', help='what the TUI plays: a file, folder, playlist or URL (none: it starts idle)')
    ap.add_argument('--out', default=None, help='folder for the PNGs and text (default: a new temp folder, printed)')
    ap.add_argument('--cols', type=int, default=120, help='window width in cells (wide layout from 80)')
    ap.add_argument('--rows', type=int, default=34, help='window height in cells')
    ap.add_argument('--shot', type=float, action='append', default=None, help='seconds after start to take a screenshot (repeatable; default 6)')
    ap.add_argument('--key', action='append', default=[], help='AT:KEYS, e.g. 4:v or 2:down (repeatable)')
    ap.add_argument('--config', default=None, help='JSON written as the TUI config.json (e.g. \'{"video":"off"}\')')
    ap.add_argument('--app', default=DIST, help='the TUI to run (default: the built dist; run npm run build first)')
    ap.add_argument('--timeout', type=float, default=60, help='kill everything after this many seconds')
    ap.add_argument('--for', dest='run_for', type=float, default=None, help='run this many seconds, then quit the TUI with q (no shot is taken unless --shot is given)')
    ap.add_argument('--trace', action='store_true', help='write the TUI\'s timing trace to OUT/trace.jsonl (STREAM_RADIO_TUI_TRACE; read it with tui-kitty-test/analyse.py)')
    ap.add_argument('--profile', action='store_true', help='write a CPU profile of the TUI to OUT/*.cpuprofile (needs --for: the profile is written as the TUI quits)')
    ap.add_argument('--cpu', action='store_true', help='sample the CPU use of kitty, the TUI, the player, the video decodes and their yt-dlp four times a second (OUT/cpu.jsonl, per sample)')
    ap.add_argument('--env', action='append', default=[], help='KEY=VALUE for the TUI\'s environment (repeatable)')
    a = ap.parse_args()
    if a.profile and a.run_for is None:
        ap.error('--profile needs --for')
    if a.run_for is not None:
        # room for the run, the 5 s wait for q to land, and a margin, so the
        # timeout doesn't cut the run short of its quit (and its profile)
        a.timeout = max(a.timeout, a.run_for + 15)

    if not shutil.which('kitty') or not shutil.which('import'):
        print('needs kitty and ImageMagick (import) on PATH', file=sys.stderr)
        return 2
    if not os.path.exists(a.app):
        print(f'{a.app} missing: run `npm run build` in {APP}', file=sys.stderr)
        return 2
    shots = sorted(a.shot or ([] if a.run_for is not None else [6.0]))
    keys = parse_keys(a.key)
    if a.run_for is not None:
        late = [f'--shot {t:g}' for t in shots if t >= a.run_for] + [f'--key {t:g}' for t, _ in keys if t >= a.run_for]
        if late:
            ap.error(f'{", ".join(late)}: at or after --for {a.run_for:g}, when the TUI has quit')
    out = os.path.abspath(a.out or tempfile.mkdtemp(prefix='srt-shots-'))
    os.makedirs(out, exist_ok=True)

    # Unix socket paths may be at most 107 bytes: mpv's IPC socket and kitty's
    # remote-control socket live under this root, so it must be short. The
    # runtime dir is; a scratchpad path usually is not.
    root = tempfile.mkdtemp(prefix='srt-', dir=os.environ.get('XDG_RUNTIME_DIR') or '/tmp')
    for d in ('state', 'config/stream-radio', 'cache'):
        os.makedirs(os.path.join(root, d), exist_ok=True)
    if a.config:
        with open(os.path.join(root, 'config/stream-radio/config.json'), 'w') as f:
            f.write(a.config)
    env = dict(os.environ, XDG_STATE_HOME=f'{root}/state', XDG_CONFIG_HOME=f'{root}/config', XDG_CACHE_HOME=f'{root}/cache')
    for kv in a.env:
        k, _, v = kv.partition('=')
        env[k] = v
    trace_file = os.path.join(out, 'trace.jsonl') if a.trace else None
    if trace_file:
        if os.path.exists(trace_file):
            os.remove(trace_file)
        env['STREAM_RADIO_TUI_TRACE'] = trace_file
    if a.profile:
        for f in os.listdir(out):
            if f.endswith('.cpuprofile'):
                os.remove(os.path.join(out, f))
        env['NODE_OPTIONS'] = (env.get('NODE_OPTIONS', '') + f' --cpu-prof --cpu-prof-dir="{out}" --cpu-prof-interval=250').strip()
    sock = f'{root}/k.sock'
    title = f'srt-shot-{os.getpid()}'
    cmd = [
        'kitty',
        # under Wayland nothing outside the compositor can capture a window;
        # an X11 kitty (XWayland) can be, by its title
        '-o', 'linux_display_server=x11',
        '-o', 'allow_remote_control=yes', '--listen-on', f'unix:{sock}',
        '-o', f'initial_window_width={a.cols}c', '-o', f'initial_window_height={a.rows}c',
        '-o', 'remember_window_size=no',
        '-T', title,
        'node', a.app, *([a.target] if a.target else []),
    ]
    kitty = subprocess.Popen(cmd, env=env, start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    start = time.time()
    taken: list[dict] = []
    low = 1 << 30
    killed = ''

    def remote(*args: str) -> subprocess.CompletedProcess:
        return subprocess.run(['kitty', '@', '--to', f'unix:{sock}', *args], capture_output=True, text=True, timeout=10)

    cpu = CpuSampler(kitty.pid, root) if a.cpu else None
    try:
        events = [(t, 'shot', None) for t in shots] + [(t, 'key', k) for t, k in keys]
        if a.run_for is not None:
            events.append((a.run_for, 'quit', None))
        events.sort(key=lambda e: (e[0], e[1] == 'quit'))
        for at, kind, value in events:
            while time.time() - start < at:
                if cpu:
                    cpu.sample()
                low = min(low, mem_available_mb())
                if low < MEM_FLOOR_MB:
                    killed = f'MemAvailable {low} MB'
                    raise TimeoutError
                if time.time() - start > a.timeout:
                    killed = 'timeout'
                    raise TimeoutError
                if kitty.poll() is not None:
                    killed = 'kitty exited early (the TUI quit or failed to start)'
                    raise TimeoutError
                if cpu:
                    cpu.sample()
                time.sleep(0.1)
            if kind == 'key':
                remote('send-text', value)
                continue
            if kind == 'quit':
                # q, then a moment for the TUI to exit and write its profile
                remote('send-text', 'q')
                deadline = time.time() + 5
                while kitty.poll() is None and time.time() < deadline:
                    time.sleep(0.1)
                break
            name = f'shot-{at:g}s'
            png = os.path.join(out, name + '.png')
            r = subprocess.run(['import', '-window', title, png], capture_output=True, text=True, timeout=20)
            text = remote('get-text').stdout
            with open(os.path.join(out, name + '.txt'), 'w') as f:
                f.write(text)
            taken.append({'at': at, 'png': png if r.returncode == 0 else None, 'error': r.stderr.strip()[:200] or None})
    except TimeoutError:
        pass
    finally:
        try:
            os.killpg(kitty.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        time.sleep(0.5)
        # The player is detached on purpose (it outlives the TUI): kill this
        # run's one, found by its throwaway folder in its arguments.
        ps = subprocess.run(['pgrep', '-f', root], capture_output=True, text=True).stdout.split()
        for pid in ps:
            try:
                os.kill(int(pid), signal.SIGKILL)
            except (ProcessLookupError, ValueError):
                pass
        shutil.rmtree(root, ignore_errors=True)
    report = {'out': out, 'shots': taken, 'lowestMemAvailableMB': low, 'stopped': killed or None}
    if trace_file:
        report['trace'] = trace_file if os.path.exists(trace_file) else None
    if a.profile:
        report['profiles'] = sorted(os.path.join(out, f) for f in os.listdir(out) if f.endswith('.cpuprofile'))
    if cpu:
        report['cpuPercent'] = cpu.summary()
        with open(os.path.join(out, 'cpu.jsonl'), 'w') as f:
            f.writelines(json.dumps(r) + '\n' for r in cpu.series)
        report['cpuSeries'] = os.path.join(out, 'cpu.jsonl')
    print(json.dumps(report, indent=1))
    shots_ok = all(s['png'] for s in taken) and (taken or a.run_for is not None)
    return 0 if shots_ok and not killed else 1


if __name__ == '__main__':
    sys.exit(main())
