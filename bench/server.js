'use strict';
/**
 * bench/server.js - Local desktop preview server for idrive7-cockpit-plus (Cockpit+).
 * Emulates the cluster-render IPC socket protocol and streams RGBA layers,
 * interactive CID Studio menu frames, Codex preview artwork, and canonical
 * multi-tab control state to bench/ui.html over SSE.
 *
 * Language switching UX inspired by PR #52 (scottminor-pt):
 *   BENCH_LANG=zh-CN node bench/server.js   (PowerShell: $env:BENCH_LANG='zh-CN'; node bench/server.js)
 *   PORT=18078 node bench/server.js
 */

const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFileSync, fork } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const BUILD_SCRIPT = path.join(ROOT_DIR, 'vendor', 'cauliflowermossgrape-idrive7-apps', 'kit', 'tools', 'build.py');
const visible = require(path.join(ROOT_DIR, 'shared', 'visible'));
const imageDecode = require(path.join(ROOT_DIR, 'apps', 'id7_cockpit_plus', 'image_decode'));
const WING_GEOMS = {
    standard: imageDecode.DEFAULT_WING_GEOM,
    m_normal: imageDecode.M_NORMAL_WING_GEOM,
    m_bracket: imageDecode.M_BRACKET_WING_GEOM,
};

const APP_ID = 'id7_cockpit_plus';
const HTTP_PORT = Number(process.env.PORT || 8078);
const BENCH_LANG_DEFAULT = (process.env.BENCH_LANG === 'en' || process.env.BENCH_LANG === 'zh-TW') ? process.env.BENCH_LANG : 'zh-CN';
const IPC_SOCK = process.env.BENCH_SOCK || (
    process.platform === 'win32'
        ? ('\\\\.\\pipe\\id7-cockpit-plus-bench-' + process.pid)
        : path.join(os.tmpdir(), 'id7-cockpit-plus-bench-' + process.pid + '.sock')
);
const MAX_LAYERS_PER_CONN = Number(process.env.BENCH_LAYER_CAP || 24);
const MAX_PIXEL_MEMORY = 16 * 1024 * 1024;
const DISPLAY_TARGETS = {
    hud: { w: 800, h: 480 },
    panel: { w: 1920, h: 720 },
    map: { w: 1088, h: 480 },
};

const activeLayers = new Map();
const activeAssets = new Map();
const eventStreams = new Set();
const studioPngCache = new Map();
const HD_ASSETS_DIR = path.resolve(ROOT_DIR, '..', 'Cockpit-Sync', 'attachments', 'C060', 'T095-v2');
const HD_ASSET_MAP = {
    'base-fullview': path.join('layers', 'base-fullview.png'),
    'base-center': path.join('layers', 'base-center.png'),
    'base-native': path.join('layers', 'base-native.png'),
    'rim-260': path.join('layers', 'rim-260.png'),
    'rim-330': path.join('layers', 'rim-330.png'),
    'slot-100-mask': path.join('layers', 'slot-100-mask.png'),
};
const hasHdAssets = fs.existsSync(path.join(HD_ASSETS_DIR, HD_ASSET_MAP['rim-260']));
const hasPhotoAssets = fs.existsSync(path.join(__dirname, 'assets', 'cluster_530e_media.jpg'));
let hdGeometryCache = null;
function getHdGeometry() {
    if (hdGeometryCache !== null) return hdGeometryCache;
    try {
        hdGeometryCache = JSON.parse(fs.readFileSync(path.join(HD_ASSETS_DIR, 'source', 'geometry.json'), 'utf8'));
    } catch (e) {
        hdGeometryCache = false;
    }
    return hdGeometryCache;
}
let connCounter = 1;
let workerProc = null;
let latestStatusText = '';
let latestSettings = null;
let latestTelemetry = null;
let latestStudio = null;
let activeHost = null;
let bezelFeatherPx = 168;
let rpcErrorCount = 0;

// Canonical multi-tab control state (C070 §1: single-field patches, server broadcasts snapshots)
// Start in realistic city_nav manual preset so all cluster zones (oil/coolant/TPMS/nav/lanes/HUD) populate immediately.
const controlState = {
    t: 'controls',
    lang: BENCH_LANG_DEFAULT,
    mode: 'manual',
    preset: 'city_nav',
    vehicleKind: 'ice',
    driveMode: 'comfort',
    callState: 0,
    junctionDemo: false,
    values: {
        speed: 62, rpm: 1850, gear: 5, stage: 'D', program: 'D',
        oil: 92, coolant: 90, boost: 0.24, gLong: 0.02, pedalPct: 20,
        driverBraking: false, absActive: false, tyreFlBar: 2.4, navActive: true,
        soc: 68, hvKw: 0,
    },
};
const NUMERIC_KEYS = new Set(['speed', 'rpm', 'gear', 'oil', 'coolant', 'boost', 'gLong', 'pedalPct', 'tyreFlBar', 'soc', 'hvKw']);

function updateControls(body) {
    const patch = {};
    const incoming = (body && body.values && typeof body.values === 'object') ? body.values : {};
    Object.keys(incoming).forEach((key) => {
        const value = incoming[key];
        if ((NUMERIC_KEYS.has(key) && typeof value === 'number' && isFinite(value)) ||
            ((key === 'absActive' || key === 'driverBraking' || key === 'navActive') && typeof value === 'boolean') ||
            (key === 'stage' && ['D', 'P', 'R', 'N'].indexOf(value) >= 0) ||
            (key === 'program' && ['D', 'S', 'M'].indexOf(value) >= 0)) {
            patch[key] = value;
        }
    });
    controlState.mode = body && body.mode === 'manual' ? 'manual' : 'demo';
    controlState.preset = controlState.mode === 'demo' ? 'demo' : ((body && body.preset) || 'custom');
    Object.assign(controlState.values, patch);
    if (workerProc) {
        workerProc.send({ t: 'signals', mode: controlState.mode, values: patch });
    }
    pushSse(controlState);
}

function emitLog(level, message) {
    console.log('[bench] ' + (level !== 'info' ? level.toUpperCase() + ' ' : '') + message);
    pushSse({ t: 'log', level, ts: Date.now(), text: message });
}

function pushSse(eventObj, targetStream) {
    const frame = 'data: ' + JSON.stringify(eventObj) + '\n\n';
    if (targetStream) {
        try { targetStream.write(frame); } catch (e) { /* disconnected */ }
        return;
    }
    eventStreams.forEach((stream) => {
        try { stream.write(frame); } catch (e) { /* disconnected */ }
    });
}

function allocatedBytes() {
    let bytes = 0;
    activeLayers.forEach((layer) => {
        if (layer.pixels) bytes += layer.pixels.length * 2;
    });
    return bytes;
}

function serializeScene() {
    const list = [];
    activeLayers.forEach((l, id) => {
        list.push({
            key: id,
            conn: l.connId,
            ref: l.ref,
            target: l.target,
            klass: l.klass,
            kind: l.kind,
            z: l.z,
            x: l.x,
            y: l.y,
            w: l.w,
            h: l.h,
            iw: l.iw,
            ih: l.ih,
            visible: l.visible,
            contend: l.contend,
        });
    });
    return list;
}

function sendSocketEvent(socket, msg) {
    const jsonBuf = Buffer.from(JSON.stringify(msg), 'utf8');
    const pkt = Buffer.alloc(5 + jsonBuf.length);
    pkt.writeUInt32LE(jsonBuf.length + 1, 0);
    pkt[4] = 0x4a;
    jsonBuf.copy(pkt, 5);
    try { socket.write(pkt); } catch (e) { /* closed */ }
}

const ipcServer = net.createServer((socket) => {
    const connId = connCounter++;
    let rxBuf = Buffer.alloc(0);

    function sendError(op, ref, reason) {
        rpcErrorCount++;
        emitLog('error', 'refused ' + op + ' ref=' + ref + ': ' + reason);
        sendSocketEvent(socket, { ev: 'error', op, ref, reason });
    }

    function handleCommand(payload) {
        let cmd;
        try { cmd = JSON.parse(payload.toString('utf8')); } catch (e) { rpcErrorCount++; return; }

        if (cmd.op === 'hello') {
            // PC browser simulator composites the dial bezel cutout & 0x100 aperture in Canvas 2D;
            // advertise host_mask: 1 ONLY as a PC preview mask so FullView overlays render live.
            // UI explicitly labels this as "PC simulated mask (not device GPU)".
            sendSocketEvent(socket, {
                ev: 'hello',
                backend: 'bench',
                targets: 'hud panel map',
                host_layers: 1,
                host_mask: 1,
                proto: 1,
            });
        } else if (cmd.op === 'layer') {
            let ownedCount = 0;
            activeLayers.forEach((l) => { if (l.connId === connId) ownedCount++; });
            if (ownedCount >= MAX_LAYERS_PER_CONN) {
                return sendError('layer', cmd.ref, 'layer cap exceeded (' + MAX_LAYERS_PER_CONN + ')');
            }
            const isImage = !cmd.kind || cmd.kind === 'image';
            const iw = cmd.iw || cmd.w || 1;
            const ih = cmd.ih || cmd.h || 1;
            if (isImage && allocatedBytes() + iw * ih * 8 > MAX_PIXEL_MEMORY) {
                return sendError('layer', cmd.ref, 'pixel memory cap reached');
            }
            const id = connId + ':' + cmd.ref;
            const entry = {
                key: id,
                connId,
                ref: cmd.ref,
                target: cmd.target || 'hud',
                klass: cmd.class || 'overlay',
                kind: cmd.kind || 'image',
                z: cmd.z || 0,
                x: cmd.x || 0,
                y: cmd.y || 0,
                w: cmd.w || iw,
                h: cmd.h || ih,
                iw,
                ih,
                visible: cmd.visible !== 0,
                contend: cmd.contend !== 0,
                pixels: isImage ? Buffer.alloc(iw * ih * 4) : null,
                initialized: false,
            };
            activeLayers.set(id, entry);
            sendSocketEvent(socket, { ev: 'layer', ref: cmd.ref, state: entry.visible ? 'shown' : 'hidden' });
            pushSse({ t: 'scene', layers: serializeScene(), pixels: allocatedBytes() });
        } else if (cmd.op === 'asset') {
            const id = connId + ':' + cmd.ref;
            activeAssets.set(id, { connId, ref: cmd.ref, target: cmd.target || 'panel', w: cmd.w || 0, h: cmd.h || 0, format: cmd.format || 'rgba8' });
        } else if (cmd.op === 'bind') {
            // Accepted for compatibility with client bindings (GPU shaders are disabled on PC bench).
        } else if (cmd.op === 'host') {
            activeHost = {
                into: cmd.into || 'panel',
                target: cmd.target || 'map',
                x: Number(cmd.x) || 0,
                y: Number(cmd.y) || 0,
                w: Number(cmd.w) || 1632,
                h: Number(cmd.h) || 720,
                shown: cmd.shown !== 0,
            };
            pushSse({ t: 'host', host: activeHost, feather: bezelFeatherPx });
        } else if (cmd.op === 'unhost') {
            if (!cmd.target || (activeHost && activeHost.target === cmd.target)) {
                activeHost = null;
            }
            pushSse({ t: 'host', host: activeHost, feather: bezelFeatherPx });
        } else if (cmd.op === 'uniform') {
            if (cmd.name === 'u_feather') {
                const fv = parseFloat(cmd.v);
                if (isFinite(fv) && fv > 1) {
                    bezelFeatherPx = fv;
                    pushSse({ t: 'host', host: activeHost, feather: bezelFeatherPx });
                }
            }
        } else if (cmd.op === 'set') {
            const entry = activeLayers.get(connId + ':' + cmd.ref);
            if (!entry) return sendError('set', cmd.ref, 'unknown layer');
            if (cmd.x !== undefined) entry.x = cmd.x;
            if (cmd.y !== undefined) entry.y = cmd.y;
            if (cmd.w !== undefined) entry.w = cmd.w;
            if (cmd.h !== undefined) entry.h = cmd.h;
            if (cmd.z !== undefined) entry.z = cmd.z;
            if (cmd.visible !== undefined) entry.visible = Boolean(cmd.visible);
            if (cmd.contend !== undefined) entry.contend = Boolean(cmd.contend);
            pushSse({ t: 'scene', layers: serializeScene(), pixels: allocatedBytes() });
        } else if (cmd.op === 'drop') {
            activeLayers.delete(connId + ':' + cmd.ref);
            activeAssets.delete(connId + ':' + cmd.ref);
            pushSse({ t: 'scene', layers: serializeScene(), pixels: allocatedBytes() });
        } else if (cmd.op === 'status') {
            sendSocketEvent(socket, { ev: 'status', text: 'bench: ' + activeLayers.size + ' layers, ' + allocatedBytes() + ' bytes' });
        }
    }

    function handleFrame(payload) {
        if (payload.length < 14) return;
        const ref = payload.readUInt32LE(0);
        const rectCount = payload.readUInt16LE(12);
        const key = connId + ':' + ref;
        const entry = activeLayers.get(key);
        if (!entry) {
            // Silently ignore pixel uploads targeting registered GPU texture assets (not drawn on PC CPU bench).
            if (activeAssets.has(key)) return;
            return sendError('frame', ref, 'unknown layer');
        }
        const rgba = payload.slice(14 + rectCount * 8);
        if (rectCount === 0) {
            if (rgba.length !== entry.pixels.length) return sendError('frame', ref, 'buffer size mismatch');
            rgba.copy(entry.pixels);
            entry.initialized = true;
            pushSse({ t: 'px', key: entry.key, iw: entry.iw, ih: entry.ih, x: 0, y: 0, w: entry.iw, h: entry.ih });
            return;
        }
        let cursor = 0;
        const dirty = [];
        for (let i = 0; i < rectCount; i++) {
            const rx = payload.readUInt16LE(14 + i * 8);
            const ry = payload.readUInt16LE(16 + i * 8);
            const rw = payload.readUInt16LE(18 + i * 8);
            const rh = payload.readUInt16LE(20 + i * 8);
            if (rx + rw > entry.iw || ry + rh > entry.ih) return sendError('frame', ref, 'dirty rect out of bounds');
            for (let row = 0; row < rh; row++) {
                const dstOff = ((ry + row) * entry.iw + rx) * 4;
                rgba.copy(entry.pixels, dstOff, cursor, cursor + rw * 4);
                cursor += rw * 4;
            }
            dirty.push([rx, ry, rw, rh]);
        }
        if (entry.initialized) {
            dirty.forEach((d) => pushSse({ t: 'px', key: entry.key, iw: entry.iw, ih: entry.ih, x: d[0], y: d[1], w: d[2], h: d[3] }));
        } else {
            entry.initialized = true;
            pushSse({ t: 'px', key: entry.key, iw: entry.iw, ih: entry.ih, x: 0, y: 0, w: entry.iw, h: entry.ih });
        }
    }

    socket.on('data', (chunk) => {
        rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
        while (rxBuf.length >= 5) {
            const frameLen = rxBuf.readUInt32LE(0);
            if (frameLen < 1 || frameLen > 16 * 1024 * 1024) { socket.destroy(); return; }
            if (rxBuf.length < 4 + frameLen) break;
            const kind = rxBuf[4];
            const payload = rxBuf.slice(5, 4 + frameLen);
            rxBuf = rxBuf.slice(4 + frameLen);
            if (kind === 0x4a) handleCommand(payload);
            else if (kind === 0x46) handleFrame(payload);
        }
    });

    socket.on('close', () => {
        let changed = false;
        Array.from(activeLayers.keys()).forEach((k) => {
            if (activeLayers.get(k).connId === connId) {
                activeLayers.delete(k);
                changed = true;
            }
        });
        Array.from(activeAssets.keys()).forEach((k) => {
            if (activeAssets.get(k).connId === connId) activeAssets.delete(k);
        });
        if (changed) pushSse({ t: 'scene', layers: serializeScene(), pixels: allocatedBytes() });
    });
});

function findPython() {
    const candidates = process.platform === 'win32'
        ? [
            'python3', 'python', 'py',
            path.join(process.env.LOCALAPPDATA || '', 'Python', 'bin', 'python.exe'),
            path.join(process.env.LOCALAPPDATA || '', 'Python', 'bin', 'python3.exe'),
        ]
        : ['python3', 'python'];
    for (let i = 0; i < candidates.length; i++) {
        if (!candidates[i]) continue;
        try {
            const out = execFileSync(candidates[i], ['--version'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
            if (/Python 3/i.test(out)) return candidates[i];
        } catch (e) { /* try next */ }
    }
    throw new Error('Python 3 not found on PATH; install Python 3 to run bench');
}

function getStudioAssetPng(name) {
    const allowed = ['full260', 'center260', 'kombi', 'hud', 'junc'];
    if (allowed.indexOf(name) < 0) return null;
    if (studioPngCache.has(name)) return studioPngCache.get(name);
    try {
        const jsDir = path.join(ROOT_DIR, 'dist', APP_ID, 'source', 'javascript');
        const sa = require(path.join(jsDir, 'studio_assets.js'));
        const { Canvas } = require(path.join(jsDir, 'kit', 'canvas.js'));
        const asset = sa.getAsset(name);
        if (!asset || !asset.data) return null;
        const cv = new Canvas(asset.w, asset.h);
        cv.d.set(asset.data);
        const png = cv.png(2);
        studioPngCache.set(name, png);
        return png;
    } catch (e) {
        emitLog('warn', 'studio asset load failed (' + name + '): ' + (e.message || e));
        return null;
    }
}

function launchWorker() {
    const skipBuild = process.env.BENCH_SKIP_BUILD === '1' &&
        fs.existsSync(path.join(ROOT_DIR, 'dist', APP_ID, 'source', 'javascript', 'kit', 'app-spec.json'));
    if (!skipBuild) {
        const pyBin = findPython();
        const buildOut = execFileSync(pyBin, [BUILD_SCRIPT, '--app-root', ROOT_DIR, '--language', BENCH_LANG_DEFAULT, '--stub-sdk', APP_ID], {
            cwd: ROOT_DIR,
            env: Object.assign({}, process.env, { OAP_STUB_SDK: '1' }),
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        String(buildOut).split('\n').filter(Boolean).forEach((line) => emitLog('info', 'build: ' + line.trim()));
    } else {
        emitLog('info', 'reusing existing dist/' + APP_ID + ' (BENCH_SKIP_BUILD=1)');
    }

    workerProc = fork(path.join(__dirname, 'run-app.js'), [path.join(ROOT_DIR, 'dist', APP_ID), path.join(ROOT_DIR, 'bench', '.data', APP_ID)], {
        env: Object.assign({}, process.env, {
            COCKPIT_PLUS_SOCKET: IPC_SOCK,
            CLUSTER_METRICS_SOCKET: IPC_SOCK,
            HUD_CLUSTER_SOCKET: IPC_SOCK,
            COCKPIT_PLUS_BENCH: '1',
            CLUSTER_METRICS_BENCH: '1',
        }),
    });
    workerProc.on('message', (msg) => {
        if (!msg) return;
        if (msg.t === 'status') { latestStatusText = msg.s; pushSse({ t: 'status', s: latestStatusText }); }
        else if (msg.t === 'settings') { latestSettings = msg; pushSse(msg); }
        else if (msg.t === 'telemetry') { latestTelemetry = msg.v; pushSse(msg); }
        else if (msg.t === 'studio') { latestStudio = msg; pushSse(msg); }
        else if (msg.t === 'log') { emitLog(msg.level || 'info', msg.s); }
    });
    workerProc.on('exit', (code) => {
        emitLog(code ? 'error' : 'info', 'worker exited with code ' + code);
        workerProc = null;
        pushSse({ t: 'worker', running: false, code });
    });
}

function parseJsonBody(req) {
    return new Promise((resolve) => {
        const parts = [];
        req.on('data', (d) => parts.push(d));
        req.on('end', () => {
            try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); }
            catch (e) { resolve({}); }
        });
    });
}

function parseQuery(rawUrl) {
    const q = {};
    const qIdx = rawUrl.indexOf('?');
    if (qIdx < 0) return q;
    const pairs = rawUrl.slice(qIdx + 1).split('&');
    for (let i = 0; i < pairs.length; i++) {
        const eq = pairs[i].indexOf('=');
        if (eq > 0) q[decodeURIComponent(pairs[i].slice(0, eq))] = decodeURIComponent(pairs[i].slice(eq + 1));
    }
    return q;
}

const httpServer = http.createServer(async (req, res) => {
    const route = req.url.split('?')[0];
    if (req.method === 'GET' && route === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return fs.createReadStream(path.join(__dirname, 'ui.html')).pipe(res);
    }
    if (req.method === 'GET' && route === '/hd-geometry') {
        const g = getHdGeometry();
        if (!g) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' });
        return res.end(JSON.stringify(g));
    }
    if (req.method === 'GET' && route.indexOf('/hd-asset/') === 0) {
        const fileName = path.basename(route.slice('/hd-asset/'.length));
        const m = /^([a-z0-9-]+)\.png$/.exec(fileName);
        const rel = m ? HD_ASSET_MAP[m[1]] : null;
        const fullPath = rel ? path.join(HD_ASSETS_DIR, rel) : null;
        if (fullPath && fs.existsSync(fullPath)) {
            res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=300' });
            return fs.createReadStream(fullPath).pipe(res);
        }
        res.writeHead(404);
        return res.end();
    }
    if (req.method === 'GET' && route.indexOf('/studio-asset/') === 0) {
        const fileName = path.basename(route.slice('/studio-asset/'.length));
        const m = /^([a-z0-9]+)\.png$/.exec(fileName);
        const png = m ? getStudioAssetPng(m[1]) : null;
        if (png) {
            res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=300' });
            return res.end(png);
        }
        res.writeHead(404);
        return res.end();
    }
    if (req.method === 'GET' && route.indexOf('/assets/') === 0) {
        const fileName = path.basename(route.slice(8));
        const fullPath = path.join(__dirname, 'assets', fileName);
        if (/^[a-zA-Z0-9_.-]+\.(jpg|jpeg|png)$/.test(fileName) && fs.existsSync(fullPath)) {
            res.writeHead(200, {
                'content-type': /\.png$/i.test(fileName) ? 'image/png' : 'image/jpeg',
                'cache-control': 'public, max-age=300',
            });
            return fs.createReadStream(fullPath).pipe(res);
        }
        res.writeHead(404);
        return res.end();
    }
    if (req.method === 'GET' && route === '/state') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({
            running: Boolean(workerProc),
            hdAssets: hasHdAssets,
            photoAssets: hasPhotoAssets,
            status: latestStatusText,
            controls: controlState,
            telemetry: latestTelemetry,
            protocolErrors: rpcErrorCount,
            assetCount: activeAssets.size,
            layerCount: activeLayers.size,
            pixelBytes: allocatedBytes(),
            layers: serializeScene(),
            studioOpen: Boolean(latestStudio && latestStudio.open),
            geometry: visible,
            wingGeoms: WING_GEOMS,
        }));
    }
    if (req.method === 'GET' && route === '/px') {
        const q = parseQuery(req.url);
        const layer = activeLayers.get(q.key);
        const x = Number(q.x), y = Number(q.y), w = Number(q.w), h = Number(q.h);
        if (!layer || !layer.pixels || !(w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= layer.iw && y + h <= layer.ih)) {
            res.writeHead(404);
            return res.end();
        }
        const rectBuf = Buffer.alloc(w * h * 4);
        for (let r = 0; r < h; r++) {
            const srcStart = ((y + r) * layer.iw + x) * 4;
            layer.pixels.copy(rectBuf, r * w * 4, srcStart, srcStart + w * 4);
        }
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' });
        return res.end(rectBuf);
    }
    if (req.method === 'GET' && route === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        eventStreams.add(res);
        req.on('close', () => eventStreams.delete(res));
        pushSse({ t: 'hello', targets: DISPLAY_TARGETS, geometry: visible, wingGeoms: WING_GEOMS, backend: 'pc_sim_mask', hostMask: 1, hdAssets: hasHdAssets, photoAssets: hasPhotoAssets }, res);
        pushSse(controlState, res);
        pushSse({ t: 'scene', layers: serializeScene(), pixels: allocatedBytes() }, res);
        pushSse({ t: 'host', host: activeHost, feather: bezelFeatherPx }, res);
        activeLayers.forEach((l) => pushSse({ t: 'px', key: l.key, iw: l.iw, ih: l.ih, x: 0, y: 0, w: l.iw, h: l.ih }, res));
        if (latestSettings) pushSse(latestSettings, res);
        if (latestStatusText) pushSse({ t: 'status', s: latestStatusText }, res);
        if (latestTelemetry) pushSse({ t: 'telemetry', v: latestTelemetry }, res);
        if (latestStudio) pushSse(latestStudio, res);
        return;
    }
    if (req.method === 'POST' && route === '/signals') {
        const body = await parseJsonBody(req);
        updateControls(body);
        res.writeHead(204);
        return res.end();
    }
    if (req.method === 'POST' && route === '/setting') {
        const body = await parseJsonBody(req);
        if (workerProc && body.key) {
            workerProc.send({ t: 'set', key: body.key, value: body.value });
        }
        res.writeHead(204);
        return res.end();
    }
    if (req.method === 'POST' && route === '/lang') {
        const body = await parseJsonBody(req);
        const lang = (body.lang === 'en' || body.lang === 'zh-TW') ? body.lang : 'zh-CN';
        controlState.lang = lang;
        if (workerProc) workerProc.send({ t: 'set', key: 'uiLanguage', value: lang });
        pushSse(controlState);
        res.writeHead(204);
        return res.end();
    }
    if (req.method === 'POST' && route === '/action') {
        const body = await parseJsonBody(req);
        if (!workerProc) { res.writeHead(503); return res.end(); }
        if (body.type === 'bc') {
            workerProc.send({ t: 'bc' });
        } else if (body.type === 'call') {
            controlState.callState = Number(body.state) || 0;
            workerProc.send({ t: 'call', state: controlState.callState });
            pushSse(controlState);
        } else if (body.type === 'driveMode') {
            controlState.driveMode = String(body.mode || 'comfort');
            controlState.values.program = (controlState.driveMode === 'sport' || controlState.driveMode === 'sport_plus') ? 'S' : 'D';
            workerProc.send({ t: 'driveMode', mode: controlState.driveMode });
            pushSse(controlState);
        } else if (body.type === 'vehicle') {
            if (body.kind === 'ice' || body.kind === 'phev' || body.kind === 'bev') {
                controlState.vehicleKind = body.kind;
                workerProc.send({ t: 'vehicle', kind: body.kind });
                pushSse(controlState);
            }
        } else if (body.type === 'junction') {
            controlState.junctionDemo = Boolean(body.active);
            workerProc.send({ t: 'junction', active: controlState.junctionDemo });
            pushSse(controlState);
        } else if (body.type === 'replay') {
            workerProc.send({ t: 'replay', action: body.action });
            if (body.action === 'start') {
                controlState.mode = 'manual';
                controlState.preset = 'fuel_replay';
                pushSse(controlState);
            }
        }
        res.writeHead(204);
        return res.end();
    }
    if (req.method === 'POST' && route === '/studio') {
        const body = await parseJsonBody(req);
        if (workerProc) workerProc.send(Object.assign({ t: 'studio' }, body));
        res.writeHead(204);
        return res.end();
    }
    res.writeHead(404);
    res.end();
});

function cleanupSocketPath() {
    if (IPC_SOCK && IPC_SOCK.indexOf('\\\\.\\pipe\\') !== 0) {
        try { fs.unlinkSync(IPC_SOCK); } catch (e) { /* none */ }
    }
}

cleanupSocketPath();
ipcServer.listen(IPC_SOCK, () => {
    httpServer.listen(HTTP_PORT, '127.0.0.1', () => {
        emitLog('info', 'bench listening at http://127.0.0.1:' + HTTP_PORT + ' (sock ' + IPC_SOCK + ')');
        launchWorker();
    });
});

function cleanupAndExit() {
    if (workerProc) workerProc.kill('SIGTERM');
    cleanupSocketPath();
    process.exit(0);
}
process.on('SIGINT', cleanupAndExit);
process.on('SIGTERM', cleanupAndExit);
