// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Hyperionism (ID7 Cockpit+ Contributors)

#include "vision_core.h"

#include <algorithm>
#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <vector>

using namespace cockpit_vision;

namespace {

void fillRectBgra(std::vector<uint8_t> &img, int fw, int fh,
                  int x0, int y0, int x1, int y1,
                  uint8_t r, uint8_t g, uint8_t b) {
    x0 = std::max(0, x0); y0 = std::max(0, y0);
    x1 = std::min(fw, x1); y1 = std::min(fh, y1);
    for (int y = y0; y < y1; y++) {
        for (int x = x0; x < x1; x++) {
            const size_t o = ((size_t)y * fw + x) * 4;
            img[o] = b; img[o + 1] = g; img[o + 2] = r; img[o + 3] = 255;
        }
    }
}

void drawUpArrowBgra(std::vector<uint8_t> &img, int fw, int fh, int cx, int y0,
                     uint8_t r, uint8_t g, uint8_t b) {
    fillRectBgra(img, fw, fh, cx - 4, y0 + 14, cx + 4, y0 + 48, r, g, b);
    for (int row = 0; row < 14; row++) {
        const int hw = row + 2;
        fillRectBgra(img, fw, fh, cx - hw, y0 + row, cx + hw + 1, y0 + row + 1, r, g, b);
    }
}

void drawRightArrowBgra(std::vector<uint8_t> &img, int fw, int fh, int cx, int y0,
                        uint8_t r, uint8_t g, uint8_t b) {
    fillRectBgra(img, fw, fh, cx - 10, y0 + 14, cx - 2, y0 + 48, r, g, b);
    fillRectBgra(img, fw, fh, cx - 10, y0 + 10, cx + 14, y0 + 18, r, g, b);
    for (int col = 0; col < 10; col++) {
        const int hh = std::max(1, 10 - col);
        fillRectBgra(img, fw, fh, cx + 10 + col, y0 + 14 - hh, cx + 11 + col, y0 + 14 + hh, r, g, b);
    }
}

std::vector<uint8_t> makeNightAmapBgra(bool withLanes, bool withJunction3d, int yShift = 0) {
    const int fw = 1920, fh = 720;
    std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
    fillRectBgra(img, fw, fh, 0, 0, fw, fh, 18, 34, 46);
    fillRectBgra(img, fw, fh, 0, 0, 144, fh, 42, 46, 52);

    // Top-left Amap deep navy-black turn card
    fillRectBgra(img, fw, fh, 158, 14 + yShift, 810, 310 + yShift, 6, 10, 18);
    fillRectBgra(img, fw, fh, 200, 42 + yShift, 260, 130 + yShift, 250, 250, 250);
    fillRectBgra(img, fw, fh, 300, 56 + yShift, 520, 100 + yShift, 245, 245, 245);
    fillRectBgra(img, fw, fh, 200, 145 + yShift, 640, 178 + yShift, 230, 235, 240);

    // Thin horizontal separator highlight line (must be filtered out!)
    fillRectBgra(img, fw, fh, 195, 229 + yShift, 770, 230 + yShift, 120, 130, 145);

    if (withLanes) {
        // 4 centered lane arrows: 2 gray straight + 2 bright white right turns
        drawUpArrowBgra(img, fw, fh, 395, 240 + yShift, 96, 100, 108);
        drawUpArrowBgra(img, fw, fh, 455, 240 + yShift, 96, 100, 108);
        drawRightArrowBgra(img, fw, fh, 515, 240 + yShift, 255, 255, 255);
        drawRightArrowBgra(img, fw, fh, 575, 240 + yShift, 255, 255, 255);
    }

    if (withJunction3d) {
        for (int y = 184; y < 605; y++) {
            for (int x = 158; x < 806; x++) {
                uint8_t r, g, b;
                if (y < 300) {
                    r = (uint8_t)(24 + ((x * 3) & 31));
                    g = (uint8_t)(112 + ((y - 184) / 2));
                    b = (uint8_t)(205 - ((x / 8) & 31));
                    if (x > 260 && x < 700 && y > 210 && y < 275) {
                        r = 14; g = 148; b = 82;
                        if (((x + y) % 13) < 4) { r = 245; g = 248; b = 245; }
                    }
                } else {
                    const int dx = (x - 480);
                    r = (uint8_t)(52 + ((x * 7 + y * 3) % 45));
                    g = (uint8_t)(58 + ((y - 300) / 4));
                    b = (uint8_t)(72 + ((std::abs(dx) / 5) % 40));
                    if (std::abs(dx) < 35) { r = 20; g = 165; b = 235; }
                }
                const size_t o = ((size_t)y * fw + x) * 4;
                img[o] = b; img[o + 1] = g; img[o + 2] = r; img[o + 3] = 255;
            }
        }
    }
    return img;
}

std::vector<uint8_t> makeRhdSchematicAmapBgra() {
    const int fw = 1920, fh = 720;
    std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
    fillRectBgra(img, fw, fh, 0, 0, fw, fh, 226, 232, 236); // daylight map
    fillRectBgra(img, fw, fh, 1776, 0, fw, fh, 238, 240, 244); // RHD right CarPlay dock
    // RHD top-right Amap deep navy header (x=1112..1762, y=14..184)
    fillRectBgra(img, fw, fh, 1112, 14, 1762, 184, 12, 16, 28);
    fillRectBgra(img, fw, fh, 1150, 40, 1210, 120, 250, 250, 250);
    fillRectBgra(img, fw, fh, 1250, 50, 1500, 96, 248, 248, 248);
    fillRectBgra(img, fw, fh, 1180, 120, 1620, 158, 235, 240, 245);
    // Vector schematic junction: flat green grass + dark road + white lane borders + bright yellow arrow
    fillRectBgra(img, fw, fh, 1112, 184, 1762, 605, 108, 196, 115);
    fillRectBgra(img, fw, fh, 1370, 184, 1510, 605, 32, 34, 38);
    fillRectBgra(img, fw, fh, 1364, 184, 1370, 605, 245, 245, 245);
    fillRectBgra(img, fw, fh, 1510, 184, 1516, 605, 245, 245, 245);
    fillRectBgra(img, fw, fh, 1425, 195, 1455, 600, 252, 208, 20);
    // Bottom 1-lane bar inside the 3D junction card (y=605..696)
    fillRectBgra(img, fw, fh, 1112, 605, 1762, 696, 12, 16, 28);
    drawUpArrowBgra(img, fw, fh, 1437, 624, 255, 255, 255);
    return img;
}

}  // namespace

int main() {
    VisionConfig cfg;
    const int fw = 1920, fh = 720;

    // 1. Night Amap BGRA32 4-lane frame -> transparent cutout + structured 4 lanes (2 gray straight + 2 bright right)
    {
        auto img = makeNightAmapBgra(true, false, 0);
        assert(detectNavApp(img.data(), fw, fh, PixelFormat::BGRA32) == "amap");
        assert(detectGuidanceHeader(img.data(), fw, fh, PixelFormat::BGRA32));
        LaneResult lr;
        assert(extractLaneCutout(img.data(), fw, fh, PixelFormat::BGRA32, cfg, &lr));
        assert(lr.active && (lr.roiName == "laneCardBottom" || lr.roiName == "laneUpper") && lr.appName == "amap");
        assert(lr.img.rgba[3] == 0);
        assert(lr.lanes.size() == 4);
        assert(!lr.lanes[0].hi && !lr.lanes[1].hi);
        assert(lr.lanes[2].hi && lr.lanes[3].hi);
        JunctionResult jr;
        assert(!extractJunction3d(img.data(), fw, fh, PixelFormat::BGRA32, cfg, &jr));
    }

    // 2. Button-bar pushed-down (+108px) Amap lane bar detected via laneUpperShifted
    {
        auto shifted = makeNightAmapBgra(true, false, 108);
        LaneResult lr;
        assert(extractLaneCutout(shifted.data(), fw, fh, PixelFormat::BGRA32, cfg, &lr));
        assert(lr.active && (lr.roiName == "laneCardBottom" || lr.roiName == "laneUpperShifted"));
        auto regular = makeNightAmapBgra(true,false);
        VisionPipeline p;
        auto observe = [&](const std::vector<uint8_t> &frame) {
            p.processFrame(frame.data(),fw,fh,PixelFormat::BGRA32,cfg,true,false,&lr,nullptr,nullptr);
        };
        observe(regular); observe(regular);
        assert(lr.active);
        const float y = lr.box.y;
        observe(shifted);
        assert(lr.active && lr.box.y > y + 8);
        observe(regular);
        assert(lr.active && lr.box.y == y);
    }

    // 3. Left-aligned music lyric line inside lane ROI -> rejected by horizontal center check!
    {
        auto lyric = makeNightAmapBgra(false, false, 0);
        fillRectBgra(lyric, fw, fh, 200, 255, 340, 282, 230, 235, 240);
        LaneResult lr;
        assert(!extractLaneCutout(lyric.data(), fw, fh, PixelFormat::BGRA32, cfg, &lr));
    }

    // 4. Daylight flat map with pastel green park (R=173) & pastel blue water (R=170) -> NO 3D junction false positive!
    {
        std::vector<uint8_t> dayMap((size_t)fw * fh * 4, 255);
        fillRectBgra(dayMap, fw, fh, 0, 0, fw, fh, 238, 240, 242);
        fillRectBgra(dayMap, fw, fh, 160, 170, 500, 540, 173, 218, 168); // pastel park
        fillRectBgra(dayMap, fw, fh, 500, 170, 820, 540, 170, 208, 238); // pastel lake
        JunctionResult jr;
        assert(!extractJunction3d(dayMap.data(), fw, fh, PixelFormat::BGRA32, cfg, &jr));
    }

    // 5. 3D junction view + 2-frame debounce pipeline on BGRA32
    {
        auto jImg = makeNightAmapBgra(false, true, 0);
        auto plainImg = makeNightAmapBgra(true, false, 0);
        VisionPipeline pipe;
        LaneResult lr;
        JunctionResult jr;
        pipe.processFrame(jImg.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr, &jr);
        assert(!jr.active);
        pipe.processFrame(jImg.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr, &jr);
        assert(jr.active && (jr.roiName == "junctionAdaptive" || jr.roiName == "junction3d"));
        assert(jr.img.w == 320 && jr.img.h == 280);
        pipe.processFrame(plainImg.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr, &jr);
        assert(jr.active);
        pipe.processFrame(plainImg.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr, &jr);
        assert(!jr.active && lr.active);
    }

    // 6. Hong Kong RHD Amap schematic green-grass/yellow-arrow junction + bottom 1-lane bar
    {
        auto rhdImg = makeRhdSchematicAmapBgra();
        assert(detectCardSide(rhdImg.data(), fw, fh, PixelFormat::BGRA32) == 2);
        assert(detectNavApp(rhdImg.data(), fw, fh, PixelFormat::BGRA32) == "amap");
        JunctionResult jr;
        assert(extractJunction3d(rhdImg.data(), fw, fh, PixelFormat::BGRA32, cfg, &jr));
        assert(jr.active && (jr.roiName == "junctionAdaptive_rhd" || jr.roiName == "junction3d_rhd"));
        LaneResult lr;
        assert(extractLaneCutout(rhdImg.data(), fw, fh, PixelFormat::BGRA32, cfg, &lr, 2, nullptr, &jr));
        assert(lr.active && (lr.roiName == "laneSubJunction_rhd" || lr.roiName == "laneLower_rhd"));
        assert(lr.lanes.size() == 1 && lr.lanes[0].hi);
    }

    // 7. RHD 10.25" G20 night Amap regular guidance card (wide right Dock 86%..100%, card 57%..85%, 2 lanes at y=47%..55%)
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 18, 34, 46);
        fillRectBgra(img, fw, fh, 1650, 0, fw, fh, 232, 236, 240); // wide bright RHD CarPlay Dock (86%..100%)
        // RHD card: x=1094..1632 (57%..85%), y=16..406 (2.2%..56.4%)
        fillRectBgra(img, fw, fh, 1094, 16, 1632, 406, 10, 14, 24);
        fillRectBgra(img, fw, fh, 1130, 44, 1190, 128, 250, 250, 250);
        fillRectBgra(img, fw, fh, 1220, 56, 1520, 98, 245, 245, 245);
        fillRectBgra(img, fw, fh, 1140, 146, 1560, 182, 230, 235, 240);
        // 2 centered lane arrows inside card bottom (y=340..392)
        drawUpArrowBgra(img, fw, fh, 1326, 342, 255, 255, 255);
        drawRightArrowBgra(img, fw, fh, 1398, 342, 255, 255, 255);

        CardBox card = detectGuidanceCard(img.data(), fw, fh, PixelFormat::BGRA32);
        assert(card.valid && card.side == 2);
        assert(card.x1 <= 1648 && card.x0 >= 1080); // Must NOT clip into right Dock!
        LaneResult lr;
        assert(extractLaneCutout(img.data(), fw, fh, PixelFormat::BGRA32, cfg, &lr, card.side, &card, nullptr));
        assert(lr.active && lr.lanes.size() == 2);
    }

    // 8. RHD 10.25" night Amap 2D junction (wide right Dock 86%..100%, double-row dark header + green exit badge,
    //    nighttime TEAL/CYAN junction diagram + bottom single white lane arrow) in BOTH BGRA32 and RGB24!
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 14, 24, 34);
        fillRectBgra(img, fw, fh, 1650, 0, fw, fh, 230, 234, 238); // wide bright RHD Dock
        // Double-row dark header (y=16..230, shifted lower than 25.5%!) with green exit badge
        fillRectBgra(img, fw, fh, 1094, 16, 1632, 230, 10, 14, 24);
        fillRectBgra(img, fw, fh, 1130, 42, 1190, 120, 250, 250, 250);
        fillRectBgra(img, fw, fh, 1220, 50, 1460, 95, 245, 245, 245);
        fillRectBgra(img, fw, fh, 1130, 145, 1230, 195, 18, 152, 74); // green exit badge
        fillRectBgra(img, fw, fh, 1250, 152, 1580, 192, 235, 240, 245);
        // Nighttime TEAL/CYAN 2D junction diagram (y=230..608): RGB(28, 158, 152) where B ~ G!
        fillRectBgra(img, fw, fh, 1094, 230, 1632, 608, 28, 158, 152);
        fillRectBgra(img, fw, fh, 1295, 230, 1435, 608, 30, 34, 40);   // dark asphalt
        fillRectBgra(img, fw, fh, 1289, 230, 1295, 608, 245, 245, 245);
        fillRectBgra(img, fw, fh, 1435, 230, 1441, 608, 245, 245, 245);
        fillRectBgra(img, fw, fh, 1352, 242, 1378, 598, 252, 208, 20); // yellow route arrow
        // Bottom 1-lane bar (y=608..694)
        fillRectBgra(img, fw, fh, 1094, 608, 1632, 694, 10, 14, 24);
        drawUpArrowBgra(img, fw, fh, 1363, 626, 255, 255, 255);

        VisionPipeline pipe;
        LaneResult lr;
        JunctionResult jr;
        int side = 0;
        CardBox card;
        pipe.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr, &jr, &side, &card);
        pipe.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr, &jr, &side, &card);
        assert(side == 2 && card.valid);
        assert(jr.active && jr.img.w == 320 && jr.img.h == 280);
        assert(lr.active && lr.lanes.size() == 1 && lr.lanes[0].hi);

        // Convert to RGB24 and verify identical detection
        std::vector<uint8_t> rgb24((size_t)fw * fh * 3, 0);
        for (size_t i = 0; i < (size_t)fw * fh; i++) {
            rgb24[i * 3 + 0] = img[i * 4 + 2];
            rgb24[i * 3 + 1] = img[i * 4 + 1];
            rgb24[i * 3 + 2] = img[i * 4 + 0];
        }
        VisionPipeline pipeRgb;
        LaneResult lr2;
        JunctionResult jr2;
        int side2 = 0;
        pipeRgb.processFrame(rgb24.data(), fw, fh, PixelFormat::RGB24, cfg, true, true, &lr2, &jr2, &side2);
        pipeRgb.processFrame(rgb24.data(), fw, fh, PixelFormat::RGB24, cfg, true, true, &lr2, &jr2, &side2);
        assert(side2 == 2 && jr2.active && lr2.active && lr2.lanes.size() == 1);
    }

    // 9. 1440x540 RHD night Amap 2D junction with darker teal RGB(18, 114, 110) + 2px cyan seam at top of bottom 1-lane bar
    {
        const uint32_t fw9 = 1440, fh9 = 540;
        std::vector<uint8_t> img((size_t)fw9 * fh9 * 4, 255);
        fillRectBgra(img, fw9, fh9, 0, 0, fw9, fh9, 14, 24, 34);
        fillRectBgra(img, fw9, fh9, 1238, 0, fw9, fh9, 230, 234, 238); // wide bright RHD Dock
        // Double-row dark header (x=820..1224, y=12..172) with green exit badge
        fillRectBgra(img, fw9, fh9, 820, 12, 1224, 172, 10, 14, 24);
        fillRectBgra(img, fw9, fh9, 848, 32, 892, 90, 250, 250, 250);
        fillRectBgra(img, fw9, fh9, 915, 38, 1095, 72, 245, 245, 245);
        fillRectBgra(img, fw9, fh9, 848, 108, 922, 146, 18, 152, 74); // green exit badge
        fillRectBgra(img, fw9, fh9, 938, 114, 1185, 144, 235, 240, 245);
        // Darker night TEAL 2D junction diagram (y=172..456): RGB(18, 114, 110) where G~B < 120!
        fillRectBgra(img, fw9, fh9, 820, 172, 1224, 456, 18, 114, 110);
        fillRectBgra(img, fw9, fh9, 972, 172, 1076, 456, 30, 34, 40);   // dark asphalt
        fillRectBgra(img, fw9, fh9, 968, 172, 972, 456, 245, 245, 245);
        fillRectBgra(img, fw9, fh9, 1076, 172, 1080, 456, 245, 245, 245);
        fillRectBgra(img, fw9, fh9, 1014, 182, 1034, 448, 252, 208, 20); // yellow route arrow
        // Bottom 1-lane bar (y=456..522) with 2px teal seam at top (y=456..458)
        fillRectBgra(img, fw9, fh9, 820, 456, 1224, 522, 10, 14, 24);
        fillRectBgra(img, fw9, fh9, 820, 456, 1224, 458, 18, 114, 110);
        drawUpArrowBgra(img, fw9, fh9, 1022, 466, 255, 255, 255);

        VisionPipeline pipe9;
        LaneResult lr9;
        JunctionResult jr9;
        int side9 = 0;
        CardBox card9;
        pipe9.processFrame(img.data(), fw9, fh9, PixelFormat::BGRA32, cfg, true, true, &lr9, &jr9, &side9, &card9);
        pipe9.processFrame(img.data(), fw9, fh9, PixelFormat::BGRA32, cfg, true, true, &lr9, &jr9, &side9, &card9);
        assert(side9 == 2 && card9.valid);
        assert(jr9.active && jr9.img.w == 320 && jr9.img.h == 280);
        assert(lr9.active && lr9.lanes.size() == 1 && lr9.lanes[0].hi);
    }

    // 10. RHD 10.25" photorealistic nighttime 3D street-view junction WITHOUT any green/cyan cartoon grass
    //     (gray concrete overpass, streetlights, dark asphalt, white lane lines + bottom single lane bar)
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 14, 22, 34);        // flat night map background
        fillRectBgra(img, fw, fh, 1650, 0, fw, fh, 230, 234, 238); // wide bright RHD Dock
        // Header bar (x=1094..1632, y=16..180)
        fillRectBgra(img, fw, fh, 1094, 16, 1632, 180, 10, 14, 24);
        fillRectBgra(img, fw, fh, 1130, 42, 1190, 116, 250, 250, 250);
        fillRectBgra(img, fw, fh, 1220, 50, 1520, 96, 240, 244, 250);
        // Photorealistic neutral-gray / textured night street-view box (y=182..598, ZERO green/cyan pixels!)
        for (int y = 182; y < 598; y++) {
            for (int x = 1094; x < 1632; x++) {
                const bool upper = y < 340;
                const uint8_t stripe = (uint8_t)(((x / 8) % 2 == 0) ? 26 : 0);
                const uint8_t base = (uint8_t)(upper ? 72 : 44);
                const uint8_t lum = (uint8_t)(base + stripe + ((y / 12) % 3) * 14);
                const size_t o = ((size_t)y * fw + x) * 4;
                img[o + 0] = (uint8_t)(lum + 6);
                img[o + 1] = (uint8_t)(lum + 2);
                img[o + 2] = lum;
                img[o + 3] = 255;
            }
        }
        // Bridge deck & concrete pillars (neutral warm/cool grays, still zero cartoon green/cyan)
        fillRectBgra(img, fw, fh, 1160, 270, 1560, 320, 128, 124, 118);
        fillRectBgra(img, fw, fh, 1280, 320, 1440, 598, 56, 58, 62);
        fillRectBgra(img, fw, fh, 1348, 320, 1368, 598, 224, 212, 168);
        // Bottom 1-lane bar (y=600..692)
        fillRectBgra(img, fw, fh, 1094, 600, 1632, 692, 10, 14, 24);
        drawUpArrowBgra(img, fw, fh, 1363, 620, 255, 255, 255);

        VisionPipeline pipe10;
        LaneResult lr10;
        JunctionResult jr10;
        int side10 = 0;
        CardBox card10;
        pipe10.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr10, &jr10, &side10, &card10);
        pipe10.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr10, &jr10, &side10, &card10);
        assert(side10 == 2 && card10.valid);
        assert(jr10.active && jr10.img.w == 320 && jr10.img.h == 280);
        assert(lr10.active && lr10.lanes.size() == 1 && lr10.lanes[0].hi);

        // The toolbar pushes the same validated night junction down by 72px.
        auto shifted = img;
        fillRectBgra(shifted, fw, fh, 1094, 0, 1632, 144, 32, 40, 50);
        fillRectBgra(shifted, fw, fh, 1094, 144, 1632, 254, 10, 14, 24);
        fillRectBgra(shifted, fw, fh, 1130, 160, 1190, 218, 250, 250, 250);
        fillRectBgra(shifted, fw, fh, 1220, 168, 1520, 214, 240, 244, 250);
        for (int y = 254; y < fh; ++y)
            std::copy_n(img.data() + ((y-72)*fw+1094)*4, (1632-1094)*4,
                        shifted.data() + (y*fw+1094)*4);
        const float originalY = jr10.box.y;
        pipe10.processFrame(shifted.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr10, &jr10, &side10, &card10);
        assert(jr10.active && jr10.box.y > originalY + 5);
        pipe10.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr10, &jr10, &side10, &card10);
        assert(jr10.active && jr10.box.y == originalY);

        // A different diagram appearing below the toolbar still needs confirmation.
        for (int y = 254; y < 670; ++y)
            for (int x = 1094; x < 1632; ++x)
                for (int c = 0; c < 3; ++c)
                    shifted[(y * fw + x) * 4 + c] = 255 - shifted[(y * fw + x) * 4 + c];
        pipe10.processFrame(shifted.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr10, &jr10, &side10, &card10);
        assert(!jr10.active);
        pipe10.processFrame(shifted.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr10, &jr10, &side10, &card10);
        assert(jr10.active && jr10.box.y > originalY + 5);
    }

    // 11. RHD 10.25" daytime light-mode Amap turn card with short road text above lanes + bottom-left badge
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 232, 236, 240); // daylight map
        fillRectBgra(img, fw, fh, 1650, 0, fw, fh, 244, 246, 248); // bright RHD Dock
        // Daylight white turn card (x=1094..1632, y=16..270) with road text y=110..150 and dark gray/black lanes y=195..255
        fillRectBgra(img, fw, fh, 1094, 16, 1632, 270, 248, 250, 252);
        fillRectBgra(img, fw, fh, 1130, 38, 1190, 102, 24, 30, 38);   // dark arrow
        fillRectBgra(img, fw, fh, 1215, 44, 1420, 88, 20, 24, 32);    // distance
        fillRectBgra(img, fw, fh, 1130, 118, 1340, 152, 32, 36, 44);  // short road name above lane bar
        drawUpArrowBgra(img, fw, fh, 1332, 198, 24, 28, 36);          // dark straight lane arrow
        drawUpArrowBgra(img, fw, fh, 1398, 198, 178, 184, 192);       // gray inactive lane arrow
        // Realistic 26x26 daytime RHD Amap blue badge with inner white arrow cutout at x=104..130, y=658..684
        fillRectBgra(img, fw, fh, 104, 658, 130, 684, 28, 132, 245);
        fillRectBgra(img, fw, fh, 112, 665, 122, 677, 248, 250, 252);

        VisionPipeline pipe11;
        LaneResult lr11;
        JunctionResult jr11;
        int side11 = 0;
        pipe11.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr11, &jr11, &side11);
        pipe11.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr11, &jr11, &side11);
        assert(side11 == 2);
        assert(!jr11.active);
        assert(lr11.active && lr11.appName == "amap" && lr11.lanes.size() == 2);
    }

    // 12. Negative test: RHD normal turn card over textured live city map (NO 3D junction popup) must NOT false-trigger junction
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        // Textured live city map across entire screen (diagonal streets, blocks, green parks, blue water)
        for (int y = 0; y < fh; y++) {
            for (int x = 0; x < fw; x++) {
                const bool road = ((x + y) % 72 < 8) || ((x - y + 2048) % 96 < 6);
                const int cell = (x / 36 + y / 28) % 3;
                const uint8_t bR = road ? 205 : (cell == 0 ? 18 : (cell == 1 ? 132 : 34));
                const uint8_t bG = road ? 210 : (cell == 0 ? 26 : (cell == 1 ? 138 : 118));
                const uint8_t bB = road ? 216 : (cell == 0 ? 38 : (cell == 1 ? 148 : 158));
                const size_t o = ((size_t)y * fw + x) * 4;
                img[o + 0] = bB;
                img[o + 1] = bG;
                img[o + 2] = bR;
                img[o + 3] = 255;
            }
        }
        fillRectBgra(img, fw, fh, 1650, 0, fw, fh, 232, 236, 240); // RHD Dock
        // Normal dark turn card at top (y=16..270), NO junction box below
        fillRectBgra(img, fw, fh, 1094, 16, 1632, 270, 12, 16, 26);
        fillRectBgra(img, fw, fh, 1130, 40, 1190, 108, 250, 250, 250);
        fillRectBgra(img, fw, fh, 1220, 48, 1500, 92, 240, 244, 248);
        drawUpArrowBgra(img, fw, fh, 1340, 200, 255, 255, 255);

        VisionPipeline pipe12;
        LaneResult lr12;
        JunctionResult jr12;
        int side12 = 0;
        pipe12.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr12, &jr12, &side12);
        pipe12.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr12, &jr12, &side12);
        assert(side12 == 2);
        assert(!jr12.active);
    }

    // 13. RHD nighttime Amap with dark-blue night map + bright white labels on LEFT half -> MUST pick side=2 (RHD), NOT side=1!
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 22, 46, 72); // realistic dark-blue night map across entire screen
        // Bright white road/speed pill & labels on LEFT half (previously fooled left-first break!)
        fillRectBgra(img, fw, fh, 240, 60, 420, 102, 242, 246, 250);
        fillRectBgra(img, fw, fh, 260, 140, 480, 168, 220, 232, 242);
        // Bright RHD CarPlay Dock on far right (x=1774..1920)
        fillRectBgra(img, fw, fh, 1774, 0, fw, fh, 210, 216, 224);
        // Genuine RHD Amap deep-navy card (x=1110..1762, y=16..200) + green 2D junction + 1 bottom lane arrow
        fillRectBgra(img, fw, fh, 1110, 16, 1762, 190, 14, 26, 46);
        fillRectBgra(img, fw, fh, 1148, 42, 1205, 115, 252, 252, 252);
        fillRectBgra(img, fw, fh, 1240, 50, 1510, 96, 248, 248, 248);
        fillRectBgra(img, fw, fh, 1148, 130, 1245, 172, 22, 160, 78);
        fillRectBgra(img, fw, fh, 1260, 136, 1620, 170, 238, 242, 248);
        fillRectBgra(img, fw, fh, 1110, 190, 1762, 605, 108, 196, 115);
        fillRectBgra(img, fw, fh, 1365, 190, 1505, 605, 30, 32, 36);
        fillRectBgra(img, fw, fh, 1359, 190, 1365, 605, 245, 245, 245);
        fillRectBgra(img, fw, fh, 1505, 190, 1511, 605, 245, 245, 245);
        fillRectBgra(img, fw, fh, 1420, 200, 1450, 598, 252, 208, 20);
        fillRectBgra(img, fw, fh, 1110, 605, 1762, 694, 14, 26, 46);
        drawUpArrowBgra(img, fw, fh, 1436, 622, 255, 255, 255);

        VisionPipeline pipe13;
        LaneResult lr13;
        JunctionResult jr13;
        int side13 = 0;
        CardBox card13;
        pipe13.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr13, &jr13, &side13, &card13);
        pipe13.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr13, &jr13, &side13, &card13);
        assert(side13 == 2 && card13.valid);
        assert(jr13.active && jr13.img.w == 320 && jr13.img.h == 280);
        assert(lr13.active && lr13.lanes.size() == 1 && lr13.lanes[0].hi);
        pipe13.advanceTurn();
        pipe13.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr13, &jr13);
        assert(jr13.active && !lr13.active);
        pipe13.advanceTurn();
        std::fill(img.begin(), img.end(), 0);
        pipe13.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr13, &jr13);
        assert(!jr13.active && !lr13.active);
    }

    // 14. Negative test: Full-width dark BMW iDrive menu with multi-stroke text rows -> MUST reject card, lane & junction!
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 16, 18, 24);
        // Simulate 6 full-width menu rows with multi-stroke character blocks
        for (int row = 0; row < 6; row++) {
            const int y0 = 64 + row * 96;
            for (int ch = 0; ch < 12; ch++) {
                const int cx = 220 + ch * 34;
                fillRectBgra(img, fw, fh, cx, y0, cx + 22, y0 + 4, 232, 236, 240);
                fillRectBgra(img, fw, fh, cx, y0 + 12, cx + 22, y0 + 16, 232, 236, 240);
                fillRectBgra(img, fw, fh, cx, y0 + 24, cx + 22, y0 + 28, 232, 236, 240);
                fillRectBgra(img, fw, fh, cx, y0, cx + 4, y0 + 28, 232, 236, 240);
                fillRectBgra(img, fw, fh, cx + 9, y0, cx + 13, y0 + 28, 232, 236, 240);
                fillRectBgra(img, fw, fh, cx + 18, y0, cx + 22, y0 + 28, 232, 236, 240);
            }
        }
        CardBox card14 = detectGuidanceCard(img.data(), fw, fh, PixelFormat::BGRA32);
        assert(!card14.valid);
        LaneResult lr14;
        JunctionResult jr14;
        assert(!extractLaneCutout(img.data(), fw, fh, PixelFormat::BGRA32, cfg, &lr14, 0, nullptr, nullptr));
        assert(!extractJunction3d(img.data(), fw, fh, PixelFormat::BGRA32, cfg, &jr14, 0, nullptr));
    }

    // 15. Negative test: Centered multi-stroke Chinese text row inside dark card bottom -> MUST reject via run-complexity/skipRow!
    {
        auto txt = makeNightAmapBgra(false, false, 0);
        // Draw 10 dense character-like boxes centered in lane band (x=320..650, y=242..276)
        for (int ch = 0; ch < 10; ch++) {
            const int cx = 325 + ch * 32;
            fillRectBgra(txt, fw, fh, cx, 244, cx + 22, 248, 235, 240, 245);
            fillRectBgra(txt, fw, fh, cx, 256, cx + 22, 260, 235, 240, 245);
            fillRectBgra(txt, fw, fh, cx, 268, cx + 22, 272, 235, 240, 245);
            fillRectBgra(txt, fw, fh, cx, 244, cx + 3, 272, 235, 240, 245);
            fillRectBgra(txt, fw, fh, cx + 6, 244, cx + 9, 272, 235, 240, 245);
            fillRectBgra(txt, fw, fh, cx + 12, 244, cx + 15, 272, 235, 240, 245);
            fillRectBgra(txt, fw, fh, cx + 19, 244, cx + 22, 272, 235, 240, 245);
        }
        LaneResult lr15;
        assert(!extractLaneCutout(txt.data(), fw, fh, PixelFormat::BGRA32, cfg, &lr15));
    }

    // Sparse square road-name fragments can pass the old run-count check.
    {
        auto txt = makeNightAmapBgra(false, false, 0);
        for (int x=376; x<590; x+=45) {
            fillRectBgra(txt,fw,fh,x,242,x+32,246,240,240,240);
            for (int d : {0,28}) fillRectBgra(txt,fw,fh,x+d,242,x+d+4,278,240,240,240);
        }
        LaneResult result;
        assert(!extractLaneCutout(txt.data(),fw,fh,PixelFormat::BGRA32,cfg,&result));
    }

    // 16. Google Maps teal-green card RGB(1,97,99) + sub-bar RGB(1,67,69) -> MUST identify app="google" & skip both junction & lane!
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 224, 232, 236); // daytime map
        fillRectBgra(img, fw, fh, 1774, 0, fw, fh, 170, 178, 182); // RHD CarPlay Dock
        fillRectBgra(img, fw, fh, 1110, 14, 1762, 210, 1, 97, 99); // Google Maps teal-green top card
        fillRectBgra(img, fw, fh, 1150, 40, 1210, 110, 252, 252, 252);
        fillRectBgra(img, fw, fh, 1245, 48, 1480, 96, 252, 252, 252);
        fillRectBgra(img, fw, fh, 1110, 210, 1762, 294, 1, 67, 69); // Google Maps darker teal sub-bar
        drawUpArrowBgra(img, fw, fh, 1400, 224, 255, 255, 255);
        drawRightArrowBgra(img, fw, fh, 1470, 224, 160, 180, 180);

        VisionPipeline pipe16;
        LaneResult lr16;
        JunctionResult jr16;
        int side16 = 0;
        pipe16.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr16, &jr16, &side16);
        pipe16.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr16, &jr16, &side16);
        assert(side16 == 2);
        assert(lr16.appName == "google");
        assert(!jr16.active && !lr16.active);
    }

    // 17. Negative test: BMW iDrive Home screen with dark music tile + bright blue album cover on LEFT (NO CarPlay Dock!)
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 14, 18, 26); // dark BMW Home background (no CarPlay Dock)
        // Left music card tile with title + bright blue album cover
        fillRectBgra(img, fw, fh, 160, 40, 740, 200, 22, 26, 36);
        fillRectBgra(img, fw, fh, 200, 70, 560, 110, 240, 244, 248);
        fillRectBgra(img, fw, fh, 160, 200, 740, 600, 20, 130, 225); // bright blue album art
        fillRectBgra(img, fw, fh, 320, 260, 580, 520, 235, 245, 255);
        CardBox card17 = detectGuidanceCard(img.data(), fw, fh, PixelFormat::BGRA32);
        assert(!card17.valid);
        VisionPipeline pipe17;
        LaneResult lr17;
        JunctionResult jr17;
        pipe17.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr17, &jr17);
        pipe17.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr17, &jr17);
        assert(!jr17.active && !lr17.active);
    }

    // A CarPlay player (unlike BMW Home) still has the Dock. The textured
    // square itself passes the night-photo test. Require playback controls.
    for (bool mirror : {false,true}) {
        std::vector<uint8_t> img(fw*fh*4,255);
        auto block = [&](int x,int y,int w,int h,int r,int g,int b) {
            if (mirror) x=fw-x-w;
            fillRectBgra(img,fw,fh,x,y,x+w,y+h,r,g,b);
        };
        block(0,0,fw,fh,36,28,41);
        block(0,0,144,720,235,236,240);
        block(220,16,420,148,10,14,24);
        for (int q=0;q<8;q++) block(258+q*31,50,24,24,238,237,236);
        for (int x=0;x<420;x+=8) for (int y=0;y<420;y+=8) {
            const int l=65+((x/8+y/8)%4)*26;
            block(220+x,164+y,8,8,l,l+3,l+7);
        }
        VisionPipeline p; LaneResult l; JunctionResult j;
        auto feed=[&]() {p.processFrame(img.data(),fw,fh,PixelFormat::BGRA32,cfg,true,true,&l,&j);};
        feed(); feed(); assert(j.active);
        block(960,392,640,6,180,180,180);
        for(int k=0;k<3;++k) block(1110+145*k,468,46,44,239,239,239);
        feed(); assert(!j.active && j.media);
        feed(); assert(!j.active && !l.active);
    }

    // 18. UI-shifted RHD Amap 2D junction (top toolbar y=0..20%, header 20..32%, green junction 32..91%, bottom 1-lane 91..99%)
    {
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 226, 232, 238); // daytime map
        fillRectBgra(img, fw, fh, 1774, 0, fw, fh, 232, 236, 240); // RHD CarPlay Dock
        fillRectBgra(img, fw, fh, 1110, 144, 1762, 232, 14, 24, 44); // shifted header (20%..32.2%)
        fillRectBgra(img, fw, fh, 1148, 162, 1200, 214, 250, 250, 250);
        fillRectBgra(img, fw, fh, 1230, 168, 1520, 206, 245, 245, 245);
        // Shifted 2D green junction (y=232..654 -> 32.2%..90.8%)
        fillRectBgra(img, fw, fh, 1110, 232, 1762, 654, 108, 196, 115);
        fillRectBgra(img, fw, fh, 1365, 232, 1505, 654, 30, 32, 36);
        fillRectBgra(img, fw, fh, 1359, 232, 1365, 654, 245, 245, 245);
        fillRectBgra(img, fw, fh, 1505, 232, 1511, 654, 245, 245, 245);
        fillRectBgra(img, fw, fh, 1420, 242, 1450, 646, 252, 208, 20);
        // Shifted bottom 1-lane bar (y=654..714 -> 90.8%..99.2%)
        fillRectBgra(img, fw, fh, 1110, 654, 1762, 714, 12, 18, 34);
        drawUpArrowBgra(img, fw, fh, 1436, 660, 255, 255, 255);

        VisionPipeline pipe18;
        LaneResult lr18;
        JunctionResult jr18;
        int side18 = 0;
        pipe18.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr18, &jr18, &side18);
        pipe18.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &lr18, &jr18, &side18);
        assert(side18 == 2);
        assert(jr18.active && jr18.img.w == 320 && jr18.img.h == 280);
        assert(lr18.active && lr18.lanes.size() == 1);
    }

    // 19. The two grey right turns on the real four-lane display must
    // not acquire an extra straight branch. Exercise compound arrows too.
    {
        auto img = makeNightAmapBgra(false,false);
        for (int x : {395,455}) drawUpArrowBgra(img,fw,fh,x,240,255,255,255);
        for (int x : {515,575}) drawRightArrowBgra(img,fw,fh,x,240,85,90,96);
        LaneResult lanes;
        assert(extractLaneCutout(img.data(),fw,fh,PixelFormat::BGRA32,cfg,&lanes));
        assert(lanes.lanes.size() == 4);
        for (int i = 0; i < 2; ++i) {
            assert(lanes.lanes[i].follows == std::vector<std::string>{"STRAIGHT_ON"});
            assert(lanes.lanes[i+2].others == std::vector<std::string>{"RIGHT"});
            assert(lanes.lanes[i+2].follows.empty());
        }
        for (int dir : {-1,1}) {
            for (bool compound : {false,true}) {
                ImageRgba glyph;
                glyph.w = 80; glyph.h = 60;
                glyph.rgba.assign(80*60*4,0);
                drawRightArrowBgra(glyph.rgba,80,60,40,4,255,255,255);
                if (compound) drawUpArrowBgra(glyph.rgba,80,60,34,0,255,255,255);
                if (dir < 0) for (int y=0;y<60;++y) for (int x=0;x<40;++x)
                    for (int k=0;k<4;++k) std::swap(glyph.rgba[(y*80+x)*4+k],glyph.rgba[(y*80+79-x)*4+k]);
                auto parsed = classifyLaneArrows(glyph,true);
                assert(parsed.size() == 1);
                assert(parsed[0].follows.size() == (compound ? 2u : 1u));
                assert(parsed[0].follows.back() == (dir < 0 ? "LEFT" : "RIGHT"));
                if (compound) assert(parsed[0].follows.front() == "STRAIGHT_ON");
            }
        }
    }

    // White straight tip, grey turn branch. The brightest pixels on the
    // shared stem must not mark the whole compound arrow as recommended.
    {
        ImageRgba glyph;
        glyph.w=80; glyph.h=60;
        glyph.rgba.assign(80*60*4,0);
        drawRightArrowBgra(glyph.rgba,80,60,40,14,75,80,90);
        drawUpArrowBgra(glyph.rgba,80,60,34,0,255,255,255);
        const auto parsed = classifyLaneArrows(glyph,true);
        assert(parsed.size()==1);
        assert(parsed[0].follows == std::vector<std::string>{"STRAIGHT_ON"});
        assert(parsed[0].others == std::vector<std::string>{"RIGHT"});
    }

    // A turn-back has a second, downward-facing stem, unlike a normal turn.
    for (int dir : {-1, 1}) {
        ImageRgba glyph;
        glyph.w = 80; glyph.h = 60;
        glyph.rgba.assign(80*60*4,0);
        const int x = 40 + 24*dir;
        fillRectBgra(glyph.rgba,80,60,36,6,44,56,255,255,255);
        fillRectBgra(glyph.rgba,80,60,std::min(x,40),5,std::max(x,40),12,255,255,255);
        fillRectBgra(glyph.rgba,80,60,x-4,6,x+4,34,255,255,255);
        for (int k=0;k<10;++k)
            fillRectBgra(glyph.rgba,80,60,x-10+k,31+k,x+10-k,32+k,255,255,255);
        const auto turns = classifyLaneArrows(glyph,true);
        assert(turns.size()==1 && turns[0].follows.size()==1);
        assert(turns[0].follows[0] == (dir < 0 ? "UTURN_LEFT" : "UTURN_RIGHT"));
    }

    // Mirror each case. Keep a full-height reference arrow next to the grey turn.
    for (int dir : {-1, 1}) {
        const std::string turn = dir < 0 ? "LEFT" : "RIGHT";
        ImageRgba g;
        g.w = 144; g.h = 64;
        auto reset = [&]() {
            g.rgba.assign(144*64*4, 0);
            drawUpArrowBgra(g.rgba,144,64,120,4,255,255,255);
        };
        auto box = [&](int x, int y, int end, int bottom, int level) {
            const int a = 45 + dir*x, b = 45 + dir*end;
            fillRectBgra(g.rgba,144,64,std::min(a,b),y,std::max(a,b)+1,bottom,level,level,level);
        };
        for (int cut : {0, 8, 10, 12}) {
            reset();
            box(-4,14,4,52-cut,82);
            box(0,12,16,20,82);
            for (int k=0;k<13;++k) box(14+k,4+k,14+k,29-k,82);
            box(-1,32,1,33,255);
            auto lanes = classifyLaneArrows(g,true);
            assert(lanes.size()==2 && !lanes[0].hi && lanes[0].others==std::vector<std::string>{turn});
        }
        for (bool diagonal : {false,true}) for (int light=0;light<4;++light) {
            reset();
            const int side = (light & 1) ? 255 : 82, up = (light & 2) ? 255 : 82;
            if (diagonal) {
                for (int k=0;k<25;++k) box(k-3,28-k,k+3,34-k,side);
                for (int k=0;k<14;++k) box(13+k,4+k,27,5+k,side);
                box(-4,30,4,52,side);
                const auto simple = classifyLaneArrows(g,true);
                assert(simple.size()==2 && (simple[0].hi ? simple[0].follows : simple[0].others)
                    == std::vector<std::string>{"SLIGHT_"+turn});
            } else {
                box(0,14,26,20,side);
                box(22,15,30,34,side);
                for(int k=0;k<10;++k) box(16+k,33+k,36-k,34+k,side);
            }
            drawUpArrowBgra(g.rgba,144,64,45,4,up,up,up);
            const auto lanes = classifyLaneArrows(g,true);
            assert(lanes.size()==2 && lanes[0].hi==(light!=0));
            std::vector<std::string> yes,no;
            ((light & 2) ? yes : no).push_back("STRAIGHT_ON");
            ((light & 1) ? yes : no).push_back((diagonal ? "SLIGHT_" : "UTURN_")+turn);
            assert(lanes[0].follows==yes && lanes[0].others==no);
        }
    }

    // 20. Dashboard: the badge stays on the left of the map. Only the
    // card position mirrors, and a bright half-map never becomes a junction.
    for (bool rhd : {false,true}) {
        std::vector<uint8_t> img((size_t)fw*fh*4,255);
        const int tile = rhd ? 0 : 1200;
        const int badge = rhd ? 760 : 178;
        fillRectBgra(img,fw,fh,tile,0,tile+720,fh,116,76,60);
        fillRectBgra(img,fw,fh,badge,544,badge+34,578,10,120,230);
        fillRectBgra(img,fw,fh,badge+8,548,badge+22,570,255,255,255);
        VisionPipeline pipe;
        LaneResult l; JunctionResult j; int side = 0;
        auto step = [&]() {
            pipe.processFrame(img.data(),fw,fh,PixelFormat::BGRA32,cfg,true,true,&l,&j,&side);
            assert(!j.active && side == (rhd ? 2 : 1));
        };
        step(); step(); assert(!l.active);
        drawUpArrowBgra(img,fw,fh,tile+360,280,255,255,255);
        step(); assert(!l.active && pipe.needsConfirmation());
        step(); assert(l.active && l.lanes.size()==1 && !pipe.needsConfirmation());
        const auto plain = img;
        for (int type : {0,1}) {
            img = plain;
            for (int x=0; x<720; ++x) {
                const int k=(x-360)/64;
                const int g=type ? k*6 : 0;
                fillRectBgra(img,fw,fh,tile+x,270,tile+x+1,349,
                             116+g+(type?0:11*k),76+g-(type?0:7*k),60+g+(type?0:7*k));
            }
            drawUpArrowBgra(img,fw,fh,tile+360,280,255,255,255);
            step(); step(); step();
            assert(l.active && l.lanes.size()==1 && l.lanes[0].hi);
        }
        img = plain;
        drawRightArrowBgra(img,fw,fh,tile+424,280,255,255,255);
        step(); assert(!l.active);
        step(); assert(l.active && l.lanes.size()==2);
        // Occlude the map badge as a volume toast would. Only current verified
        // arrows can keep the dashboard active during the occlusion.
        fillRectBgra(img,fw,fh,badge,544,badge+34,578,64,64,64);
        drawUpArrowBgra(img,fw,fh,tile+360,280,245,245,245);
        step(); assert(l.active && l.lanes.size()==2);
        step(); assert(l.active && l.lanes.size()==2);
        fillRectBgra(img,fw,fh,badge,544,badge+34,578,10,120,230);
        fillRectBgra(img,fw,fh,badge+8,548,badge+22,570,255,255,255);
        // Seven arrowheads together exceed the old rim threshold. Every
        // centreline must remain connected from head to stem.
        fillRectBgra(img,fw,fh,tile,270,tile+720,350,116,76,60);
        for (int i=-3;i<=3;++i) drawUpArrowBgra(img,fw,fh,tile+360+i*52,280,255,255,255);
        step(); step(); assert(l.active && l.lanes.size()==7);
        for (unsigned y=5;y+5<l.img.h;++y)
            assert(l.img.rgba[(y*l.img.w+l.img.w/2)*4+3]);
        fillRectBgra(img,fw,fh,tile,270,tile+720,350,116,76,60);
        drawUpArrowBgra(img,fw,fh,tile+360,280,255,255,255);
        drawRightArrowBgra(img,fw,fh,tile+424,280,255,255,255);
        // Three vertically stacked short glyphs between dashed separators.
        for (int y=280; y<328; y+=16) {
            fillRectBgra(img,fw,fh,tile+254,y,tile+257,y+8,210,208,210);
            fillRectBgra(img,fw,fh,tile+273,y,tile+287,y+9,210,208,210);
            fillRectBgra(img,fw,fh,tile+303,y,tile+306,y+8,210,208,210);
        }
        step(); step(); assert(l.active && l.lanes.size()==3);
        assert(!l.lanes[0].hi && l.lanes[0].follows.empty() && l.lanes[0].others.empty());
        assert(l.lanes[1].follows[0]=="STRAIGHT_ON" && l.lanes[2].follows[0]=="RIGHT");
        const auto glyph = l.lanes[0];
        assert(glyph.glyphW > 0 && glyph.glyphX + glyph.glyphW < (int)l.img.w/3);
        int visibleRows = 0;
        for (unsigned y=0; y<l.img.h; ++y) {
            const auto offset = (y*l.img.w+glyph.glyphX+glyph.glyphW/2)*4;
            if (l.img.rgba[offset+3]) ++visibleRows;
        }
        assert(visibleRows >= 20);
        const auto oldHash = l.img.hash;
        fillRectBgra(img,fw,fh,tile+273,280,tile+287,289,240,240,240);
        step(); assert(l.img.hash != oldHash && l.lanes.size()==3 && !l.lanes[0].hi);
        // A single lost separator must not switch to cutout or drop the row.
        fillRectBgra(img,fw,fh,tile+254,270,tile+257,350,116,76,60);
        step(); assert(l.active && l.lanes.size()==3 && pipe.needsConfirmation());
        for (int y=280; y<328; y+=16)
            fillRectBgra(img,fw,fh,tile+254,y,tile+257,y+8,210,208,210);
        step(); assert(l.active && l.lanes.size()==3 && !pipe.needsConfirmation());
        fillRectBgra(img,fw,fh,tile+254,270,tile+257,350,116,76,60);
        step(); assert(l.active && l.lanes.size()==3);
        step(); assert(l.active && l.lanes.empty());
        for (int y=280; y<328; y+=16)
            fillRectBgra(img,fw,fh,tile+254,y,tile+257,y+8,210,208,210);
        step(); assert(l.active && l.lanes.empty());
        step(); assert(l.active && l.lanes.size()==3);
        // Two successive empty lanes between real arrows retain both indices.
        fillRectBgra(img,fw,fh,tile,270,tile+720,350,116,76,60);
        drawUpArrowBgra(img,fw,fh,tile+270,280,255,255,255);
        drawRightArrowBgra(img,fw,fh,tile+442,280,255,255,255);
        for (int x : {330,366,402}) for (int y=280; y<328; y+=16)
            fillRectBgra(img,fw,fh,tile+x,y,tile+x+3,y+8,210,208,210);
        step(); step(); assert(l.active && l.lanes.size()==4);
        for (int i : {1,2}) assert(!l.lanes[i].hi && l.lanes[i].follows.empty() && l.lanes[i].others.empty());
        assert(l.lanes[0].follows[0]=="STRAIGHT_ON" && l.lanes[3].follows[0]=="RIGHT");
        // A non-directional glyph with two stems is not an extra turn.
        for (int x : {340,352})
            fillRectBgra(img,fw,fh,tile+x,280,tile+x+5,320,210,208,210);
        fillRectBgra(img,fw,fh,tile+340,280,tile+357,284,210,208,210);
        step(); step(); assert(l.active && l.lanes.size()==4);
        assert(l.lanes[1].follows.empty() && l.lanes[1].others.empty() && !l.lanes[1].hi);
        assert(l.lanes[3].follows[0]=="RIGHT");
        fillRectBgra(img,fw,fh,tile,270,tile+720,350,116,76,60);
        step(); assert(pipe.needsConfirmation());
        step(); assert(!l.active && !pipe.needsConfirmation());
    }

    // 21. Speed sign and night ETA glass on an open map.
    {
        auto img = makeNightAmapBgra(false,false);
        for (int y=-27;y<=27;++y) for (int x=-27;x<=27;++x) {
            const int d=x*x+y*y;
            if (d<=729) fillRectBgra(img,fw,fh,480+x,264+y,481+x,265+y,255,d<420?255:12,d<420?255:12);
        }
        LaneResult l;
        assert(!extractLaneCutout(img.data(),fw,fh,PixelFormat::BGRA32,cfg,&l));
        fillRectBgra(img,fw,fh,170,540,788,686,39,61,75);
        fillRectBgra(img,fw,fh,203,561,510,592,235,240,245);
        fillRectBgra(img,fw,fh,420,312,431,540,16,180,105);
        JunctionResult j;
        assert(!extractJunction3d(img.data(),fw,fh,PixelFormat::BGRA32,cfg,&j));
    }

    // 22. Daytime light CarPlay Dashboard (dark Amap + light card, dual-light LHD/RHD,
    //     horizontal gradient wallpaper, borderline mid-tone polarity, and negative guards).
    for (bool rhd : {false, true}) {
        const int tile = rhd ? 0 : 1200;
        const int badge = rhd ? 760 : 178;
        const int dockX0 = rhd ? 1785 : 0;
        const int dockX1 = rhd ? fw : 135;

        // 22a. Dark Amap map + Daytime light CarPlay Dashboard with horizontal gradient wallpaper
        //      and black recommended straight + gray (luma ~168) non-recommended side arrows.
        std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
        fillRectBgra(img, fw, fh, 0, 0, fw, fh, 26, 36, 48); // dark Amap map
        fillRectBgra(img, fw, fh, dockX0, 0, dockX1, fh, 224, 218, 212); // light CarPlay dock
        fillRectBgra(img, fw, fh, badge, 544, badge + 34, 578, 10, 120, 230); // Amap blue badge
        fillRectBgra(img, fw, fh, badge + 8, 548, badge + 22, 570, 255, 255, 255);
        for (int x = 0; x < 720; ++x) {
            const int g = 194 + (x * 26) / 720; // 194..220 frosted gradient
            fillRectBgra(img, fw, fh, tile + x, 0, tile + x + 1, 354, (uint8_t)g, (uint8_t)(g - 4), (uint8_t)(g - 6));
            fillRectBgra(img, fw, fh, tile + x, 364, tile + x + 1, fh, 234, 230, 228);
        }
        fillRectBgra(img, fw, fh, tile, 354, tile + 720, 364, 155, 152, 158); // horizontal card gap
        // Negative 1: empty light Dashboard card -> no lanes
        {
            VisionPipeline pipe;
            LaneResult l; JunctionResult j; int side = 0;
            pipe.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            pipe.processFrame(img.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            assert(side == (rhd ? 2 : 1) && !l.active && !j.active);
        }
        // Negative 2: left-aligned dark text/lyrics inside light card -> rejected
        {
            auto txtImg = img;
            for (int i = 0; i < 6; ++i)
                fillRectBgra(txtImg, fw, fh, tile + 60 + i * 24, 290, tile + 74 + i * 24, 316, 15, 15, 15);
            VisionPipeline pipe;
            LaneResult l; JunctionResult j; int side = 0;
            pipe.processFrame(txtImg.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            pipe.processFrame(txtImg.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            assert(!l.active);
        }
        // Positive: two compound lanes (black recommended STRAIGHT_ON + gray non-recommended LEFT / RIGHT)
        {
            auto laneImg = img;
            // Lane 1: gray left branch + black straight stem & head
            fillRectBgra(laneImg, fw, fh, tile + 306, 292, tile + 324, 300, 168, 168, 168);
            fillRectBgra(laneImg, fw, fh, tile + 302, 296, tile + 314, 306, 168, 168, 168);
            drawUpArrowBgra(laneImg, fw, fh, tile + 332, 280, 0, 0, 0);
            // Lane 2: black straight stem & head + gray right branch
            drawUpArrowBgra(laneImg, fw, fh, tile + 388, 280, 0, 0, 0);
            fillRectBgra(laneImg, fw, fh, tile + 394, 292, tile + 412, 300, 168, 168, 168);
            fillRectBgra(laneImg, fw, fh, tile + 404, 296, tile + 416, 306, 168, 168, 168);
            VisionPipeline pipe;
            LaneResult l; JunctionResult j; int side = 0;
            pipe.processFrame(laneImg.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            pipe.processFrame(laneImg.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            assert(side == (rhd ? 2 : 1) && l.active && !j.active);
            assert(l.roiName == (rhd ? "laneDashboard_rhd" : "laneDashboard"));
            assert(l.lanes.size() == 2);
            assert(l.lanes[0].hi && l.lanes[0].follows.size() == 1 && l.lanes[0].follows[0] == "STRAIGHT_ON");
            assert(l.lanes[1].hi && l.lanes[1].follows.size() == 1 && l.lanes[1].follows[0] == "STRAIGHT_ON");
            assert(l.lanes[0].others.size() == 1 && l.lanes[0].others[0] == "LEFT");
            assert(l.lanes[1].others.size() == 1 && l.lanes[1].others[0] == "RIGHT");
        }

        // 22b. Dual-light Dashboard (daytime light Amap map + daytime light CarPlay Dashboard)
        {
            std::vector<uint8_t> dual((size_t)fw * fh * 4, 255);
            fillRectBgra(dual, fw, fh, 0, 0, fw, fh, 232, 229, 222); // daytime light map
            fillRectBgra(dual, fw, fh, dockX0, 0, dockX1, fh, 236, 232, 228);
            fillRectBgra(dual, fw, fh, badge, 544, badge + 34, 578, 10, 120, 230);
            fillRectBgra(dual, fw, fh, badge + 8, 548, badge + 22, 570, 255, 255, 255);
            const int seamX = (int)(fw * (rhd ? 0.382f : 0.618f));
            fillRectBgra(dual, fw, fh, seamX - 8, 0, seamX + 8, fh, 180, 176, 174); // subtle wallpaper gap
            fillRectBgra(dual, fw, fh, tile, 0, tile + 720, 354, 212, 208, 206); // light guidance card
            fillRectBgra(dual, fw, fh, tile, 354, tile + 720, 366, 162, 158, 160); // horizontal card gap
            fillRectBgra(dual, fw, fh, tile, 366, tile + 720, fh, 226, 222, 220); // light media card
            drawUpArrowBgra(dual, fw, fh, tile + 360, 280, 5, 5, 5);
            VisionPipeline pipe;
            LaneResult l; JunctionResult j; int side = 0;
            pipe.processFrame(dual.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            pipe.processFrame(dual.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            assert(side == (rhd ? 2 : 1) && l.active && !j.active);
            assert(l.lanes.size() == 1 && l.lanes[0].hi && l.lanes[0].follows.size() == 1 && l.lanes[0].follows[0] == "STRAIGHT_ON");
        }

        // 22c. Borderline translucent Dashboard polarity retry (bgLuma ~148 with white arrow, bgLuma ~142 with black arrow)
        for (int mode : {0, 1}) {
            std::vector<uint8_t> mid((size_t)fw * fh * 4, 255);
            fillRectBgra(mid, fw, fh, 0, 0, fw, fh, 26, 36, 48);
            fillRectBgra(mid, fw, fh, dockX0, 0, dockX1, fh, 224, 218, 212);
            fillRectBgra(mid, fw, fh, badge, 544, badge + 34, 578, 10, 120, 230);
            fillRectBgra(mid, fw, fh, badge + 8, 548, badge + 22, 570, 255, 255, 255);
            const uint8_t bg = (mode == 0) ? 148 : 142;
            const uint8_t fg = (mode == 0) ? 255 : 0;
            fillRectBgra(mid, fw, fh, tile, 0, tile + 720, fh, bg, bg, bg);
            drawUpArrowBgra(mid, fw, fh, tile + 360, 280, fg, fg, fg);
            VisionPipeline pipe;
            LaneResult l; JunctionResult j; int side = 0;
            pipe.processFrame(mid.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            pipe.processFrame(mid.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j, &side);
            assert(side == (rhd ? 2 : 1) && l.active && l.lanes.size() == 1 &&
                   l.lanes[0].follows.size() == 1 && l.lanes[0].follows[0] == "STRAIGHT_ON");
        }
    }

    // 23. C044: Neutral pure-black Waze/Baidu cards MUST stay "unknown" (blocking BOTH amap & baidu),
    //     very dark blue-biased Amap night cards MUST remain "amap" (LHD & RHD), and wide multi-lane
    //     bars stay accepted while skewed colored POI/half-empty cutouts are rejected.
    for (bool rhd : {false, true}) {
        const int dockX0 = rhd ? 1776 : 0;
        const int dockX1 = rhd ? fw : 144;
        const int cx0 = rhd ? 1112 : 158;
        const int cx1 = rhd ? 1762 : 810;

        auto makeCardFrame = [&](uint8_t cr, uint8_t cg, uint8_t cb, uint8_t mapR, uint8_t mapG, uint8_t mapB, bool withJunction) {
            std::vector<uint8_t> img((size_t)fw * fh * 4, 255);
            fillRectBgra(img, fw, fh, 0, 0, fw, fh, mapR, mapG, mapB);
            fillRectBgra(img, fw, fh, dockX0, 0, dockX1, fh, 42, 46, 52);
            fillRectBgra(img, fw, fh, cx0, 14, cx1, 310, cr, cg, cb);
            fillRectBgra(img, fw, fh, cx0 + 42, 42, cx0 + 102, 130, 250, 250, 250);
            fillRectBgra(img, fw, fh, cx0 + 142, 56, cx0 + 362, 100, 245, 245, 245);
            fillRectBgra(img, fw, fh, cx0 + 42, 145, cx0 + 482, 178, 230, 235, 240);
            if (withJunction) {
                fillRectBgra(img, fw, fh, cx0, 184, cx1, 605, 108, 196, 115);
                fillRectBgra(img, fw, fh, cx0 + 258, 184, cx0 + 398, 605, 32, 34, 38);
                fillRectBgra(img, fw, fh, cx0 + 313, 195, cx0 + 343, 600, 252, 208, 20);
            } else {
                drawUpArrowBgra(img, fw, fh, cx0 + 240, 240, 255, 255, 255);
                drawRightArrowBgra(img, fw, fh, cx0 + 310, 240, 255, 255, 255);
            }
            return img;
        };

        // 23a. Negative: Waze night pure-black neutral card (11,11,12) -> unknown, blocks BOTH lane & junction
        {
            auto waze = makeCardFrame(11, 11, 12, 18, 34, 46, true);
            CardBox card = detectGuidanceCard(waze.data(), fw, fh, PixelFormat::BGRA32);
            assert(card.valid && detectNavApp(waze.data(), fw, fh, PixelFormat::BGRA32, &card) == "unknown");
            VisionPipeline pipe;
            LaneResult l; JunctionResult j;
            pipe.processFrame(waze.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j);
            pipe.processFrame(waze.data(), fw, fh, PixelFormat::BGRA32, cfg, true, true, &l, &j);
            assert(!l.active && !j.active);
        }

        // 23b. Negative: Baidu pure-black neutral card (0,0,0 and 20,20,21) -> unknown (never opens baidu junction)
        {
            auto baidu0 = makeCardFrame(0, 0, 0, 18, 34, 46, true);
            auto baidu20 = makeCardFrame(20, 20, 21, 18, 34, 46, true);
            CardBox c0 = detectGuidanceCard(baidu0.data(), fw, fh, PixelFormat::BGRA32);
            CardBox c20 = detectGuidanceCard(baidu20.data(), fw, fh, PixelFormat::BGRA32);
            assert(c0.valid && detectNavApp(baidu0.data(), fw, fh, PixelFormat::BGRA32, &c0) == "unknown");
            assert(c20.valid && detectNavApp(baidu20.data(), fw, fh, PixelFormat::BGRA32, &c20) == "unknown");
        }

        // 23c. Negative: music cover / BMW home screen (no CarPlay dock) -> unknown
        {
            std::vector<uint8_t> music((size_t)fw * fh * 4, 255);
            fillRectBgra(music, fw, fh, 0, 0, fw, fh, 24, 24, 28);
            fillRectBgra(music, fw, fh, cx0, 14, cx1, 560, 180, 60, 80);
            assert(detectNavApp(music.data(), fw, fh, PixelFormat::BGRA32) == "unknown");
        }

        // 23d. Positive: very dark blue-biased Amap card (4,6,8) -> still "amap" and extracts 2 lanes
        {
            auto amapVeryDark = makeCardFrame(4, 6, 8, 18, 34, 46, false);
            assert(detectNavApp(amapVeryDark.data(), fw, fh, PixelFormat::BGRA32) == "amap");
            LaneResult l;
            assert(extractLaneCutout(amapVeryDark.data(), fw, fh, PixelFormat::BGRA32, cfg, &l));
            assert(l.active && l.lanes.size() == 2);
        }

        // 23e. Positive: wide balanced 6-lane neutral bar (> 5.2 aspect) stays accepted
        {
            ImageRgba wide;
            wide.w = 264; wide.h = 40;
            wide.rgba.assign((size_t)wide.w * wide.h * 4, 0);
            std::vector<ParsedLane> lanes(6);
            for (int i = 0; i < 6; ++i) {
                lanes[i].hi = true;
                lanes[i].follows.push_back("STRAIGHT_ON");
                const int lx = 16 + i * 42;
                for (int y = 6; y < 34; ++y) {
                    for (int x = lx; x < lx + 6; ++x) {
                        const size_t o = ((size_t)y * wide.w + x) * 4;
                        wide.rgba[o] = 240; wide.rgba[o + 1] = 242; wide.rgba[o + 2] = 245; wide.rgba[o + 3] = 255;
                    }
                }
            }
            assert(isValidLaneCutout(wide, lanes, true));
        }

        // 23g. Positive: wide balanced 6-lane bar with small colored bus-lane marker (< 25% chroma>=40) stays accepted
        {
            ImageRgba wideBadge;
            wideBadge.w = 264; wideBadge.h = 40;
            wideBadge.rgba.assign((size_t)wideBadge.w * wideBadge.h * 4, 0);
            std::vector<ParsedLane> lanes(6);
            for (int i = 0; i < 6; ++i) {
                lanes[i].hi = true;
                lanes[i].follows.push_back("STRAIGHT_ON");
                const int lx = 16 + i * 42;
                for (int y = 6; y < 34; ++y) {
                    for (int x = lx; x < lx + 6; ++x) {
                        const size_t o = ((size_t)y * wideBadge.w + x) * 4;
                        if (i == 0 && y < 22) { // ~10.7% colored marker on lane 0 (< 25% ceiling)
                            wideBadge.rgba[o] = 50; wideBadge.rgba[o + 1] = 165; wideBadge.rgba[o + 2] = 220; wideBadge.rgba[o + 3] = 255;
                        } else {
                            wideBadge.rgba[o] = 240; wideBadge.rgba[o + 1] = 242; wideBadge.rgba[o + 2] = 245; wideBadge.rgba[o + 3] = 255;
                        }
                    }
                }
            }
            assert(isValidLaneCutout(wideBadge, lanes, true));
        }

        // 23f. Negative: POI-tinted left-clustered 264x40 cutout (modeled on lane_1798032141563) rejected
        {
            ImageRgba poi;
            poi.w = 264; poi.h = 40;
            poi.rgba.assign((size_t)poi.w * poi.h * 4, 0);
            std::vector<ParsedLane> lanes(1);
            lanes[0].hi = true;
            lanes[0].follows.push_back("STRAIGHT_ON");
            for (int y = 4; y < 36; ++y) {
                for (int x = 0; x < 108; ++x) {
                    const size_t o = ((size_t)y * poi.w + x) * 4;
                    if (x < 36) { poi.rgba[o] = 40; poi.rgba[o + 1] = 175; poi.rgba[o + 2] = 85; } // green POI
                    else { poi.rgba[o] = 65; poi.rgba[o + 1] = 140; poi.rgba[o + 2] = 215; } // blue road polygon
                    poi.rgba[o + 3] = 255;
                }
            }
            assert(!isValidLaneCutout(poi, lanes, true));
            assert(!isValidLaneCutout(poi, lanes, false));
        }
    }

    std::printf("cockpit-cid-vision BGRA32 & Amap/Baidu LHD/RHD tests: ALL PASSED\n");
    return 0;
}
