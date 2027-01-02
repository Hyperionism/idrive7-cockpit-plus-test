# Fixed-source iDrive 7 GPU candidate

This isolated port uses robertnisipeanu/idrive-apps at
`ddc197ce36797b23fd2aad4274e7a265913a4a4f` (upstream #481 and #484).
Starting with `v0.10.15`, `native/fullview-patch.js` delegates `ddc197c` builds to
`native/perf/fusion/install.py`, producing bumped suite versions (`cluster-render 2.9.16`,
`waze-on-cluster 2.9.22`, `robertn_waze_cluster 2.9.1`) with `cockpit_gpu=0` default.

## Reproduce locally

Use two fresh Linux checkouts of that revision with LF endings, including
service units, fixtures and headers. Use Python 3.8+, GNU patch, Node,
the upstream host build dependencies and Mesa surfaceless EGL. Run as a
non-root user in a disposable development environment with no vehicle services. From the
Cockpit+ root, pass absolute paths without spaces. Keep the normal
fullview-patch.js and the other perf overlays off both trees.

```sh
f=native/perf/fusion
python3 "$f/install.py" "$tree"
bash "$f/verify.sh" "$tree" "$logs"
python3 "$f/install.py" "$plain"
make -C "$plain/native/cluster-render" -j6 test-cpp RUN_JOBS=2
make -C "$plain/native/waze-on-cluster" -j6 test-cpp RUN_JOBS=2
```

The installer verifies SHA-256 before and after applying zero-context hunks
in temporary storage. Use a disposable checkout. The host harness compiles
with COCKPIT_FUSION_TEST to use local zoom and junction files. Run the full
tests and target builds in the second tree to keep object files separate.
geometry.js exercises the patch daemon and CarPlay planner under Node 8.16.2.
The upstream patchd test fixtures require a newer host Node for recursive mkdir.

## Operation and recovery

* Fixed 1632×720, 207×92 mm, safe area 560×500 at 536,110. No layout switch
  is sent to the phone for this source. No second H.264 decoder.
* In the candidate waze-on-cluster.conf only, cockpit_gpu=0 keeps the libva
  CPU atlas route. Mode 1 allows an instrument-only GPU PictureSet.
  Mode 2 also requests an independent original-scale even HUD rectangle at
  hud_fps when needed. Cropping and scaling the instrument view never
  changes the HUD input. Preserve 2-bit rounding and the two FullView masks.
  Sharing pixels requires CPU output. Only the supported fixed geometry
  participates in fusion. No extra frames are requested for a hidden HUD.
* A geometry change invalidates older HUD results. Stock navigation removes
  both feeds. A rejected renderer import disables GPU pictures for the session.
  Failed optional VA export, primary scaling or auxiliary VPP can use a CPU atlas.
  Genuine decoder errors retain the service failure path. If libva itself is
  unavailable, use the previous matched MFX build. Mode 0 still requires libva.
* The test uses real UDP, producer/renderer code, Unix descriptors and an
  offscreen GL context with simulated VA surfaces and an AVB stub. It covers
  a separate live service process with a real control socket, clean SIGTERM,
the full and native viewports, OEM interruptions, stationary recrop, junction,
  a non-mappable buffer and return to CPU. It cannot establish MGU driver
  support, optical quality, thermals, RSS, bus load or on-road frame cadence.

Before enabling a build, compare the previous MFX pair, mode 0, mode 1
and mode 2 on the same source, target rates and upload budget. Check ID7 DMA-BUF
import, long sessions, sleep/wake, changing sources, the existing Android Auto
path and the matching renderer, companion, upgrade and rollback set.
