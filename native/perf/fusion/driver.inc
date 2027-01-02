static int run_driver(){
  signal(SIGPIPE,SIG_IGN);
  Rig r(false,6000,false,true,true);r.feed.reset();r.sc.backend="id7";r.sc.targets[2].share=true;r.start();
  const auto port=free_udp_port();
  std::ofstream("driver.meta")<<r.path<<" "<<port;
  Rtp rtp(port);
  auto start=e2e_now(),last=start,next=start+900;unsigned sent=0;
  std::unique_ptr<cr::Client> theme;
  while(e2e_now()-start<10600){
    auto now=e2e_now();r.now+=now-last;last=now;
    if(now>=next) {
       rtp.send(sent==0?"1632x720":nullptr,sent==0,uint8_t(((sent*7)%95)+1));sent++;next+=40;
    }
    if(!theme&&now-start>4850){
       theme.reset(new cr::Client("cockpit_fusion",r.path));
       const cr::EffectOptions fx{"#version 100\nvoid main(){gl_FragColor=vec4(0.0);}","",0};
       cr::LayerOptions bg;bg.target="panel";theme->effect(bg,fx);
       cr::Host host;host.into="panel";host.target="map";host.x=144;host.y=76;host.w=1632;host.h=540;host.src_x=0;host.src_y=50;host.src_w=1088;host.src_h=360;
       host.mask_mode=1;host.mask_feather=52;theme->host(host);
    }
    std::vector<pollfd> fds;auto first=r.svc->poll_fds(&fds);int n=fds.empty()?0:poll(fds.data(),fds.size(),0);
    (void)n;r.port.tick(r.now);r.svc->after_poll(fds,first,r.now);
    if(theme) theme->poll(r.now);
    usleep(1500);
  }
  std::cout<<"RTP frames sent "<<sent<<std::endl<<r.svc->server().status_text(r.now)<<std::endl;
  return 0;
}
