#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Fetch the one part of the receiver's source this repository does not store.

ESP-SDR uses Espressif's esp-dsp library (Apache-2.0) as a git submodule at
components/esp-dsp. The copy of ESP-SDR in firmware/sdr-xw keeps that
arrangement: esp-dsp is not stored here, and this script fetches exactly the
commit ESP-SDR pins (recorded in firmware/sdr-xw/upstream-files.json) into
firmware/sdr-xw/components/esp-dsp, which git ignores.

    python firmware/fetch_esp_dsp.py

Run it once before the first build of firmware/sdr-xw. It needs git and
network access to github.com, does nothing when the right commit is already
there, and refuses to touch a directory that holds something else.
"""
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
COPY = HERE / 'sdr-xw'
PATH = 'components/esp-dsp'


def git(*args, cwd=None):
    return subprocess.run(['git', *args], cwd=cwd, check=True, text=True, stdout=subprocess.PIPE).stdout.strip()


def main():
    pin = json.loads((COPY / 'upstream-files.json').read_text())['submodules'][PATH]
    url, commit = 'https://github.com/' + pin['repo'], pin['commit']
    target = COPY / PATH
    if (target / '.git').exists():
        have = git('rev-parse', 'HEAD', cwd=target)
        if have == commit:
            print(f'{PATH}: already at {commit[:7]}')
            return 0
        print(f'{PATH}: at {have[:7]}, moving to {commit[:7]}')
    elif target.exists() and any(target.iterdir()):
        print(f'{target} exists and is not a git checkout; move it away and run this again', file=sys.stderr)
        return 1
    else:
        target.mkdir(parents=True, exist_ok=True)
        git('init', '-q', cwd=target)
        git('remote', 'add', 'origin', url, cwd=target)
    git('fetch', '-q', '--depth', '1', 'origin', commit, cwd=target)
    git('checkout', '-q', '--detach', 'FETCH_HEAD', cwd=target)
    have = git('rev-parse', 'HEAD', cwd=target)
    if have != commit:
        print(f'{PATH}: fetched {have}, expected {commit}', file=sys.stderr)
        return 1
    print(f'{PATH}: {pin["repo"]} at {commit[:7]} ({pin["licence"]})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
