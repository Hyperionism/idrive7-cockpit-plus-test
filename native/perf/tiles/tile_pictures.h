/* SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (C) 2026 Robert Nisipeanu */
/* Pictures for the video tiles' tests: a synthetic map that moves. */
#ifndef CRS_TEST_TILE_PICTURES_H
#define CRS_TEST_TILE_PICTURES_H

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

/* The w x h x 3/2 atlas (yuv_atlas.h) of a map t steps along: flat land,
 * parks, two roads with borders at a slant, a thin line, and small text. */
inline std::vector<uint8_t> map_picture(uint32_t w, uint32_t h, int t)
{
    std::vector<uint8_t> a((size_t)w * h * 3 / 2);
    auto at = [&](double x, double y, int c) -> double {
        x += 2.5 * t;
        y += 1.25 * t;
        const double land[3] = {214, 124, 131}, park[3] = {186, 112, 116}, road[3] = {250, 128, 128},
                     border[3] = {150, 126, 131}, route[3] = {112, 196, 78};
        const double *col = std::fmod(x + 4000, 400) < 130 && std::fmod(y + 4000, 300) < 110 ? park : land;
        auto over = [&](double d, double half, const double *top, double v) {
            const double k = std::max(0.0, std::min(1.0, half + 0.5 - std::fabs(d)));
            return v + k * (top[c] - v);
        };
        double v = col[c];
        const double d1 = std::fmod(0.94 * x + 0.34 * y + 9000, 170) - 85, d2 = std::fmod(0.2 * x - 0.98 * y + 9000, 120) - 60;
        v = over(d1, 8, border, v);
        v = over(d1, 6, road, v);
        v = over(d2, 1, border, v);
        v = over(0.5 * x + 0.87 * y - 420, 9, route, v);
        /* text: strokes of 2 pixels in words */
        if (std::fmod(x + 4000, 230) < 80 && std::fmod(y + 4000, 90) < 12 &&
            std::fmod(std::floor(x / 2) * 7 + std::floor(y / 3) * 5 + 4000, 9) < 3)
            v = c ? 128 : 40;
        return v;
    };
    for (uint32_t y = 0; y < h; y++)
        for (uint32_t x = 0; x < w; x++)
            a[(size_t)y * w + x] = (uint8_t)(at(x, y, 0) + 0.5);
    for (uint32_t y = 0; y < h / 2; y++)
        for (uint32_t x = 0; x < w / 2; x++)
            for (int c = 1; c < 3; c++)
                a[(size_t)(h + y) * w + (c - 1) * (w / 2) + x] = (uint8_t)(at(2 * x, 2 * y + 0.5, c) + 0.5);
    return a;
}

inline double psnr(const std::vector<uint8_t> &a, const std::vector<uint8_t> &b)
{
    double s = 0;
    for (size_t i = 0; i < a.size(); i++)
        s += (a[i] - b[i]) * (a[i] - b[i]);
    return s ? 10 * std::log10(255.0 * 255 * a.size() / s) : 99;
}

#endif
