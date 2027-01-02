#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Apply the isolated Cockpit+ port to a disposable upstream checkout."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
REVISION = 'ddc197ce36797b23fd2aad4274e7a265913a4a4f'


def checked(path, expected):
    data = path.read_bytes().replace(b'\r\n', b'\n')
    if hashlib.sha256(data).hexdigest() != expected:
        raise SystemExit('Unexpected file: {} (need clean upstream {})'.format(path, REVISION))
    return data


def install(root):
    manifest = json.loads((HERE / 'manifest.json').read_text())
    if (root / '.git').exists():
        rev = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=root).decode().strip()
        if rev != REVISION:
            raise SystemExit('Expected upstream ' + REVISION)
    with TemporaryDirectory() as tmp:
        stage = Path(tmp)
        for name, (before, _) in manifest.items():
            target = root / name
            if target.resolve() != target or not target.is_file():
                raise SystemExit('Missing or linked path: ' + name)
            (stage / name).parent.mkdir(parents=True, exist_ok=True)
            (stage / name).write_bytes(checked(target, before))
        subprocess.run(['patch', '--silent', '--batch', '--forward', '--fuzz=0', '-p1'],
                       input=(HERE / 'port.patch').read_bytes().replace(b'\r\n', b'\n'),
                       cwd=stage, check=True)
        # Check the entire result before writing any source file.
        changes = {name: checked(stage / name, after) for name, (_, after) in manifest.items()}
        for name, data in changes.items():
            (root / name).write_bytes(data)
    print('Fusion port verified, {} files, upstream {}'.format(len(manifest), REVISION))


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('tree', type=Path)
    install(cli.parse_args().tree.resolve())
