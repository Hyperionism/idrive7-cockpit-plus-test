static void fusion_e2e()
{
    fake_va::patterned=true; fake_va::calls.clear();
    const char *zoomfile="./cockpit-native-zoom";
    const char *marker="./cockpit-hud-junction";
    std::ofstream(zoomfile)<<140; std::ofstream(marker)<<"on=0\n";
    Rig r(false,6000,false,true,true);r.feed.reset();r.sc.backend="id7";r.sc.targets[2].share=true;r.start();
    FeedConfig fc;fc.socket=r.path;fc.video.w=1632;fc.video.h=720;fc.video.fps=30;
    fc.video.level_bits=2;fc.scaled_level_bits=2;fc.video.pan_blocks=true;fc.video.map_updates=true;
    fc.vpp_scale=true;fc.always_packed=false;fc.hud_w=272;fc.hud_h=288;fc.hud_crop=1;fc.hud_zoom=133;
    fc.hud_width_pct=34;fc.hud_offset_x=144;fc.hud_offset_y=4;fc.hud_filter=1;fc.hud_black_background=true;
    MapFeeds mf(fc,true,true,10);mf.set_stream(true,false,woc::Picture::Shown);
    uint64_t gpu=0,full=0,roi=0,accepted=0,decode_count=0,sent=0,last_roi_id=0;
    unsigned content=0;
    OutputPart last_roi; uint64_t last_roi_gen=0;
    std::unique_ptr<cr::Client> theme;
    {
      woc::VideoConfig vc;vc.drm_device="/dev/null";vc.udp_port=free_udp_port();vc.tex_width=1632;vc.tex_height=720;vc.tex_level_bits=2;vc.legacy_atlas_rounding=true;vc.optional_gpu_fallback=true;vc.picture_fps=0;
      woc::VideoProducer prod(vc);Rtp rtp(vc.udp_port);
      std::vector<uint8_t> frame;woc::VideoProducer::HudRoiFrame hr;
      bool rejected=false;
      std::shared_ptr<cr::PictureSet> bad;
      int64_t real=e2e_now();
      auto tick=[&](int ms) {
          const int64_t end=e2e_now()+ms;
          do {
             const auto next=e2e_now();r.now+=next-real;real=next;
             uint64_t id=0;bool same=false;OutputPart part;uint32_t w=0,h=0;HudPart hp;
             if(prod.take(&frame,&id,&same,&part,&w,&h,&hp)){
                auto picture=prod.take_picture();
                if(same)mf.repeat(id,r.now);
                else if(picture){gpu++;if(!part.set())mf.set_frame_size(w,h,hp);mf.offer_picture(picture,id,part,r.now);}
                else if(part.set())mf.offer_part(&frame,id,part,r.now);
                else {full++;mf.set_frame_size(w,h,hp);mf.offer(&frame,id,r.now);}
             }
             if(prod.take_hud_roi(&hr)){
                roi++;last_roi=hr.part;last_roi_gen=hr.generation;last_roi_id=hr.id;
                if(mf.offer_fusion_roi(&hr.atlas,hr.id,hr.part,hr.generation,r.now))accepted++;
             }
             for(int round=0;round<50;round++){
                std::vector<pollfd> fds;auto first=r.svc->poll_fds(&fds);int n=fds.empty()?0:poll(fds.data(),fds.size(),0);
                r.port.tick(r.now);r.svc->after_poll(fds,first,r.now);
                bool pending=(mf.cluster()&&mf.cluster()->wants_write())||(mf.hud_feed()&&mf.hud_feed()->wants_write())||(theme&&theme->wants_write());
                mf.poll(r.now);if(theme)theme->poll(r.now);
                if(round>0&&n<=0&&!pending)break;
             }
             uint64_t gen=0;auto req=mf.fusion_request(&gen);
             prod.set_hud_roi(req,gen,10);prod.set_part(mf.part());
             if (!rejected && prod.failure().empty() && mf.recover_picture_import()) rejected=true;
             prod.want_pictures(!rejected && mf.wants_pictures());
             auto set=prod.pictures();
             if (!rejected && bad) mf.pictures(bad);
             prod.use_pictures(!rejected && !bad && mf.pictures(set)?set:nullptr);
             usleep(1000);
          }while(e2e_now()<end);
      };
      auto send=[&](int n){for(int i=0;i<n;i++){rtp.send(sent==0?"1632x720":nullptr,sent==0,uint8_t(((content++*7)%95)+1));sent++;tick(35);}};
      auto counts=[&](const char *name,int n,bool expect_gpu,bool need_hud){
        tick(80);uint64_t c0=mf.cluster()->scaled_frames(), h0=mf.hud_feed()?mf.hud_feed()->scaled_frames():0;
        uint64_t g0=gpu,f0=full,r0=roi,a0=accepted;
        send(n);tick(100);
        unsigned long long dmain=mf.cluster()->scaled_frames()-c0,dhud=mf.hud_feed()?mf.hud_feed()->scaled_frames()-h0:0;
        unsigned long long dg=gpu-g0,df=full-f0,dr=roi-r0,da=accepted-a0;
        auto part=mf.part();auto s=mf.status("decode");
        std::printf("FUSION-E2E %s input=%d gpu=%llu whole=%llu main_worker=%llu hud_worker=%llu roi=%llu accepted=%llu part=%ux%u->%ux%u gpu_gate=%d state=%s/%s last_roi=%ux%u\n",
            name,n,dg,df,dmain,dhud,dr,da,part.w,part.h,part.dw,part.dh,mf.wants_pictures(),s.state.c_str(),s.hud_state.c_str(),last_roi.w,last_roi.h);
        ok("fusion e2e: expected primary path",expect_gpu?dg>unsigned(n*7/10)&&dmain<=unsigned(n/10+2):df>unsigned(n*7/10)&&dmain>unsigned(n*7/10));
        if(expect_gpu&&need_hud)ok("fusion e2e: independent ROI produces visible HUD",dr>=unsigned(n/5)&&da>=unsigned(n/6)&&dhud>=unsigned(n/6)&&mf.hud_feed()&&mf.hud_feed()->status("decode").state=="showing");
        if(expect_gpu&&!need_hud)ok("fusion e2e: no HUD ROI while off/yielded",dr==0&&dhud==0);
        if(!expect_gpu&&need_hud)ok("fusion e2e: existing CPU fallback HUD visible",dhud>=unsigned(n/6)&&mf.hud_feed()&&mf.hud_feed()->status("decode").state=="showing");
      };
      send(85);
      counts("native-original-dual",60,false,true);
      mf.enable_fusion(true);send(100);
      counts("native-fused",60,true,true);
      ok("fusion e2e: native target dimensions remain 1088x480 and original HUD 508x540",mf.part().dw==1088&&mf.part().dh==480&&last_roi.w==508&&last_roi.h==540);
      const auto stale_part=last_roi; const auto stale_gen=last_roi_gen; const auto stale_id=last_roi_id;
      theme.reset(new cr::Client("cockpit_fusion",r.path));tick(200);
      const cr::EffectOptions fx{"#version 100\nvoid main(){gl_FragColor=vec4(0.0);}","",0};
      cr::LayerOptions bg;bg.target="panel";theme->effect(bg,fx);tick(200);
      cr::Host host;host.into="panel";host.target="map";host.x=144;host.y=76;host.w=1632;host.h=540;host.src_x=0;host.src_y=50;host.src_w=1088;host.src_h=360;
      host.mask_mode=1;host.mask_feather=52;theme->host(host);send(55);
      counts("fullview-fused",60,true,true);
      ok("fusion e2e: FullView 1632x540 primary and original HUD ROI",mf.part().dw==1632&&mf.part().dh==540&&last_roi.w==508);
      bool mask=false;
      if(auto *graph=r.gpu.graph("panel"))for(const auto &q:graph->shown.quads) {
          const auto m=q.second.uniforms.find("u_mask");
          const auto bank=q.second.uniforms.find("u_bank");
          if(q.second.visible && m!=q.second.uniforms.end()&&m->second.size()==4&&m->second[0]==1&&bank!=q.second.uniforms.end())mask=true;
      }
      ok("fusion e2e: Cockpit FullView tile shader has actual mask and selected bank",mask);
      // HUD popup suppresses auxiliary GPU operation, not primary; no reconnect.
      r.port.stock_map(0x322,0x01000322);send(65);
      counts("fullview-popup",60,true,false);
      r.port.stock_unmap(0x322,0x01000322);send(55);
      counts("fullview-resume",45,true,true);
      mf.set_stream(true,true,woc::Picture::Shown);
      ok("fusion e2e: no auxiliary requests while frozen",!mf.fusion_request(nullptr).set());
      mf.set_stream(true,false,woc::Picture::Shown);send(20);
      const auto last_before_bmw=last_roi_gen;
      mf.set_bmw_route(true);tick(150);
      ok("fusion e2e: OEM navigation owns both targets",!mf.cluster()&&!mf.hud_feed()&&!mf.wants_frames()&&!mf.fusion_request(nullptr).set());
      mf.set_bmw_route(false);send(60);
      counts("oem-resume",45,true,true);
      ok("fusion e2e: new generation after OEM takeover",last_roi_gen>last_before_bmw);
      // Zoom change while no new RTP packet; old packet cannot be handed to new geometry.
      uint64_t before_roi=accepted,before_sent=sent;mf.set_hud_geometry(0,0,0,0,150,0,0,false,false,true,false);tick(650);
      std::printf("FUSION-E2E STATIC sent=%llu roi_delta=%llu last_roi=%ux%u generation=%llu\n",(unsigned long long)(sent-before_sent),(unsigned long long)(accepted-before_roi),last_roi.w,last_roi.h,(unsigned long long)last_roi_gen);
      ok("fusion e2e: stale ROI after geometry change is refused",!mf.offer_fusion_roi(&hr.atlas,stale_id,stale_part,stale_gen,r.now));
      ok("fusion e2e: recrop from retained surface while stream stationary",accepted>before_roi&&last_roi.h==480);
      std::ofstream(marker)<<"on=1 x=446 y=190 w=204 h=144 cx=320 cy=220 cw=360 ch=560\n";
      mf.set_hud(false);send(65);
      counts("junction-fused",60,true,true);
      ok("fusion e2e: junction source ROI 588x402",last_roi.w==588&&last_roi.h==402);
      std::ofstream(marker)<<"on=0\n";send(45);
      counts("cluster-only",45,true,false);
      // CR drops the set and its counters on import rejection. Inspect while it is active.
      const std::string crstatus=r.svc->server().status_text(r.now);
      const size_t at=crstatus.find(" frames as pictures on the GPU");
      const int crframes=at==std::string::npos?-1:std::atoi(crstatus.c_str()+crstatus.rfind(' ',at-1));
      std::printf("FUSION-E2E CR-GPU-FRAMES=%d\n",crframes);
      ok("fusion e2e: primary CR receives GPU Picture frames",gpu>100&&crframes>100);
      // Return original route without new H264 SPS/connection.
      mf.enable_fusion(false);mf.set_hud(true);send(60);
      counts("return-current-fallback",60,false,true);
      // The descriptor travels over the normal Unix socket. The host GPU
      // cannot map /dev/null, so the renderer returns a pictures error.
      bad.reset(new cr::PictureSet);
      bad->w=1632;bad->h=540;bad->pitch=1632;bad->uv_at=1632*540;
      bad->fds.push_back(open("/dev/null",O_RDONLY));
      mf.enable_fusion(true);send(90);
      ok("fusion e2e: renderer import refused once, no decoder restart",
         rejected && prod.failure().empty() && mf.cluster()->failure().empty());
      counts("import-fallback",45,false,true);
      decode_count=e2e_decoded(prod);
      ok("fusion e2e: one real UDP H264 producer; every input counted once",decode_count==sent && unsigned(fake_va::count_prefix("decode "))==sent);
    }
    ok("fusion e2e: no decode over a still-referenced surface",fake_va::count("overwritten")==0);
    std::printf("FUSION-E2E TOTAL sent=%llu decode_count=%llu actual_calls=%d gpu=%llu roi=%llu accepted=%llu\n",(unsigned long long)sent,(unsigned long long)decode_count,fake_va::count_prefix("decode "),(unsigned long long)gpu,(unsigned long long)roi,(unsigned long long)accepted);
    fake_va::patterned=false;
}

int main(int argc, char **argv) {
    signal(SIGPIPE, SIG_IGN);
    setvbuf(stdout, nullptr, _IONBF, 0);
    if (argc == 2 && std::string(argv[1]) == "--driver") return run_driver();
    fusion_e2e();
    return failures ? 1 : 0;
}
