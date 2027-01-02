// SPDX-License-Identifier: GPL-3.0-only
'use strict';
module.exports = edit => {
  edit('src/map_feeds.h',r=>{
    r('    OutputPart part() const { return cluster_ && !hud_ ? cluster_->part() : OutputPart(); }',`    OutputPart part() const {
        if (cluster_) return hud_ ? OutputPart() : cluster_->part();
        if (!hud_ || !user_hud_on_ || sport_pause_ || hud_junc_.on || hud_junc_.preview ||
            !live_ || frozen_ || !hud_->connected() || !hud_->takes_frames() ||
            hud_->part() != candidate_ || !stable_) return OutputPart();
        return candidate_;
    }`);
    r('    FeedConfig base_;',`    OutputPart candidate_;
    int64_t candidate_since_ = 0;
    bool stable_ = false;
    void settle_part(int64_t now) {
        OutputPart p;
        if (base_.vpp_scale && !cluster_ && hud_ && user_hud_on_ && !sport_pause_ &&
            !hud_junc_.on && !hud_junc_.preview && live_ && !frozen_ &&
            hud_->connected() && hud_->takes_frames()) p = hud_->part();
        if (!p.set() || p != candidate_ || now < candidate_since_) {
            candidate_ = p;
            candidate_since_ = now;
        }
        stable_ = p.set() && now - candidate_since_ >= 1000;
    }
    FeedConfig base_;`);
  });
  edit('src/map_feeds.cpp',r=>{
    r('fc.vpp_scale = false;   /* the HUD scales whole frames */','fc.vpp_scale = base_.vpp_scale;   // only part() can enable solo HUD VPP');
    r('        hud_->poll(now_ms);\n    feed_hud(now_ms);','        hud_->poll(now_ms);\n    settle_part(now_ms);\n    feed_hud(now_ms);');
    r('    feed_hud(now_ms);\n    return renderer_ev;', '    settle_part(now_ms);\n    feed_hud(now_ms);\n    return renderer_ev;');
    r('    if (cluster_)\n        cluster_->offer_part(atlas, id, part, now_ms);',`    if (cluster_ && !hud_)
        cluster_->offer_part(atlas, id, part, now_ms);
    else if (!cluster_ && hud_ && part.set() && part == this->part())
        hud_->offer_part(atlas, id, part, now_ms);`);
  });
  edit('src/map_feed.h',r=>{
    r('    bool in_worker_roi_ = false;', '    bool in_worker_roi_ = false;\n    bool held_vpp_ = false, worker_vpp_ = false;');
  });
  edit('src/map_feed.cpp',r=>{
    // VPP also owns short buffers, but must not inflate the dual-output counters.
    r('    held_.swap(*atlas);', '    held_vpp_ = false;\n    held_.swap(*atlas);');
    r('        in_worker_roi_ = is_roi;', '        in_worker_roi_ = is_roi;\n        worker_vpp_ = is_roi && held_vpp_;');
    r('            roi_submits_++;', '            if (!held_vpp_) roi_submits_++;');
    r('            roi_drops_stale_++;', '            if (!held_vpp_) roi_drops_stale_++;');
    r('            if (take_roi)\n                roi_sent_++;','            if (take_roi && !worker_vpp_)\n                roi_sent_++;');
    r('                roi_drops_unseen_++;','                if (!worker_vpp_) roi_drops_unseen_++;');
    for (const n of [12,16]) {
      const indent = ' '.repeat(n);
      r('\n'+indent+'roi_drops_gen_++;','\n'+indent+'if (!worker_vpp_) roi_drops_gen_++;');
    }
    r('            shape_.hud_junc_bypass = false;',`            shape_.hud_junc_bypass = false;
            if (cfg_.vpp_scale && dw <= cw && dh <= ch)
                part_ = OutputPart{cx, cy, cw, ch, dw, dh};`);
    r('    hold(atlas, id);\n    held_part_ = part;',`    if (cfg_.target == "hud") {
        if (!atlas || atlas->size() != size_t(part.dw)*part.dh*3/2 || !scaling_ ||
            part.dw != shape_.dw || part.dh != shape_.dh || !worker_.idle()) return;
        // Reuse the short-buffer lifecycle, including stale geometry and hidden drops.
        // Do not let latest() hand a scaled picture to a newly enabled cluster.
        hold(atlas, id);
        held_vpp_ = true;
        held_roi_w_ = part.dw;
        held_roi_h_ = part.dh;
        held_roi_gen_ = roi_geom_gen_;
        send_pending(now_ms);
        count_second(now_ms);
        return;
    }
    hold(atlas, id);
    held_part_ = part;`);
    r('            held_roi_w_ != shape_.crop_w || held_roi_h_ != shape_.crop_h) {',`            !((held_roi_w_ == shape_.crop_w && held_roi_h_ == shape_.crop_h) ||
              (cfg_.target == "hud" && part_.set() && held_roi_w_ == part_.dw && held_roi_h_ == part_.dh))) {`);
  });
  edit('test/map_feed_test.cpp',r=>{
    r('        sfc.socket = sr.path;\n        MapFeeds sfeeds', '        sfc.socket = sr.path;\n        sfc.vpp_scale = true;\n        MapFeeds sfeeds');
    r('        /* latest() on ROI-only HUD feed',`        ok("solo VPP: stable solo geometry", sfeeds.part().set() && sfeeds.part().dw == 288);
        const OutputPart p = sfeeds.part();
        std::vector<uint8_t> short_frame(expect_hud, 128);
        std::fill_n(short_frame.begin(),288*288,204);
        sfeeds.offer_part(&short_frame, 700, p, sr.now);
        pump_feeds(sr, sfeeds, 300);
        const auto filtered = hud_r8(sr);
        ok("solo VPP: scaled atlas goes through worker and rounded corners", filtered.size()==expect_hud &&
           filtered != single_px4 && filtered.front()==16 && filtered[144*288+144]==204);
        const FeedStatus solo = sfeeds.status("decode");
        ok("solo VPP: dual ROI counters unchanged", !solo.hud_roi_submits && !solo.hud_roi_sent && !solo.hud_roi_drops);
        sfeeds.set_hud_geometry(0,272,288,1,150,0,0,false,true,true,false);
        pump_feeds(sr,sfeeds,250);
        short_frame.assign(expect_hud,128);
        sfeeds.offer_part(&short_frame,800,p,sr.now);
        ok("solo VPP: stale part rejected during debounce", !sfeeds.part().set() && short_frame.size()==expect_hud);
        pump_feeds(sr,sfeeds,1100);
        ok("solo VPP: new output size", sfeeds.part().dw==272 && sfeeds.part().dh==288);
        sfeeds.set_cluster(true);
        ok("solo VPP: dual consumer immediately restores full frame", !sfeeds.part().set());
        /* latest() on ROI-only HUD feed`);
  });
  edit('src/atlas_scale.cpp',r=>{
    r("    /* Y, from the crop's top-left */",`    uint8_t *du = d + (size_t)dw_ * dh_, *dv = du + dw_ / 2;
    if (dw_ == w_ && dh_ == h_ && crop_w_ == w_ && crop_h_ == h_) {
        // Already scaled by VPP. Keep filtering, quantization and corners below.
        std::memcpy(d,src,dst_bytes());
    } else {
    /* Y, from the crop's top-left */`);
    r('    uint8_t *du = d + (size_t)dw_ * dh_, *dv = du + dw_ / 2;\n    plane(su,', '    plane(su,');
    r('    const uint8_t *round_lut = bits_ ? rlut_ : nullptr;',`    }
    const uint8_t *round_lut = bits_ ? rlut_ : nullptr;`);
  });
};
