/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 Robert Nisipeanu */
#include "video_tiles.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>

#if defined(__SSE4_1__)
#include <smmintrin.h>
#endif

namespace crk {

namespace {

enum Kind { kFlat, kEdge, kLine1, kLine2, kLine3, kSplit, kChroma1, kChroma3, kExact, kKinds };
/* Texels of each kind's data (the shader has the same), and its bytes. */
constexpr uint8_t kTexels[kKinds] = {1, 2, 4, 6, 8, 12, 11, 15, 24};
inline uint32_t texels(uint32_t kind) { return kTexels[kind]; }
constexpr float kBytes[kKinds] = {4, 8, 16, 24, 32, 48, 44, 60, 96};
/* All but the two that share a number: a tile has one of those at most. */
constexpr int kOwnNumber[] = {kEdge, kLine1, kLine2, kLine3, kSplit, kChroma3};
/* Bit 12 of a header: kChroma1's number is kExact. And the kind of quarter q. */
constexpr uint32_t kExactBit = 1u << 12;
inline uint32_t kind_of(uint32_t header, uint32_t q)
{
    const uint32_t kind = header >> (3 * q) & 7;
    return kind == kChroma1 && (header & kExactBit) ? (uint32_t)kExact : kind;
}
/* The price search's first step up or down. */
constexpr float kFirstStep = 1.25f;

/* What a squared Y, U and V level at a pixel costs in squared RGB levels: the
 * BT.601 matrix's columns. */
constexpr float kWeight[3] = {3, 3.258f, 2.475f};
/* The part of a quarter's chroma energy that lines over its 4x4 parts leave,
 * and of the parts' squared luma ranges, coded in eight levels. Errors are
 * against the quarter's own samples upsampled, so what stopping at its sides
 * costs, the same for every kind, is in none of them. */
constexpr float kSplitChroma = 0.12f, kSplitLuma = 0.025f;
/* Lines are measured with one bit a pixel, and with the other count the
 * price makes likelier: three below kThreeBits, else two. Two leave about
 * kTwoPart of what one leaves and three do not; three about kThreePart of
 * what two leave. */
constexpr float kThreeBits = 60, kTwoPart = 0.15f, kThreePart = 0.45f;
/* The highest least price: a picture after a much harder one, or a budget
 * grown again, is still coded well. */
constexpr float kMostLeast = 300;
/* An edge's weights while it is fitted: 0 to this. */
constexpr int kEdgeFull = 64;

/* Sums of n values, and of their squares. */
struct Sums {
    int s, ss;
};
struct Shape {
    int lo, hi;        /* luma's range */
    int gx, gy;        /* the last column less the first, the last row less the first, summed */
    int parts;         /* the squared luma ranges of its 4x4 parts */
    int part_lo[4], part_hi[4];
};
/* Sums over a weight a pixel, its place between two colours, and with Y, U
 * and V. */
struct Weighted {
    int w, ww, wc[3];
};
/* A quarter: its Y a pixel, row by row, its U and V samples, and U and V a
 * pixel (upsample()), as the atlas shader has them within the quarter; and
 * what has been found of it, so that measuring it and coding it find each
 * thing once. */
struct Quarter {
    alignas(16) uint8_t c[3][64];
    alignas(16) uint8_t samples[2][16];
    Sums sum[3];       /* a pixel */
    uint8_t mean[3];
    bool plain;        /* its U and its V are one value each */
    bool upsampled, shaped, edged, halved;   /* sum[1..2] and c[1..2]; shape; edge; half */
    int fine;          /* the bits a pixel line was weighed with; 0: not */
    Shape shape;
    int dir, off;      /* the edge's (find_edge) */
    Weighted edge, half, line;   /* over the edge, one bit a pixel, and fine bits */
};

uint8_t level(float v) { return v <= 0 ? 0 : v >= 255 ? 255 : (uint8_t)(v + 0.5f); }
uint8_t mean2(int a, int b) { return (uint8_t)((a + b + 1) >> 1); }

/* The Q12 factor taking a luma past lo to its place, 0 to n = 2^bits - 1,
 * between lo and hi, by their difference. */
struct PlaceScales {
    int16_t by[4][256];
    uint8_t half[256];   /* the least luma past lo whose one-bit place is 1 */
    PlaceScales()
    {
        for (int bits = 0; bits < 4; bits++)
            for (int range = 0; range < 256; range++)
                by[bits][range] = (int16_t)(range ? (((1 << bits) - 1) * 4096 + range / 2) / range : 0);
        half[0] = 0;   /* not used: every place is 0 */
        for (int range = 1; range < 256; range++) {
            int x = 0;
            while ((x * by[1][range] + 2048) >> 12 == 0)
                x++;
            half[range] = (uint8_t)x;
        }
    }
};
const PlaceScales kScales;

/* Each step below has a scalar form and an SSE4.1 one that gives the same
 * numbers. */
struct Scalar {
    static void upsample(const uint8_t *s, uint8_t *out)
    {
        uint8_t row[4][8];
        for (int r = 0; r < 4; r++)
            for (int x = 0; x < 8; x++)
                row[r][x] = x % 2 ? mean2(s[4 * r + x / 2], s[4 * r + std::min(3, x / 2 + 1)]) : s[4 * r + x / 2];
        for (int y = 0; y < 8; y++) {
            const uint8_t *near = row[y / 2], *far = row[y % 2 ? std::min(3, y / 2 + 1) : std::max(0, y / 2 - 1)];
            for (int x = 0; x < 8; x++)
                out[8 * y + x] = mean2(near[x], mean2(near[x], far[x]));
        }
    }
    /* A quarter wholly inside the picture: its luma, and its U with V half a
     * row on, stride apart. */
    static void load(const uint8_t *y, const uint8_t *u, uint32_t stride, Quarter *q)
    {
        for (int r = 0; r < 8; r++)
            std::memcpy(q->c[0] + 8 * r, y + (size_t)r * stride, 8);
        for (int r = 0; r < 4; r++) {
            std::memcpy(q->samples[0] + 4 * r, u + (size_t)r * stride, 4);
            std::memcpy(q->samples[1] + 4 * r, u + (size_t)r * stride + stride / 2, 4);
        }
    }
    static Sums sums(const uint8_t *p, int count)
    {
        Sums s = {0, 0};
        for (int i = 0; i < count; i++) {
            s.s += p[i];
            s.ss += p[i] * p[i];
        }
        return s;
    }
    static void shape(const uint8_t *y, Shape *s)
    {
        *s = Shape();
        int lo[4] = {255, 255, 255, 255}, hi[4] = {0, 0, 0, 0};
        for (int i = 0; i < 64; i++) {
            const int part = i / 32 * 2 + i % 8 / 4;
            lo[part] = std::min<int>(lo[part], y[i]);
            hi[part] = std::max<int>(hi[part], y[i]);
        }
        for (int part = 0; part < 4; part++) {
            s->parts += (hi[part] - lo[part]) * (hi[part] - lo[part]);
            s->part_lo[part] = lo[part];
            s->part_hi[part] = hi[part];
        }
        s->lo = *std::min_element(lo, lo + 4);
        s->hi = *std::max_element(hi, hi + 4);
        for (int i = 0; i < 8; i++) {
            s->gx += y[8 * i + 7] - y[8 * i];
            s->gy += y[56 + i] - y[i];
        }
    }
    static void range(const uint8_t *p, int count, int *lo, int *hi)
    {
        *lo = *std::min_element(p, p + count);
        *hi = *std::max_element(p, p + count);
    }
    /* The places of count lumas between lo and hi, with bits bits. */
    static void places(const uint8_t *y, int count, int lo, int hi, int bits, uint8_t *k)
    {
        const int scale = kScales.by[bits][hi - lo];
        for (int i = 0; i < count; i++)
            k[i] = (uint8_t)((std::max(0, std::min(hi, (int)y[i]) - lo) * scale + 2048) >> 12);
    }
    /* An edge's weights (video_tiles.h), to kEdgeFull. */
    static void edge(int a, int c, uint8_t *k)
    {
        const int b = 128 - std::abs(a);
        for (int y = 0; y < 8; y++)
            for (int x = 0; x < 8; x++)
                k[8 * y + x] = (uint8_t)(std::max(0, std::min(256, a * (2 * x - 7) + b * (2 * y - 7) + 8 * c + 128)) >> 2);
    }
    /* The weights with the first planes of c. */
    static void weigh(const uint8_t *const c[3], int planes, const uint8_t *k, int count, Weighted *s)
    {
        *s = Weighted();
        for (int i = 0; i < count; i++) {
            s->w += k[i];
            s->ww += k[i] * k[i];
            for (int p = 0; p < planes; p++)
                s->wc[p] += k[i] * c[p][i];
        }
    }
    /* One-bit places of 64 lumas, as masks: 255 from level from on. */
    static void halves(const uint8_t *y, int from, uint8_t *k)
    {
        for (int i = 0; i < 64; i++)
            k[i] = y[i] >= from ? 255 : 0;
    }
    static void weigh_halves(const uint8_t *const c[3], int planes, const uint8_t *k, Weighted *s)
    {
        *s = Weighted();
        for (int i = 0; i < 64; i++) {
            s->w += k[i] & 1;
            for (int p = 0; p < planes; p++)
                s->wc[p] += k[i] & c[p][i];
        }
        s->ww = s->w;
    }
    static void pack_halves(const uint8_t *k, uint8_t *out)
    {
        for (int i = 0; i < 64; i += 8) {
            uint8_t bits = 0;
            for (int b = 0; b < 8; b++)
                bits |= (uint8_t)((k[i + b] & 1) << b);
            *out++ = bits;
        }
    }
    /* The 4x4 part's pixels of a quarter's 8x8, row by row. */
    static void part(const uint8_t *p, int part, uint8_t *out)
    {
        for (int r = 0; r < 4; r++)
            std::memcpy(out + 4 * r, p + 8 * ((part >> 1) * 4 + r) + (part & 1) * 4, 4);
    }
    /* count places of 2 or 3 bits each, the first lowest. */
    static void pack(const uint8_t *k, int count, int bits, uint8_t *out)
    {
        std::memset(out, 0, (size_t)(count * bits / 8));
        for (int i = 0, bit = 0; i < count; i++, bit += bits) {
            out[bit / 8] |= (uint8_t)(k[i] << bit % 8);
            if (bit % 8 + bits > 8)
                out[bit / 8 + 1] |= (uint8_t)(k[i] >> (8 - bit % 8));
        }
    }
};

#if defined(__SSE4_1__)
struct Simd {
    static __m128i get(const uint8_t *p) { return _mm_load_si128(reinterpret_cast<const __m128i *>(p)); }
    static void put(uint8_t *p, __m128i v) { _mm_store_si128(reinterpret_cast<__m128i *>(p), v); }
    static __m128i get8(const uint8_t *p) { return _mm_loadl_epi64(reinterpret_cast<const __m128i *>(p)); }
    static __m128i get4(const uint8_t *p)
    {
        int v;
        std::memcpy(&v, p, 4);
        return _mm_cvtsi32_si128(v);
    }
    static int sum32(__m128i v)
    {
        v = _mm_add_epi32(v, _mm_shuffle_epi32(v, 0x4e));
        return _mm_cvtsi128_si32(_mm_add_epi32(v, _mm_shuffle_epi32(v, 0xb1)));
    }
    static int least(__m128i v)
    {
        v = _mm_min_epu8(v, _mm_srli_epi16(v, 8));
        return _mm_cvtsi128_si32(_mm_minpos_epu16(_mm_and_si128(v, _mm_set1_epi16(255)))) & 255;
    }

    static int sum64(__m128i v) { return _mm_cvtsi128_si32(_mm_add_epi32(v, _mm_unpackhi_epi64(v, v))); }

    static void upsample(const uint8_t *samples, uint8_t *out)
    {
        const __m128i s = get(samples);
        /* each row of four with the means to its right, two rows a register */
        const __m128i next = _mm_shuffle_epi8(s, _mm_setr_epi8(1, 2, 3, 3, 5, 6, 7, 7, 9, 10, 11, 11, 13, 14, 15, 15));
        const __m128i odd = _mm_avg_epu8(s, next), r01 = _mm_unpacklo_epi8(s, odd), r23 = _mm_unpackhi_epi8(s, odd);
        const __m128i r00 = _mm_unpacklo_epi64(r01, r01), r11 = _mm_unpackhi_epi64(r01, r01);
        const __m128i r22 = _mm_unpacklo_epi64(r23, r23), r33 = _mm_unpackhi_epi64(r23, r23);
        const __m128i r02 = _mm_unpacklo_epi64(r01, r23), r13 = _mm_unpackhi_epi64(r01, r23);
        put(out, _mm_avg_epu8(r00, _mm_avg_epu8(r00, r01)));
        put(out + 16, _mm_avg_epu8(r11, _mm_avg_epu8(r11, r02)));
        put(out + 32, _mm_avg_epu8(r22, _mm_avg_epu8(r22, r13)));
        put(out + 48, _mm_avg_epu8(r33, _mm_avg_epu8(r33, r23)));
    }
    static void load(const uint8_t *y, const uint8_t *u, uint32_t stride, Quarter *q)
    {
        for (int r = 0; r < 4; r++)
            put(q->c[0] + 16 * r, _mm_unpacklo_epi64(get8(y + (size_t)2 * r * stride), get8(y + (size_t)(2 * r + 1) * stride)));
        for (int p = 0; p < 2; p++) {
            const uint8_t *c = u + p * stride / 2;
            put(q->samples[p],
                _mm_unpacklo_epi64(_mm_unpacklo_epi32(get4(c), get4(c + stride)),
                                   _mm_unpacklo_epi32(get4(c + (size_t)2 * stride), get4(c + (size_t)3 * stride))));
        }
    }
    static Sums sums(const uint8_t *p, int count)
    {
        const __m128i z = _mm_setzero_si128();
        __m128i sad = z, sq = z;
        for (int i = 0; i < count; i += 16) {
            const __m128i v = get(p + i), l = _mm_unpacklo_epi8(v, z), h = _mm_unpackhi_epi8(v, z);
            sad = _mm_add_epi32(sad, _mm_sad_epu8(v, z));
            sq = _mm_add_epi32(sq, _mm_add_epi32(_mm_madd_epi16(l, l), _mm_madd_epi16(h, h)));
        }
        return {sum64(sad), sum32(sq)};
    }
    static void shape(const uint8_t *y, Shape *s)
    {
        const __m128i z = _mm_setzero_si128();
        const __m128i y0 = get(y), y1 = get(y + 16), y2 = get(y + 32), y3 = get(y + 48);
        /* each half's rows to one row of eight, then each part's four columns to one */
        const __m128i l0 = _mm_min_epu8(y0, y1), l1 = _mm_min_epu8(y2, y3), h0 = _mm_max_epu8(y0, y1), h1 = _mm_max_epu8(y2, y3);
        __m128i l = _mm_min_epu8(_mm_unpacklo_epi64(l0, l1), _mm_unpackhi_epi64(l0, l1));
        __m128i h = _mm_max_epu8(_mm_unpacklo_epi64(h0, h1), _mm_unpackhi_epi64(h0, h1));
        l = _mm_min_epu8(l, _mm_srli_epi32(l, 16));
        l = _mm_and_si128(_mm_min_epu8(l, _mm_srli_epi32(l, 8)), _mm_set1_epi32(255));
        h = _mm_max_epu8(h, _mm_srli_epi32(h, 16));
        h = _mm_and_si128(_mm_max_epu8(h, _mm_srli_epi32(h, 8)), _mm_set1_epi32(255));
        const __m128i r = _mm_sub_epi32(h, l);
        s->parts = sum32(_mm_madd_epi16(r, r));
        _mm_storeu_si128(reinterpret_cast<__m128i *>(s->part_lo), l);
        _mm_storeu_si128(reinterpret_cast<__m128i *>(s->part_hi), h);
        l = _mm_min_epi32(l, _mm_shuffle_epi32(l, 0x4e));
        s->lo = _mm_cvtsi128_si32(_mm_min_epi32(l, _mm_shuffle_epi32(l, 0xb1)));
        h = _mm_max_epi32(h, _mm_shuffle_epi32(h, 0x4e));
        s->hi = _mm_cvtsi128_si32(_mm_max_epi32(h, _mm_shuffle_epi32(h, 0xb1)));
        /* the first and last columns, 16 bits a row */
        const __m128i first = _mm_set1_epi64x(255);
        const __m128i left = _mm_add_epi64(_mm_add_epi64(_mm_and_si128(y0, first), _mm_and_si128(y1, first)),
                                           _mm_add_epi64(_mm_and_si128(y2, first), _mm_and_si128(y3, first)));
        const __m128i right = _mm_add_epi64(_mm_add_epi64(_mm_srli_epi64(y0, 56), _mm_srli_epi64(y1, 56)),
                                            _mm_add_epi64(_mm_srli_epi64(y2, 56), _mm_srli_epi64(y3, 56)));
        const __m128i across = _mm_sub_epi64(right, left);
        s->gx = _mm_cvtsi128_si32(_mm_add_epi32(across, _mm_unpackhi_epi64(across, across)));
        s->gy = _mm_extract_epi16(_mm_sad_epu8(y3, z), 4) - _mm_cvtsi128_si32(_mm_sad_epu8(y0, z));
    }
    static void range(const uint8_t *p, int count, int *lo, int *hi)
    {
        __m128i l = _mm_set1_epi8(-1), h = _mm_setzero_si128();
        for (int i = 0; i < count; i += 16) {
            const __m128i v = get(p + i);
            l = _mm_min_epu8(l, v);
            h = _mm_max_epu8(h, v);
        }
        *lo = least(l);
        *hi = 255 - least(_mm_xor_si128(h, _mm_set1_epi8(-1)));
    }
    static void places(const uint8_t *y, int count, int lo, int hi, int bits, uint8_t *k)
    {
        const __m128i z = _mm_setzero_si128(), l = _mm_set1_epi8((char)lo), range = _mm_set1_epi8((char)(hi - lo));
        const __m128i s = _mm_set1_epi16(kScales.by[bits][hi - lo]), half = _mm_set1_epi16(2048);
        for (int i = 0; i < count; i += 16) {
            /* at most n * 4096 and a little: it fits 16 bits */
            const __m128i x = _mm_min_epu8(_mm_subs_epu8(get(y + i), l), range);
            put(k + i, _mm_packus_epi16(
                           _mm_srli_epi16(_mm_add_epi16(_mm_mullo_epi16(_mm_unpacklo_epi8(x, z), s), half), 12),
                           _mm_srli_epi16(_mm_add_epi16(_mm_mullo_epi16(_mm_unpackhi_epi8(x, z), s), half), 12)));
        }
    }
    static void edge(int a, int c, uint8_t *k)
    {
        const int b = 128 - std::abs(a);
        const __m128i z = _mm_setzero_si128(), top = _mm_set1_epi16(256), step = _mm_set1_epi16((short)(2 * b));
        __m128i row = _mm_add_epi16(_mm_mullo_epi16(_mm_set1_epi16((short)a), _mm_setr_epi16(-7, -5, -3, -1, 1, 3, 5, 7)),
                                    _mm_set1_epi16((short)(-7 * b + 8 * c + 128)));
        for (int i = 0; i < 64; i += 16) {
            const __m128i next = _mm_add_epi16(row, step);
            put(k + i, _mm_packus_epi16(_mm_srli_epi16(_mm_max_epi16(z, _mm_min_epi16(top, row)), 2),
                                        _mm_srli_epi16(_mm_max_epi16(z, _mm_min_epi16(top, next)), 2)));
            row = _mm_add_epi16(next, step);
        }
    }
    /* k is at most kEdgeFull, so a pair of products fits 16 bits */
    static __m128i dot(const uint8_t *v, const uint8_t *k, int count)
    {
        const __m128i one = _mm_set1_epi16(1);
        __m128i s = _mm_madd_epi16(_mm_maddubs_epi16(get(v), get(k)), one);
        for (int i = 16; i < count; i += 16)
            s = _mm_add_epi32(s, _mm_madd_epi16(_mm_maddubs_epi16(get(v + i), get(k + i)), one));
        return s;
    }
    static void weigh(const uint8_t *const c[3], int planes, const uint8_t *k, int count, Weighted *s)
    {
        const __m128i z = _mm_setzero_si128();
        __m128i w = z;
        for (int i = 0; i < count; i += 16)
            w = _mm_add_epi32(w, _mm_sad_epu8(get(k + i), z));
        s->w = sum64(w);
        const __m128i luma = _mm_hadd_epi32(dot(k, k, count), dot(c[0], k, count));
        const __m128i chroma = planes < 3 ? z : _mm_hadd_epi32(dot(c[1], k, count), dot(c[2], k, count));
        const __m128i t = _mm_hadd_epi32(luma, chroma);
        s->ww = _mm_cvtsi128_si32(t);
        s->wc[0] = _mm_extract_epi32(t, 1);
        s->wc[1] = _mm_extract_epi32(t, 2);
        s->wc[2] = _mm_extract_epi32(t, 3);
    }
    static void halves(const uint8_t *y, int from, uint8_t *k)
    {
        const __m128i t = _mm_set1_epi8((char)from);
        for (int i = 0; i < 64; i += 16) {
            const __m128i v = get(y + i);
            put(k + i, _mm_cmpeq_epi8(_mm_max_epu8(v, t), v));
        }
    }
    static void weigh_halves(const uint8_t *const c[3], int planes, const uint8_t *k, Weighted *s)
    {
        const __m128i z = _mm_setzero_si128();
        __m128i w = z;
        for (int i = 0; i < 64; i += 16)
            w = _mm_sub_epi8(w, get(k + i));
        s->w = s->ww = sum64(_mm_sad_epu8(w, z));
        for (int p = 0; p < 3; p++) {
            __m128i t = z;
            for (int i = 0; p < planes && i < 64; i += 16)
                t = _mm_add_epi32(t, _mm_sad_epu8(_mm_and_si128(get(c[p] + i), get(k + i)), z));
            s->wc[p] = sum64(t);
        }
    }
    static void pack_halves(const uint8_t *k, uint8_t *out)
    {
        for (int i = 0; i < 64; i += 16, out += 2) {
            const int m = _mm_movemask_epi8(get(k + i));
            std::memcpy(out, &m, 2);
        }
    }
    static void part(const uint8_t *p, int part, uint8_t *out)
    {
        const __m128 a = _mm_castsi128_ps(get(p + 32 * (part >> 1))), b = _mm_castsi128_ps(get(p + 32 * (part >> 1) + 16));
        put(out, _mm_castps_si128(part & 1 ? _mm_shuffle_ps(a, b, 0xdd) : _mm_shuffle_ps(a, b, 0x88)));
    }
    static void pack(const uint8_t *k, int count, int bits, uint8_t *out)
    {
        const __m128i pair = _mm_set1_epi16((short)(1 | 1 << (8 + bits))), four = _mm_set1_epi32(1 | 1 << (16 + 2 * bits));
        for (int i = 0; i < count; i += 16, out += 2 * bits) {
            /* four places a 32-bit lane, then the lanes together */
            const __m128i v = _mm_madd_epi16(_mm_maddubs_epi16(get(k + i), pair), four);
            const uint64_t a = (uint64_t)_mm_cvtsi128_si64(v), b = (uint64_t)_mm_extract_epi64(v, 1);
            const uint64_t lo = (a & 0xffffffff) | a >> (32 - 4 * bits), hi = (b & 0xffffffff) | b >> (32 - 4 * bits);
            const uint64_t all = lo | hi << (8 * bits);
            std::memcpy(out, &all, (size_t)(2 * bits));
        }
    }
};
#else
using Simd = Scalar;
#endif

/* The squared RGB error of a quarter, of its luma and of its chroma. */
struct Error {
    float luma, chroma;
};
/* What a line over the weights leaves of all of it. */
Error line_error(const Error &all, const Sums sum[3], const Weighted &w)
{
    const int spread = 64 * w.ww - w.w * w.w;
    if (spread <= 0)
        return all;
    const float inverse = (1.0f / 64) / (float)spread;
    auto taken = [&](int c) {
        const float cov = (float)(64 * w.wc[c] - w.w * sum[c].s);
        return kWeight[c] * cov * cov * inverse;
    };
    return {std::max(0.0f, all.luma - taken(0)),
            all.chroma > 0 ? std::max(0.0f, all.chroma - (taken(1) + taken(2))) : 0.0f};
}

/* How much of the squared luma error a line over the weights takes off. */
float luma_fit(int sum, const Weighted &w)
{
    const int spread = 64 * w.ww - w.w * w.w;
    const float cov = (float)(64 * w.wc[0] - w.w * sum);
    return spread > 0 ? cov * cov / (float)spread : 0;
}

/* A channel's ends, at weights 0 and full, by least squares; held to lo and
 * hi, past which lie levels the picture does not have. */
void line_ends(int n, int sum, const Weighted &w, int c, int full, int lo, int hi, uint8_t *a, uint8_t *b)
{
    const int spread = n * w.ww - w.w * w.w;
    const float slope = spread > 0 ? (float)(n * w.wc[c] - w.w * sum) / (float)spread : 0.0f;
    const float at0 = ((float)sum - slope * (float)w.w) / (float)n;
    const float least = (float)lo, most = (float)hi;
    auto held = [&](float v) { return (uint8_t)(std::max(least, std::min(most, v)) + 0.5f); };
    *a = held(at0);
    *b = held(at0 + slope * (float)full);
}

/* The offset c that puts a part f / 64 of a quarter past an edge of
 * direction |a| = 4 i. */
struct EdgeOffsets {
    int8_t c[33][65];
    EdgeOffsets()
    {
        for (int i = 0; i < 33; i++) {
            uint8_t k[64];
            int f = 0, last = 0;
            for (int o = -127; o <= 127; o++) {
                Scalar::edge(-4 * i, o, k);
                int sum = 0;
                for (uint8_t v : k)
                    sum += v;
                for (; f <= 64 && 64 * f <= sum; f++)
                    c[i][f] = (int8_t)(o > -127 && 64 * f - last < sum - 64 * f ? o - 1 : o);
                last = sum;
            }
            for (; f <= 64; f++)
                c[i][f] = 127;
        }
    }
};

/* The straight edge that parts a quarter of two colours: its direction is the
 * luma's summed gradient, its offset what keeps the mean. */
bool find_edge(const Shape &s, int sum, int *a, int *c)
{
    static const EdgeOffsets offsets;
    const int size = std::abs(s.gx) + std::abs(s.gy), range = s.hi - s.lo;
    if (!size || !range)
        return false;
    *a = (int)(128.0f * (float)s.gx / (float)size + 128.5f) - 128;
    int f = (int)((float)(sum - 64 * s.lo) / (float)range + 0.5f);
    /* Turned half round, with the colours swapped, where b would be negative
     * or a past its byte. */
    if (s.gy < 0 ? *a != -128 : *a == 128) {
        *a = -*a;
        f = 64 - f;
    }
    *c = offsets.c[(std::abs(*a) + 2) / 4][f];
    return true;
}

/* Where tile t's planes are: in the atlas, or for the last column and row,
 * which go on past the picture's sides, in pad, an atlas of its own. */
struct Planes {
    const uint8_t *y, *u;   /* V half a stride past U */
    uint32_t stride;
};
Planes locate(const uint8_t *atlas, uint32_t w, uint32_t h, uint32_t t, uint8_t pad[24 * 16])
{
    const uint32_t across = tiles_across(w), x0 = t % across * kVideoTile, y0 = t / across * kVideoTile;
    if (x0 + kVideoTile <= w && y0 + kVideoTile <= h)
        return {atlas + (size_t)y0 * w + x0, atlas + (size_t)(h + y0 / 2) * w + x0 / 2, w};
    const uint8_t *uv = atlas + (size_t)w * h;
    for (uint32_t y = 0; y < 16; y++)
        for (uint32_t x = 0; x < 16; x++)
            pad[16 * y + x] = atlas[(size_t)std::min(y0 + y, h - 1) * w + std::min(x0 + x, w - 1)];
    for (uint32_t y = 0; y < 8; y++)
        for (uint32_t x = 0; x < 8; x++) {
            const uint8_t *s = uv + (size_t)std::min(y0 / 2 + y, h / 2 - 1) * w + std::min(x0 / 2 + x, w / 2 - 1);
            pad[16 * (16 + y) + x] = s[0];
            pad[16 * (16 + y) + 8 + x] = s[w / 2];
        }
    return {pad, pad + 256, 16};
}

/* Quarter i of a tile, with its luma's sums and its means; its error as one
 * colour. */
template <class Ops> Error load_quarter(const Planes &p, uint32_t i, Quarter *q)
{
    const uint32_t x = (i & 1) * 8, y = (i >> 1) * 8;
    Ops::load(p.y + (size_t)y * p.stride + x, p.u + (size_t)y / 2 * p.stride + x / 2, p.stride, q);
    q->sum[0] = Ops::sums(q->c[0], 64);
    const Sums u = Ops::sums(q->samples[0], 16), v = Ops::sums(q->samples[1], 16);
    q->mean[0] = (uint8_t)((q->sum[0].s + 32) >> 6);
    q->mean[1] = (uint8_t)((u.s + 8) >> 4);
    q->mean[2] = (uint8_t)((v.s + 8) >> 4);
    const int eu = 16 * u.ss - u.s * u.s, ev = 16 * v.ss - v.s * v.s;
    q->plain = !eu && !ev;
    q->upsampled = q->shaped = q->edged = q->halved = false;
    q->fine = 0;
    return {kWeight[0] / 64 * (float)(64 * q->sum[0].ss - q->sum[0].s * q->sum[0].s),
            kWeight[1] / 4 * (float)eu + kWeight[2] / 4 * (float)ev};
}
template <class Ops> void upsample(Quarter *q)
{
    if (q->upsampled)
        return;
    q->upsampled = true;
    for (int p = 0; p < 2; p++) {
        if (q->plain) {   /* nothing reads its pixels */
            const int v = q->samples[p][0];
            q->sum[1 + p] = {64 * v, 64 * v * v};
        } else {
            Ops::upsample(q->samples[p], q->c[1 + p]);
            q->sum[1 + p] = Ops::sums(q->c[1 + p], 64);
        }
    }
}
template <class Ops> void find_shape(Quarter *q)
{
    if (!q->shaped)
        Ops::shape(q->c[0], &q->shape);
    q->shaped = true;
}

/* A plain quarter's chroma sums need no weighing. */
void weigh_plain(const Quarter &q, Weighted *s)
{
    for (int p = 0; p < 2; p++)
        s->wc[1 + p] = s->w * q.samples[p][0];
}
template <class Ops> void weigh(const Quarter &q, const uint8_t *k, Weighted *s)
{
    const uint8_t *const c[3] = {q.c[0], q.c[1], q.c[2]};
    Ops::weigh(c, q.plain ? 1 : 3, k, 64, s);
    if (q.plain)
        weigh_plain(q, s);
}
/* Each into k and weighed: the quarter's edge, false when it has none; its
 * lumas with one bit; and with 2 or 3. */
template <class Ops> bool weigh_edge(Quarter *q, uint8_t *k)
{
    if (!find_edge(q->shape, q->sum[0].s, &q->dir, &q->off))
        return false;
    Ops::edge(q->dir, q->off, k);
    weigh<Ops>(*q, k, &q->edge);
    return q->edged = true;
}
template <class Ops> void find_halves(const Quarter &q, int lo, int hi, uint8_t *k)
{
    if (lo == hi)
        std::memset(k, 0, 64);
    else
        Ops::halves(q.c[0], lo + kScales.half[hi - lo], k);
}
template <class Ops> void weigh_halves(Quarter *q, uint8_t *k)
{
    const uint8_t *const c[3] = {q->c[0], q->c[1], q->c[2]};
    find_halves<Ops>(*q, q->shape.lo, q->shape.hi, k);
    Ops::weigh_halves(c, q->plain ? 1 : 3, k, &q->half);
    if (q->plain)
        weigh_plain(*q, &q->half);
    q->halved = true;
}
template <class Ops> void weigh_line(Quarter *q, int bits, uint8_t *k)
{
    Ops::places(q->c[0], 64, q->shape.lo, q->shape.hi, bits, k);
    weigh<Ops>(*q, k, &q->line);
    q->fine = bits;
}

/* Chroma ends over weights 0 to full. */
template <class Ops> void chroma_ends(const Quarter &q, const Weighted &w, int full, uint8_t *out)
{
    for (int p = 1; p < 3; p++) {
        if (q.plain) {
            out[p] = out[3 + p] = q.samples[p - 1][0];
            continue;
        }
        int lo, hi;
        Ops::range(q.c[p], 64, &lo, &hi);
        line_ends(64, q.sum[p].s, w, p, full, lo, hi, out + p, out + 3 + p);
    }
}

template <class Ops> void code_split(const Quarter &q, uint8_t *out)
{
    for (int i = 0; i < 4; i++, out += 12) {
        alignas(16) uint8_t px[3][16], k[16];
        const uint8_t *const part[3] = {px[0], px[1], px[2]};
        const int lo = q.shape.part_lo[i], hi = q.shape.part_hi[i];
        Ops::part(q.c[0], i, px[0]);
        Ops::places(px[0], 16, lo, hi, 3, k);
        out[0] = (uint8_t)lo;
        out[3] = (uint8_t)hi;
        if (q.plain) {
            out[1] = out[4] = q.samples[0][0];
            out[2] = out[5] = q.samples[1][0];
        } else {
            Weighted w;
            Ops::part(q.c[1], i, px[1]);
            Ops::part(q.c[2], i, px[2]);
            Ops::weigh(part, 3, k, 16, &w);
            for (int p = 1; p < 3; p++) {
                int least, most;
                Ops::range(px[p], 16, &least, &most);
                line_ends(16, Ops::sums(px[p], 16).s, w, p, 7, least, most, out + p, out + 3 + p);
            }
        }
        Ops::pack(k, 16, 3, out + 6);
    }
}

template <class Ops> void code_edge(Quarter *q, uint8_t *k, uint8_t *out)
{
    if (!q->edged && !weigh_edge<Ops>(q, k)) {   /* there is one, or the kind would not pay */
        q->dir = -128;
        q->off = 0;
        Ops::edge(q->dir, q->off, k);
        weigh<Ops>(*q, k, &q->edge);
    }
    /* The offset that keeps the mean of two colours is a little off with a
     * third: the nearest ones are tried. */
    const uint8_t *const c[3] = {q->c[0], q->c[1], q->c[2]};
    const int sum = q->sum[0].s;
    Weighted w = q->edge;
    int off = q->off;
    for (int o : {std::max(-127, q->off - 6), std::min(127, q->off + 6)}) {
        Weighted t;
        Ops::edge(q->dir, o, k);
        Ops::weigh(c, 1, k, 64, &t);
        if (luma_fit(sum, t) > luma_fit(sum, w)) {
            w = t;
            off = o;
        }
    }
    if (off != q->off && !q->plain) {   /* its chroma too */
        Ops::edge(q->dir, off, k);
        weigh<Ops>(*q, k, &w);
    }
    line_ends(64, sum, w, 0, kEdgeFull, 0, 255, out, out + 3);
    chroma_ends<Ops>(*q, w, kEdgeFull, out);
    out[6] = (uint8_t)(q->dir + 128);
    out[7] = (uint8_t)(off + 128);
}

template <class Ops> void code_quarter(Quarter *q, uint32_t kind, uint8_t *out)
{
    std::memset(out + texels(kind) * 4 - 4, 0, 4);   /* what a kind leaves unused is in its last texel */
    if (kind == kFlat) {
        std::memcpy(out, q->mean, 3);
        return;
    }
    if (kind == kExact) {
        std::memcpy(out, q->samples, 32);
        std::memcpy(out + 32, q->c[0], 64);
        return;
    }
    alignas(16) uint8_t k[64];
    find_shape<Ops>(q);
    upsample<Ops>(q);
    if (kind == kSplit)
        return code_split<Ops>(*q, out);
    if (kind == kEdge)
        return code_edge<Ops>(q, k, out);
    const bool samples = kind >= kChroma1;
    const int bits = kind == kChroma1 ? 1 : kind == kChroma3 ? 3 : (int)(kind - kEdge), n = (1 << bits) - 1;
    uint8_t lo = (uint8_t)q->shape.lo, hi = (uint8_t)q->shape.hi;
    if (bits < 3) {   /* the ends least squares puts on the places, and the places between them */
        if (bits == 1 && !q->halved)
            weigh_halves<Ops>(q, k);
        if (bits == 2 && q->fine != 2)
            weigh_line<Ops>(q, 2, k);
        line_ends(64, q->sum[0].s, bits == 1 ? q->half : q->line, 0, n, 0, 255, &lo, &hi);
        hi = std::max(lo, hi);
        if (bits == 1)
            find_halves<Ops>(*q, lo, hi, k);
        else
            Ops::places(q->c[0], 64, lo, hi, 2, k);
    } else if (samples || q->fine == 3) {
        Ops::places(q->c[0], 64, lo, hi, 3, k);
    } else {
        weigh_line<Ops>(q, 3, k);
    }
    uint8_t *to = out + (samples ? 34 : 6);
    if (samples) {
        std::memcpy(out, q->samples, 32);
        out[32] = lo;
        out[33] = hi;
    } else {
        out[0] = lo;
        out[3] = hi;
        chroma_ends<Ops>(*q, bits == 1 ? q->half : q->line, n, out);
    }
    if (bits == 1)
        Ops::pack_halves(k, to);
    else
        Ops::pack(k, 64, bits, to);
}

}  // namespace

uint32_t tile_data_bytes(uint32_t header)
{
    uint32_t n = 0;
    if (header >> 24)
        for (uint32_t q = 0; q < 4; q++)
            n += texels(kind_of(header, q));
    return n * 4;
}

TileCoder::TileCoder(uint32_t w, uint32_t h, bool simd)
    : w_(w), h_(h), simd_(simd), tiles_((size_t)tiles_across(w) * tiles_down(h)), early_(tiles_.size() * kMostTileTexels * 4),
      open_(tiles_.size())
{
}

void TileCoder::clear(bool like_last)
{
    count_ = coded_ = 0;
    if (!like_last)
        price_ = kBestTilePrice;
    least_ = std::max(kBestTilePrice, std::min(price_ / 2, kMostLeast));
    first_ = std::max(price_, kFirstStep * least_);
}

bool TileCoder::best(size_t i) const
{
    return price_ <= kBestTilePrice || tiles_[i].flat_error <= kBestTilePrice * 16;
}

void TileCoder::add(const uint8_t *atlas, uint32_t t)
{
    simd_ ? take<Simd>(atlas, t, first_) : take<Scalar>(atlas, t, first_);
}

size_t TileCoder::add_best(const uint8_t *atlas, uint32_t t)
{
    simd_ ? take<Simd>(atlas, t, least_) : take<Scalar>(atlas, t, least_);
    Tile &d = tiles_[count_ - 1];
    d.chosen = d.early;
    return d.chosen.bytes;
}

/* Measured, and coded at a price while its pixels are at hand. */
template <class Ops> void TileCoder::take(const uint8_t *atlas, uint32_t t, float price)
{
    Tile *d = &tiles_[count_++];
    uint8_t pad[24 * 16];
    const Planes planes = locate(atlas, w_, h_, t, pad);
    Quarter quarters[4];
    d->t = t;
    int mean[3] = {0, 0, 0};
    float flat = 0;
    for (int i = 0; i < 4; i++) {
        Quarter &q = quarters[i];
        const Error all = load_quarter<Ops>(planes, (uint32_t)i, &q);
        const float total = all.luma + all.chroma;
        flat += total;
        for (int c = 0; c < 3; c++) {
            mean[c] += q.mean[c];
        }
        for (auto &kind : d->error)
            kind[i] = total;
        /* Not worth the bytes of any other kind at the least price. */
        if (total <= least_ * 4)
            continue;
        alignas(16) uint8_t k[64];
        upsample<Ops>(&q);
        find_shape<Ops>(&q);
        const Sums &u = q.sum[1], &v = q.sum[2];
        const Error pixels = {all.luma, kWeight[1] / 64 * (float)(64 * u.ss - u.s * u.s) +
                                            kWeight[2] / 64 * (float)(64 * v.ss - v.s * v.s)};
        if (weigh_edge<Ops>(&q, k)) {
            const Error e = line_error(pixels, q.sum, q.edge);
            d->error[kEdge][i] = e.luma + e.chroma;
        }
        /* The other kinds take 8 bytes more than an edge, and 8 more again
         * than one bit a pixel: with this little error left they do not pay. */
        if (d->error[kEdge][i] <= least_ * 8)
            continue;
        weigh_halves<Ops>(&q, k);
        const Error coarse = line_error(pixels, q.sum, q.half);
        const float one = coarse.luma + coarse.chroma;
        d->error[kLine1][i] = one;
        if (one <= least_ * 8)
            continue;
        const int bits = least_ < kThreeBits ? 3 : 2;
        weigh_line<Ops>(&q, bits, k);
        const Error fine = line_error(pixels, q.sum, q.line);
        const float other = fine.luma + fine.chroma;
        d->error[kLine2][i] = bits == 2 ? other : other + kTwoPart * (one - other);
        d->error[kLine3][i] = bits == 2 ? other * kThreePart : other;
        d->error[kChroma1][i] = coarse.luma;
        d->error[kChroma3][i] = fine.luma * (bits == 2 ? kThreePart : 1);
        d->error[kExact][i] = 0;
        d->error[kSplit][i] = kWeight[0] * kSplitLuma * (float)q.shape.parts + all.chroma * kSplitChroma;
    }
    for (int c = 0; c < 3; c++) {
        d->flat[c] = (uint8_t)((mean[c] + 2) >> 2);
        for (int i = 0; i < 4; i++) {
            const float off = (float)(quarters[i].mean[c] - d->flat[c]);
            flat += kWeight[c] * 64 * off * off;
        }
    }
    d->flat_error = flat;
    d->early = priced(*d, price);
    d->at = coded_;
    for (int i = 0; d->early.bytes && i < 4; i++) {
        code_quarter<Ops>(&quarters[i], d->early.kind[i], &early_[coded_]);
        coded_ += texels(d->early.kind[i]) * 4;
    }
}

TileCoder::Choice TileCoder::priced(const Tile &t, float price) const
{
    Choice c = {0, {kFlat, kFlat, kFlat, kFlat}};
    if (always_flat(t))
        return c;
    float cost;
#if defined(__SSE4_1__)
    if (simd_) {
        const __m128 each = _mm_set1_ps(price);
        __m128 best = _mm_add_ps(_mm_loadu_ps(t.error[0]), _mm_mul_ps(each, _mm_set1_ps(4)));
        __m128i which = _mm_setzero_si128();
        auto add = [&](int k, __m128 *b, __m128i *w) {
            const __m128 e = _mm_add_ps(_mm_loadu_ps(t.error[k]), _mm_mul_ps(each, _mm_set1_ps(kBytes[k])));
            *w = _mm_blendv_epi8(*w, _mm_set1_epi32(k), _mm_castps_si128(_mm_cmplt_ps(e, *b)));
            *b = _mm_min_ps(e, *b);
        };
        auto sum = [](__m128 v) {
            const __m128 pair = _mm_add_ps(v, _mm_movehl_ps(v, v));
            return _mm_cvtss_f32(_mm_add_ss(pair, _mm_shuffle_ps(pair, pair, 1)));
        };
        for (int k : kOwnNumber)
            add(k, &best, &which);
        __m128 exact = best;
        __m128i with_exact = which;
        add(kChroma1, &best, &which);
        add(kExact, &exact, &with_exact);
        cost = sum(best);
        const float other = sum(exact);
        if (other < cost) {
            cost = other;
            which = with_exact;
        }
        which = _mm_shuffle_epi8(which, _mm_setr_epi8(0, 4, 8, 12, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1));
        const int packed = _mm_cvtsi128_si32(which);
        std::memcpy(c.kind, &packed, 4);
    } else
#endif
    {
        float best[4], exact[4];
        uint8_t with_exact[4];
        auto add = [&](int k, int i, float *b, uint8_t *w) {
            const float e = t.error[k][i] + price * kBytes[k];
            if (e < b[i]) {
                b[i] = e;
                w[i] = (uint8_t)k;
            }
        };
        for (int i = 0; i < 4; i++) {
            best[i] = t.error[0][i] + price * 4;
            for (int k : kOwnNumber)
                add(k, i, best, c.kind);
            exact[i] = best[i];
            with_exact[i] = c.kind[i];
            add(kChroma1, i, best, c.kind);
            add(kExact, i, exact, with_exact);
        }
        cost = (best[0] + best[2]) + (best[1] + best[3]);
        const float other = (exact[0] + exact[2]) + (exact[1] + exact[3]);
        if (other < cost) {
            cost = other;
            std::memcpy(c.kind, with_exact, 4);
        }
    }
    if (t.flat_error > cost)
        c.bytes = 4 * (texels(c.kind[0]) + texels(c.kind[1]) + texels(c.kind[2]) + texels(c.kind[3]));
    return c;
}

size_t TileCoder::bytes_at(float price) const
{
    size_t n = 0;
    for (size_t i = 0; i < count_; i++)
        if (tiles_[i].chosen.bytes || price < price_)   /* flat at a price, flat at a higher one */
            n += priced(tiles_[i], price).bytes;
    return n;
}

size_t TileCoder::choose(size_t limit)
{
    /* The search goes from the last picture's price, which this one's is near
     * and add() coded at, to a price that fits and one that does not, then
     * closer. Priced high enough every tile is flat and takes nothing. A
     * higher price never gives a tile more bytes: one that takes as many at
     * both ends is settled for every price between, and not priced again. */
    size_t open = 0, settled = 0, n = 0;
    for (size_t i = 0; i < count_; i++) {
        n += tiles_[i].early.bytes;
        tiles_[i].tried = tiles_[i].early;
        tiles_[i].chosen = Choice();
        if (!always_flat(tiles_[i]))
            open_[open++] = (uint32_t)i;
    }
    auto at = [&](float price) {
        size_t sum = settled;
        for (size_t j = 0; j < open; j++) {
            Tile &t = tiles_[open_[j]];
            t.tried = priced(t, price);
            sum += t.tried.bytes;
        }
        return sum;
    };
    bool fitted = false, passed = false;
    /* The price tried bounds the search from above, when it fits, or below. */
    auto bound = [&](bool fits) {
        (fits ? fitted : passed) = true;
        size_t left = 0;
        for (size_t j = 0; j < open; j++) {
            Tile &t = tiles_[open_[j]];
            (fits ? t.chosen : t.over) = t.tried;
            if (fitted && passed && t.chosen.bytes == t.over.bytes)
                settled += t.chosen.bytes;
            else
                open_[left++] = open_[j];
        }
        open = left;
        return fits;
    };
    float price = first_, over = least_, step = kFirstStep;
    if (!bound(n <= limit)) {
        do {
            over = price;
            price *= step;
            step *= step;
        } while (!bound(at(price) <= limit));
    } else {
        while (price > least_) {
            const float lower = price > step * least_ ? price / step : least_;
            if (!bound(at(lower) <= limit)) {
                over = lower;
                break;
            }
            price = lower;
            step *= step;
        }
    }
    while (price > least_ && price > 1.1f * over) {
        const float mid = std::sqrt(over * price);
        (bound(at(mid) <= limit) ? price : over) = mid;
    }
    price_ = price;
    n = 0;
    for (size_t i = 0; i < count_; i++)
        n += tiles_[i].chosen.bytes;
    return n;
}

uint32_t TileCoder::encode(const uint8_t *atlas, size_t i, uint32_t at, uint8_t *out) const
{
    const Tile &t = tiles_[i];
    if (!t.chosen.bytes)
        return t.flat[0] | (uint32_t)t.flat[1] << 8 | (uint32_t)t.flat[2] << 16;
    uint32_t header = (at + kTileDataBias) << 13;
    for (uint32_t p = 0; p < 4; p++) {
        const uint32_t kind = t.chosen.kind[p];
        header |= kind == kExact ? kExactBit | (uint32_t)kChroma1 << (3 * p) : kind << (3 * p);
    }
    const uint8_t *early = t.early.bytes ? &early_[t.at] : nullptr;
    if (early && !std::memcmp(t.chosen.kind, t.early.kind, 4)) {
        std::memcpy(out, early, t.chosen.bytes);
        return header;
    }
    uint8_t pad[24 * 16];
    Planes planes = {nullptr, nullptr, 0};
    for (uint32_t p = 0; p < 4; p++) {
        const uint32_t kind = t.chosen.kind[p], n = texels(kind) * 4;
        if (early && kind == t.early.kind[p]) {
            std::memcpy(out, early, n);
        } else {
            if (!planes.y)
                planes = locate(atlas, w_, h_, t.t, pad);
            Quarter q;
            simd_ ? load_quarter<Simd>(planes, p, &q) : load_quarter<Scalar>(planes, p, &q);
            simd_ ? code_quarter<Simd>(&q, kind, out) : code_quarter<Scalar>(&q, kind, out);
        }
        out += n;
        if (early)
            early += texels(t.early.kind[p]) * 4;
    }
    return header;
}

/* ---- drawing ------------------------------------------------------------ */

const char *const kTileShaderLibrary = R"(#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D u_image;
uniform vec2 u_size;
uniform float u_bank;
uint word(ivec2 p) {
    uvec4 t = uvec4(texelFetch(u_image, p, 0) * 255.0 + 0.5);
    return t.r | t.g << 8 | t.b << 16 | t.a << 24;
}
uint at(int i) { return word(ivec2(i & 255, i >> 8)); }
float byte_of(uint w, int i) { return float((w >> (8 * i)) & 255u); }
vec3 colour(uint w) { return vec3(byte_of(w, 0), byte_of(w, 1), byte_of(w, 2)); }
float place(int i, int bit, int bits) {
    int s = bit & 31;
    uint v = at(i + (bit >> 5)) >> s;
    if (s + bits > 32) v |= at(i + (bit >> 5) + 1) << (32 - s);
    int n = (1 << bits) - 1;
    return float(int(v) & n) / float(n);
}
vec3 tile_yuv(ivec2 p) {
    ivec2 t = p >> 4;
    if (u_bank > 0.5) t.x += (int(u_size.x) + 15) >> 4;
    uint h = word(t);
    if (h >> 24 == 0u) return colour(h);
    int part = ((p.y >> 3) & 1) * 2 + ((p.x >> 3) & 1);
    int i = int(h >> 13) - 2048;
    bool exact = (h >> 12 & 1u) != 0u;
    uint kinds = h;
    for (int q = 0; q < part; q++) {
        uint k = kinds & 7u;
        i += exact && k == 6u ? 24 : int((0xfbc86421u >> (4u * k)) & 15u);
        kinds >>= 3;
    }
    int kind = int(kinds & 7u);
    ivec2 q = p & 7;
    if (kind >= 6) {
        int bits = kind == 6 ? 1 : 3;
        uint e = at(i + 8);
        float y = exact && kind == 6 ? byte_of(at(i + 8 + q.y * 2 + (q.x >> 2)), q.x & 3)
            : mix(byte_of(e, 0), byte_of(e, 1), place(i, 272 + (q.y * 8 + q.x) * bits, bits));
        int r = q.y >> 1, c = q.x >> 1;
        int r2 = clamp(r + (q.y & 1) * 2 - 1, 0, 3), c2 = min(c + (q.x & 1), 3);
        uint u = at(i + r), u2 = at(i + r2), v = at(i + 4 + r), v2 = at(i + 4 + r2);
        vec2 near = vec2(byte_of(u, c) + byte_of(u, c2), byte_of(v, c) + byte_of(v, c2));
        vec2 far = vec2(byte_of(u2, c) + byte_of(u2, c2), byte_of(v2, c) + byte_of(v2, c2));
        return vec3(y, near * 0.375 + far * 0.125);
    }
    int side = 8, bits = kind - 1;
    if (kind == 5) {
        i += 3 * ((q.y >> 2) * 2 + (q.x >> 2));
        q &= 3;
        side = 4;
        bits = 3;
    }
    uint c0 = at(i);
    if (kind == 0) return colour(c0);
    uint c1 = at(i + 1);
    float k;
    if (kind == 1) {
        int a = int((c1 >> 16) & 255u) - 128, b = 128 - abs(a), c = int(c1 >> 24) - 128;
        k = float(clamp(a * (2 * q.x - 7) + b * (2 * q.y - 7) + 8 * c + 128, 0, 256)) / 256.0;
    } else {
        k = place(i, 48 + (q.y * side + q.x) * bits, bits);
    }
    return mix(colour(c0), vec3(byte_of(c0, 3), byte_of(c1, 0), byte_of(c1, 1)), k);
}
vec3 tile_rgb(ivec2 p) {
    vec3 c = (tile_yuv(p) - vec3(0.0, 128.0, 128.0)) / 255.0;
    return clamp(vec3(c.x + 1.402 * c.z, c.x - 0.344136 * c.y - 0.714136 * c.z, c.x + 1.772 * c.y), 0.0, 1.0);
}
)";

std::string tile_fragment_shader()
{
    return std::string(kTileShaderLibrary) + R"(uniform float u_opacity;
in vec2 v_uv;
out vec4 o_color;
void main() {
    o_color = vec4(tile_rgb(ivec2(clamp(floor(v_uv * u_size), vec2(0.0), u_size - 1.0))), u_opacity);
})";
}

namespace {

/* tile_yuv() of the shader, name for name. */
struct Reader {
    const uint8_t *texture;
    uint32_t word(uint32_t x, uint32_t y) const
    {
        const uint8_t *t = texture + ((size_t)y * kTileTexW + x) * 4;
        return (uint32_t)t[0] | (uint32_t)t[1] << 8 | (uint32_t)t[2] << 16 | (uint32_t)t[3] << 24;
    }
    uint32_t at(uint32_t i) const { return word(i % kTileTexW, i / kTileTexW); }
    static float byte_of(uint32_t w, uint32_t i) { return (float)(w >> (8 * i) & 255); }
    static float mix(float a, float b, float k) { return a * (1 - k) + b * k; }
    float place(uint32_t i, uint32_t bit, uint32_t bits) const
    {
        const uint32_t s = bit & 31, n = (1u << bits) - 1;
        uint32_t v = at(i + bit / 32) >> s;
        if (s + bits > 32)
            v |= at(i + bit / 32 + 1) << (32 - s);
        return (float)(v & n) / (float)n;
    }
    void yuv(uint32_t across, unsigned bank, uint32_t x, uint32_t y, float o[3]) const
    {
        const uint32_t h = word(x / 16 + (bank ? across : 0), y / 16);
        if (!(h >> 24)) {
            for (uint32_t c = 0; c < 3; c++)
                o[c] = byte_of(h, c);
            return;
        }
        const uint32_t part = (y >> 3 & 1) * 2 + (x >> 3 & 1), kind = kind_of(h, part);
        uint32_t i = tile_data_at(h);
        for (uint32_t q = 0; q < part; q++)
            i += texels(kind_of(h, q));
        uint32_t qx = x & 7, qy = y & 7;
        if (kind >= kChroma1) {
            const uint32_t bits = kind == kChroma1 ? 1 : 3, e = at(i + 8);
            o[0] = kind == kExact ? byte_of(at(i + 8 + qy * 2 + qx / 4), qx & 3)
                                  : mix(byte_of(e, 0), byte_of(e, 1), place(i, 272 + (qy * 8 + qx) * bits, bits));
            const uint32_t r = qy / 2, c = qx / 2, c2 = std::min(c + (qx & 1), 3u);
            const uint32_t r2 = qy & 1 ? std::min(r + 1, 3u) : r ? r - 1 : 0;
            for (uint32_t p = 0; p < 2; p++) {
                const uint32_t near = at(i + 4 * p + r), far = at(i + 4 * p + r2);
                o[1 + p] = (byte_of(near, c) + byte_of(near, c2)) * 0.375f + (byte_of(far, c) + byte_of(far, c2)) * 0.125f;
            }
            return;
        }
        uint32_t side = 8, bits = kind - kEdge;
        if (kind == kSplit) {
            i += 3 * ((qy >> 2) * 2 + (qx >> 2));
            qx &= 3;
            qy &= 3;
            side = 4;
            bits = 3;
        }
        const uint32_t c0 = at(i);
        if (kind == kFlat) {
            for (uint32_t c = 0; c < 3; c++)
                o[c] = byte_of(c0, c);
            return;
        }
        const uint32_t c1 = at(i + 1);
        float k;
        if (kind == kEdge) {
            const int a = (int)(c1 >> 16 & 255) - 128, c = (int)(c1 >> 24) - 128;
            const int v = a * (2 * (int)qx - 7) + (128 - std::abs(a)) * (2 * (int)qy - 7) + 8 * c + 128;
            k = (float)std::max(0, std::min(256, v)) / 256;
        } else {
            k = place(i, 48 + (qy * side + qx) * bits, bits);
        }
        o[0] = mix(byte_of(c0, 0), byte_of(c0, 3), k);
        o[1] = mix(byte_of(c0, 1), byte_of(c1, 0), k);
        o[2] = mix(byte_of(c0, 2), byte_of(c1, 1), k);
    }
};

}  // namespace

void tiles_to_rgb(const uint8_t *texture, uint32_t w, uint32_t h, unsigned bank, uint8_t *out)
{
    const Reader r{texture};
    const uint32_t across = tiles_across(w);
    for (uint32_t y = 0; y < h; y++)
        for (uint32_t x = 0; x < w; x++, out += 3) {
            float c[3];
            r.yuv(across, bank, x, y, c);
            c[1] -= 128;
            c[2] -= 128;
            out[0] = level(c[0] + 1.402f * c[2]);
            out[1] = level(c[0] - 0.344136f * c[1] - 0.714136f * c[2]);
            out[2] = level(c[0] + 1.772f * c[1]);
        }
}

}  // namespace crk
