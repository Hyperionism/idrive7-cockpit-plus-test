#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
# The input is a disposable, patched LF checkout. Nothing here touches a vehicle.
set -euo pipefail
f=$(cd "$(dirname "$0")" && pwd)
root=$(realpath "${1:?patched checkout}")
node "$f/geometry.js" "$root"
cd "$root/native"
jobs=${JOBS:-6}
mkdir -p "${2:?absolute log directory}"
d=$(realpath "$2")
(
  cd cluster-render
  make -j"$jobs" build/host/{slots,dcsm2_port,compositor,service}_test > "$d/cr-build.txt" 2>&1
  for t in slots dcsm2_port compositor service; do
    timeout 120 build/host/${t}_test > "$d/cr-$t.txt" 2>&1
    echo "$t OK"
  done
)
cd waze-on-cluster
cp "$f/host_avb_stub.cpp" test/
python3 "$f/prepare-tests.py"
make -j"$jobs" -f Makefile -f "$f/host.mk" fusion > "$d/build.txt" 2>&1
truncate -s 1762560 build/host/synthetic.i420
for i in 0 1 2; do
  build/host/fusion_service_test -c waze-on-cluster.conf -s cockpit_gpu=$i bench-pack build/host/synthetic.i420
done > "$d/main.txt" 2>&1
if build/host/fusion_service_test -s tex_size=1640x720 bench-pack build/host/synthetic.i420 >>"$d/main.txt" 2>&1; then
  exit 1
else
  test $? = 2
fi
python3 "$f/service-test.py" "$d" | tee "$d/live.txt"
bad=0
for test in decoder keys guidance_hook atlas_scale video_producer video_producer:gpu map_feed:gpu map_feed fusion_mask fusion_e2e;do
  out="$d/${test/:/-}.txt";arg="";if [[ "$test" == *:gpu ]];then arg=gpu;fi
  EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1 timeout 210 build/host/${test%:*}_test $arg > "$out" 2>&1 || { bad=1; grep -E 'FAIL|assert|error|Aborted' "$out" |tail -6 || true; }
  echo "$test $(tail -1 "$out")"
done;exit $bad
