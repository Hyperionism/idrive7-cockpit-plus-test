#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-only
set -euo pipefail
bench=$(cd "$(dirname "$0")" && pwd)
native=$(cd "${1:?pass the patched experiment tree}/native" && pwd)
cr=$native/cluster-render
w=$native/waze-on-cluster
case "${2:?choose tiles, gpu, or vpp}" in
tiles)
    cd "$cr"
    make -s -j4 -f Makefile -f "$bench/tiles/bench.mk" BENCH="$bench/tiles" build/host/compositor_test bench
    build/host/compositor_test
    build/host/tile_replay
    ;;
gpu)
    cd "$w"
    make -s -j4 build/host/atlas_scale_test
    build/host/atlas_scale_test
    g++ -std=c++14 -O2 -DCOCKPIT_GPU_TEST -Isrc -I"$cr/kit" "$bench/gpu/replay.cpp" src/atlas_scale.cpp \
        "$cr/kit/yuv_atlas.cpp" "$cr/kit/dirty_tiles.cpp" -lpthread -ldl -o build/host/gpu_replay
    cd build/host
    COCKPIT_FORCE_CPU=1 ./gpu_replay cpu.bin 2>cpu.log
    EGL_PLATFORM=surfaceless ./gpu_replay gpu.bin 2>gpu.log
    grep "cockpit HUD GPU " gpu.log
    test "$(grep -c GPU_DAY_OK gpu.log)" = 320
    if grep -q GPU_DAY_OK cpu.log; then echo "CPU baseline used GPU" >&2; exit 1; fi
    test "$(wc -c <cpu.bin)" = 29564928
    cmp cpu.bin gpu.bin
    echo "CPU baseline vs 320 shader frames identical"
    ;;
vpp)
    cd "$w"
    make -s -j4 build/host/map_feed_test build/host/atlas_scale_test
    build/host/atlas_scale_test
    build/host/map_feed_test
    ;;
*) exit 2 ;;
esac
