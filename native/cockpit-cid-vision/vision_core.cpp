// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Hyperionism (ID7 Cockpit+ Contributors)

#include "vision_core.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>

namespace cockpit_vision {

namespace {

struct RectPx {
    int x0, y0, x1, y1;
    int w() const { return x1 > x0 ? x1 - x0 : 0; }
    int h() const { return y1 > y0 ? y1 - y0 : 0; }
};

inline void readRgb(const uint8_t *frame, uint32_t fw, PixelFormat fmt,
                    int x, int y, uint8_t &r, uint8_t &g, uint8_t &b) {
    if (fmt == PixelFormat::RGB24) {
        const size_t o = ((size_t)y * fw + (size_t)x) * 3;
        r = frame[o];
        g = frame[o + 1];
        b = frame[o + 2];
    } else {
        const size_t o = ((size_t)y * fw + (size_t)x) * 4;
        b = frame[o];
        g = frame[o + 1];
        r = frame[o + 2];
    }
}

inline int lumaOf(uint8_t r, uint8_t g, uint8_t b) {
    return (77 * (int)r + 150 * (int)g + 29 * (int)b) >> 8;
}

inline int chromaOf(uint8_t r, uint8_t g, uint8_t b) {
    const int mx = std::max(r, std::max(g, b));
    const int mn = std::min(r, std::min(g, b));
    return mx - mn;
}

inline int colorDistL1(uint8_t r1, uint8_t g1, uint8_t b1,
                       uint8_t r2, uint8_t g2, uint8_t b2) {
    return std::abs((int)r1 - (int)r2) + std::abs((int)g1 - (int)g2) + std::abs((int)b1 - (int)b2);
}

inline bool isDeepJunctionAccent(uint8_t r, uint8_t g, uint8_t b) {
    // Reject daylight pastel parks (R~173) and pastel water (R~170) by requiring R < 145
    return r < 145 && (
        ((int)g > 95 && (int)g > (int)r + 15 && (int)g > (int)b + 8) ||
        ((int)b > 120 && (int)b > (int)r + 25 && (int)g > (int)r + 15)
    );
}

inline bool isSchematicGrass(uint8_t r, uint8_t g, uint8_t b) {
    // Amap 2D/2.5D schematic junction green grass (e.g. R~108, G~196, B~115)
    return r < 145 && g > 140 && (int)g > (int)r + 35 && (int)g > (int)b + 25;
}

inline bool isSchematicArrowAccent(uint8_t r, uint8_t g, uint8_t b) {
    // Bright yellow route arrow (R>190, G>155, B<105) or crisp white lane border (luma>215)
    return (r > 190 && g > 155 && b < 105) || (r > 215 && g > 215 && b > 215);
}

inline RoiPct mirrorRoiX(const RoiPct &roi) {
    return {std::max(0.0f, 100.0f - roi.x - roi.w), roi.y, roi.w, roi.h};
}

RectPx roiToPx(const RoiPct &roi, uint32_t fw, uint32_t fh) {
    const float rx = std::max(0.0f, std::min(100.0f, roi.x));
    const float ry = std::max(0.0f, std::min(100.0f, roi.y));
    const float rw = std::max(0.0f, std::min(100.0f - rx, roi.w));
    const float rh = std::max(0.0f, std::min(100.0f - ry, roi.h));
    RectPx p;
    p.x0 = std::max(0, std::min((int)fw - 1, (int)std::lround(rx * (float)fw / 100.0f)));
    p.y0 = std::max(0, std::min((int)fh - 1, (int)std::lround(ry * (float)fh / 100.0f)));
    p.x1 = std::max(p.x0, std::min((int)fw, (int)std::lround((rx + rw) * (float)fw / 100.0f)));
    p.y1 = std::max(p.y0, std::min((int)fh, (int)std::lround((ry + rh) * (float)fh / 100.0f)));
    return p;
}

void bilinearScaleRgba(const uint8_t *src, int sw, int sh,
                       int dw, int dh, std::vector<uint8_t> *dst) {
    dst->assign((size_t)dw * (size_t)dh * 4, 0);
    if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;
    const float sxScale = (float)sw / (float)dw;
    const float syScale = (float)sh / (float)dh;
    for (int dy = 0; dy < dh; dy++) {
        const float fy = (dy + 0.5f) * syScale - 0.5f;
        const int y0 = std::max(0, std::min(sh - 1, (int)std::floor(fy)));
        const int y1 = std::min(sh - 1, y0 + 1);
        const float wy = std::max(0.0f, std::min(1.0f, fy - (float)y0));
        for (int dx = 0; dx < dw; dx++) {
            const float fx = (dx + 0.5f) * sxScale - 0.5f;
            const int x0 = std::max(0, std::min(sw - 1, (int)std::floor(fx)));
            const int x1 = std::min(sw - 1, x0 + 1);
            const float wx = std::max(0.0f, std::min(1.0f, fx - (float)x0));
            const size_t o00 = ((size_t)y0 * sw + x0) * 4;
            const size_t o10 = ((size_t)y0 * sw + x1) * 4;
            const size_t o01 = ((size_t)y1 * sw + x0) * 4;
            const size_t o11 = ((size_t)y1 * sw + x1) * 4;
            const size_t od = ((size_t)dy * dw + dx) * 4;
            for (int c = 0; c < 4; c++) {
                const float top = src[o00 + c] * (1.0f - wx) + src[o10 + c] * wx;
                const float bot = src[o01 + c] * (1.0f - wx) + src[o11 + c] * wx;
                const int v = (int)std::lround(top * (1.0f - wy) + bot * wy);
                (*dst)[od + c] = (uint8_t)std::max(0, std::min(255, v));
            }
        }
    }
}

bool hasBlueMapBadge(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                     int x0, int y0, int w, int h) {
    if (x0 < 0 || y0 < 0 || x0 + w > (int)fw || y0 + h > (int)fh) return false;
    int blueHits = 0, brightHits = 0, total = 0;
    for (int y = y0; y < y0 + h; y += 2) {
        for (int x = x0; x < x0 + w; x += 2) {
            uint8_t r, g, b;
            readRgb(frame, fw, fmt, x, y, r, g, b);
            if ((int)b > (int)r + 24 && (int)g > (int)r + 12 && r < 145) blueHits++;
            if (std::min(r, std::min(g, b)) > 160 && chromaOf(r, g, b) < 58) brightHits++;
            total++;
        }
    }
    if (total < 16) return false;
    return ((float)blueHits / (float)total > 0.14f) && ((float)brightHits / (float)total > 0.10f);
}

bool tryExtractLaneRoi(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                       const RoiPct &roi, ImageRgba *out, bool *isDarkCardOut) {
    const RectPx r = roiToPx(roi, fw, fh);
    const int rw = r.w();
    const int rh = r.h();
    if (rw < 32 || rh < 20) return false;

    // 1. Sample upper & side perimeter pixels to establish card background color & uniformity
    std::vector<int> br, bg, bb;
    br.reserve((size_t)(rw + rh) * 2);
    bg.reserve((size_t)(rw + rh) * 2);
    bb.reserve((size_t)(rw + rh) * 2);
    for (int x = r.x0; x < r.x1; x += 2) {
        uint8_t cR, cG, cB;
        readRgb(frame, fw, fmt, x, r.y0, cR, cG, cB);
        br.push_back(cR); bg.push_back(cG); bb.push_back(cB);
        readRgb(frame, fw, fmt, x, r.y1 - 1, cR, cG, cB);
        br.push_back(cR); bg.push_back(cG); bb.push_back(cB);
    }
    for (int y = r.y0 + 1; y < r.y1 - 1; y += 2) {
        uint8_t cR, cG, cB;
        readRgb(frame, fw, fmt, r.x0, y, cR, cG, cB);
        br.push_back(cR); bg.push_back(cG); bb.push_back(cB);
        readRgb(frame, fw, fmt, r.x1 - 1, y, cR, cG, cB);
        br.push_back(cR); bg.push_back(cG); bb.push_back(cB);
    }
    if (br.size() < 16) return false;
    std::sort(br.begin(), br.end());
    std::sort(bg.begin(), bg.end());
    std::sort(bb.begin(), bb.end());
    const uint8_t medR = (uint8_t)br[br.size() / 2];
    const uint8_t medG = (uint8_t)bg[bg.size() / 2];
    const uint8_t medB = (uint8_t)bb[bb.size() / 2];
    const int bgLuma = lumaOf(medR, medG, medB);

    // Support Amap deep navy (<28), Baidu charcoal (<=58), and daylight light cards (>=176)
    const bool isDarkCard = bgLuma <= 62;
    const bool isLightCard = bgLuma >= 176;
    if (!isDarkCard && !isLightCard) return false;
    if (isDarkCardOut) *isDarkCardOut = isDarkCard;

    int perimMatch = 0;
    for (size_t i = 0; i < br.size(); i++) {
        if (colorDistL1((uint8_t)br[i], (uint8_t)bg[i], (uint8_t)bb[i], medR, medG, medB) <= 38)
            perimMatch++;
    }
    if ((float)perimMatch / (float)br.size() < 0.68f) return false;

    // 2. Top-down row median check: stop scanning if we cross >=4 consecutive rows outside card
    //    (prevents bleeding across card bottom seam into CarPlay media/lyric tiles!)
    int validRows = rh;
    int offStreak = 0;
    std::vector<int> rowLumas;
    rowLumas.reserve((size_t)(rw / 3 + 2));
    for (int y = 0; y < rh; y++) {
        rowLumas.clear();
        for (int x = 0; x < rw; x += 3) {
            uint8_t cR, cG, cB;
            readRgb(frame, fw, fmt, r.x0 + x, r.y0 + y, cR, cG, cB);
            rowLumas.push_back(lumaOf(cR, cG, cB));
        }
        std::sort(rowLumas.begin(), rowLumas.end());
        const int rowMed = rowLumas[rowLumas.size() / 2];
        const bool leftCard = std::abs(rowMed - bgLuma) > 34;
        if (leftCard) {
            offStreak++;
            if (offStreak >= 4) {
                validRows = std::max(0, y - offStreak + 1);
                break;
            }
        } else {
            offStreak = 0;
        }
    }
    if (validRows < 18) return false;

    // 3. Build foreground distance map with polarity-aware tolerance (preserving daylight gray arrows)
    const int nPix = rw * validRows;
    std::vector<uint8_t> bgMask((size_t)nPix, 0);
    std::vector<uint8_t> distMap((size_t)nPix, 0);
    for (int y = 0; y < validRows; y++) {
        for (int x = 0; x < rw; x++) {
            uint8_t cR, cG, cB;
            readRgb(frame, fw, fmt, r.x0 + x, r.y0 + y, cR, cG, cB);
            int d;
            if (isLightCard) {
                // Daylight light card: arrows are darker than card median (gray arrow ~ -18..-45 luma)
                const int lumDrop = bgLuma - lumaOf(cR, cG, cB);
                const int l1 = colorDistL1(cR, cG, cB, medR, medG, medB);
                d = std::max(lumDrop * 2, l1 / 2);
            } else {
                d = colorDistL1(cR, cG, cB, medR, medG, medB);
            }
            distMap[(size_t)y * rw + x] = (uint8_t)std::max(0, std::min(255, d));
        }
    }

    const int bgTol = isDarkCard ? 42 : 28;
    std::vector<int> q;
    q.reserve((size_t)nPix / 2);
    auto pushSeed = [&](int x, int y) {
        const int idx = y * rw + x;
        if (!bgMask[(size_t)idx] && distMap[(size_t)idx] <= bgTol) {
            bgMask[(size_t)idx] = 1;
            q.push_back(idx);
        }
    };
    for (int x = 0; x < rw; x++) {
        pushSeed(x, 0);
        pushSeed(x, validRows - 1);
    }
    for (int y = 1; y < validRows - 1; y++) {
        pushSeed(0, y);
        pushSeed(rw - 1, y);
    }

    size_t head = 0;
    while (head < q.size()) {
        const int idx = q[head++];
        const int x = idx % rw;
        const int y = idx / rw;
        const int dirs[4][2] = {{-1, 0}, {1, 0}, {0, -1}, {0, 1}};
        for (int k = 0; k < 4; k++) {
            const int nx = x + dirs[k][0];
            const int ny = y + dirs[k][1];
            if (nx < 0 || nx >= rw || ny < 0 || ny >= validRows) continue;
            const int nidx = ny * rw + nx;
            if (!bgMask[(size_t)nidx] && distMap[(size_t)nidx] <= bgTol) {
                bgMask[(size_t)nidx] = 1;
                q.push_back(nidx);
            }
        }
    }

    // 4. Glass-bar horizontal rim highlight filter:
    //    Skip thin 1-2px rows where foreground spans > 32% of ROI width (separator / rim highlight)
    std::vector<uint8_t> skipRow((size_t)validRows, 0);
    const int rimWidthThresh = (int)(rw * 0.32f);
    for (int y = 0; y < validRows; y++) {
        int rowFg = 0;
        for (int x = 0; x < rw; x++) {
            const size_t idx = (size_t)y * rw + x;
            if (!bgMask[idx] && distMap[idx] > bgTol) rowFg++;
        }
        if (rowFg > rimWidthThresh) {
            skipRow[(size_t)y] = 1;
        }
    }

    // 5. Find tight bounding box of foreground arrows + horizontal centering check (anti-lyric!)
    int minX = rw, minY = validRows, maxX = -1, maxY = -1;
    int fgCount = 0;
    int brightFgCount = 0;
    const int strongThresh = isDarkCard ? 140 : 75;
    for (int y = 0; y < validRows; y++) {
        if (skipRow[(size_t)y]) continue;
        for (int x = 0; x < rw; x++) {
            const size_t idx = (size_t)y * rw + x;
            if (bgMask[idx] || distMap[idx] <= bgTol) continue;
            fgCount++;
            if (distMap[idx] >= strongThresh) brightFgCount++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }

    const float fgRatio = (float)fgCount / (float)nPix;
    if (maxX <= minX || maxY <= minY) return false;
    // Allow 1-lane & 2-lane bars (single straight arrow is ~0.5% of ROI pixels!)
    if (fgRatio < 0.0025f || fgRatio > 0.55f) return false;
    if (fgCount < 80 || brightFgCount < 20) return false;

    // Anti-lyric check: lane bars are centered inside the guidance card; reject left-aligned text/lyrics
    const float fgCenterX = 0.5f * (float)(minX + maxX);
    const float roiCenterX = 0.5f * (float)rw;
    const float maxCenterOffset = std::max(72.0f, (float)rw * 0.22f);
    if (std::fabs(fgCenterX - roiCenterX) > maxCenterOffset) return false;

    const int pad = 4;
    const int cx0 = std::max(0, minX - pad);
    const int cy0 = std::max(0, minY - pad);
    const int cx1 = std::min(rw, maxX + 1 + pad);
    const int cy1 = std::min(validRows, maxY + 1 + pad);
    const int cw = cx1 - cx0;
    const int ch = cy1 - cy0;
    if (cw < 10 || ch < 14) return false;

    // 6. Build cropped transparent RGBA with 1px soft anti-aliased edge feathering
    std::vector<uint8_t> raw((size_t)cw * (size_t)ch * 4, 0);
    for (int y = 0; y < ch; y++) {
        const int sy = cy0 + y;
        if (skipRow[(size_t)sy]) continue;
        for (int x = 0; x < cw; x++) {
            const int sx = cx0 + x;
            const size_t sidx = (size_t)sy * rw + sx;
            const size_t didx = ((size_t)y * cw + x) * 4;
            if (bgMask[sidx] || distMap[sidx] <= bgTol) {
                raw[didx + 3] = 0;
                continue;
            }
            const int d = distMap[sidx];
            uint8_t cR, cG, cB;
            readRgb(frame, fw, fmt, r.x0 + sx, r.y0 + sy, cR, cG, cB);
            const int ramp = isDarkCard ? 38 : 26;
            int alpha = (d < bgTol + ramp) ? ((d - bgTol) * 255 / ramp) : 255;
            if (isLightCard) {
                const int lum = lumaOf(cR, cG, cB);
                if (lum < 140 && chromaOf(cR, cG, cB) < 40) {
                    // Invert daylight dark/gray arrows to bright/dim white for transparent HUD legibility
                    cR = (uint8_t)(255 - cR);
                    cG = (uint8_t)(255 - cG);
                    cB = (uint8_t)(255 - cB);
                }
            }
            raw[didx] = cR;
            raw[didx + 1] = cG;
            raw[didx + 2] = cB;
            raw[didx + 3] = (uint8_t)std::max(0, std::min(255, alpha));
        }
    }

    int outW = cw;
    int outH = ch;
    if (outW > 264 || outH > 64) {
        const float sc = std::min(264.0f / (float)outW, 64.0f / (float)outH);
        outW = std::max(16, (int)std::lround((float)outW * sc));
        outH = std::max(16, (int)std::lround((float)outH * sc));
        bilinearScaleRgba(raw.data(), cw, ch, outW, outH, &out->rgba);
    } else {
        out->rgba.swap(raw);
    }
    out->w = (uint32_t)outW;
    out->h = (uint32_t)outH;
    out->hash = fnv1a_64(out->rgba.data(), out->rgba.size());
    return true;
}

bool tryExtractJunctionRoi(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                           const RoiPct &roi, bool mirroredRhd, ImageRgba *out) {
    const RectPx r = roiToPx(roi, fw, fh);
    const int rw = r.w();
    const int rh = r.h();
    if (rw < 80 || rh < 80) return false;

    // 1. Horizontal seam contrast at top of 3D/schematic junction diagram (between guidance header and junction scene)
    int topSeamHits = 0;
    int topSeamSamples = 0;
    if (r.y0 >= 6 && r.y0 + 6 < (int)fh) {
        for (int i = 0; i < 12; i++) {
            const int x = r.x0 + 16 + (i * (rw - 32)) / 11;
            uint8_t rA, gA, bA, rB, gB, bB;
            readRgb(frame, fw, fmt, x, r.y0 - 5, rA, gA, bA);
            readRgb(frame, fw, fmt, x, r.y0 + 5, rB, gB, bB);
            if (colorDistL1(rA, gA, bA, rB, gB, bB) > 65) topSeamHits++;
            topSeamSamples++;
        }
    }

    // 2. 4x4 grid richness + Amap vector schematic (green grass + dark asphalt + yellow/white arrow) + photorealistic 3D gate
    const int gridN = 4;
    const int cellW = rw / gridN;
    const int cellH = rh / gridN;
    int richCells = 0;
    int sumChroma = 0;
    int deepAccentPixels = 0;
    int schematicGrassPixels = 0;
    int darkRoadPixels = 0;
    int arrowAccentPixels = 0;
    int totalSamples = 0;
    int upperLumaSum = 0, upperCount = 0;
    int lowerLumaSum = 0, lowerCount = 0;

    for (int gy = 0; gy < gridN; gy++) {
        for (int gx = 0; gx < gridN; gx++) {
            const int x0 = r.x0 + gx * cellW;
            const int y0 = r.y0 + gy * cellH;
            int minL = 255, maxL = 0;
            int cellSamples = 0;
            int gradSum = 0;
            for (int y = y0; y < y0 + cellH; y += 4) {
                int prevL = -1;
                for (int x = x0; x < x0 + cellW; x += 4) {
                    uint8_t cR, cG, cB;
                    readRgb(frame, fw, fmt, x, y, cR, cG, cB);
                    const int l = lumaOf(cR, cG, cB);
                    const int ch = chromaOf(cR, cG, cB);
                    if (l < minL) minL = l;
                    if (l > maxL) maxL = l;
                    if (prevL >= 0) gradSum += std::abs(l - prevL);
                    prevL = l;
                    sumChroma += ch;
                    if (isDeepJunctionAccent(cR, cG, cB)) deepAccentPixels++;
                    if (isSchematicGrass(cR, cG, cB)) schematicGrassPixels++;
                    if (l < 75 && ch < 35) darkRoadPixels++;
                    if (isSchematicArrowAccent(cR, cG, cB)) arrowAccentPixels++;
                    if (gy < 2) { upperLumaSum += l; upperCount++; }
                    else { lowerLumaSum += l; lowerCount++; }
                    cellSamples++;
                    totalSamples++;
                }
            }
            const float meanGrad = cellSamples > 0 ? (float)gradSum / (float)cellSamples : 0.0f;
            if ((maxL - minL) >= 38 && meanGrad >= 5.5f) {
                richCells++;
            }
        }
    }

    if (totalSamples < 100) return false;
    const float meanChroma = (float)sumChroma / (float)totalSamples;
    const float deepAccentRatio = (float)deepAccentPixels / (float)totalSamples;
    const float grassRatio = (float)schematicGrassPixels / (float)totalSamples;
    const float roadRatio = (float)darkRoadPixels / (float)totalSamples;
    const float arrowRatio = (float)arrowAccentPixels / (float)totalSamples;
    const float upperMean = upperCount > 0 ? (float)upperLumaSum / (float)upperCount : 0.0f;
    const float lowerMean = lowerCount > 0 ? (float)lowerLumaSum / (float)lowerCount : 0.0f;

    int borderContrast = 0;
    int borderSamples = 0;
    const int edgeX = mirroredRhd
        ? (r.x0 >= 4 ? r.x0 : r.x1)
        : ((r.x1 + 4 < (int)fw) ? r.x1 : r.x0);
    if (edgeX + 4 < (int)fw && edgeX - 4 >= 0) {
        for (int y = r.y0 + 12; y < r.y1 - 12; y += 6) {
            uint8_t rIn, gIn, bIn, rOut, gOut, bOut;
            readRgb(frame, fw, fmt, edgeX - 4, y, rIn, gIn, bIn);
            readRgb(frame, fw, fmt, edgeX + 4, y, rOut, gOut, bOut);
            if (colorDistL1(rIn, gIn, bIn, rOut, gOut, bOut) >= 40) borderContrast++;
            borderSamples++;
        }
    }
    const float borderRatio = borderSamples > 0 ? (float)borderContrast / (float)borderSamples : 0.0f;
    const bool hasSeam = (topSeamSamples == 0) || (topSeamHits >= 6);

    // Path A: Amap 2D/2.5D schematic junction (green grass + dark asphalt road + yellow/white arrow)
    const bool isSchematicJunction = hasSeam && grassRatio >= 0.18f && roadRatio >= 0.10f &&
                                     arrowRatio >= 0.012f && borderRatio >= 0.35f;
    // Path B: Photorealistic 3D junction (expressway gantry / blue sky / bridge)
    const bool isPhoto3dJunction = richCells >= 6 && meanChroma >= 20.0f && hasSeam &&
                                   (deepAccentRatio >= 0.08f ||
                                    (std::fabs(upperMean - lowerMean) >= 24.0f && borderRatio >= 0.40f && deepAccentRatio >= 0.02f));
    if (!isSchematicJunction && !isPhoto3dJunction) return false;

    std::vector<uint8_t> srcRgba((size_t)rw * (size_t)rh * 4);
    for (int y = 0; y < rh; y++) {
        for (int x = 0; x < rw; x++) {
            uint8_t cR, cG, cB;
            readRgb(frame, fw, fmt, r.x0 + x, r.y0 + y, cR, cG, cB);
            const size_t o = ((size_t)y * rw + x) * 4;
            srcRgba[o] = cR;
            srcRgba[o + 1] = cG;
            srcRgba[o + 2] = cB;
            srcRgba[o + 3] = 255;
        }
    }
    const int dstW = 320;
    const int dstH = 280;
    bilinearScaleRgba(srcRgba.data(), rw, rh, dstW, dstH, &out->rgba);
    out->w = (uint32_t)dstW;
    out->h = (uint32_t)dstH;
    out->hash = fnv1a_64(out->rgba.data(), out->rgba.size());
    return true;
}

bool checkHeaderRoi(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt, const RoiPct &roi) {
    const RectPx r = roiToPx(roi, fw, fh);
    if (r.w() < 40 || r.h() < 30) return false;
    int lumaHist[32] = {0};
    int total = 0;
    for (int y = r.y0; y < r.y1; y += 3) {
        for (int x = r.x0; x < r.x1; x += 4) {
            uint8_t cR, cG, cB;
            readRgb(frame, fw, fmt, x, y, cR, cG, cB);
            lumaHist[lumaOf(cR, cG, cB) >> 3]++;
            total++;
        }
    }
    if (total < 64) return false;
    int modalBin = 0;
    for (int i = 1; i < 32; i++) if (lumaHist[i] > lumaHist[modalBin]) modalBin = i;
    const int bgLuma = modalBin * 8 + 4;
    const bool darkMode = bgLuma < 60;
    const bool lightMode = bgLuma > 176;
    if (!darkMode && !lightMode) return false;

    int nearBg = 0, highContrast = 0;
    for (int y = r.y0; y < r.y1; y += 3) {
        for (int x = r.x0; x < r.x1; x += 4) {
            uint8_t cR, cG, cB;
            readRgb(frame, fw, fmt, x, y, cR, cG, cB);
            const int dl = std::abs(lumaOf(cR, cG, cB) - bgLuma);
            if (dl <= 30) nearBg++;
            else if (dl >= 75) highContrast++;
        }
    }
    const float bgRatio = (float)nearBg / (float)total;
    const float fgRatio = (float)highContrast / (float)total;
    return bgRatio >= 0.52f && fgRatio >= 0.025f && fgRatio <= 0.42f;
}

}  // namespace

uint64_t fnv1a_64(const uint8_t *data, size_t len) {
    uint64_t h = 14695981039346656037ULL;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint64_t)data[i];
        h *= 1099511628211ULL;
    }
    return h;
}

int detectCardSide(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt) {
    if (!frame || fw < 320 || fh < 180) return 0;
    const RoiPct leftRois[2] = {
        {8.5f, 3.0f, 33.0f, 24.0f},
        {8.5f, 15.0f, 33.0f, 24.0f}
    };
    const RoiPct rightRois[2] = {
        {58.5f, 3.0f, 33.0f, 24.0f},
        {58.5f, 15.0f, 33.0f, 24.0f}
    };
    for (int i = 0; i < 2; i++) {
        if (checkHeaderRoi(frame, fw, fh, fmt, leftRois[i])) return 1;
    }
    for (int i = 0; i < 2; i++) {
        if (checkHeaderRoi(frame, fw, fh, fmt, rightRois[i])) return 2;
    }
    return 0;
}

std::string detectNavApp(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt) {
    if (!frame || fw < 640 || fh < 360) return "unknown";
    // 1. Check Amap blue watermark badge in full-screen (LHD & RHD) or split-screen Dashboard
    const int fsX = (int)((uint64_t)686 * fw / 1920);
    const int fsY = (int)((uint64_t)663 * fh / 720);
    const int rhdX = (int)((uint64_t)136 * fw / 1920);
    const int rhdY = (int)((uint64_t)663 * fh / 720);
    const int spX = (int)((uint64_t)151 * fw / 1920);
    const int spY = (int)((uint64_t)569 * fh / 720);
    if (hasBlueMapBadge(frame, fw, fh, fmt, fsX, fsY, 32, 34) ||
        hasBlueMapBadge(frame, fw, fh, fmt, rhdX, rhdY, 36, 34) ||
        hasBlueMapBadge(frame, fw, fh, fmt, spX, spY, 38, 36)) {
        return "amap";
    }
    // 2. Distinguish Amap deep navy-black (<28 or navy B>R+4) vs Baidu charcoal (R~38,G~37,B~43) on active card side
    const int side = detectCardSide(frame, fw, fh, fmt);
    const RoiPct cardRoi = (side == 2) ? RoiPct{58.5f, 3.0f, 33.0f, 24.0f} : RoiPct{8.5f, 3.0f, 33.0f, 24.0f};
    const RectPx r = roiToPx(cardRoi, fw, fh);
    int amapDark = 0, baiduDark = 0, samples = 0;
    for (int y = r.y0; y < r.y1; y += 4) {
        for (int x = r.x0; x < r.x1; x += 6) {
            uint8_t cR, cG, cB;
            readRgb(frame, fw, fmt, x, y, cR, cG, cB);
            const int mx = std::max(cR, std::max(cG, cB));
            const int ch = chromaOf(cR, cG, cB);
            if (mx < 28 || (cB <= 60 && (int)cB >= (int)cR + 6)) amapDark++;
            else if (mx <= 56 && ch <= 12) baiduDark++;
            samples++;
        }
    }
    if (samples > 30) {
        if ((float)amapDark / (float)samples >= 0.45f) return "amap";
        if ((float)baiduDark / (float)samples >= 0.45f) return "baidu";
    }
    return "unknown";
}

bool detectGuidanceHeader(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt) {
    return detectCardSide(frame, fw, fh, fmt) != 0;
}

std::vector<ParsedLane> classifyLaneArrows(const ImageRgba &cutout, bool /*isDarkCard*/) {
    std::vector<ParsedLane> out;
    if (!cutout.w || !cutout.h || cutout.rgba.size() != (size_t)cutout.w * cutout.h * 4) return out;
    const int w = (int)cutout.w;
    const int h = (int)cutout.h;

    // 1. Vertical projection to segment individual lane columns (1..8 lanes)
    std::vector<int> colHits((size_t)w, 0);
    for (int x = 0; x < w; x++) {
        int hits = 0;
        for (int y = 0; y < h; y++) {
            const size_t o = ((size_t)y * w + x) * 4;
            if (cutout.rgba[o + 3] >= 64) hits++;
        }
        colHits[(size_t)x] = hits;
    }

    struct Span { int x0, x1; int maxLum; };
    std::vector<Span> spans;
    int curStart = -1;
    int gapLen = 0;
    for (int x = 0; x < w; x++) {
        if (colHits[(size_t)x] >= 2) {
            if (curStart < 0) curStart = x;
            gapLen = 0;
        } else if (curStart >= 0) {
            gapLen++;
            if (gapLen >= 3) {
                const int x1 = x - gapLen;
                if (x1 - curStart + 1 >= 6) spans.push_back({curStart, x1, 0});
                curStart = -1;
                gapLen = 0;
            }
        }
    }
    if (curStart >= 0 && (w - 1 - curStart + 1) >= 6) spans.push_back({curStart, w - 1, 0});
    if (spans.empty() || spans.size() > 10) return out;

    // 2. Measure peak luminance per lane to separate recommended (bright white) vs non-recommended (gray)
    int globalMaxLum = 1;
    for (size_t i = 0; i < spans.size(); i++) {
        int peak = 0;
        for (int y = 0; y < h; y++) {
            for (int x = spans[i].x0; x <= spans[i].x1; x++) {
                const size_t o = ((size_t)y * w + x) * 4;
                if (cutout.rgba[o + 3] < 100) continue;
                const int lum = lumaOf(cutout.rgba[o], cutout.rgba[o + 1], cutout.rgba[o + 2]);
                if (lum > peak) peak = lum;
            }
        }
        spans[i].maxLum = peak;
        if (peak > globalMaxLum) globalMaxLum = peak;
    }

    // 3. Classify each lane glyph's geometry into BMW TurnDirection enum(s)
    for (size_t i = 0; i < spans.size() && out.size() < 8; i++) {
        const int x0 = spans[i].x0;
        const int x1 = spans[i].x1;
        const int sw = std::max(1, x1 - x0 + 1);
        int yMin = h, yMax = -1;
        for (int y = 0; y < h; y++) {
            for (int x = x0; x <= x1; x++) {
                if (cutout.rgba[((size_t)y * w + x) * 4 + 3] >= 80) {
                    if (y < yMin) yMin = y;
                    if (y > yMax) yMax = y;
                }
            }
        }
        if (yMax <= yMin) continue;
        const int sh = std::max(1, yMax - yMin + 1);

        // Compute normalized zone densities (top-left, top-center, top-right, mid-left, mid-right, bot-left, bot-center, bot-right)
        int zTL = 0, zTC = 0, zTR = 0, zML = 0, zMR = 0, zBL = 0, zBC = 0, zBR = 0, tot = 0;
        int hiL = 0, hiC = 0, hiR = 0;
        const int hiCut = (int)(globalMaxLum * 0.75f);
        for (int y = yMin; y <= yMax; y++) {
            const float ny = (float)(y - yMin) / (float)sh;
            for (int x = x0; x <= x1; x++) {
                const size_t o = ((size_t)y * w + x) * 4;
                if (cutout.rgba[o + 3] < 80) continue;
                const float nx = (float)(x - x0) / (float)sw;
                const int lum = lumaOf(cutout.rgba[o], cutout.rgba[o + 1], cutout.rgba[o + 2]);
                const bool isHiPx = lum >= hiCut;
                tot++;
                if (ny < 0.42f) {
                    if (nx < 0.34f) { zTL++; if (isHiPx) hiL++; }
                    else if (nx > 0.66f) { zTR++; if (isHiPx) hiR++; }
                    else { zTC++; if (isHiPx) hiC++; }
                } else if (ny < 0.72f) {
                    if (nx < 0.34f) { zML++; if (isHiPx) hiL++; }
                    else if (nx > 0.66f) { zMR++; if (isHiPx) hiR++; }
                } else {
                    if (nx < 0.34f) zBL++;
                    else if (nx > 0.66f) zBR++;
                    else zBC++;
                }
            }
        }
        if (tot < 12) continue;

        ParsedLane pl;
        pl.hi = (spans[i].maxLum >= (int)(globalMaxLum * 0.72f));

        const float fTL = (float)zTL / (float)tot;
        const float fTC = (float)zTC / (float)tot;
        const float fTR = (float)zTR / (float)tot;
        const float fBL = (float)zBL / (float)tot;
        const float fBR = (float)zBR / (float)tot;
        const float aspect = (float)sw / (float)sh;

        std::vector<std::string> dirs;
        // Detect U-turn left/right (strong lower side return stem + top arch)
        if (aspect >= 0.55f && fBL >= 0.14f && fTL >= 0.12f && fTR < 0.08f && zML >= zMR + 4) {
            dirs.push_back("UTURN_LEFT");
        } else if (aspect >= 0.55f && fBR >= 0.14f && fTR >= 0.12f && fTL < 0.08f && zMR >= zML + 4) {
            dirs.push_back("UTURN_RIGHT");
        } else {
            const bool hasLeft = (fTL >= 0.11f) && ((zTL + zML) > (int)(tot * 0.18f)) && (aspect >= 0.46f);
            const bool hasRight = (fTR >= 0.11f) && ((zTR + zMR) > (int)(tot * 0.18f)) && (aspect >= 0.46f);
            const bool hasCenter = (fTC >= 0.14f) || (!hasLeft && !hasRight);
            if (hasCenter && (fTC >= 0.18f || (!hasLeft && !hasRight))) dirs.push_back("STRAIGHT_ON");
            if (hasLeft) dirs.push_back("LEFT");
            if (hasRight) dirs.push_back("RIGHT");
            if (dirs.empty()) dirs.push_back("STRAIGHT_ON");
        }

        if (pl.hi) {
            if (dirs.size() >= 2) {
                // Separate bright recommended branch from dim non-recommended branch in compound lane
                for (size_t d = 0; d < dirs.size(); d++) {
                    const std::string &dn = dirs[d];
                    const bool branchHi = (dn == "LEFT" && hiL >= 6) ||
                                          (dn == "RIGHT" && hiR >= 6) ||
                                          (dn == "STRAIGHT_ON" && hiC >= 6);
                    if (branchHi) pl.follows.push_back(dn);
                    else pl.others.push_back(dn);
                }
                if (pl.follows.empty()) {
                    pl.follows = dirs;
                    pl.others.clear();
                }
            } else {
                pl.follows = dirs;
            }
        } else {
            pl.others = dirs;
        }
        out.push_back(pl);
    }
    return out;
}

bool extractLaneCutout(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                       const VisionConfig &cfg, LaneResult *out, int precomputedSide) {
    out->active = false;
    out->appName = detectNavApp(frame, fw, fh, fmt);
    out->roiName.clear();
    out->img = ImageRgba();
    out->lanes.clear();
    if (!frame || !cfg.laneEnabled) return false;

    const int side = precomputedSide >= 0 ? precomputedSide : detectCardSide(frame, fw, fh, fmt);
    const bool rhd = (side == 2);
    auto adj = [&](const RoiPct &r) -> RoiPct { return rhd ? mirrorRoiX(r) : r; };
    bool isDark = true;
    if (side != 0) {
        if (tryExtractLaneRoi(frame, fw, fh, fmt, adj(cfg.laneUpper), &out->img, &isDark)) {
            out->active = true;
            out->roiName = rhd ? "laneUpper_rhd" : "laneUpper";
            out->lanes = classifyLaneArrows(out->img, isDark);
            return true;
        }
        if (tryExtractLaneRoi(frame, fw, fh, fmt, adj(cfg.laneUpperShifted), &out->img, &isDark)) {
            out->active = true;
            out->roiName = rhd ? "laneUpperShifted_rhd" : "laneUpperShifted";
            out->lanes = classifyLaneArrows(out->img, isDark);
            return true;
        }
        if (tryExtractLaneRoi(frame, fw, fh, fmt, adj(cfg.laneLower), &out->img, &isDark)) {
            out->active = true;
            out->roiName = rhd ? "laneLower_rhd" : "laneLower";
            out->lanes = classifyLaneArrows(out->img, isDark);
            return true;
        }
        if (tryExtractLaneRoi(frame, fw, fh, fmt, adj(cfg.laneLowerMid), &out->img, &isDark)) {
            out->active = true;
            out->roiName = rhd ? "laneLowerMid_rhd" : "laneLowerMid";
            out->lanes = classifyLaneArrows(out->img, isDark);
            return true;
        }
    }
    if (tryExtractLaneRoi(frame, fw, fh, fmt, adj(cfg.laneDashboard), &out->img, &isDark)) {
        out->active = true;
        out->roiName = rhd ? "laneDashboard_rhd" : "laneDashboard";
        out->lanes = classifyLaneArrows(out->img, isDark);
        return true;
    }
    return false;
}

bool extractJunction3d(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                       const VisionConfig &cfg, JunctionResult *out, int precomputedSide) {
    out->active = false;
    out->roiName.clear();
    out->img = ImageRgba();
    if (!frame || !cfg.junctionEnabled) return false;

    const int side = precomputedSide >= 0 ? precomputedSide : detectCardSide(frame, fw, fh, fmt);
    const bool rhd = (side == 2);
    auto adj = [&](const RoiPct &r) -> RoiPct { return rhd ? mirrorRoiX(r) : r; };

    if (tryExtractJunctionRoi(frame, fw, fh, fmt, adj(cfg.junction3d), rhd, &out->img)) {
        out->active = true;
        out->roiName = rhd ? "junction3d_rhd" : "junction3d";
        return true;
    }
    if (tryExtractJunctionRoi(frame, fw, fh, fmt, adj(cfg.junction3dShifted), rhd, &out->img)) {
        out->active = true;
        out->roiName = rhd ? "junction3dShifted_rhd" : "junction3dShifted";
        return true;
    }
    if (tryExtractJunctionRoi(frame, fw, fh, fmt, adj(cfg.junction3dDashboard), rhd, &out->img)) {
        out->active = true;
        out->roiName = rhd ? "junction3dDashboard_rhd" : "junction3dDashboard";
        return true;
    }
    return false;
}

void makePreviewRgb24(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                      uint32_t pw, uint32_t ph, std::vector<uint8_t> *outRgb) {
    outRgb->assign((size_t)pw * (size_t)ph * 3, 0);
    if (!frame || !fw || !fh || !pw || !ph) return;
    for (uint32_t dy = 0; dy < ph; dy++) {
        const int sy = (int)((uint64_t)dy * fh / ph);
        for (uint32_t dx = 0; dx < pw; dx++) {
            const int sx = (int)((uint64_t)dx * fw / pw);
            uint8_t r, g, b;
            readRgb(frame, fw, fmt, sx, sy, r, g, b);
            const size_t o = ((size_t)dy * pw + dx) * 3;
            (*outRgb)[o] = r;
            (*outRgb)[o + 1] = g;
            (*outRgb)[o + 2] = b;
        }
    }
}

void VisionPipeline::reset() {
    laneHitStreak_ = 0;
    laneMissStreak_ = 0;
    laneCommitted_ = false;
    lastLane_ = LaneResult();
    juncHitStreak_ = 0;
    juncMissStreak_ = 0;
    juncCommitted_ = false;
    lastJunc_ = JunctionResult();
}

void VisionPipeline::processFrame(const uint8_t *frame, uint32_t fw, uint32_t fh, PixelFormat fmt,
                                  const VisionConfig &cfg, bool wantLane, bool wantJunction,
                                  LaneResult *laneOut, JunctionResult *juncOut, int *sideOut) {
    const bool needLane = wantLane && cfg.laneEnabled;
    const bool needJunc = wantJunction && cfg.junctionEnabled;
    const int side = (needLane || needJunc) ? detectCardSide(frame, fw, fh, fmt) : 0;
    if (sideOut) *sideOut = side;

    if (needLane) {
        LaneResult cur;
        if (extractLaneCutout(frame, fw, fh, fmt, cfg, &cur, side)) {
            laneHitStreak_++;
            laneMissStreak_ = 0;
            if (laneHitStreak_ >= 2) {
                laneCommitted_ = true;
                lastLane_ = cur;
            }
        } else {
            laneMissStreak_++;
            laneHitStreak_ = 0;
            if (laneMissStreak_ >= 2) {
                laneCommitted_ = false;
                lastLane_ = LaneResult();
            }
        }
    } else {
        laneHitStreak_ = 0;
        laneMissStreak_ = 0;
        laneCommitted_ = false;
        lastLane_ = LaneResult();
    }

    if (needJunc) {
        JunctionResult cur;
        if (extractJunction3d(frame, fw, fh, fmt, cfg, &cur, side)) {
            juncHitStreak_++;
            juncMissStreak_ = 0;
            if (juncHitStreak_ >= 2) {
                juncCommitted_ = true;
                lastJunc_ = cur;
            }
        } else {
            juncMissStreak_++;
            juncHitStreak_ = 0;
            if (juncMissStreak_ >= 2) {
                juncCommitted_ = false;
                lastJunc_ = JunctionResult();
            }
        }
    } else {
        juncHitStreak_ = 0;
        juncMissStreak_ = 0;
        juncCommitted_ = false;
        lastJunc_ = JunctionResult();
    }

    if (laneOut) *laneOut = laneCommitted_ ? lastLane_ : LaneResult();
    if (juncOut) *juncOut = juncCommitted_ ? lastJunc_ : JunctionResult();
}

}  // namespace cockpit_vision
