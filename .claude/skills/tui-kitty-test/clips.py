#!/usr/bin/env python3
"""Make test clips for stream-radio-tui's video, with ffmpeg.

  python3 clips.py KIND [KIND...] --out DIR [--seconds 40]

Kinds:
  scroll   text scrolling up smoothly, 720p 30 fps: judder shows at once (what
           a screen recording of a long page looks like)
  motion   ffmpeg's moving test pattern with a running counter, 720p 30 fps
  white    a white picture, 720p: lines between rows, bars, the picture's extent
  silent   a 720p video with no audio track (the player must not skip it)
  dvd      720x480 with 32:27 pixels, shown 16:9 (the shape from demux-par)
  tall     a 9:16 phone video (fitted in the box with bars)

Every clip but `silent` has a silent audio track: the player plays sound only,
and a file with no sound only plays through the hook in its script.
"""
import argparse
import os
import shutil
import subprocess
import sys

AUDIO = ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']


def video(kind: str, seconds: float) -> tuple[list[str], bool]:
    """The ffmpeg input for KIND, and whether it gets the silent audio track."""
    d = f'duration={seconds}'
    if kind == 'scroll':
        # tall striped page with row numbers, moving 4 px a frame
        page = f'color=white:size=1280x720:rate=30:{d},format=rgb24,' \
               "geq=r='if(lt(mod(Y+N*4\\,60)\\,4)\\,40\\,250)':g='if(lt(mod(Y+N*4\\,60)\\,4)\\,40\\,250)':b='if(lt(mod(X\\,320)\\,6)\\,90\\,255)'," \
               "drawtext=text='%{eif\\:n\\:d}':fontsize=64:x=40:y=h-mod(n*4\\,h+80):fontcolor=black"
        return ['-f', 'lavfi', '-i', page], True
    if kind == 'motion':
        return ['-f', 'lavfi', '-i', f'testsrc2=size=1280x720:rate=30:{d}'], True
    if kind == 'white':
        return ['-f', 'lavfi', '-i', f'color=white:size=1280x720:rate=30:{d}'], True
    if kind == 'silent':
        return ['-f', 'lavfi', '-i', f'testsrc2=size=1280x720:rate=30:{d}'], False
    if kind == 'dvd':
        return ['-f', 'lavfi', '-i', f'testsrc2=size=720x480:rate=30:{d},setsar=32/27'], True
    if kind == 'tall':
        return ['-f', 'lavfi', '-i', f'testsrc2=size=720x1280:rate=30:{d}'], True
    raise SystemExit(f'unknown kind {kind}; see --help')


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('kinds', nargs='+')
    ap.add_argument('--out', required=True, help='folder for KIND.mp4 (use the scratchpad)')
    ap.add_argument('--seconds', type=float, default=40)
    a = ap.parse_args()
    if not shutil.which('ffmpeg'):
        print('needs ffmpeg', file=sys.stderr)
        return 2
    os.makedirs(a.out, exist_ok=True)
    made = []
    for kind in a.kinds:
        src, sound = video(kind, a.seconds)
        path = os.path.join(a.out, f'{kind}.mp4')
        cmd = ['ffmpeg', '-loglevel', 'error', '-y', *src, *(AUDIO if sound else []), '-t', str(a.seconds),
               '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', *(['-c:a', 'aac', '-shortest'] if sound else []), path]
        subprocess.run(cmd, check=True)
        made.append(path)
    print('\n'.join(made))
    return 0


if __name__ == '__main__':
    sys.exit(main())
