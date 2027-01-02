// SPDX-License-Identifier: GPL-3.0-only
#include <cassert>
#include <cstdio>
#include <cmath>
#include <ctime>
#include <algorithm>
#include "block_pack.h"
#include "video_layer.h"
#include "fake_graph.h"
#include "tile_pictures.h"
#include "video_tiles.h"
using namespace crs;
using namespace std;
using Bytes=vector<uint8_t>;
constexpr int W=1632,H=720;
double cpu(int id=CLOCK_PROCESS_CPUTIME_ID){timespec t;clock_gettime(id,&t);return t.tv_sec*1e3+t.tv_nsec/1e6;}
double quality(FakeGraph &g,const Bytes& a,bool tile){
 Bytes ref(W*H*3),out(ref.size());
 crk::atlas_to_rgb(a.data(),W,H,ref.data());
 for(auto &kv:g.shown.quads){
  auto &q=kv.second;if(!q.visible)continue;
  const auto &b=g.shown.buffers.at(q.textures.at("u_image")).px;
  assert(q.effect==2);
  if(tile)crk::tiles_to_rgb(b.data(),W,H,q.uniforms.at("u_bank")[0]>.5f,out.data());
  else
  {assert(b.size()==crk::block_bytes(W,H));for(int y=0;y<H;y++)for(int x=0;x<W;x++)crk::block_rgb(b.data(),W,x,y,out.data()+3*(y*W+x));}
  return psnr(out,ref);
 }
 abort();
}
void bench(bool tile,int rate,const vector<Bytes> &map,const char *name,int cap){
 crk::UploadPacer pacer(rate*1024,250);FakeGraph g;VideoParams p;p.w=W;p.h=H;p.always_packed=true;p.map_updates=true;p.fps=cap;
 VideoLayer v(1,0,1,pacer,1,2,p,1000,false); const int fx[3]={2,2,2}; if(tile)v.enable_tiles(fx);
 v.params.rect=Rect{0,0,W,H};int now=1000;string err;
 v.offer(map[0].data(),now);assert(v.attach(&g,now,&err));v.arrange(true,0);
 int frames=0;size_t bytes=0;double ms=0,thread=0;
 vector<double> samples,qual;
 for(int i=1;i<=120;i++){
   auto &a=map[i%map.size()];bool wrote=false;auto t0=cpu(),t1=cpu(CLOCK_THREAD_CPUTIME_ID);
   v.offer(a.data(),now);
   for(int j=0;j<33+(i%3==0);j++){
    pacer.ready(++now);auto s=v.stage(now);if(s==Stage::Idle)continue;
    bool ok=s==Stage::Wrote&&g.flush(now);
    if(ok&&i>30){bytes+=v.staged_bytes();if(v.staged_bytes()){frames++;wrote=true;}}
    v.committed(ok,now);
   }
   double dt=cpu()-t0,dt1=cpu(CLOCK_THREAD_CPUTIME_ID)-t1;
   if(i>30){ms+=dt;thread+=dt1;if(wrote){samples.push_back(dt1);if(qual.size()<4||frames%12==0)qual.push_back(quality(g,a,tile));}}
 }
 sort(samples.begin(),samples.end());assert(!qual.empty());
 printf("%s %s cap%d %dK frames=%d fps=%.2f KB/s=%.1f cpu_ms/s=%.1f thread_ms/s=%.1f thread_ms_p95=%.2f cpu_ms/frame=%.2f psnr_min=%.2f n=%zu\n",name,tile?"tiles":"blocks",cap,rate,frames,frames/3.,bytes/3072.,ms/3.,thread/3.,samples[samples.size()*95/100],ms/frames,*min_element(qual.begin(),qual.end()),qual.size());fflush(stdout);
}
// Both a rejected payload and a failed flush must leave the last bank visible.
void recovery(){
    crk::UploadPacer pace(5500*1024,250);
    FakeGraph graph;
    VideoParams params;
    params.w=W; params.h=H; params.always_packed=true; params.map_updates=true; params.fps=10;
    VideoLayer layer(1,0,1,pace,1,2,params,1000,false);
    const int fx[3]={2,2,2};
    layer.enable_tiles(fx);
    layer.params.rect=Rect{0,0,W,H};
    int now=1000;
    string err;
    auto frame=map_picture(W,H,0);
    layer.offer(frame.data(),now);
    assert(layer.attach(&graph,now,&err));
    layer.arrange(true,0);
    auto send=[&](int n,bool refuse,bool fail) {
        frame=map_picture(W,H,n);
        layer.offer(frame.data(),now);
        graph.write_budget=refuse?0:-1;
        graph.fail_flush=fail;
        for(int i=0;i<800;++i){
            pace.ready(++now);
            auto stage=layer.stage(now);
            if(stage==Stage::Idle)continue;
            assert((stage==Stage::Failed)==refuse);
            const bool ok=stage==Stage::Wrote && graph.flush(now);
            assert(ok==(!refuse && !fail));
            layer.committed(ok,now);
            return;
        }
        assert(false);
    };
    send(1,false,false);
    auto original=frame;
    const auto score=quality(graph,original,true);
    send(2,true,false);
    assert(quality(graph,original,true)==score);
    send(3,false,true);
    assert(quality(graph,original,true)==score);
    send(4,false,false);
    assert(quality(graph,frame,true)>35.);
    puts("tile write refusal + flush failure + newest frame recovery passed");
}
int main(){
 recovery();
 for(int scene:{0,1,2}){
  vector<Bytes> m;
  for(int i=0;i<12;i++){
   auto a=map_picture(W,H,scene==2?0:i);
   if(scene==1){for(int j=0;j<W*H;j++)a[j]=255-a[j];}
   if(scene==2)for(int y=320;y<350;y++)for(int x=700+i*10;x<723+i*10;x++)a[y*W+x]=32;
   m.push_back(move(a));
  }
  for(int r:{2000,3000,5500}){
   if(scene==2&&r!=5500)continue;
   const char* label=scene==0?"day":scene==1?"inverted":"local";
   bench(false,r,m,label,30); if(r==5500)bench(false,r,m,label,10);
   bench(true,r,m,label,30);
   if(!scene&&r==5500)for(int cap:{10,15,20})bench(true,r,m,label,cap);
  }
 }
}
