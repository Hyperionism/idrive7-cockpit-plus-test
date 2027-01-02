static float clampf(float v,float lo,float hi){return std::max(lo,std::min(hi,v));}
static float smoothf(float l,float h,float v){float t=clampf((v-l)/(h-l),0,1);return t*t*(3-2*t);}
static float sminf(float a,float b,float k){float h=clampf(0.5f+0.5f*(b-a)/k,0,1);return b*(1-h)+a*h-k*h*(1-h);}
static float mask_alpha(float wx,float wy,float luma,unsigned mode,float fPx){
 float ax=std::abs(wx-960.f),ma=1.f;
 fPx=clampf(fPx>1?fPx:52.f,28.f,160.f);
 if(mode==1){
  if(!(ax<620.f-fPx*1.4f&&wy>112.f+fPx*1.2f&&wy<598.f-fPx)){
   float halfW,invSec;
   if(wy<=360.f){float u=clampf((360.f-wy)/237.f,0,1.4f);halfW=808.f+u*(-42.11f+u*(-230.84f+u*(172.68f-157.64f*u)));invSec=clampf(.9935f+u*(-.4654f-.1617f*u),.25f,1);}
   else {float v=clampf((wy-360.f)/239.f,0,1.4f);halfW=808.f+v*(-30.44f+v*(-144.06f+18.44f*v));invSec=clampf(1.0045f+v*(-.3488f+.0061f*v),.6f,1);}
   float sdSide=(ax-halfW)*invSec,tTop=clampf(ax/560.f,0,1.4f),sdTop=86.f+26.f*tTop*tTop-wy;
   float tBot=clampf(ax/560.f,0,1),sdBot=wy-(606.f-8.f*tBot*tBot);
   float day=smoothf(.60f,.90f,luma),side=fPx*(1+.35f*day),top=clampf(fPx*(.85f+.25f*day),24,92),bot=clampf(fPx*.85f,28,64);
   float nd=-sminf(-sdSide/side,-sdTop/top,.45f);nd=-sminf(-nd,-sdBot/bot,.45f);
   ma=1-smoothf(-1,0,nd);ma*=1-.35f*day*(1-ma);
  }
 }else if(mode>1){
   float dy=(wy-360.f)/248.f,sdTop=112.f-wy,sdBot=wy-608.f;
   float fC=clampf(fPx*.85f,24,88),aDy=std::sqrt(dy*dy+.025f),halfW=560.f-220.f*aDy,dHalf=(-220.f*(dy/aDy))/248.f;
   float sdSide=(ax-halfW)/std::sqrt(1+dHalf*dHalf),sd=-sminf(-sdSide,-sdTop,30);sd=-sminf(-sd,-sdBot,30);
   ma=1-smoothf(-fC,0,sd);
 }
 return ma<=.002f?0:ma;
}
static void fusion_mask_gl(){
 const uint32_t sizes[][2]={{1632,540},{1632,720}};
 for(auto &sz:sizes){
   uint32_t w=sz[0],h=sz[1];
   Bytes a=map_picture(w,h,4),b=map_picture(w,h,8);
   // Actual mixed tile coding, including edge tiles and both banks.
   const Bytes t=texture_of(a,b,w,h,crk::tile_data_max(w,h)/2);
   for(unsigned bank=0;bank<2;bank++){
    const std::vector<float> size{(float)w,(float)h};
    const auto normal=draw(crk::tile_fragment_shader(),t,w,h,w,h,{{"u_size",size},{"u_bank",{(float)bank}},{"u_opacity",{1}}});
    for(unsigned mode=1;mode<=2;mode++){
      const float wx=144,wy=76,sw=1632,sh=540;
      auto masked=draw(crs::mask_tile_shader(),t,w,h,w,h,{{"u_size",size},{"u_bank",{(float)bank}},{"u_opacity",{1}},{"u_mask",{(float)mode,52.f,wx,wy}},{"u_mask_sz",{sw,sh}}});
      int alpha_err=0,color_err=0;unsigned trans=0,opaque=0,fade=0;
      if(normal.size()!=masked.size()||normal.empty()){ok("fusion tile mask render",false);continue;}
      for(uint32_t y=0;y<h;y++)for(uint32_t x=0;x<w;x++){
       size_t i=((size_t)y*w+x)*4;
       float l=(.299f*normal[i]+.587f*normal[i+1]+.114f*normal[i+2])/255.f;
       auto expected=int(std::round(mask_alpha(wx+(x+.5f)*sw/w,wy+(y+.5f)*sh/h,l,mode,52.f)*255.f));
       int got=masked[i+3];alpha_err=std::max(alpha_err,std::abs(got-expected));
       if(got==0)trans++;else if(got==255)opaque++;else fade++;
       if(got>0)for(int k=0;k<3;k++)color_err=std::max(color_err,std::abs(int(masked[i+k])-normal[i+k]));
      }
      char label[200];std::snprintf(label,sizeof label,"fusion masked tiles %ux%u bank%u mask%u alpha_max=%d RGB_max=%d clear=%u opaque=%u fade=%u",w,h,bank,mode,alpha_err,color_err,trans,opaque,fade);
      ok(label,alpha_err<=3&&color_err<=1&&trans>100&&opaque>100&&fade>100);
    }
   }
 }
}
