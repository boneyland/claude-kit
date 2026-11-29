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
    a = ap.parse_args()

    if not shutil.which('kitty') or not shutil.which('import'):
        print('needs kitty and ImageMagick (import) on PATH', file=sys.stderr)
        return 2
    if not os.path.exists(a.app):
        print(f'{a.app} missing: run `npm run build` in {APP}', file=sys.stderr)
        return 2
    shots = sorted(a.shot or [6.0])
    keys = parse_keys(a.key)
    out = a.out or tempfile.mkdtemp(prefix='srt-shots-')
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

    try:
        events = [(t, 'shot', None) for t in shots] + [(t, 'key', k) for t, k in keys]
        events.sort(key=lambda e: e[0])
        for at, kind, value in events:
            while time.time() - start < at:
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
                time.sleep(0.1)
            if kind == 'key':
                remote('send-text', value)
                continue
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
    print(json.dumps({'out': out, 'shots': taken, 'lowestMemAvailableMB': low, 'stopped': killed or None}, indent=1))
    return 0 if taken and all(s['png'] for s in taken) and not killed else 1


if __name__ == '__main__':
    sys.exit(main())
