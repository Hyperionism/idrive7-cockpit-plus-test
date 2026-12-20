'use strict';

// The menu owns only a schematic. The live renderer receives a target, never sample data.
const { Canvas } = require('./kit/canvas');
const { t, getLanguage } = require('./kit/i18n');
const W = 1280, H = 416, COUNT = 5;
const names = {
    home: ['Cockpit+', 'Cockpit+', 'Cockpit+'],
    cluster: ['Instrument cluster','仪表显示','儀表顯示'],
    nav: ['Map & guidance','地图与导航','地圖與導航'],
    hud: ['Head-up display','抬头显示','抬頭顯示'],
    layout: ['Position editor','位置编辑','位置編輯'],
    system: ['System settings','系统设置','系統設定'],
    diagnostics: ['Diagnostics & logs','诊断与日志','診斷與日誌'],
    record: ['Record logs (30 min)','录制日志（30 分钟）','錄製日誌（30 分鐘）'],
    stop: ['Stop recording','停止录制','停止錄製'],
    exportLogs: ['Export via phone QR','扫码导出日志','掃碼匯出日誌'],
    finish: ['Stop recording and export','停止录制并导出','停止錄製並匯出'],
    refreshLogs: ['Update download archive','更新下载包','更新下載包'],
    stopExport: ['Stop sharing','关闭扫码下载','關閉掃碼下載'],
    packing: ['Packing logs...','正在打包…','正在打包…'],
    scan: ['Scan to download','扫码下载最新日志','掃碼下載最新日誌'],
    failed: ['Export failed','导出失败','匯出失敗'],
    xAxis: ['Horizontal','水平位置','水平位置'],
    yAxis: ['Vertical','垂直位置','垂直位置'],
    adjust: ['Turn to adjust, press to finish','旋转微调，按下完成','旋轉微調，按下完成'],
    read: ['Read UDS sensors','读取 UDS 传感器','讀取 UDS 感測器'],
    details: ['All sensor details','全部传感器详情','全部感測器詳情'],
    alerts: ['Alert previews','预警演示','警示預覽'],
    sensors: ['Sensor request','传感器请求','感測器請求'],
    temps: ['Oil / coolant / gearbox','机油 / 冷却液 / 变速箱','機油 / 冷卻液 / 變速箱'],
    scene: ['Preview scene','预览场景','預覽場景'],
    ordinary: ['City','城市道路','城市道路'],
    junction: ['Junction','路口放大','路口放大'],
    highway: ['Highway','高速公路','高速公路'],
    lanes: ['Multi-lane','多车道','多車道'],
    left: ['Left','左移','左移'], right: ['Right','右移','右移'],
    up: ['Up','上移','上移'], down: ['Down','下移','下移'],
    reset: ['Reset this item','恢复此项默认位置','還原此項預設位置'],
    camera: ['Clear camera','避让摄像头','避讓攝影機'],
    top: ['Top center','顶部居中','頂部置中'],
    sample: ['Preview','效果示意','效果示意'],
    parked: ['Stop to adjust','请停车后调整','請停車後調整'],
    road: ['Park Avenue','滨江大道','濱江大道'],
    back: ['Back','返回','返回'],
    on: ['On','开启','開啟'], off: ['Off','关闭','關閉'],
};
const pages = {
    home: 'cluster nav hud layout system diagnostics',
    system: 'enabled driverProfileOwn displayTarget vehicle uiLanguage smartAlerts unitSystem tempUnit fuelEffUnit evEffUnit pressUnit coldOilC oilWarnC coolantWarnC gearboxWarnC',
    diagnostics: 'record exportLogs stopExport read details alerts',
    cluster: 'clusterSpeedOverlay speedFontStyle speedScale speedPlate speedDisplayOffset ' +
        'widgetMedia mediaBackdrop mediaShowAlbum widgetTrip tripArcTheme widgetTpms ' +
        'gearDisplay brakeIndicator cabinTempDisplay hvSocGauge iceChargeBar cornerLeftDisplay cornerRightDisplay ' +
        'belowSpeedLine1 belowSpeedLine2 belowSpeedPlate',
    nav: 'mapHostMode nativeMapZoom mapBezelFeather mapBezelFeatherCustomPx clusterPauseInSport ' +
        'clusterTurnCard turnCardTriggerM turnCardAlign turnCardScale turnCardPlate ' +
        'clusterEtaPill etaPillScale etaPillPlate cidJunctionCluster amapLaneOutput clusterCidLaneScale callsHudOnly',
    hud: 'scene hudNavMode hudLayoutProfile hudShowRoad hudShowTurn hudJunctionMode hudJunctionTriggerM ' +
        'hudShowLanes hudHeadway hudShowVitals hudLine1 hudLine2 hudLine3 hudPauseInSport',
    layout: 'posTarget posStep xAxis yAxis reset',
};
const scenes = ['ordinary','junction','highway','lanes'];
function word(key) {
    const lang = getLanguage();
    return names[key][lang === 'zh-CN' ? 1 : lang === 'zh-TW' ? 2 : 0];
}

// The kit places a 1600 x 520 page. Full screen reserves its first 38 px
// for the header. Keep drawing and hit testing in the same coordinate system.
function fitPage(cv) {
    const scale = cv.chrome ? 482/H : 520/H;
    const ox = (1600-W*scale)/2, oy = cv.chrome ? 38 : 0;
    function points(list) { return list.map(p=>[ox+p[0]*scale,oy+p[1]*scale]); }
    return {
        clear: c=>cv.clear(c),
        text: (str,x,y,size,c,o)=>cv.text(str,Math.round(ox+x*scale),Math.round(oy+y*scale),Math.round(size*scale),c,o),
        textWidth: (str,size,o)=>cv.textWidth(str,Math.round(size*scale),o)/scale,
        line: (x,y,u,v,w,c)=>cv.line(ox+x*scale,oy+y*scale,ox+u*scale,oy+v*scale,w*scale,c),
        polyline: (list,w,c)=>cv.polyline(points(list),w*scale,c),
        quad: (list,c)=>cv.quad(points(list),c),
        arc: (x,y,a,b,start,end,c)=>cv.arc(ox+x*scale,oy+y*scale,a*scale,b*scale,start,end,c),
        circle: (x,y,r,c)=>cv.circle(ox+x*scale,oy+y*scale,r*scale,c),
        roundRect: (x,y,w,h,r,c)=>cv.roundRect(ox+x*scale,oy+y*scale,w*scale,h*scale,r*scale,c),
        strokeRoundRect: (x,y,w,h,r,l,c)=>cv.strokeRoundRect(ox+x*scale,oy+y*scale,w*scale,h*scale,r*scale,l*scale,c),
        fillRect: (x,y,w,h,c)=>cv.fillRect(ox+x*scale,oy+y*scale,w*scale,h*scale,c),
        rampRect: (x,y,w,h,r,c)=>cv.rampRect(ox+x*scale,oy+y*scale,w*scale,h*scale,r*scale,c),
        target: (x,y,w,h,fn,key)=>cv.target(ox+x*scale,oy+y*scale,w*scale,h*scale,fn,key,6),
    };
}

function createMenu(ctx, actions) {
    const tabs = ["cluster","nav","hud","layout"];
    const { ui, settings } = ctx;
    let shown = false, focus = true, asleep = false, stopped = false, editing = false;
    let page = 'home', index = 0, scene = 0, surface = null, dirty = true, pending = false;
    let language, generation = 0, nextSample = 0, telemetry, reading = false;
    let lastSnapshot = '', choice = null, axis = '', qr = null, bridge = null;
    // Some touch renderers cannot own the controller. Observe only while this
    // page owns the display. Never force a global grab or handle both paths.
    function wantsBridge() {
        const d = ctx.display;
        return active() && ctx.signals && ctx.signals.watch && d && d.own && d.own() &&
            d.active('STUDIO') && d.gpu && d.gpu.info && d.gpu.info.controller === false;
    }
    function syncController() {
        if (!wantsBridge()) {
            if (!bridge) return;
            const old = bridge;
            bridge = null;
            if (old && old.sub) old.sub.shutdown();
            return;
        }
        if (bridge) return;
        const owner = bridge = {};
        let prev;
        function receive(v) {
            if (owner !== bridge || !wantsBridge() || !v) return;
            const n = v.frontRotaryEncoderOperation;
            if (!Number.isInteger(n) || n < 0 || n > 65535) return;
            const pb = v.frontRotaryEncoderPushButton, def = v.frontRotaryEncoderDeflection;
            const pressed = pb === 1 || pb === 2 || /^DREHGEBER_(KURZ|LANG)_GEDRUECKT$/.test(pb);
            let dir = '';
            ['NORD','OST','SUED','WEST'].forEach((name,j)=>{
                if (def === 1+j*3 || def === 2+j*3 || String(def).indexOf(name+'_')===0 &&
                    /_(KURZ|LANG)_GEDRUECKT$/.test(def)) dir=name;
            });
            const old = prev;
            prev = {n,pressed,dir};
            if (!old) return;
            const delta = ((n-old.n+32768)&65535)-32768;
            if (pb===15 && def===15) return;
            if (pressed && !old.pressed) go(keys()[index]);
            else if (dir && dir!==old.dir) {
                if (dir==='WEST') go('back');
                else if (dir==='OST') go(keys()[index]);
                else move(dir==='NORD'?-1:1);
            } else if (delta && Math.abs(delta)<=64) move(Math.sign(delta)*Math.min(5,Math.abs(delta)));
        }
        ctx.signals.watch('de.bmw.infotainment.controlelements.FrontCCU','1',
            {statusRotaryEncoderState:receive},ctx.log).then(sub=>{
            if (bridge!==owner) sub.shutdown();
            else owner.sub=sub;
        }).catch(err=>ctx.log.warn('Menu controller: '+err));
    }
    function snapshot(view) {
        const data = {};
        if (view === 'system') {
            ['enabled','displayTarget','vehicle','uiLanguage','unitSystem'].forEach(k=>{
                data[k]=[t(settings.item(k).label),k==='enabled'?word(settings.get(k)?'on':'off'):t(settings.display(k))];
            });
        } else if (view === 'diagnostics') {
            const mem = process.memoryUsage(), mb = bytes=>Math.round(bytes/1048576);
            data.rss=mb(mem.rss); data.heap=mb(mem.heapUsed); data.external=mb(mem.external);
            const st=actions.recording();
            data.active=st.active;
            const ex=st.exportState || {};
            data.busy=!!ex.busy; data.failed=!!ex.error;
            data.url=!st.active && ex.active && !ex.busy && !ex.error ? ex.url : '';
            data.archive=ex.archiveName || '';
            data.kb=Math.ceil((ex.archiveSize||0)/1024);
            data.log=st.active ? Math.ceil(st.remainSec/60)+' min   /   '+st.events+' + '+st.frames : word('off');
            const v=telemetry || {};
            data.temps=[v.oilTempC,v.coolantTempC,v.gearboxOilC].map(n=>Number.isFinite(n)?Math.round(n):'--').join(' / ')+' C';
            data.read=reading?t('Reading UDS...'):'--';
        }
        return data;
    }
    function active() { return shown && focus && !asleep; }
    function target() { return actions.targets[settings.get('posTarget')] || actions.targets.turn_card; }
    function keys() {
        if (choice) return choice.options.map((v,i)=>'option'+i);
        return pages[page].split(' ').filter(k=>{
            if (k==='yAxis') return !!target().yKey;
            if (k==='stopExport') {
                const ex=actions.recording().exportState;
                return ex && (ex.active || ex.busy);
            }
            if (page==='hud' && settings.get('hudNavMode')==='oem_nav_vision' && (k==='hudShowTurn'||k==='hudShowRoad')) return false;
            if (page==='hud' && settings.get('hudNavMode')==='yield_route')
                return !/^(scene|hudShowLanes|hudShowRoad|hudShowTurn|hudJunctionMode|hudJunctionTriggerM)$/.test(k);
            return true;
        });
    }
    function sync() {
        syncController();
        if (!active() || !stopped) {
            axis='';
            if (page==='layout' && choice) { index=choice.parent; choice=null; }
        }
        if (!active() || page!=='diagnostics') qr=null;
        const next = active() && stopped && page === 'layout';
        if (editing !== next) { editing = next; actions.editing(next); }
    }
    function refresh() {
        dirty = true;
        if (!active() || pending) return;
        pending = true;
        setImmediate(() => {
            pending = false;
            if (!active() || !dirty) return;
            dirty = false;
            try { paint(); } catch (err) { fail(err); }
        });
    }
    function fail(err) {
        ctx.log.warn('Graphical menu: ' + err);
        if (shown) { visible(false); ui.close('STUDIO'); }
    }
    function visible(on) {
        shown = on;
        lastSnapshot = ''; nextSample = 0; telemetry = null;
        focus = true;
        generation++;
        if (!on) {
            surface = null; choice=null; axis='';
            page = 'home'; index = 0;
        }
        sync(); refresh();
    }
    function update(model) {
        const v = model.telemetry || {};
        if (shown) telemetry = v;
        syncController();
        const sleep = !!(v.carLocked || v.huPowerOff);
        const stationary = v.speedKmh === 0 && !v.demo;
        if (active() && !sleep && page === 'diagnostics' && Date.now() >= nextSample) {
            nextSample = Date.now()+2000;
            refresh();
        }
        if (asleep === sleep && stopped === stationary && language === getLanguage()) return;
        if (asleep !== sleep) lastSnapshot='';
        asleep = sleep; stopped = stationary; language = getLanguage();
        sync(); refresh();
    }
    function go(key) {
        if (!active() || !key) return;
        if (pages[key]) { choice=null; axis=''; }
        if (choice) {
            const pick=choice.options[keys().indexOf(key)];
            if (pick && (page!=='layout' || stopped)) {
                if (choice.key==='scene') scene=pick[0];
                else settings.set(choice.key,pick[0]);
            }
            index=choice.parent; choice=null;
            generation++; sync(); refresh(); return;
        }
        if (axis && key==='back') { axis=''; generation++; refresh(); return; }
        if (key!=='xAxis' && key!=='yAxis') axis='';
        const selected = keys().indexOf(key);
        if (selected >= 0) index = selected;
        if (key === 'back' && page === 'home') return ui.close('STUDIO');
        if (key === 'back') {
            index = pages.home.split(' ').indexOf(page); page = 'home';
        } else if (pages[key]) {
            page = key; index = 0;
        } else if (page === 'diagnostics') {
            if (key==='read') {
                if (reading) return;
                reading=true;
                const done=()=>{ reading=false; refresh(); };
                Promise.resolve(actions.read()).then(done,done);
            } else actions[key]();
        } else if (page === 'layout' && !stopped) return;
        else if (key === 'reset') actions.reset();
        else if (key === 'xAxis' || key === 'yAxis') axis=axis===key?'':key;
        else if (key === 'left' || key === 'right') actions.nudge(key === 'left' ? -1 : 1, 0);
        else if (key === 'up' || key === 'down') actions.nudge(0, key === 'up' ? -1 : 1);
        else {
            const it=settings.item(key);
            const options=key==='scene'?scenes.map((v,i)=>[i,word(v)]) :
                it && (it.options || (it.steps && it.steps.map(v=>[v,(it.labels && it.labels[v]) || String(v)+(it.unit?' '+it.unit:'')])));
            if (options && options.length) {
                const value=key==='scene'?scene:settings.get(key);
                choice={key,parent:index,options,value};
                index=Math.max(0,options.findIndex(v=>v[0]===value));
            } else if (it) settings.cycle(key);
        }
        generation++; sync(); refresh();
    }
    function move(delta) {
        if (!active()) return;
        if (axis && stopped) {
            actions.nudge(axis==='xAxis'?delta:0,axis==='yAxis'?delta:0);
            generation++; refresh(); return;
        }
        const n = keys().length;
        index = (index + delta % n + n) % n; generation++; refresh();
    }
    function paint() {
        syncController();
        const list = keys();
        index = Math.min(index, list.length - 1);
        const size = page==='home'?6:COUNT;
        const start = Math.floor(index / size) * size;
        const view = page === 'home' ? list[index] : page;
        const data = snapshot(view);
        if (choice) data.title=choice.key==='scene'?word('scene'):t(settings.item(choice.key).label);
        if (page==='diagnostics') {
            const key = JSON.stringify([generation,index,language,data]);
            if (key===lastSnapshot) return;
            lastSnapshot=key;
        }
        const frame = ctx.display && ctx.display.active('STUDIO') ? ctx.canvas(1600,520) : null;
        if (frame) surface = null;
        const output = frame || surface || (surface = new Canvas(1600,520));
        const cv = fitPage(output);
        if (frame && frame.chrome) {
            frame.chrome.tabs = { tabs: tabs.map(word), sel: tabs.indexOf(page), badges: [] };
        }
        const token = generation;
        function hit(key,x,y,w,h,fn) {
            if (frame && frame.own) cv.target(x,y,w,h,() => {
                if (token === generation && active()) fn();
            },page + '-' + key);
        }
        const rows = list.slice(start,start+size).map((key,i) => {
            if (choice) {
                const opt=choice.options[i+start];
                return {key,label:t(opt[1]),checked:opt[0]===choice.value,selected:index===i+start};
            }
            if (key==='xAxis'||key==='yAxis') {
                const n=settings.get(key==='xAxis'?target().xKey:target().yKey);
                return {key,label:word(key),value:axis===key?word('adjust'):n+' px',selected:index===i+start};
            }
            if (key==='exportLogs') return {key,label:word(data.busy?'packing':data.active?'finish':data.url?'refreshLogs':key),selected:index===i+start};
            const item = settings.item(key);
            const value = key === 'scene' ? word(scenes[scene]) : !item ? '' :
                item.type === 'bool' ? word(settings.get(key) ? 'on' : 'off') : t(settings.display(key));
            return { key, toggle: item && item.type === 'bool', label: item ? t(item.label) : word(key==='record' && data.active?'stop':key), value, selected: index === i+start };
        });
        draw(cv, settings.values, data, page, view, rows, index, list.length, scene, stopped, target(), hit, go, move);
        if (page==='diagnostics' && data.url) {
            if (!qr || qr.url!==data.url) qr={url:data.url,m:require('./qr_gen').makeMatrix(data.url)};
            if (qr.m) drawCode(output,qr.m);
        } else qr=null;
        Promise.resolve(ui.image('STUDIO_GFX',output)).catch(err => { if (generation === token) fail(err); });
    }
    ui.onClick('BTN_STUDIO', () => ui.open('STUDIO'));
    // RHMI can forward the same physical press while the CCU is observed.
    function usingCcu() { return bridge && bridge.sub && bridge.sub.available; }
    ui.onClick('ST_PREV', () => { if (!usingCcu()) move(-1); });
    ui.onClick('ST_NEXT', () => { if (!usingCcu()) move(1); });
    ui.onClick('ST_OK', () => { if (!usingCcu()) go(keys()[index]); });
    ui.onClick('ST_BACK', () => go('back'));
    if (ctx.onTab) ctx.onTab(i => { if (tabs[i]) go(tabs[i]); });
    if (ctx.onLayout) ctx.onLayout(()=>{ syncController(); lastSnapshot=''; refresh(); });
    if (ui.onFocus) ui.onFocus((name,on) => {
        if (name === 'STUDIO') { focus = on; generation++; sync(); refresh(); }
    });
    settings.onChange(refresh);
    return { visible, update };
}

// Integer module pitch, four modules of white margin. No additional RGBA image.
function drawCode(out,m) {
    const p=Math.floor(285/(m.size+8)), w=p*(m.size+8);
    const x=1255-Math.floor(w/2), y=262-Math.floor(w/2);
    out.fillRect(x,y,w,w,'#ffffff');
    for (let r=0;r<m.size;r++) {
        let c=0;
        while (c<m.size) {
            if (!m.modules[r*m.size+c]) { c++; continue; }
            const a=c++;
            while (c<m.size && m.modules[r*m.size+c]) c++;
            out.fillRect(x+(a+4)*p,y+(r+4)*p,(c-a)*p,p,'#000000');
        }
    }
}

const ink = '#f5f9ff', muted = '#9eb5ce', aqua = '#66e5fa', red = '#ff5545';
function draw(cv,s,data,page,view,rows,index,count,scene,stopped,cfg,hit,go,move) {
    cv.clear('#050a12');
    function text(str,x,y,size,color,align,max) {
        const opt = { literal:true, align:align || 'left', font:'studio' };
        if (max && cv.textWidth(str,size,opt) > max) {
            size = Math.max(18,Math.floor(size * max / cv.textWidth(str,size,opt)));
            if (cv.textWidth(str,size,opt) > max) {
                while (str.length && cv.textWidth(str + '...',size,opt) > max) str = str.slice(0,-1);
                str += '...';
            }
        }
        cv.text(str,x,y,size,color || ink,opt);
    }
    function chevron(x,y,d,color) {
        cv.polyline([[x-8*d,y-10],[x+2*d,y],[x-8*d,y+10]],3,color);
    }
    const home = page === 'home', layout = page === 'layout' && !data.title;
    if (!home) { chevron(33,31,-1,red); hit('back',0,0,348,60,()=>go('back')); }
    text(data.title || word(page),home ? 22 : 60,42,32,ink,'left',310);
    if (!home && count > COUNT) {
        text((Math.floor(index/COUNT)+1)+' / '+Math.ceil(count/COUNT),447,40,23,muted,'center');
        [-1,1].forEach(d=>{
            const x = 447+d*66;
            chevron(x,31,d,ink);
            const pagesCount = Math.ceil(count/COUNT);
            const nextPage = (Math.floor(index/COUNT) + d + pagesCount) % pagesCount;
            hit('page'+d,x-30,0,60,60,()=>move(nextPage*COUNT-index));
        });
    }
    cv.fillRect(0,61,543,1,'#4a596a');
    rows.forEach((r,i)=>{
        const height=home?56:68, y = 63+i*(height+2);
        if (r.selected) {
            cv.rampRect(0,y,543,height,0,['#92221f','#541719','#210e14']);
            cv.fillRect(0,y,5,height,red);
            cv.fillRect(0,y+height-1,543,1,red);
        } else cv.fillRect(16,y+height-1,514,1,'#243244');
        if (home) {
            const c = r.selected ? ink : aqua;
            const x=45, m=y+28;
            if (i===0) {
                cv.arc(x,m+4,16,19,260,460,c);
                cv.line(x,m+4,x+10,m-8,3,c);
            } else if (i===1) cv.polyline([[x-14,m+14],[x,m-17],[x+14,m+14],[x,m+6],[x-14,m+14]],3,c);
            else if (i===2) {
                cv.strokeRoundRect(x-18,m-13,36,26,6,2,c);
                cv.polyline([[x-8,m+5],[x,m-5],[x+8,m+5]],3,c);
            } else if (i===3) {
                cv.strokeRoundRect(x-12,m-12,24,24,4,2,c);
                cv.line(x-20,m,x+20,m,2,c); cv.line(x,m-20,x,m+20,2,c);
            } else if (i===5) {
                cv.polyline([[x-19,m],[x-9,m],[x-4,m-14],[x+4,m+14],[x+9,m],[x+19,m]],3,c);
            } else for (let h=-10;h<=10;h+=10) cv.line(x-15,m+h,x+15,m+h,3,c);
        }
        text(r.label,home?91:22,y+(home?38:r.value?28:44),home?29:25,ink,'left',home?400:r.toggle?425:476);
        if (r.value) text(r.value,22,y+56,22,r.selected?'#ffded2':aqua,'left',478);
        if (r.checked!==undefined) {
            cv.circle(510,y+34,11,muted);
            cv.circle(510,y+34,8,r.checked?aqua:'#101928');
        } else if (r.toggle) {
            cv.roundRect(460,y+20,60,28,14,s[r.key]?aqua:'#46576b');
            cv.circle(s[r.key]?506:474,y+34,11,s[r.key]?'#07121d':ink);
        } else chevron(516,y+height/2,1,r.selected?ink:muted);
        if (!layout || stopped) hit(r.key,0,y,543,height,()=>go(r.key));
    });
    cv.fillRect(544,0,1,H,'#27394c');
    if (view==='system' || view==='diagnostics') {
        const diag = view==='diagnostics';
        text(word(view),583,41,24,muted);
        text(diag ? 'OAP' : 'Cockpit+',1238,41,23,aqua,'right');
        if (!home && diag && data.url) {
            text(word('scan'),585,130,29,aqua,'left',280);
            text(data.kb+' KB',585,178,24,ink);
            text(word('record'),585,239,21,muted,'left',270);
            text(data.log,585,276,23,ink,'left',270);
            text(data.archive,585,345,22,ink,'left',625);
            text(word('back'),1233,397,24,ink,'right');
            hit('return',1110,359,165,56,()=>go('back'));
            return;
        }
        if (diag && data.failed && !data.busy) text(word('failed'),585,393,22,red);
        const metrics = diag ? [
            ['RSS',data.rss,'MB',180],['JS',data.heap,'MB',50],['External',data.external,'MB',20]
        ] : [];
        metrics.forEach((entry,i)=>{
            const x=585+i*222;
            text(entry[0],x,94,23,muted);
            text(entry[1]+' '+entry[2],x,136,31,ink);
            cv.fillRect(x,153,187,6,'#243747');
            cv.fillRect(x,153,187*Math.min(1,entry[1]/entry[3]),6,entry[1]>=entry[3]?red:aqua);
        });
        const fields = diag ? [
            [word('temps'),data.temps], [word('record'),data.log], [word('sensors'),data.read]
        ] : ['enabled','displayTarget','vehicle','uiLanguage','unitSystem'].map(k=>[data[k][0],data[k][1]]);
        fields.forEach((pair,i)=>{
            const y=diag?219+i*55:104+i*52;
            text(pair[0],585,y,23,muted,'left',290);
            text(pair[1],1238,y,23,ink,'right',340);
            cv.fillRect(585,y+14,653,1,'#26384c');
        });
        if (home) return;
        text(word('back'),1233,397,24,ink,'right');
        hit('return',1110,359,165,56,()=>go('back'));
        return;
    }
    const hud = view==='hud' || (view==='layout' && s.posTarget==='hud_all');
    const selected = layout ? s.posTarget : '';
    text(word('sample'),583,41,24,muted);
    text(hud ? word(scenes[scene]) : 'KOMBI',1238,41,23,aqua,'right');
    if (page==='hud' && !data.title && s.hudNavMode!=='yield_route') hit('scene-switch',1040,0,230,63,()=>go('scene'));
    function lanes(x,y,n) {
        for (let i=0;i<n;i++) {
            const u=x+(i-(n-1)/2)*34, c=i===0?muted:ink;
            cv.line(u,y+11,u,y-9,4,c);
            cv.polyline([[u-8,y-2],[u,y-11],[u+8,y-2]],4,c);
            if (i) cv.fillRect(u-10,y+15,20,3,aqua);
        }
    }
    function turn(x,y,c) {
        cv.polyline([[x,y+14],[x,y-6],[x+22,y-6]],5,c);
        cv.polyline([[x+14,y-15],[x+23,y-6],[x+14,y+3]],5,c);
    }
    if (hud) {
        const x=905+s.hudNudgeX, y=183+s.hudNudgeY*0.7;
        const compact=s.hudLayoutProfile!=='standard';
        const junction=view==='hud' && scene===1 && s.hudJunctionMode!=='off';
        cv.polyline([[578,319],[610,90],[1203,90],[1240,319]],2,'#314559');
        if (s.hudNavMode!=='yield_route' || layout) {
            if ((s.hudShowRoad && s.hudNavMode!=='oem_nav_vision') || layout) text(word('road'),x+36,y-56,compact?21:26,ink,'center');
            if ((s.hudShowTurn && s.hudNavMode!=='oem_nav_vision') || layout) {
                turn(x-42,y-21,'#ffeeb8');
                text(scene===2?'1.2 km':'350 m',x+4,y-9,31,'#ffeeb8');
            }
            if (junction) {
                cv.quad([[x-63,y+63],[x+106,y+63],[x+58,y+6],[x-5,y+6]],'#254666');
                cv.polyline([[x+13,y+58],[x+20,y+35],[x+74,y+20]],8,'#4ef3b5');
            }
            if (s.hudShowLanes!==false || layout) lanes(x+24,y+(junction?85:42),scene===3?6:3);
        }
        if (s.hudShowVitals || layout) {
            text(scene===2?'110':'68',x-183,y+61,52,ink,'right');
            text('km/h',x-174,y+58,19,muted);
        }
    } else {
        const cx=910+s.clusterNudgeX, cy=207+s.clusterNudgeY;
        const pt=(x,y)=>[cx+x,cy+y];
        if (s.mapHostMode!=='native') {
            const width=s.mapHostMode==='center_panel'?110:150;
            cv.rampRect(cx-width,cy-94,width*2,205,20,['#07101d','#152f47','#07101d']);
            for(let i=-2;i<=2;i++) {
                cv.line(cx-width,cy+i*31-24,cx+width,cy+i*31+25,3,'#35516b');
                cv.line(cx+i*42-19,cy+94,cx+i*42+28,cy-87,3,'#2a455c');
            }
            cv.polyline([pt(-22,95),pt(6,-10),pt(93,-39),pt(111,-84)],8,'#0a88ff');
            cv.quad([pt(-18,23),pt(0,-3),pt(11,28),pt(-4,26)],ink);
        }
        for (const d of [-1,1]) {
            const path=[[106,-108],[220,-108],[292,-61],[322,1],[282,87],[167,108]].map(p=>pt(p[0]*d,p[1]));
            cv.polyline(path,12,'#173554'); cv.polyline(path,3,aqua);
            for(let i=1;i<=8;i++) cv.line(cx+d*(226+i*7),cy-99+i*4,cx+d*(220+i*7),cy-91+i*4,2,muted);
        }
        const scale=k=>({compact:0.84,large:1.12,xlarge:1.24}[s[k]]||1);
        function badge(key,x,y,w,h,content) {
            const lit=selected===key || (key==='turn_card' && selected==='turn_card_text');
            x=Math.max(558+w/2,Math.min(1265-w/2,x));
            y=Math.max(59+h/2,Math.min(350-h/2,y));
            cv.roundRect(x-w/2,y-h/2,w,h,8,lit?'#492332':'#07111df0');
            if(lit) cv.strokeRoundRect(x-w/2,y-h/2,w,h,8,2,red);
            content(x,y);
        }
        if (s.widgetMedia) {
            cv.rampRect(cx+146,cy-42,73,63,5,s.mediaBackdrop?['#144461','#6cb1da']:['#233043']);
            for (let i=0;i<7;i++) {
                const h=[11,19,29,17,37,23,12][i];
                cv.fillRect(cx+157+i*8,cy-9-h/2,4,h,ink);
            }
            text(s.mediaShowAlbum?'ALBUM':'MEDIA',cx+183,cy+47,18,muted,'center');
        }
        if(s.clusterSpeedOverlay!=='off'||selected==='speed_overlay')
            badge('speed_overlay',cx-192+s.speedOverlayNudgeX*.27,cy+s.speedOverlayNudgeY*.32,120,86,(x,y)=>{
                text(String(s.speedDisplayOffset==='oem'?71:68+Number(s.speedDisplayOffset||0)),x,y+10,50*scale('speedScale'),ink,'center');
                text('km/h',x,y+33,18,muted,'center');
            });
        if(s.clusterTurnCard || selected.indexOf('turn_card')===0)
            badge('turn_card',cx+s.turnCardNudgeX*.3,cy-132+s.turnCardNudgeY*.35,194*scale('turnCardScale'),48,(x,y)=>{
                turn(x-66,y,aqua); text('350 m',x+18+s.turnCardTextOffsetX*.3,y+10,27,ink,'center');
            });
        if(s.amapLaneOutput!=='off'||selected==='cluster_cid_lane')
            badge('cluster_cid_lane',cx+s.clusterCidLaneNudgeX*.3,cy+61+s.clusterCidLaneNudgeY*.31,158*scale('clusterCidLaneScale'),42,(x,y)=>lanes(x,y-2,4));
        if(s.clusterEtaPill||selected==='eta_pill')
            badge('eta_pill',cx+s.etaPillNudgeX*.3,cy+111+s.etaPillNudgeY*.34,219*scale('etaPillScale'),34,(x,y)=>text('17:50   |   33 km',x,y+8,21,aqua,'center'));
        if(s.gearDisplay!=='off'||selected==='gear_d')
            badge('gear_d',cx-176+s.gearNudgeX*.27,cy+72+s.gearNudgeY*.32,50,40,(x,y)=>text('D',x,y+10,28,ink,'center'));
    }
    cv.fillRect(580,358,660,1,'#2b4057');
    if (layout) {
        text(stopped?'X   '+s[cfg.xKey]+(cfg.yKey?'      Y   '+s[cfg.yKey]:'')+'      /      '+s.posStep+' px':word('parked'),575,397,21,stopped?aqua:red,'left',287);
        if (stopped) ['left','up','down','right'].forEach((key,i)=>{
            if (!cfg.yKey && (i===1 || i===2)) return;
            const x=875+i*58;
            cv.roundRect(x,362,54,50,8,'#1b334a');
            if (i===0 || i===3) chevron(x+27,387,i===0?-1:1,ink);
            else {
                const d=i===1?-1:1;
                cv.polyline([[x+17,387-5*d],[x+27,387+5*d],[x+37,387-5*d]],3,ink);
            }
            hit('pad-'+key,x,361,54,54,()=>go(key));
        });
    } else text(home?word(view):rows[index%COUNT].value,586,397,24,aqua,'left',505);
    if (!home) {
        text(word('back'),1233,397,24,ink,'right');
        hit('return',1110,359,165,56,()=>go('back'));
    }
}
module.exports = { createMenu, pages };
