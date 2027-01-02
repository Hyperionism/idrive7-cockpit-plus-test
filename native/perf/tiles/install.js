// SPDX-License-Identifier: GPL-3.0-only
'use strict';
module.exports = (edit,copy) => {
  for (const ext of ['cpp','h']) {
    copy('video_tiles.'+ext,'kit/video_tiles.'+ext);
    copy('tile_upload.'+ext,'src/tile_upload.'+ext);
  }
  copy('tile_effects.inc','src/tile_effects.inc');
  edit('Makefile', r => r('CORE_SRC = src/slots.cpp','CORE_SRC = src/tile_upload.cpp kit/video_tiles.cpp src/slots.cpp'));
  edit('src/compositor.h',r=>r('    int mask_fx_[3]', '    int tile_fx_[3] = {};\n    bool tile_tried_ = false;\n    int mask_fx_[3]'));
  edit('src/compositor.cpp',r=>{
    r('namespace crs {','namespace crs {\n#include "tile_effects.inc"');
    r('    for (int fx : mask_fx_)','    for (int fx : tile_fx_) if (fx) gpu_->drop_effect(fx);\n    for (int fx : mask_fx_)');
    r('    const size_t bytes = atlas * (packed_only ? 3 : 4)',`    // Never replace normal map_updates, composite, HUD or legacy clients.
    const bool candidate = packed_only && is_fv && vp.map_updates;
    if (candidate && !tile_tried_) {
        tile_tried_ = true;
        std::string why;
        if (!(tile_fx_[0] = gpu_->effect(kQuadVertexShader300, crk::tile_fragment_shader().c_str(), &why)) ||
            !(tile_fx_[1] = gpu_->effect(kQuadVertexShader300, cockpit_tile_mask().c_str(), &why)) ||
            !(tile_fx_[2] = gpu_->effect(kQuadVertexShader300, edge_tile_shader().c_str(), &why)))
            log_warn("video tiles unavailable, keeping blocks: %s", why.c_str());
    }
    const bool tiles = candidate && tile_fx_[2];
    const size_t bytes = (tiles ? 6u * 1024 * 1024 : 0) + atlas * (packed_only ? 3 : 4)`);
    r('                                 vp, now_ms, indexed));',`                                 vp, now_ms, indexed));
    if (tiles) static_cast<VideoLayer *>(e.layer.get())->enable_tiles(tile_fx_);`);
  });
  edit('src/video_layer.h',r=>{
    r('#include "map_upload.h"', '#include "map_upload.h"\n#include "tile_upload.h"');
    r('    bool dictionary() const',`    void enable_tiles(const int *fx) {
        if (!p_.always_packed || p_.w != 1632 || p_.h != 720 || g_) return;
        tile_fx_ = fx;
        std::vector<uint8_t>().swap(packed_);
        tiles_.reset(new TileUpload(p_.w,p_.h));
    }
    bool dictionary() const`);
    r('    int atlas_effect_, block_effect_;',`    const int *tile_fx_ = nullptr;
    std::unique_ptr<TileUpload> tiles_;
    bool tile_bank(unsigned bank);
    int atlas_effect_, block_effect_;`);
  });
  edit('src/video_layer.cpp',r=>{
    r('        const uint32_t bw = crk::block_texels_w(p_.w), bh = crk::block_texels_h(p_.h);\n        good =',`        if (tiles_) {
            tiles_->reset();
            block_buf_[0] = g->buffer(TexFormat::RGBA8, crk::kTileTexW, crk::tile_tex_h(p_.w,p_.h), Sampling::Nearest);
            if (block_buf_[0] && make_block_quads(g)) {
                make_edge_quads();
                clock_.reset(now_ms);
                return true;
            }
            if (block_quad_) g->drop_quad(block_quad_);
            if (block_buf_[0]) g->drop_buffer(block_buf_[0]);
            block_quad_ = block_buf_[0] = 0;
            tiles_.reset();
            packed_.resize(crk::block_bytes(p_.w,p_.h));
        }
        const uint32_t bw = crk::block_texels_w(p_.w), bh = crk::block_texels_h(p_.h);
        good =`);
    r('    block_quad_ = g->quad(masked ? mask_fx_[1] : block_effect_, r);',`    block_quad_ = g->quad(tiles_ ? tile_fx_[masked ? 1 : 0] : (masked ? mask_fx_[1] : block_effect_), r);
    const float bank = tiles_ ? tiles_->bank() : 0;`);
    r('g->texture(block_quad_, "u_image", block_buf_[0]) &&', 'g->texture(block_quad_, "u_image", block_buf_[0]) &&\n              (!tiles_ || g->uniform(block_quad_, "u_bank", &bank, 1)) &&');
    r('            q = g_->quad(edge_fx_[k], er);',`            const float bank = tiles_ ? tiles_->bank() : 0;
            q = g_->quad(tiles_ ? tile_fx_[2] : edge_fx_[k], er);`);
    r('(!k || !dictionary_ || g_->uniform(q, "u_indexed", &indexed, 1)) &&',`(!tiles_ || g_->uniform(q, "u_bank", &bank, 1)) &&
                       (!k || !dictionary_ || g_->uniform(q, "u_indexed", &indexed, 1)) &&`);
    r('        staged_.raw = staged_.accepted = write_packed(staged_.rects, whole, buffer_stale_, &written);',`        if (tiles_) {
            if (buffer_stale_) tiles_->mark_all();
            else tiles_->mark(staged_.rects, shown_.data(), front_.data(), 0, 0);
            // One frame can never spend more than the old full packed write.
            const size_t limit = std::max(tiles_->least_limit(), std::min(crk::block_bytes(p_.w,p_.h), size_t(360*1024)));
            if (!tiles_->plan(front_.data(), limit)) {
                staged_ = Staged();
                front_pending_ = false;
                return Stage::Idle;
            }
            staged_.raw = tiles_->bytes();
            staged_.accepted = tiles_->write(g_,block_buf_[0],&written);
            written = written && tile_bank(tiles_->next_bank());
        } else staged_.raw = staged_.accepted = write_packed(staged_.rects, whole, buffer_stale_, &written);`);
    r('void VideoLayer::committed(bool ok, int64_t now_ms)',`bool VideoLayer::tile_bank(unsigned bank)
{
    const float value = bank;
    bool ok = g_->uniform(block_quad_, "u_bank", &value, 1);
    for (int q : edge_quad_[1])
        if (q) ok = g_->uniform(q, "u_bank", &value, 1) && ok;
    return ok;
}

void VideoLayer::committed(bool ok, int64_t now_ms)`);
    r('    clock_.sent(now_ms);\n    if (s.kind == Kind::Blocks',`    clock_.sent(now_ms);
    if (tiles_ && s.packed) {
        tiles_->commit(ok);
        if (!ok) tile_bank(tiles_->bank());
        else if (!s.whole) tiles_->copy_coded(shown_.data(), front_.data());
    }
    if (s.kind == Kind::Blocks`);
  });
};
