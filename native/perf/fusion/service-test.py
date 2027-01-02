#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Exercise the real service loop, not just bench-pack and class methods."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time


def wait_for(file, proc):
    for _ in range(300):
        if proc.poll() is not None:
            raise RuntimeError('early exit {}'.format(proc.returncode))
        if file.exists() and file.stat().st_size:
            return
        time.sleep(.02)
    raise RuntimeError('timeout waiting for {}'.format(file))


def run(root, out, tmp):
    exe = root / 'build/host'
    (tmp / 'cmdline').write_text('hwvariant=HIGH\n')
    (tmp / 'cockpit-native-zoom').write_text('140\n')
    (tmp / 'cockpit-hud-junction').write_text('on=0\n')
    env = dict(os.environ, WOC_CMDLINE=str(tmp / 'cmdline'), WOC_VSOMEIP3=str(tmp / 'cmdline'),
               EGL_PLATFORM='surfaceless', LIBGL_ALWAYS_SOFTWARE='1')
    with (out / 'driver.txt').open('w') as log, (out / 'service.txt').open('w') as service_log:
        driver = subprocess.Popen([exe / 'fusion_e2e_test', '--driver'], cwd=tmp, env=env,
                                  stdout=log, stderr=subprocess.STDOUT)
        svc = None
        try:
            wait_for(tmp / 'driver.meta', driver)
            render, port = (tmp / 'driver.meta').read_text().split()
            args = [exe / 'fusion_service_test', '-c', root / 'waze-on-cluster.conf']
            for key, value in dict(fifo_path=tmp / 'video', map_state_file=tmp / 'state',
                                   features_file=tmp / 'features', log_file=tmp / 'log',
                                   socket_path=tmp / 'ctl', render_socket=render, drm_device='/dev/null',
                                   guidance=0, avb_stream='', carplay_group='', alt_screen_port=0,
                                   udp_port=port).items():
                args += ['-s', '{}={}'.format(key, value)]
            svc = subprocess.Popen(args, cwd=tmp, env=env, stdout=service_log, stderr=subprocess.STDOUT)
            with socket.socket(socket.AF_UNIX) as sock:
                sock.settimeout(2)
                for _ in range(250):
                    if svc.poll() is not None:
                        raise RuntimeError('unexpected service exit')
                    if (tmp / 'ctl').exists():
                        break
                    time.sleep(.01)
                sock.connect(str(tmp / 'ctl'))
                sock.sendall(b'{"cmd":"hud_filter","mode":"auto"}\n'
                             b'{"cmd":"hud","on":"1","hud_width_pct":"34","hud_w":"272","hud_h":"288",'
                             b'"hud_crop":"1","hud_zoom":"133","hud_anchor":"0",'
                             b'"hud_x":"144","hud_y":"4","hud_keep_shown":"0"}\n')
                replies = []
                sent_on = False
                sent_off = False
                start = time.monotonic()
                stop = start + 10.2
                with sock.makefile('r') as stream:
                    while time.monotonic() < stop:
                        line = stream.readline()
                        if not line:
                            raise RuntimeError('control connection closed')
                        msg = json.loads(line)
                        replies.append(msg)
                        elapsed = time.monotonic() - start
                        if not sent_on and elapsed >= 0.8:
                            sock.sendall(b'{"cmd":"cockpit_gpu","mode":"2"}\n')
                            sent_on = True
                        elif sent_on and not sent_off and elapsed >= 8.6:
                            sock.sendall(b'{"cmd":"cockpit_gpu","mode":"0"}\n')
                            sent_off = True
                (out / 'ctl.jsonl').write_text(''.join(json.dumps(x) + '\n' for x in replies))
                svc.terminate()
                if svc.wait(5) != 0:
                    raise RuntimeError('unclean service shutdown: {}'.format(svc.returncode))
            if driver.wait(12) != 0:
                raise RuntimeError('driver failed')
        finally:
            for proc in (svc, driver):
                if proc and proc.poll() is None:
                    proc.kill()
                    proc.wait()
    if not any(r.get('cockpit_gpu') == 0 and r.get('gpu_active') == 0 for r in replies[:5]):
        raise RuntimeError('service did not start with default cockpit_gpu=0')
    visible = [r for r in replies if r.get('state') == 'showing' and r.get('hud_state') == 'showing'
               and r.get('hud_filter') == 'auto' and r.get('cockpit_gpu') == 2
               and r.get('gpu_active') == 1 and r.get('gpu_frames', 0) > 0
               and r.get('copy_mode') == 'gpu_fusion' and r.get('hud_roi_sent', 0) > 0]
    for target in ('map', 'panel'):
        progress = [r['hud_roi_sent'] for r in visible if r['target'] == target]
        if len(progress) < 2 or progress[-1] <= progress[0]:
            raise RuntimeError('HUD stalled on ' + target)
        print(target, 'HUD sent', progress[0], 'to', progress[-1])
    if not any(r.get('cockpit_gpu') == 0 and r.get('gpu_active') == 0 for r in replies[-5:]):
        raise RuntimeError('runtime downgrade to cockpit_gpu=0 did not take effect')
    log = (out / 'service.txt').read_text()
    if 'stopped' not in log or not all(('pictures of ' + size + ' in the GPU') in log
                                       for size in ('1088x480', '1632x540')):
        raise RuntimeError('check GPU negotiation and shutdown in service.txt')
    print('PASS service loop, runtime 0->2->0 toggle, live HUD, native to FullView, clean stop')


if __name__ == '__main__':
    if os.getuid() == 0:
        sys.exit('Run host-only tests as an ordinary Linux user')
    with TemporaryDirectory(prefix='woc-service-') as folder:
        run(Path.cwd(), Path(sys.argv[1]).resolve(), Path(folder))
