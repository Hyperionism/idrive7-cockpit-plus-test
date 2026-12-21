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
    let gpu = true, frame, tab, focus, frames = 0, editing = false, closed, opened, error;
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
    ['cluster','nav','hud'].forEach(p=>pages[p].split(' ').forEach(k=>assert(k==='scene'||k==='hudCalib'||settings.item(k),k)));
    const ctx = {
        settings, log:{warn:e=>{error=e;}}, display:{active:()=>gpu},
        onTab:f=>{tab=f;},
        canvas:(w,h)=>Object.assign(new Recorder(w,h),{own:true,chrome:{}}),
        ui:{onClick:(k,f)=>{handlers[k]=f;},onFocus:f=>{focus=f;},close:k=>{closed=k;},open:k=>{opened=k;},
            image:(k,v)=>{ assert.strictEqual(k,'STUDIO_GFX'); frame=v; frames++; }},
    };
    assert.strictEqual(spec.screens[0].name,'STUDIO');
    assert.strictEqual(spec.screens[0].bar,false);
    assert.strictEqual(spec.screens[1].name,'MAIN');
    assert.strictEqual(spec.screens[1].items[0][1],'BTN_STUDIO');
    let recording=false, reads=0, exportState={}, calibBoxOn=false, calibDemoOn=false, calibQrOn=false, classicOpened=0;
    const menu = createMenu(ctx,{
        recording:()=>({active:recording,exportState,remainSec:1800,events:3,frames:1}),
        exportLogs(){recording=false;exportState={active:true,url:'http://127.0.0.1:18777/abc/',archiveName:'cockpit-logs-20261220-224119-v0.9.51.tar.gz',archiveSize:1480000,localTime:'2026-12-20 22:41:19',durationSec:750,version:'v0.9.51'};},
        stopExport(){exportState={};},
        record(){recording=!recording;},read(){reads++;},
        classicMenu(){classicOpened++;},
        hudCalib:()=>({boxSec:calibBoxOn?24:0,demoSec:calibDemoOn?18:0,phone:calibQrOn?{active:true,url:'http://172.16.222.1:18777/?t=abc123',remainSec:580}:{active:false}}),
        calibBox(){calibBoxOn=!calibBoxOn;},
        calibDemo(){calibDemoOn=!calibDemoOn;},
        calibPhoneQr(){calibQrOn=!calibQrOn;},
        targets:{turn_card:{xKey:'turnCardNudgeX',yKey:'turnCardNudgeY'},hud_all:{xKey:'hudNudgeX',yKey:'hudNudgeY'}},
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
        assert(!frame.chrome || !frame.chrome.tabs);
        frame.targets.forEach(r=>assert(r.x>=12 && r.y>=38 && r.x+r.w<=1588 && r.y+r.h<=520,r.key));
        if (!(ctx.display.gpu && ctx.display.gpu.info && ctx.display.gpu.info.pixmap)) {
            assert.strictEqual(frame.images.size,0);
        }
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
        assert.strictEqual(lang.t(spec.screens[1].items[0][2]),'返回图形化菜单');
        // Verify BTN_STUDIO closes MAIN cleanly (does not stack duplicate STUDIO)
        handlers.BTN_STUDIO(); assert.strictEqual(closed,'MAIN'); closed=null;
        // Verify full-bleed extra height is consumed when display sets extra > 0
        const extraRec = Object.assign(new Recorder(1600,520),{own:true,chrome:{}});
        extraRec.extra = 47;
        const origCanvas = ctx.canvas;
        ctx.canvas = () => extraRec;
        menu.visible(false); menu.visible(true); await wait();
        assert.strictEqual(extraRec.extraUsed, true, 'fitPage must consume cv.extra when bar:false');
        ctx.canvas = origCanvas;
        menu.visible(false); menu.visible(true); await wait();
        await tap('home-system'); snapshot('system');
        await tap('system-enabled'); assert.strictEqual(values.enabled,false);
        await tap('system-enabled');
        // Navigate to last page of system and verify classicMenu entry triggers classic menu
        for (let p = 0; p < 5 && !frame.targets.some(x=>x.key==='system-classicMenu'); p++) await tap('system-page1');
        await tap('system-classicMenu'); assert.strictEqual(classicOpened, 1, 'classicMenu must open classic menu');
        await tap('system-back');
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
        await tap('cluster-back'); await tap('home-nav'); snapshot('nav');
        await tap('nav-page1'); await tap('nav-clusterTurnCard'); assert.strictEqual(values.clusterTurnCard,false);
        await tap('nav-back'); await tap('home-hud'); await tap('hud-scene'); await tap('hud-option1'); snapshot('hud');
        await tap('hud-hudCalib'); await tap('hudCalib-calibBox'); assert(calibBoxOn);
        await tap('hudCalib-calibPhoneQr'); assert(calibQrOn); snapshot('hudCalib');
        // C037: calibDemo blocked while moving, allowed while parked, and always stoppable while moving
        update(68); await wait();
        await tap('hudCalib-calibDemo'); assert.strictEqual(calibDemoOn, false, 'calibDemo must refuse start while moving');
        update(0); await wait();
        await tap('hudCalib-calibDemo'); assert.strictEqual(calibDemoOn, true, 'calibDemo must start while parked');
        update(68); await wait();
        await tap('hudCalib-calibDemo'); assert.strictEqual(calibDemoOn, false, 'calibDemo must allow stop while moving');
        update(0); await wait();
        await tap('hudCalib-row-back');
        await tap('hud-page1'); await tap('hud-hudShowTurn'); assert.strictEqual(values.hudShowTurn,false);
        await tap('hud-back'); await tap('home-layout'); assert(editing); snapshot('layout');
        // C037: layout renders all 6 rows on a single page (no layout-page1 pagination button)
        assert(!frame.targets.some(x=>x.key==='layout-page1'), 'layout must fit on a single page without page1');
        assert(frame.targets.some(x=>x.key==='layout-reset'), 'layout reset must be visible on page 1');
        await tap('layout-pad-left'); assert.strictEqual(values.turnCardNudgeX,-10);
        update(5); await wait(); assert(!editing);
        handlers.ST_OK(); assert.strictEqual(values.turnCardNudgeX,-10);
        update(0); await wait(); assert(editing);
        focus('STUDIO',false); assert(!editing); focus('STUDIO',true); await wait();
        await tap('layout-xAxis'); handlers.ST_NEXT(); handlers.ST_OK(); await wait();
        assert.strictEqual(values.turnCardNudgeX,0);
        await tap('layout-posTarget'); await tap('layout-page1'); await tap('layout-option5');
        assert.strictEqual(values.posTarget, 'hud_all', 'posTarget option 5 must select hud_all');
        menu.update({telemetry:{huPowerOff:true,speedKmh:0}}); assert(!editing);
        update(0); await wait(); assert(editing);
        menu.visible(false); assert(!editing);
        // C039: obsolete posTarget ('cluster_all' / 'turn_card_text') falls back consistently to turn_card in preview & editing
        values.posTarget = 'cluster_all';
        menu.visible(true); await wait();
        await tap('home-layout');
        assert(!frame.targets.some(x => x.key === 'layout-scene-switch'), 'obsolete cluster_all must not switch preview to HUD');
        values.posTarget = 'turn_card';
        await tap('layout-row-back');
        menu.visible(false);
        // C039: software first-frame failure (Ui._image swallows error -> shown stays falsy) opens MAIN once without infinite loop
        gpu = false;
        let swOpened = 0;
        const origOpen = ctx.ui.open;
        const origImage = ctx.ui.image;
        ctx.ui._img = { STUDIO_GFX: { shown: false } };
        ctx.ui.open = (k) => { opened = k; if (k === 'MAIN') swOpened++; };
        ctx.ui.image = (k, v) => { frame = v; frames++; return Promise.resolve(); };
        const tick = () => new Promise(resolve => setImmediate(resolve));
        menu.visible(true); await tick(); await tick();
        assert.strictEqual(swOpened, 1, 'software first-frame failure must fall back to MAIN once');
        assert(String(error || '').indexOf('software first frame not shown') >= 0, 'software fallback must log warning');
        error = null;
        // Returning to STUDIO and failing again must NOT loop back into ui.open(MAIN)
        menu.visible(true); await tick(); await tick();
        assert.strictEqual(swOpened, 1, 'repeated software failure must not infinite-loop into MAIN');
        // Once a frame succeeds (shown=true, lastPx non-null), fallbackDone resets
        ctx.ui._img.STUDIO_GFX = { shown: true, lastPx: Buffer.alloc(4), lastPush: Date.now() };
        menu.visible(false); menu.visible(true); await tick(); await tick();
        assert.strictEqual(swOpened, 1);
        // C040: leave -> re-enter where mgu.js cleared lastPx=null while keeping shown=true -> push fails -> falls back to MAIN once
        menu.visible(false);
        ctx.ui._img.STUDIO_GFX.lastPx = null;
        menu.visible(true); await tick(); await tick();
        assert.strictEqual(swOpened, 2, 'software re-entry failure (shown=true, lastPx=null) must fall back to MAIN once');
        // Immediate retry without succeeding must NOT loop
        menu.visible(true); await tick(); await tick();
        assert.strictEqual(swOpened, 2, 'repeated re-entry failure must not infinite-loop into MAIN');
        error = null;
        delete ctx.ui._img;
        ctx.ui.open = origOpen;
        ctx.ui.image = origImage;
        menu.visible(false);
        gpu = true;
        // Verify mgu-render/1 pixmap path + pixmapSide guard + nativeOps OP.QUAD + OP.IMAGE translation
        const { nativeOps } = require(path.join(kit,'renderd'));
        ctx.display.gpu={info:{controller:false,pixmap:true,pixmapSide:256}};
        menu.visible(true); await wait();
        assert.strictEqual(frame.images.size, 0, 'pixmapSide=256 must fall back cleanly instead of emitting oversized 400px OP.IMAGE');
        menu.visible(false);
        ctx.display.gpu={info:{controller:false,pixmap:true,pixmapSide:512}};
        menu.visible(true); await wait();
        assert(frame.images.size >= 1, 'pixmap-capable mgu-render/1 with pixmapSide>=400 must attach baked OEM backdrop');
        const translated = nativeOps(frame.words());
        assert(translated.length === frame.words().length);
        const studioAssets = require(path.join(app, 'studio_assets'));
        const hudAsset = studioAssets.getAsset('hud');
        const quadRec = new Recorder(1600, 520);
        quadRec.quad([[10, 10], [50, 10], [50, 40], [10, 40]], '#ffffff');
        quadRec.image(hudAsset.id, 100, 200, 300, 150);
        const qWords = quadRec.words();
        const qNative = nativeOps(qWords);
        const imgOpIdx = qWords.length - 7;
        assert.strictEqual(qWords[imgOpIdx], 18, 'trailing op must be OP.IMAGE (18)');
        assert.strictEqual(qNative[imgOpIdx + 6], hudAsset.id, 'OP.IMAGE after OP.QUAD must be translated to native layout');
        menu.visible(false);
        let input, released=0, owned=true;
        ctx.display.own=()=>owned; ctx.display.gpu={info:{controller:false}};
        ctx.signals={watch(iface,id,h){input=h.statusRotaryEncoderState;return Promise.resolve({shutdown(){released++;}});}};
        menu.visible(true); await wait();
        const push=(n,b)=>input({frontRotaryEncoderOperation:n,frontRotaryEncoderPushButton:b});
        push(65535,0); push(0,0);
        // C037: when own() turns false during debounce, FrontCCU events must be ignored and baseline reset
        owned=false;
        push(3,0); push(3,'DREHGEBER_KURZ_GEDRUECKT'); await wait();
        assert(frame.targets.some(x=>x.key==='home-nav'), 'FrontCCU input while own()===false must not activate menu');
        owned=true;
        push(10,0); // re-establishes baseline only (no delta jump from stale prev=0)
        push(10,'DREHGEBER_KURZ_GEDRUECKT'); push(10,2); await wait();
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
            const live=createMenu({settings,ui,display,hideButton:id=>display.hideButton(id),log:ctx.log,canvas:(w,h)=>display.canvas(w,h)},{targets:{turn_card:{}},editing(){}});
            live.visible(true); await wait();
            // C039: bar=false + hideButton must keep barH=0 and remove hidden ST_* bar buttons from self-managed knob ring
            assert.strictEqual(display.barH(), 0, 'STUDIO barH() must be 0');
            const ring = display._ring();
            assert.strictEqual(ring.length, 6, 'home knob ring must contain only the 6 visible items, got: ' + ring.map(r=>r.k).join(','));
            assert(!ring.some(r => r.k.indexOf('bar:ST_') === 0), 'hidden ST_* buttons must not appear in knob ring');
            const row=display.pageTargets.find(x=>x.key==='home-hud');
            assert(row);
            [1,3].forEach(phase=>display._touch(phase,row.x+50,row.y+20));
            await wait();
            assert(display.pageTargets.some(x=>x.key==='hud-row-back'));
            live.visible(false);
        } finally {
            if (display) { clearInterval(display.keepTimer); display.gpu=null; }
            if (old===undefined) delete process.env.MGU_RENDERER;
            else process.env.MGU_RENDERER=old;
        }
    } finally { menu.visible(false); lang.setLanguage(original); }
};
