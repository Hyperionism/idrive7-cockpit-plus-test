#version 100
precision highp float;
precision highp sampler2D;
uniform sampler2D src,hmin,parks;
uniform float sky;
uniform vec2 wh;
float S(float a){float x=clamp(a,0.,1.);return x*x*(3.-2.*x);}
float q(float v){return min(255.,floor((clamp(floor(v+.5),0.,255.)+2.)*.25)*4.)/255.;}
float at(vec2 p){return floor(texture2D(src,(p+.5)/(wh*vec2(1.,1.5))).r*255.+.5);}
vec4 pixel(vec2 p, float u, float v, float ch, bool park){
 float low=1.;
 for(int j=-4;j<=4;++j)
    low=min(low,texture2D(hmin,(p+vec2(.5,float(j)+.5))/wh).r);
 low=floor(low*255.+.5);
 float y=at(p);
 float env=sky>.005 && p.y<wh.y*.35 ? sky*(1.-S((p.y-wh.y*.27)/(wh.y*.35-wh.y*.27))) : 0.;
 float blue=S((u-134.)/14.)*S((124.-v)/14.);
 float pale=(1.-S((ch-26.)/12.))*S((y-145.)/30.);
 float m=env*max(blue,pale)*S((low-84.)/24.);
 bool road=!park && y>=155. && v<=114. && u>=114. && u<=138. && ch>=14.;
 float grass=road?0.:S((y-142.)/24.)*S((v-92.)/14.)*S((138.-u)/12.)*S((u-96.)/12.);
 float ev=S((ch-26.)/24.)*(1.-m)*(1.-grass*.75);
 if(road)ev=max(ev,S((ch-14.)/18.)*(1.-m));
 float keep=max(ev,(1.-S((low-62.)/36.))*S((y-80.)/50.));
 float vx=S(min(p.x,wh.x-1.-p.x)/max(18.,floor(wh.x*.08+.5)));
 float vy=S(p.y/max(18.,floor(wh.y*.12+.5)))*S((wh.y-1.-p.y)/max(14.,floor(wh.y*.08+.5)));
 float g=(1.-(1.-keep)*S((y-105.)/65.)*.92)*(1.-m*.97)*(vx*vy);
 return vec4(g,m,road?1.:0.,y*g);
}
void main(){
 vec2 p=floor(gl_FragCoord.xy);
 bool luma=p.y<wh.y, left=p.x<wh.x*.5;
 vec2 c=luma?floor(p*.5):p-vec2(left?0.:wh.x*.5,wh.y);
 float u=at(c+vec2(0.,wh.y)),v=at(c+vec2(wh.x*.5,wh.y));
 float ch=abs(u-128.)+abs(v-128.);
 bool park=texture2D(parks,(floor(c*.25)+.5)/ceil(wh/8.)).r>0.;
 float val;
 if(luma) val=pixel(p,u,v,ch,park).w;
 else {
   vec2 a=c*2.;
   vec3 mx=max(max(pixel(a,u,v,ch,park).xyz,pixel(a+vec2(1.,0.),u,v,ch,park).xyz),
               max(pixel(a+vec2(0.,1.),u,v,ch,park).xyz,pixel(a+1.,u,v,ch,park).xyz));
   float mul=mx.x*(mx.y<.25?(mx.z>.5?1.35:(ch>=28.?1.18:1.)):1.);
   val=128.+((left?u:v)-128.)*mul;
 }
 gl_FragColor=vec4(q(val),0.,0.,1.);
}
