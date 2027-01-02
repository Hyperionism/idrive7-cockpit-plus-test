/* SPDX-License-Identifier: MPL-2.0
 * Copyright (C) 2026 Robert Nisipeanu */
/* A moving picture as 16x16 tiles in a persistent RGBA8 Texture2DBuffer,
 * drawn by a GLSL ES 3.00 shader (VideoConfig pan_blocks, where the display
 * draws 3.00).
 *
 * The texture is kTileTexW texels wide. Its first tiles_down(h) rows hold two
 * banks of tile headers side by side, one texel a tile, laid out as the
 * picture is; u_bank picks the bank drawn. The rows below are the pool the
 * headers point into. A texel is one little-endian 32-bit word.
 *
 * A header whose top byte is 0 is a flat tile, its Y, U and V in bits 0-23.
 * Any other has the kinds of the tile's four 8x8 quarters, 3 bits each from
 * bit 0: top left, top right, bottom left, bottom right; and from bit 13 the
 * texel its data starts at, plus kTileDataBias, which keeps the top byte from
 * 0. The quarters' data follow each other in that order:
 *
 *   kFlat     4 B  one colour: Y U V
 *   kEdge     8 B  two colours each side of a straight edge
 *   kLine1   16 B  two colours, a 1-bit place between them for each pixel
 *   kLine2   24 B  the same with 2 bits
 *   kLine3   32 B  the same with 3 bits
 *   kSplit   48 B  four 4x4 parts of 12 B, each two colours and 3 bits a pixel
 *   kChroma1 44 B  every chroma sample, and luma as kLine1's
 *   kChroma3 60 B  every chroma sample, and luma as kLine3's
 *   kExact   96 B  every chroma and luma sample; it shares kChroma1's number,
 *                  and bit 12 says which of the two the tile's are
 *
 * Two colours are Y0 U0 V0 Y1 U1 V1; the places follow from bit 48, row by
 * row, the left pixel lowest. The last three have 16 U and 16 V samples, then
 * 64 Y, or Y0 Y1 and the places from bit 16 of that texel. An edge's last two
 * bytes are its direction and offset: with a = byte 6 - 128, b = 128 - |a| and
 * c = byte 7 - 128, pixel (x, y) of the quarter is
 * clamp(a (2x - 7) + b (2y - 7) + 8 c + 128, 0, 256) / 256 of the way from
 * the first colour to the second.
 *
 * Colours are full-range BT.601 YUV, as the atlas's (yuv_atlas.h). Chroma
 * samples are upsampled where the atlas shader sites them, inside their
 * quarter. A picture whose sides are not multiples of 16 is coded as if its
 * last column and row went on. */
#ifndef CRK_VIDEO_TILES_H
#define CRK_VIDEO_TILES_H

#include <stddef.h>
#include <stdint.h>
#include <string>
#include <vector>

namespace crk {

constexpr uint32_t kVideoTile = 16;
constexpr uint32_t kTileTexW = 256;
constexpr uint32_t kTileDataBias = 1u << 11;
/* The texels of the largest tile. */
constexpr uint32_t kMostTileTexels = 96;
/* The price (TileCoder) past which a better tile is not worth its bytes. */
constexpr float kBestTilePrice = 8;

inline uint32_t tiles_across(uint32_t w) { return (w + kVideoTile - 1) / kVideoTile; }
inline uint32_t tiles_down(uint32_t h) { return (h + kVideoTile - 1) / kVideoTile; }
/* The most data a picture's tiles hold together: half a byte a pixel. */
inline size_t tile_data_max(uint32_t w, uint32_t h) { return (size_t)tiles_across(w) * tiles_down(h) * 128; }
/* The texture's rows: the headers, and a pool of two pictures' data, so a
 * new one never needs the texels of the one shown. */
inline uint32_t tile_tex_h(uint32_t w, uint32_t h)
{
    return tiles_down(h) + (uint32_t)((2 * tile_data_max(w, h) / 4 + kTileTexW - 1) / kTileTexW);
}
/* Bytes of the data header points at, 0 for a flat tile; and its first texel. */
uint32_t tile_data_bytes(uint32_t header);
inline uint32_t tile_data_at(uint32_t header) { return (header >> 13) - kTileDataBias; }

/* The shader's part that reads the tiles: vec3 tile_rgb(ivec2 p), the
 * picture's colour at pixel p, 0 to 1. u_image the texture, sampled nearest;
 * u_size the picture's w x h; u_bank the header bank. It starts with the
 * #version line. */
extern const char *const kTileShaderLibrary;
/* The fragment shader over a whole quad, u_opacity as the atlas shader's. */
std::string tile_fragment_shader();

/* CPU twin of tile_rgb(): the w x h x 3 bytes it draws from the texture. */
void tiles_to_rgb(const uint8_t *texture, uint32_t w, uint32_t h, unsigned bank, uint8_t *out);

/* Codes tiles of one picture size within a byte limit. The error a kind
 * leaves is measured for each quarter; a price in squared error a byte then
 * picks each tile's kinds, and the lowest price whose data fit the limit is
 * used, down to kBestTilePrice. */
class TileCoder {
public:
    /* simd: the SSE4.1 path where there is one; both give the same bytes. */
    TileCoder(uint32_t w, uint32_t h, bool simd = true);

    /* Starts a picture. One like the last is priced no lower than about
     * half its price, so what only a lower one would code is not
     * measured. */
    void clear(bool like_last = true);
    /* Takes tile t (row by row, each once) of the atlas: measures it, and
     * codes it as the last picture's price would have it. */
    void add(const uint8_t *atlas, uint32_t t);
    /* The same as well as it gets, for after choose(): its data's bytes. */
    size_t add_best(const uint8_t *atlas, uint32_t t);
    void drop_last() { coded_ = tiles_[--count_].at; }
    size_t count() const { return count_; }

    /* Chooses the kinds of the tiles added so their data take at most limit
     * bytes; what they take. A limit of 0 makes every tile flat. */
    size_t choose(size_t limit);
    /* The price choose() settled on. */
    float price() const { return price_; }
    /* No price would code the i-th tile better than it was chosen. */
    bool best(size_t i) const;
    /* What the tiles' data take at a price. */
    size_t bytes_at(float price) const;

    /* The i-th tile added, as chosen: which it is, its data's bytes, and
     * those bytes written to out; its header with the data at texel at. */
    uint32_t tile(size_t i) const { return tiles_[i].t; }
    uint32_t bytes(size_t i) const { return tiles_[i].chosen.bytes; }
    uint32_t encode(const uint8_t *atlas, size_t i, uint32_t at, uint8_t *out) const;

private:
    /* A tile's kinds at a price; bytes 0: one colour for all of it. */
    struct Choice {
        uint32_t bytes;
        uint8_t kind[4];
    };
    struct Tile {
        float error[9][4];    /* by kind and quarter */
        float flat_error;     /* of one colour for the whole tile */
        uint32_t t;
        Choice chosen;        /* at the lowest price known to fit */
        Choice over;          /* at the highest known not to */
        Choice tried;         /* at the price tried last */
        Choice early;         /* what add() coded, at early_[at] */
        size_t at;
        uint8_t flat[3];
    };
    template <class Ops> void take(const uint8_t *atlas, uint32_t t, float price);
    Choice priced(const Tile &t, float price) const;
    /* Four quarters take 16 bytes: this little error pays for none. */
    bool always_flat(const Tile &t) const { return t.flat_error <= least_ * 16; }

    uint32_t w_, h_;
    bool simd_;
    float price_ = kBestTilePrice, least_ = kBestTilePrice;
    float first_ = kBestTilePrice;   /* what add() codes at, and choose() tries first */
    std::vector<Tile> tiles_;
    size_t count_ = 0;
    std::vector<uint8_t> early_;   /* the tiles as add() coded them, one after another */
    size_t coded_ = 0;
    std::vector<uint32_t> open_;   /* choose()'s: the tiles not settled */
};

}  // namespace crk

#endif
