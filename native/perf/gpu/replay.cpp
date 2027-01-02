// SPDX-License-Identifier: GPL-3.0-only
#include "atlas_scale.h"
#include <chrono>
#include "dirty_tiles.h"
#include <cassert>
#include <cstdio>
#include <algorithm>
using namespace std;
int main(int argc,char** argv){
 assert(argc==2);
 FILE* f=fopen(argv[1],"wb"); assert(f);
 const int w=1632,h=720,n=w*h,N=32;
 for(int shape=0;shape<5;shape++)for(int day:{1}){ int sizes[]={288,240,216,240,200};int W=shape<3?272:240,H=sizes[shape];
  vector<vector<uint8_t>> frames(N,vector<uint8_t>(n*3/2,128));
  unsigned rng=7231;
  for(int k=0;k<N;++k)for(int y=0;y<h;y+=2)for(int x=0;x<w;x+=2){
   auto& a=frames[k];
   bool road=((x+2*k+y/2)%93<7||(y+2*k)%83<6), park=((x+k)/97+y/86)%8==0,
     route=abs(x-780-y/6+2*k)<9;
   int l=route?158:road?(day?245:89):park?(day?194:47):(day?221:33);
   int u=route?78:park?108:day?130:138, v=route?69:park?107:day?126:122;
   if(day && y<246){l=163;u=165;v=100;}
   else if(day && k>=8 && road){l=170;u=121;v=107;}
   if(day && k>=8 && (x+2*k)%152<34 && y%122<16){l=45;u=v=128;}
   if(day && k>=24 && y>=260){
    auto randomByte=[&](){rng=rng*1664525u+1013904223u;return int(rng>>24);};
    l=randomByte();u=randomByte();v=randomByte();
   }
   a[y*w+x]=a[y*w+x+1]=a[(y+1)*w+x]=a[(y+1)*w+x+1]=l;
   a[n+y/2*w+x/2]=u;a[n+y/2*w+x/2+w/2]=v;
  }
  for(int mode:{1}){
  woc::AtlasScaler scaler;
  const int cw=((540*W+H/2)/H)&~3;
  assert(scaler.configure(w,h,W,H,2,((w-cw)/2)&~1,92,cw,540));
  scaler.set_corner_radius(H/12);scaler.set_hud_filter(mode);
  vector<uint8_t> out;vector<double> times;
  for(int i=0;i<64;i++){
    scaler.set_pure_clock_override_ms(100*(i+1));
    auto t=chrono::steady_clock::now();
    scaler.scale(frames[i%N].data(),&out);
    if(i>=32) times.push_back(chrono::duration<double,micro>(chrono::steady_clock::now()-t).count());
    fwrite(out.data(),1,out.size(),f);
  }
  sort(times.begin(),times.end());printf("%dx%d median %.1fus p95 %.1fus\n",W,H,times[16],times[30]);
  }
 }
 fclose(f);
}
