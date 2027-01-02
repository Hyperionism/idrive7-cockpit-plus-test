# Fullview performance experiments

For the separate #481/#484 fixed-source candidate use [fusion](fusion/README.md) on its own pinned checkout.

The three modules below are opt-in build overlays for the upstream revision pinned by the release workflow.
They do not change the default build, package versions or settings. Use a disposable LF checkout per variant.
Run the normal patch once, then choose one or more modules. The installer requires exact source matches.

```sh
node native/fullview-patch.js --idrive-apps "$tree"
node native/perf/install.js "$tree" tiles gpu vpp
bash native/perf/check.sh "$tree" tiles
bash native/perf/check.sh "$tree" vpp
bash native/perf/check.sh "$tree" gpu
```

Use Linux with the upstream host build dependencies. Run each comparison separately on an idle machine.
For GPU use a working surfaceless Mesa setup. On WSL with NVIDIA, prepend
`GALLIUM_DRIVER=d3d12 MESA_D3D12_DEFAULT_ADAPTER_NAME=NVIDIA` to the GPU test.
Check the renderer string. The harness permits software renderers for correctness testing.
The test writes two synthetic output files in the upstream host build directory.
Use a fresh checkout without the post-patch to return to stock.

## Tiles

Only 1632×720 fullview with map_updates=1 and always_packed=1 qualifies.
Compare against the same settings without this overlay. A failed shader or initial texture setup
keeps the block path. A failed update retains the displayed bank. The additional 6 MiB
accounting allowance is a reservation, not a measured heap delta. The host replay drives
the real VideoLayer and pacer with a fake Graph. It simulates 30 Hz for four seconds,
discards the first second and reports upload KiB/s (labelled KB/s), process and thread
CPU, accepted frames and sampled PSNR. The inverted scene is synthetic. Check target
shader support, seams, edge masks, RSS and latency before enabling. Small changes may cost more.

The MPL-2.0 video_tiles files and GPL-3.0-or-later upload, shader and fixture code derive from
Robert Nisipeanu's idrive-apps revision 085542038fc556f9a88926e41b01dd6223096a35.
The upload comparison uses the pinned kit's rounded byte differences. See individual notices.

## GPU

Only the smart daytime 3D path with two-bit quantization up to 288×288 tries the two-pass GLES filter.
CPU classification, corner coverage and fallback stay in place. Missing GL, errors or three consecutive
calls over 12 ms disable the worker's GPU path. The timed replay includes upload and readback.
The test-only COCKPIT_FORCE_CPU bypass is compiled with COCKPIT_GPU_TEST. Compare all 320 frames
byte for byte and verify the shader invocation count. The second 32 frames per size supply timing.
Do not project desktop timings onto the head unit.

## Solo HUD VPP

Enable hosted_vpp_scale=1 only in a test build. Require a live single HUD and stable geometry
for one second. A cluster, preview, junction, sport pause or frozen feed withdraws the request.
The decoder still processes full H.264 frames. Only the conversion output shrinks.
Short buffers pass through the filter and corners with generation checks. They do not increment
dual-output ROI counters. Host tests inject the scaled output and do not run Intel Media SDK.
Check actual VPP support, repeated size switches, CPU, peak RSS and label legibility on the target.
