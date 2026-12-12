// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Hyperionism (ID7 Cockpit+ Contributors)
//
// Clean-room native C++14 CID screen analysis core for BMW iDrive 7.
// Extracts transparent lane-guidance cutouts, structured BMW TurnDirection
// lane metadata (for Amap OEM native lane injection), and 3D photorealistic
// junction views from 1920x720 BGRA32 center display captures.

#ifndef COCKPIT_VISION_CORE_H
#define COCKPIT_VISION_CORE_H

#include <cstdint>
#include <string>
#include <vector>

namespace cockpit_vision {

struct RoiPct {
    float x = 0.0f;
    float y = 0.0f;
    float w = 0.0f;
    float h = 0.0f;
};

struct VisionConfig {
    // Calibrated defaults for 1920x720 (8:3) CarPlay Amap/Baidu layouts
    RoiPct laneUpper = {10.0f, 31.5f, 30.5f, 11.0f};
    RoiPct laneUpperShifted = {10.0f, 46.5f, 30.5f, 11.0f};   // +108px when top button bar pops out
    RoiPct laneLower = {10.0f, 66.0f, 30.5f, 10.5f};
    RoiPct laneDashboard = {71.0f, 26.0f, 22.0f, 11.0f};
    RoiPct junction3d = {8.5f, 24.0f, 33.5f, 51.0f};
    RoiPct junction3dDashboard = {68.5f, 11.5f, 30.5f, 48.0f}; // CarPlay Dashboard split-screen right tile
    bool laneEnabled = true;
    bool junctionEnabled = true;
};

struct ImageRgba {
    uint32_t w = 0;
    uint32_t h = 0;
    std::vector<uint8_t> rgba;
    uint64_t hash = 0;
};

struct ParsedLane {
    bool hi = false;
    std::vector<std::string> follows; // BMW TurnDirection enums
    std::vector<std::string> others;
};

struct LaneResult {
    bool active = false;
    std::string appName;              // "amap", "baidu", or "unknown"
    std::string roiName;
    ImageRgba img;
    std::vector<ParsedLane> lanes;
};

struct JunctionResult {
    bool active = false;
    std::string roiName;
    ImageRgba img;
};

enum class PixelFormat {
    RGB24,
    BGRA32
};

uint64_t fnv1a_64(const uint8_t *data, size_t len);

// Identify foreground CarPlay navigation app ("amap", "baidu", or "unknown").
std::string detectNavApp(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt);

// Detect whether the upper-left CarPlay guidance header card is present
// (supports Amap deep-navy, Baidu charcoal-black, and daylight light cards).
bool detectGuidanceHeader(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt);

// Segment transparent lane cutout into individual lanes and classify directions
// into BMW TurnDirection enum names for OEM native lane injection.
std::vector<ParsedLane> classifyLaneArrows(const ImageRgba &cutout, bool isDarkCard);

// Extract transparent RGBA lane cutout + structured lane list from configured ROIs.
bool extractLaneCutout(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                       const VisionConfig &cfg, LaneResult *out);

// Detect and bilinearly downscale 3D photorealistic junction view (320x280 RGBA),
// rejecting daylight pastel parks/water and supporting full-screen & split-screen.
bool extractJunction3d(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                       const VisionConfig &cfg, JunctionResult *out);

// Downscale full frame to 640x240 RGB24 for on-demand phone calibration preview.
void makePreviewRgb24(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                      uint32_t pw, uint32_t ph, std::vector<uint8_t> *outRgb);

// Stateful temporal debouncer (2-frame confirm on/off to eliminate flicker).
class VisionPipeline {
public:
    void reset();
    void processFrame(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                      const VisionConfig &cfg, bool wantLane, bool wantJunction,
                      LaneResult *laneOut, JunctionResult *juncOut);

private:
    int laneHitStreak_ = 0;
    int laneMissStreak_ = 0;
    bool laneCommitted_ = false;
    LaneResult lastLane_;

    int juncHitStreak_ = 0;
    int juncMissStreak_ = 0;
    bool juncCommitted_ = false;
    JunctionResult lastJunc_;
};

}  // namespace cockpit_vision

#endif
