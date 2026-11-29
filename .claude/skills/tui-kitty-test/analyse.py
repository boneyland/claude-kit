#!/usr/bin/env python3
"""Read what a run of stream-radio-tui left: its timing trace, or a CPU profile.

  python3 analyse.py trace OUT/trace.jsonl [--skip 1.5]
  python3 analyse.py profile OUT/CPU....cpuprofile [--over 20]

trace: the video's frames (how many, frames skipped, how late each was shown
against its plan, the gaps between them), how long each decode took to give
its first frame, how the player clock's answers moved it, and Ink's redraws.
--skip leaves out the first seconds after each decode starts (catching up).

profile: the stretches the TUI's thread was busy (each one holds up
everything else, the video frames too), the long ones, and what was in them.
"""
import argparse
import collections
import json
import sys


def pct(values, f):
    v = sorted(values)
    return v[min(len(v) - 1, int((len(v) - 1) * f))] if v else float('nan')


def spread(values, unit='ms'):
    if not values:
        return 'none'
    return f'p50 {pct(values, .5):.1f}  p90 {pct(values, .9):.1f}  p99 {pct(values, .99):.1f}  max {max(values):.1f} {unit}'


def trace(path: str, skip: float) -> None:
    ev = [json.loads(line) for line in open(path) if line.strip()]
    by = collections.defaultdict(list)
    for e in ev:
        by[e['k']].append(e)
    frames, opens = by['frame'], by['open']
    print(f'{path}: {len(ev)} events')
    if not frames:
        print('no video frames: was video on, the window 80+ columns wide, the terminal kitty?')
    else:
        fps = frames[0]['fps']
        # frames from a decode's first `skip` seconds are left out
        steady = [f for f in frames if (f['idx'] / f['fps']) >= skip]
        span = (steady[-1]['at'] - steady[0]['at']) / 1000 if len(steady) > 1 else 0
        steps = collections.Counter()
        gaps = []
        for a, b in zip(steady, steady[1:]):
            if a['start'] != b['start']:
                continue
            steps[b['idx'] - a['idx']] += 1
            gaps.append(b['at'] - a['at'])
        skipped = sum((k - 1) * n for k, n in steps.items() if k > 1)
        late = [f['lateMs'] for f in steady]
        frame_ms = 1000 / fps
        print(f'\nVIDEO  {len(frames)} frames at {fps} fps; {len(steady)} steady over {span:.1f} s')
        print(f'  frames skipped: {skipped}' + (f'  ({skipped / span:.2f}/s)' if span else '') + f'   steps between frames: {dict(sorted(steps.items()))}')
        print(f'  shown later than planned: {spread(late)}')
        print(f'  later than 8 ms: {sum(x > 8 for x in late)}, than a frame ({frame_ms:.0f} ms): {sum(x > frame_ms for x in late)}')
        print(f'  gap between frames: {spread(gaps)}  (ideal {frame_ms:.1f})')
        lag = [(f['pos'] - (f['start'] + f['idx'] / f['fps'])) * 1000 for f in steady]
        print(f'  picture behind the player clock: {spread(lag)}')
    if opens:
        firsts = [f['tookMs'] for f in by['first']]
        print(f'\nDECODES  {len(opens)} started (at {", ".join(f"{o["start"]:.2f}" for o in opens[:8])}{"…" if len(opens) > 8 else ""} s)')
        print(f'  first frame after: {", ".join(f"{t} ms" for t in firsts[:8]) or "never"}   leads used: {", ".join(f"{o["lead"]:.2f}" for o in opens[:8])} s')
    clocks = [c['diffMs'] for c in by['clock'] if c.get('diffMs') is not None]
    if clocks:
        print(f'\nCLOCK  {len(by["clock"])} answers; difference from where the clock had got to: {spread([abs(c) for c in clocks])}')
        print(f'  first ones: {" ".join(f"{c:+.0f}" for c in clocks[:20])}')
    writes = by['write']
    if writes:
        span = (writes[-1]['at'] - writes[0]['at']) / 1000 or 1
        print(f'\nREDRAWS  {len(writes)} Ink writes ({len(writes) / span:.1f}/s), {spread([w["bytes"] / 1024 for w in writes], "KiB")}')
        if frames:
            # a late frame right after a redraw points at the redraw
            wat = [w['at'] for w in writes]
            lates = [f for f in frames if f['lateMs'] > 8]
            near = sum(1 for f in lates if any(0 <= f['at'] - t <= 60 for t in wat))
            print(f'  late frames (>8 ms) within 60 ms after a redraw: {near} of {len(lates)}')


def profile(path: str, over: float) -> None:
    p = json.load(open(path))
    nodes = {n['id']: n for n in p['nodes']}
    parent = {c: n['id'] for n in p['nodes'] for c in n.get('children', [])}

    def name(nid):
        cf = nodes[nid]['callFrame']
        return f"{cf['functionName'] or '(anon)'}:{cf['lineNumber']}"

    runs, cur, t = [], None, 0
    for s, d in zip(p['samples'], p['timeDeltas']):
        t += d
        if nodes[s]['callFrame']['functionName'] == '(idle)':
            if cur:
                runs.append(cur)
                cur = None
            continue
        if not cur:
            cur = {'at': t / 1e6, 'ms': 0.0, 'self': collections.Counter(), 'incl': collections.Counter()}
        cur['ms'] += d / 1000
        cur['self'][name(s)] += d / 1000
        seen, x = set(), s
        while x is not None:
            k = name(x)
            if k not in seen:
                cur['incl'][k] += d / 1000
                seen.add(k)
            x = parent.get(x)
    total = t / 1000
    busy = sum(r['ms'] for r in runs)
    print(f'{path}: {total / 1000:.1f} s, busy {busy / total * 100:.0f}% (the rest idle)')
    steady = [r for r in runs if r['at'] > 3]  # past start-up
    print(f'busy stretches after 3 s: {len(steady)}; {spread([r["ms"] for r in steady])}')
    long = [r for r in steady if r['ms'] > over]
    print(f'longer than {over:g} ms: {len(long)}')
    for r in sorted(long, key=lambda r: -r['ms'])[:10]:
        print(f'  {r["ms"]:5.0f} ms at {r["at"]:5.1f} s: ' + ', '.join(f'{k} {v:.0f}' for k, v in r['self'].most_common(4)))
    if long:
        s, i = collections.Counter(), collections.Counter()
        for r in long:
            s.update(r['self'])
            i.update(r['incl'])
        print(f'\nin those, by own time (names are the bundle\'s; line = line in dist/stream-radio-tui.mjs):')
        for k, v in s.most_common(12):
            print(f'  {v:6.1f} ms  {k}')
        print('by time including what they called:')
        for k, v in i.most_common(25):
            print(f'  {v:6.1f} ms  {k}')


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='what', required=True)
    t = sub.add_parser('trace')
    t.add_argument('file')
    t.add_argument('--skip', type=float, default=1.5, help='seconds after each decode starts to leave out')
    pr = sub.add_parser('profile')
    pr.add_argument('file')
    pr.add_argument('--over', type=float, default=20, help='a busy stretch longer than this many ms is listed')
    a = ap.parse_args()
    if a.what == 'trace':
        trace(a.file, a.skip)
    else:
        profile(a.file, a.over)
    return 0


if __name__ == '__main__':
    sys.exit(main())
