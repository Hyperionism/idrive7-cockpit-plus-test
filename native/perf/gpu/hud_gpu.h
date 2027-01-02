// SPDX-License-Identifier: GPL-3.0-only
// Only included by atlas_scale.cpp. Optional ES2, no link-time dependency on a driver.
#pragma once
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <vector>
#include <dlfcn.h>

namespace hudgpu {
using P = void *;
using U = unsigned;
using I = int;
using S = const char *;
static const char *const frag =
#include "hud_day.inc"
;
static const char *const horizontal = R"gl(#version 100
precision highp float;
uniform highp sampler2D src;
uniform vec2 wh;
void main(){
 float x=1.;
 for(int j=-4;j<=4;j++)x=min(x,texture2D(src,(gl_FragCoord.xy+vec2(float(j),0.))/(wh*vec2(1.,1.5))).r);
 gl_FragColor=vec4(x,0.,0.,1.);
})gl";

// Resolve the small subset used here even on builds without EGL development headers.
#define EGL_API(F) \
 F(P,eglGetDisplay,P) F(U,eglInitialize,P,I*,I*) F(U,eglChooseConfig,P,const I*,P*,I,I*) \
 F(P,eglCreateContext,P,P,P,const I*) F(P,eglCreatePbufferSurface,P,P,const I*) \
 F(U,eglMakeCurrent,P,P,P,P) F(U,eglDestroyContext,P,P) F(U,eglDestroySurface,P,P) \
 F(U,eglTerminate,P) F(P,eglGetCurrentContext)
#define GL_API(F) \
 F(U,glCreateShader,U) F(void,glShaderSource,U,I,const S*,const I*) F(void,glCompileShader,U) \
 F(void,glGetShaderiv,U,U,I*) F(U,glCreateProgram) F(void,glAttachShader,U,U) F(void,glLinkProgram,U) \
 F(void,glBindAttribLocation,U,U,S) F(void,glGetProgramiv,U,U,I*) F(void,glUseProgram,U) \
 F(I,glGetUniformLocation,U,S) F(void,glUniform1i,I,I) F(void,glUniform1f,I,float) F(void,glUniform2f,I,float,float) \
 F(void,glGenTextures,I,U*) F(void,glActiveTexture,U) F(void,glBindTexture,U,U) F(void,glTexParameteri,U,U,I) \
 F(void,glTexImage2D,U,I,I,I,I,I,U,U,const void*) F(void,glPixelStorei,U,I) \
 F(void,glTexSubImage2D,U,I,I,I,I,I,U,U,const void*) F(void,glCopyTexSubImage2D,U,I,I,I,I,I,I,I) \
 F(void,glDisable,U) F(void,glViewport,I,I,I,I) F(void,glEnableVertexAttribArray,U) \
 F(void,glVertexAttribPointer,U,I,U,unsigned char,I,const void*) F(void,glDrawArrays,U,I,I) \
 F(void,glReadPixels,I,I,I,I,U,U,P) F(U,glGetError) F(S,glGetString,U)

class Day {
    P egl=nullptr, gl=nullptr, display=nullptr, context=nullptr, surface=nullptr;
    U programs[2]={}, textures[3]={};
    I width=0,height=0;
    std::vector<uint8_t> pixels;
    enum : U { tex=0x0de1, lum=0x1909, rgba=0x1908, byte=0x1401, unit=0x84c0 };
#define DECL(ret,name,...) ret (*name)(__VA_ARGS__)=nullptr;
    EGL_API(DECL)
    GL_API(DECL)
#undef DECL
    U program(S fragment) {
        U p=glCreateProgram();
        for (U type : {0x8b31u,0x8b30u}) {
            S src = type==0x8b31 ? "#version 100\nattribute vec2 pos;void main(){gl_Position=vec4(pos,0.,1.);}" : fragment;
            U sh=glCreateShader(type);
            glShaderSource(sh,1,&src,nullptr);
            glCompileShader(sh);
            I ok=0;
            glGetShaderiv(sh,0x8b81,&ok);
            if (!ok) return 0;
            glAttachShader(p,sh);
        }
        glBindAttribLocation(p,0,"pos");
        glLinkProgram(p);
        I ok=0;
        glGetProgramiv(p,0x8b82,&ok);
        if (!ok) return 0;
        glUseProgram(p);
        glUniform1i(glGetUniformLocation(p,"src"),0);
        glUniform1i(glGetUniformLocation(p,"hmin"),1);
        glUniform1i(glGetUniformLocation(p,"parks"),2);
        return p;
    }
    bool init() {
        egl=dlopen("libEGL.so.1",RTLD_NOW|RTLD_LOCAL);
        gl=dlopen("libGLESv2.so.2",RTLD_NOW|RTLD_LOCAL);
        if (!egl) return false;
        const auto proc=reinterpret_cast<P(*)(S)>(dlsym(egl,"eglGetProcAddress"));
        if (!proc) return false;
#define LOAD_E(ret,name,...) if (!(name=reinterpret_cast<decltype(name)>(dlsym(egl,#name)))) return false;
#define LOAD_G(ret,name,...) if (!(name=reinterpret_cast<decltype(name)>(gl ? dlsym(gl,#name) : proc(#name)))) return false;
        EGL_API(LOAD_E)
        GL_API(LOAD_G)
#undef LOAD_E
#undef LOAD_G
        if (eglGetCurrentContext()) return false;
        const I cfg[]={0x3033,1,0x3040,4,0x3024,8,0x3023,8,0x3022,8,0x3038};
        const I ctx[]={0x3098,2,0x3038}, dim[]={0x3057,288,0x3056,432,0x3038};
        P config=nullptr;
        I n=0;
        P d=eglGetDisplay(nullptr);
        if (!d || !eglInitialize(d,nullptr,nullptr)) return false;
        display=d;
        if (!eglChooseConfig(d,cfg,&config,1,&n) || !n) return false;
        surface=eglCreatePbufferSurface(d,config,dim);
        context=eglCreateContext(d,config,nullptr,ctx);
        if (!surface || !context || !eglMakeCurrent(d,surface,surface,context)) return false;
        S renderer=glGetString(0x1f01);
        if (!renderer) return false;
        std::fprintf(stderr,"cockpit HUD GPU %s\n", renderer);
#ifndef COCKPIT_GPU_TEST
        if (strstr(renderer,"llvmpipe") || strstr(renderer,"softpipe") || strstr(renderer,"SwiftShader")) return false;
#endif
        programs[0]=program(horizontal);
        programs[1]=program(frag);
        glGenTextures(3,textures);
        glDisable(0x0bd0); // dither changes quantized values
        glPixelStorei(0x0cf5,1);
        glEnableVertexAttribArray(0);
        return programs[0] && programs[1] && !glGetError();
    }
    void upload(int i,I w,I h,const uint8_t *bytes,bool resize) {
        glActiveTexture(unit+i);
        glBindTexture(tex,textures[i]);
        if (resize) {
            for (U key : {0x2800u,0x2801u,0x2802u,0x2803u})
                glTexParameteri(tex,key,key<0x2802 ? 0x2600 : 0x812f);
            U fmt=bytes ? lum : rgba;
            glTexImage2D(tex,0,fmt,w,h,0,fmt,byte,nullptr);
        }
        if (bytes) glTexSubImage2D(tex,0,0,0,w,h,lum,byte,bytes);
    }
public:
    ~Day() {
        if (display) {
            if (context && eglGetCurrentContext()==context) eglMakeCurrent(display,nullptr,nullptr,nullptr);
            if (context) eglDestroyContext(display,context);
            if (surface) eglDestroySurface(display,surface);
            eglTerminate(display);
        }
        if (gl) dlclose(gl);
        if (egl) dlclose(egl);
    }
    bool run(uint8_t *d,I w,I h,const uint8_t *parks,float sky) {
        if (!display && !init()) return false;
        if (eglGetCurrentContext()!=context) return false;
        const I rows=h*3/2;
        bool resize=width!=w || height!=h;
        upload(0,w,rows,d,resize);
        upload(2,(w+7)/8,(h+7)/8,parks,resize);
        upload(1,w,h,nullptr,resize);
        width=w; height=h;
        static const float triangle[]={-1,-1,3,-1,-1,3};
        glVertexAttribPointer(0,2,0x1406,0,0,triangle);
        for (int i=0;i<2;++i) {
            const U p=programs[i];
            glUseProgram(p);
            glUniform2f(glGetUniformLocation(p,"wh"),w,h);
            glUniform1f(glGetUniformLocation(p,"sky"),sky);
            glViewport(0,0,w,i?rows:h);
            glDrawArrays(4,0,3);
            if (!i) glCopyTexSubImage2D(tex,0,0,0,0,0,w,h);
        }
        pixels.resize(size_t(w)*rows*4);
        glReadPixels(0,0,w,rows,rgba,byte,pixels.data());
        if (glGetError()) return false;
        for (size_t i=0;i<pixels.size()/4;++i) d[i]=pixels[i*4];
        return true;
    }
};
#undef EGL_API
#undef GL_API
// Single worker-owned context. Never modify the CPU input on a failed call.
static bool day(uint8_t *d,I w,I h,const uint8_t *parks,float sky) {
#ifdef COCKPIT_GPU_TEST
    if (std::getenv("COCKPIT_FORCE_CPU")) return false;
#endif
    using Clock=std::chrono::steady_clock;
    static thread_local bool disabled=false;
    static thread_local unsigned slow=0;
    static thread_local std::unique_ptr<Day> gpu;
    if (disabled) return false;
    if (!gpu) gpu.reset(new Day);
    const auto t=Clock::now();
    const bool ok=gpu->run(d,w,h,parks,sky);
    slow=(Clock::now()-t > std::chrono::milliseconds(12)) ? slow+1 : 0;
    if (!ok || slow>=3) {
        disabled=true;
        gpu.reset();
        std::fprintf(stderr,"cockpit HUD GPU disabled (init, driver or latency)\n");
    }
#ifdef COCKPIT_GPU_TEST
    if (ok) std::fprintf(stderr,"GPU_DAY_OK %dx%d\n",w,h);
#endif
    return ok;
}
} // namespace hudgpu
