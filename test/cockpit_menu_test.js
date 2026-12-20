'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const app = path.resolve(__dirname,'../apps/id7_cockpit_plus');
const kit = path.resolve(__dirname,'../vendor/cauliflowermossgrape-idrive7-apps/kit/runtime');

module.exports = async function testMenu(save) {
    const { createMenu, pages } = require(path.join(app,'cockpit_menu'));
    const spec = require(path.join(app,'app.json'));
    const { Recorder, play, atlasById } = require(path.join(kit,'record'));
    const { Canvas } = require(path.join(kit,'canvas'));
    const lang = require(path.join(kit,'i18n'));
    const original = lang.getLanguage();
    const values = {}, handlers = {}, changes = [];
    let gpu = true, frame, tab, focus, frames = 0, editing = false, closed, error;
    spec.settings.forEach(s => { values[s.key] = s.default; });
    const settings = {
        values, get:k=>values[k], item:k=>spec.settings.find(s=>s.key===k),
        display(k) {
            const it = this.item(k);
            return it.options ? it.options.find(v=>v[0]===values[k])[1] : String(values[k]);
        },
        set(k,v) { values[k]=v; changes.forEach(f=>f(k)); },
        cycle(k) {
            const it = this.item(k);
            const choices = it.options ? it.options.map(v=>v[0]) : it.steps || [true,false];
            values[k] = choices[(choices.indexOf(values[k])+1)%choices.length];
            changes.forEach(f=>f(k));
        },
        onChange:f=>changes.push(f),
    };
    ['cluster','nav','hud'].forEach(p=>pages[p].split(' ').forEach(k=>assert(k==='scene'||settings.item(k),k)));
    const ctx = {
        settings, log:{warn:e=>{error=e;}}, display:{active:()=>gpu},
        onTab:f=>{tab=f;},
        canvas:(w,h)=>Object.assign(new Recorder(w,h),{own:true,chrome:{}}),
        ui:{onClick:(k,f)=>{handlers[k]=f;},onFocus:f=>{focus=f;},close:k=>{closed=k;},
            image:(k,v)=>{ assert.strictEqual(k,'STUDIO_GFX'); frame=v; frames++; }},
    };
    assert.strictEqual(spec.screens[0].name,'MAIN');
    assert.strictEqual(spec.screens[0].items[0][1],'BTN_STUDIO');
    let recording=false, reads=0, exportState={};
    const menu = createMenu(ctx,{
        recording:()=>({active:recording,exportState,remainSec:1800,events:3,frames:1}),
        exportLogs(){recording=false;exportState={active:true,url:'http://127.0.0.1:18777/abc/',archiveName:'test.tar.gz'};},
        stopExport(){exportState={};},
        record(){recording=!recording;},read(){reads++;},
        targets:{turn_card:{xKey:'turnCardNudgeX',yKey:'turnCardNudgeY'},turn_card_text:{xKey:'turnCardTextOffsetX'}},
        editing:v=>{editing=v;}, nudge:(x,y)=>{values.turnCardNudgeX+=x*10;values.turnCardNudgeY+=y*10;},
    });
    function wait() { return new Promise(resolve=>setImmediate(resolve)).then(()=>assert(!error,error)); }
    async function tap(key) {
        const target = frame.targets.find(x=>x.key===key);
        assert(target,key); target.run(); await wait();
    }
    function snapshot(name) {
        assert.strictEqual(frame.w,1600);
        assert.strictEqual(frame.h,520);
        assert.strictEqual(frame.chrome.tabs.tabs.length,4);
        frame.targets.forEach(r=>assert(r.x>=12 && r.y>=38 && r.x+r.w<=1588 && r.y+r.h<=520,r.key));
        assert.strictEqual(frame.images.size,0);
        assert(Array.from(frame.atlases).some(id=>atlasById(id).family==='studio' && atlasById(id).glyphs['阈'.charCodeAt(0)][2]>0));
        if (!save) return;
        const c = new Canvas(frame.w,frame.h);
        play(frame.words(),c);
        fs.writeFileSync(path.join(save,name+'.png'),c.png());
    }
    try {
        lang.setLanguage('zh-CN');
        const update = speedKmh=>menu.update({telemetry:{speedKmh}});
        update(0); menu.visible(true); await wait(); snapshot('home');
        update(0); await wait(); assert.strictEqual(frames,1);
        assert.strictEqual(lang.t(spec.screens[0].items[0][2]),'图形化菜单（实验性）');
        await tap('home-system'); snapshot('system');
        await tap('system-enabled'); assert.strictEqual(values.enabled,false);
        await tap('system-enabled'); await tap('system-back');
        await tap('home-diagnostics'); snapshot('diagnostics');
        await tap('diagnostics-record'); assert(recording);
        await tap('diagnostics-exportLogs'); assert(!recording && exportState.active);
        snapshot('qr');
        await tap('diagnostics-stopExport'); assert(!exportState.active);
        await tap('diagnostics-read'); assert.strictEqual(reads,1);
        menu.update({telemetry:{carLocked:true}}); handlers.ST_OK(); assert.strictEqual(reads,1);
        update(0); await wait();
        await tap('diagnostics-back');
        await tap('home-cluster'); snapshot('cluster');
        await tap('cluster-clusterSpeedOverlay'); assert.strictEqual(values.clusterSpeedOverlay,'auto');
        await tap('cluster-option1'); assert.notStrictEqual(values.clusterSpeedOverlay,'auto');
        await tap('cluster-page1'); await tap('cluster-widgetMedia'); assert.strictEqual(values.widgetMedia,false);
        await tap('cluster-back'); tab(1); await wait(); snapshot('nav');
        await tap('nav-page1'); await tap('nav-clusterTurnCard'); assert.strictEqual(values.clusterTurnCard,false);
        await tap('nav-return'); await tap('home-hud'); await tap('hud-scene'); await tap('hud-option1'); snapshot('hud');
        await tap('hud-hudShowTurn'); assert.strictEqual(values.hudShowTurn,false);
        await tap('hud-back'); await tap('home-layout'); assert(editing); snapshot('layout');
        await tap('layout-pad-left'); assert.strictEqual(values.turnCardNudgeX,-10);
        update(5); await wait(); assert(!editing);
        handlers.ST_OK(); assert.strictEqual(values.turnCardNudgeX,-10);
        update(0); await wait(); assert(editing);
        focus('STUDIO',false); assert(!editing); focus('STUDIO',true); await wait();
        assert(!frame.targets.some(x=>x.key==='layout-page1'));
        await tap('layout-xAxis'); handlers.ST_NEXT(); handlers.ST_OK(); await wait();
        assert.strictEqual(values.turnCardNudgeX,0);
        await tap('layout-posTarget'); await tap('layout-option1');
        assert(!frame.targets.some(x=>x.key==='layout-yAxis'));
        menu.update({telemetry:{huPowerOff:true,speedKmh:0}}); assert(!editing);
        update(0); await wait(); assert(editing);
        menu.visible(false); assert(!editing);
        let input, released=0;
        ctx.display.own=()=>true; ctx.display.gpu={info:{controller:false}};
        ctx.signals={watch(iface,id,h){input=h.statusRotaryEncoderState;return Promise.resolve({shutdown(){released++;}});}};
        menu.visible(true); await wait();
        const push=(n,b)=>input({frontRotaryEncoderOperation:n,frontRotaryEncoderPushButton:b});
        push(65535,0); push(0,0); push(0,'DREHGEBER_KURZ_GEDRUECKT'); push(0,2); await wait();
        assert(frame.targets.some(x=>x.key==='nav-mapHostMode'));
        focus('STUDIO',false); assert.strictEqual(released,1);
        menu.visible(false); ctx.display.gpu=null;
        gpu=false; lang.setLanguage('zh-TW'); menu.visible(true); await wait();
        assert(frame instanceof Canvas);
        handlers.ST_NEXT(); handlers.ST_OK(); handlers.ST_OK(); await wait();
        handlers.ST_NEXT(); handlers.ST_OK(); await wait();
        assert.notStrictEqual(values.mapHostMode,'fullview_dials');
        handlers.ST_BACK(); handlers.ST_BACK(); assert.strictEqual(closed,'STUDIO');
        menu.visible(false);
        const n=frames; update(3); handlers.ST_OK(); await wait(); assert.strictEqual(frames,n);
        // Exercise the kit's actual placement, header, press/release and CCU routing.
        const { Display, HMI } = require(path.join(kit,'display'));
        const theme = require(path.join(kit,'themes')).theme;
        const old = process.env.MGU_RENDERER;
        let display;
        try {
            process.env.MGU_RENDERER = 'software';
            const ui = {onVisible(){},isVisible:k=>k==='STUDIO',onClick(){}};
            display = new Display(ui,{info(){},warn(){},error(e){throw Error(e);}},spec,settings,()=>theme());
            display.gpu = {
                ready:true,native:true,touch:true,screen:HMI.screen,visible:true,
                grab(){},place(){},claim(){},frame(out){assert(out.words().length>0);},
            };
            display._place();
            ui.image=(name,r)=>display.present(name,r,()=>Promise.resolve());
            const live=createMenu({settings,ui,display,log:ctx.log,canvas:(w,h)=>display.canvas(w,h),
                onTab:f=>{display.onTab=f;}},{targets:{turn_card:{}},editing(){}});
            live.visible(true); await wait();
            const row=display.pageTargets.find(x=>x.key==='home-hud');
            assert(row);
            [1,3].forEach(phase=>display._touch(phase,row.x+50,row.y+20));
            await wait();
            assert.strictEqual(display.tabInfo.sel,2);
            const knob=(k,pb)=>display._ccu({frontRotaryEncoderOperation:k,frontRotaryEncoderPushButton:pb,frontRotaryEncoderDeflection:0});
            knob(0,0); knob(1,0); knob(2,0); knob(2,1); await wait();
            assert.strictEqual(display.tabInfo.sel,3);
            live.visible(false);
        } finally {
            if (display) { clearInterval(display.keepTimer); display.gpu=null; }
            if (old===undefined) delete process.env.MGU_RENDERER;
            else process.env.MGU_RENDERER=old;
        }
    } finally { menu.visible(false); lang.setLanguage(original); }
};
