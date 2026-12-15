'use strict';
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Hyperionism (ID7 Cockpit+ Contributors)
//
// Lightweight IPC & lifecycle client for:
//   1. On-demand C++ CID Vision Daemon (/dev/shm/cockpit-vision/)
//   2. Zero-extra-decode waze-on-cluster HUD junction crop (/dev/shm/cockpit-hud-junction)
//   3. 30s Offline Demo Replay (procedural lane cutout + 3D highway exit junction)
//   4. On-demand Phone QR Calibration HTTP Server (cockpit_vision_web.js)
// Strict Node 8.16.2 / ES2017.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const childProcess = require('child_process');
const { renderQrPng } = require('./qr_gen');

const DEFAULT_SHM_DIR = '/dev/shm/cockpit-vision';
const DEFAULT_HUD_JUNC_PATH = '/dev/shm/cockpit-hud-junction';
const DEFAULT_CFG_PATHS = [
    '/var/opt/cockpit-fullview/vision_config.json',
    '/data/cockpit-vision-config.json',
];
const DEFAULT_WEB_PATHS = [
    '/var/opt/cockpit-fullview/current/cockpit_vision_web.js',
    path.resolve(__dirname, '..', '..', 'tools', 'cockpit-fullview', 'files', 'cockpit_vision_web.js'),
];

const DEFAULT_LAYOUT = {
    carplayJunction: { x: 32.0, y: 22.0, w: 36.0, h: 56.0 },
    hudJunction: { x: 446, y: 142, w: 208, h: 160 },
    hudLane: { x: 426, y: 332, w: 248, h: 48 },
};

function writeAtomic(filePath, content) {
    try {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) {
            try { fs.mkdirSync(dir); } catch (e) { /* ignore */ }
        }
        const tmp = filePath + '.tmp';
        fs.writeFileSync(tmp, content, 'utf8');
        try { fs.chmodSync(tmp, 0o666); } catch (e) { /* ignore */ }
        fs.renameSync(tmp, filePath);
        return true;
    } catch (e) {
        return false;
    }
}

function detectHotspotInfo() {
    const ifaces = os.networkInterfaces();
    const preferred = ['wlan_bridge', 'ap0', 'wlan0', 'uap0'];
    for (let i = 0; i < preferred.length; i++) {
        const list = ifaces[preferred[i]];
        if (!Array.isArray(list)) continue;
        for (let j = 0; j < list.length; j++) {
            if (list[j].family === 'IPv4' && !list[j].internal) {
                return { ip: list[j].address, iface: preferred[i] };
            }
        }
    }
    const keys = Object.keys(ifaces);
    const patterns = [/^172\.16\./, /^172\.20\.10\./, /^192\.168\./];
    for (let p = 0; p < patterns.length; p++) {
        for (let i = 0; i < keys.length; i++) {
            const list = ifaces[keys[i]];
            if (!Array.isArray(list)) continue;
            for (let j = 0; j < list.length; j++) {
                if (list[j].family === 'IPv4' && !list[j].internal && patterns[p].test(list[j].address)) {
                    return { ip: list[j].address, iface: keys[i] };
                }
            }
        }
    }
    return { ip: '172.16.222.1', iface: 'wlan_bridge' };
}

function detectHotspotIp() {
    return detectHotspotInfo().ip;
}

function buildDemoLaneRgba() {
    // 220x52 transparent RGBA with 4 crisp lanes: 2 gray straight arrows + 2 bright white right-branch arrows
    const w = 220, h = 52;
    const buf = Buffer.alloc(w * h * 4, 0);
    const setPx = (x, y, r, g, b, a) => {
        if (x < 0 || x >= w || y < 0 || y >= h) return;
        const o = (y * w + x) * 4;
        buf[o] = r; buf[o + 1] = g; buf[o + 2] = b; buf[o + 3] = a;
    };
    const fillRect = (x0, y0, x1, y1, r, g, b, a) => {
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) setPx(x, y, r, g, b, a);
        }
    };
    const drawUpArrow = (cx, r, g, b) => {
        fillRect(cx - 4, 16, cx + 4, 46, r, g, b, 255);
        for (let row = 0; row < 14; row++) {
            const hw = Math.round((row + 1) * 0.95);
            fillRect(cx - hw, 5 + row, cx + hw + 1, 6 + row, r, g, b, 255);
        }
    };
    const drawRightArrow = (cx, r, g, b) => {
        fillRect(cx - 8, 18, cx, 46, r, g, b, 255);
        fillRect(cx - 8, 14, cx + 10, 22, r, g, b, 255);
        for (let col = 0; col < 11; col++) {
            const hh = Math.max(1, 10 - col);
            fillRect(cx + 8 + col, 18 - hh, cx + 9 + col, 18 + hh, r, g, b, 255);
        }
    };
    drawUpArrow(34, 115, 122, 134);
    drawUpArrow(84, 115, 122, 134);
    drawRightArrow(134, 255, 255, 255);
    drawRightArrow(184, 255, 255, 255);
    return { w, h, rgba: buf, hash: 'demo-lane-4' };
}

function buildDemoJunctionRgba() {
    // 320x280 procedural 3D highway exit junction preview (sky, green gantry signboard, perspective lanes & exit arrow)
    const w = 320, h = 280;
    const buf = Buffer.alloc(w * h * 4, 255);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const o = (y * w + x) * 4;
            let r, g, b;
            if (y < 112) {
                // Night/twilight highway sky gradient
                const t = y / 112;
                r = Math.round(14 + 26 * t);
                g = Math.round(28 + 52 * t);
                b = Math.round(62 + 78 * t);
                // Green highway overhead gantry sign
                if (x >= 44 && x <= 276 && y >= 24 && y <= 84) {
                    const border = x <= 47 || x >= 273 || y <= 27 || y >= 81;
                    if (border) { r = 235; g = 242; b = 240; }
                    else { r = 14; g = 132; b = 74; }
                    // Stylized white sign text bars
                    if (y >= 38 && y <= 46 && ((x >= 68 && x <= 140) || (x >= 165 && x <= 250))) {
                        r = 246; g = 250; b = 248;
                    }
                    if (y >= 56 && y <= 64 && ((x >= 80 && x <= 130) || (x >= 180 && x <= 240))) {
                        r = 220; g = 244; b = 232;
                    }
                }
                // Gantry pillars
                if ((x >= 34 && x <= 42) || (x >= 278 && x <= 286)) {
                    if (y >= 20) { r = 90; g = 100; b = 114; }
                }
            } else {
                // Perspective 3D road deck
                const p = (y - 112) / (h - 112); // 0 at horizon -> 1 at bottom
                const roadHalf = 36 + p * 140;
                const dx = x - 160;
                if (Math.abs(dx) > roadHalf) {
                    // Roadside embankment
                    r = 18; g = Math.round(36 + 18 * p); b = 34;
                } else {
                    // Asphalt
                    r = Math.round(44 + 18 * p);
                    g = Math.round(50 + 18 * p);
                    b = Math.round(60 + 20 * p);
                    // Lane dividers
                    const laneX = dx / roadHalf;
                    if (Math.abs(laneX + 0.35) < 0.025 || Math.abs(laneX - 0.15) < 0.025) {
                        if ((Math.floor(y / 14) % 2) === 0) { r = 225; g = 230; b = 238; }
                    }
                    // Highlighted cyan/blue exit ramp ribbon on right lanes
                    const exitCenter = 0.25 + p * 0.28;
                    if (Math.abs(laneX - exitCenter) < 0.16) {
                        r = 26; g = 176; b = 246;
                        if (Math.abs(laneX - exitCenter) < 0.04 && y > 135 && y < 255) {
                            r = 240; g = 252; b = 255;
                        }
                    }
                }
            }
            buf[o] = r; buf[o + 1] = g; buf[o + 2] = b; buf[o + 3] = 255;
        }
    }
    return { w, h, rgba: buf, hash: 'demo-junc-3d' };
}

class CidVisionClient {
    constructor(opts) {
        const o = opts || {};
        this.shmDir = o.shmDir || DEFAULT_SHM_DIR;
        this.hudJunctionPath = o.hudJunctionPath || DEFAULT_HUD_JUNC_PATH;
        this.cfgPaths = Array.isArray(o.cfgPaths) ? o.cfgPaths : DEFAULT_CFG_PATHS;
        this.webScriptPaths = Array.isArray(o.webScriptPaths) ? o.webScriptPaths : DEFAULT_WEB_PATHS;

        this.lastCtrlWriteMs = 0;
        this.lastCtrlKey = '';
        this.lastStateReadMs = 0;
        this.lastCfgCheckMs = 0;
        this.lastCfgMtime = 0;
        this.lastHudJuncLine = '';

        this.layout = JSON.parse(JSON.stringify(DEFAULT_LAYOUT));
        this.state = {
            daemonAlive: false,
            grabberAlive: false,
            frames: 0,
            side: 'unknown',
            app: 'unknown',
            pixelFormat: '',
            frameBytes: 0,
            exitCode: 0,
            lastError: '',
            detected: null,
            rev: 0,
            lane: { active: false, w: 0, h: 0, hash: '', roi: '', lanes: [], rgba: null },
            junction: { active: false, w: 0, h: 0, hash: '', roi: '', rgba: null },
            carplayJunction: { active: false, w: 0, h: 0, hash: '', rgba: null },
            oemLane: { active: false, mode: 'idle', endpoint: 'none', laneCount: 0, lastError: '' },
        };
        this._lastCpPrevMtime = 0;

        this._demoCache = null;
        this._webProc = null;
        this._webInfo = null;
    }

    getDemoState() {
        if (!this._demoCache) {
            this._demoCache = {
                lane: buildDemoLaneRgba(),
                junction: buildDemoJunctionRgba(),
            };
        }
        return this._demoCache;
    }

    _reloadLayout(nowMs) {
        if (nowMs - this.lastCfgCheckMs < 1500) return;
        this.lastCfgCheckMs = nowMs;
        for (let i = 0; i < this.cfgPaths.length; i++) {
            const p = this.cfgPaths[i];
            try {
                const st = fs.statSync(p);
                if (st.mtimeMs === this.lastCfgMtime) return;
                const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
                this.lastCfgMtime = st.mtimeMs;
                if (raw && raw.carplayJunction) this.layout.carplayJunction = raw.carplayJunction;
                if (raw && raw.hudJunction) this.layout.hudJunction = raw.hudJunction;
                if (raw && raw.hudLane) this.layout.hudLane = raw.hudLane;
                return;
            } catch (e) { /* ignore missing */ }
        }
    }

    updateControl(req, nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const active = Boolean(req && req.active);
        const needLane = Boolean(req && req.needLane);
        const needJunction = Boolean(req && req.needJunction);
        const laneOutputMode = (req && req.laneOutputMode === 'oem') ? 'oem' : 'cutout';
        const calibrate = Boolean((req && req.calibrate) || (this._webInfo && this._webInfo.active));
        const recordFrames = Boolean(req && req.recordFrames);
        const key = (active ? '1' : '0') + (needLane ? '1' : '0') + (needJunction ? '1' : '0') + (calibrate ? '1' : '0') + (recordFrames ? '1' : '0') + ':' + laneOutputMode;
        // Write immediately on state transition, or heartbeat every 3s while active/calibrating
        const due = key !== this.lastCtrlKey || ((active || calibrate) && now - this.lastCtrlWriteMs >= 3000);
        if (!due) return;
        this.lastCtrlKey = key;
        this.lastCtrlWriteMs = now;
        this._lastCtrlActive = Boolean(active || calibrate);
        const payload = JSON.stringify({
            active,
            needLane,
            needJunction,
            laneOutputMode,
            calibrate,
            recordFrames,
            ts: now,
        }) + '\n';
        writeAtomic(path.join(this.shmDir, 'control.json'), payload);
    }

    pollState(nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        this._reloadLayout(now);
        if (this._webInfo && this._webInfo.active && now >= this._webInfo.expiresAt) {
            this.stopPhoneCalibration();
        }
        if (now - this.lastStateReadMs < 250) return this.state;
        this.lastStateReadMs = now;

        const stPath = path.join(this.shmDir, 'state.json');
        let raw = null;
        try {
            const stat = fs.statSync(stPath);
            // Active grabbing requires fresh heartbeat (<10s); dormant daemon keeps rev>=1 liveness up to 1h
            raw = JSON.parse(fs.readFileSync(stPath, 'utf8'));
            const maxAgeMs = this._lastCtrlActive ? 10000 : 3600000;
            this.state.daemonAlive = Boolean(raw && typeof raw.rev === 'number' && (now - stat.mtimeMs < maxAgeMs));
        } catch (e) {
            this.state.daemonAlive = false;
            this.state.grabberAlive = false;
            this.state.lane.active = false;
            this.state.junction.active = false;
            return this.state;
        }

        this.state.rev = Number(raw.rev) || 0;
        this.state.grabberAlive = Boolean(raw.grabberAlive);
        this.state.frames = Number(raw.frames) || 0;
        this.state.side = typeof raw.side === 'string' && raw.side ? raw.side : 'unknown';
        this.state.app = typeof raw.app === 'string' && raw.app ? raw.app : 'unknown';
        this.state.pixelFormat = typeof raw.pixelFormat === 'string' ? raw.pixelFormat : '';
        this.state.frameBytes = Number(raw.frameBytes) || 0;
        this.state.exitCode = typeof raw.exitCode === 'number' ? raw.exitCode : 0;
        this.state.lastError = typeof raw.lastError === 'string' ? raw.lastError : '';
        this.state.detected = (raw.detected && typeof raw.detected === 'object') ? raw.detected : null;

        // Read optional OEM lane injector status written by cockpit-lane-inject.service
        try {
            const oPath = path.join(this.shmDir, 'oem_lane_status.json');
            const oStat = fs.statSync(oPath);
            if (now - oStat.mtimeMs < 15000) {
                const oj = JSON.parse(fs.readFileSync(oPath, 'utf8'));
                this.state.oemLane = {
                    active: Boolean(oj && oj.active),
                    mode: String((oj && oj.mode) || 'idle'),
                    endpoint: String((oj && oj.endpoint) || 'none'),
                    laneCount: Number((oj && oj.laneCount) || 0),
                    lastError: String((oj && oj.lastError) || ''),
                };
            } else {
                this.state.oemLane.active = false;
            }
        } catch (e) {
            this.state.oemLane.active = false;
        }

        const rLane = raw.lane || {};
        if (rLane.active && rLane.w > 0 && rLane.h > 0 && rLane.hash) {
            const parsedLanes = Array.isArray(rLane.lanes) ? rLane.lanes : [];
            if (rLane.hash !== this.state.lane.hash || !this.state.lane.rgba) {
                try {
                    const buf = fs.readFileSync(path.join(this.shmDir, 'lane.rgba'));
                    if (buf.length === rLane.w * rLane.h * 4) {
                        this.state.lane = {
                            active: true,
                            w: rLane.w,
                            h: rLane.h,
                            hash: String(rLane.hash),
                            roi: String(rLane.roi || ''),
                            lanes: parsedLanes,
                            rgba: buf,
                        };
                    } else {
                        this.state.lane.active = false;
                    }
                } catch (e) {
                    this.state.lane.active = false;
                }
            } else {
                this.state.lane.active = true;
                this.state.lane.lanes = parsedLanes;
            }
        } else {
            this.state.lane.active = false;
            this.state.lane.lanes = [];
        }

        const rJunc = raw.junction || {};
        if (rJunc.active && rJunc.w > 0 && rJunc.h > 0 && rJunc.hash) {
            if (rJunc.hash !== this.state.junction.hash || !this.state.junction.rgba) {
                try {
                    const buf = fs.readFileSync(path.join(this.shmDir, 'junction.rgba'));
                    if (buf.length === rJunc.w * rJunc.h * 4) {
                        this.state.junction = {
                            active: true,
                            w: rJunc.w,
                            h: rJunc.h,
                            hash: String(rJunc.hash),
                            rgba: buf,
                        };
                    } else {
                        this.state.junction.active = false;
                    }
                } catch (e) {
                    this.state.junction.active = false;
                }
            } else {
                this.state.junction.active = true;
            }
        } else {
            this.state.junction.active = false;
        }

        // Priority-2 CarPlay preview crop (/dev/shm/cockpit-vision/carplay_preview.rgb: 408x180 RGB24 from waze-on-cluster 2.9.9)
        try {
            const cpPath = path.join(this.shmDir, 'carplay_preview.rgb');
            const cpStat = fs.statSync(cpPath);
            if (now - cpStat.mtimeMs < 5000 && cpStat.size === 408 * 180 * 3) {
                if (cpStat.mtimeMs !== this._lastCpPrevMtime || !this.state.carplayJunction.rgba) {
                    const rawRgb = fs.readFileSync(cpPath);
                    const cp = this.layout.carplayJunction || DEFAULT_LAYOUT.carplayJunction;
                    const sx0 = Math.max(0, Math.min(407, Math.round((cp.x || 32) * 408 / 100)));
                    const sy0 = Math.max(0, Math.min(179, Math.round((cp.y || 22) * 180 / 100)));
                    const cw = Math.max(32, Math.min(408 - sx0, Math.round((cp.w || 36) * 408 / 100)));
                    const ch = Math.max(32, Math.min(180 - sy0, Math.round((cp.h || 56) * 180 / 100)));
                    const rgba = Buffer.alloc(cw * ch * 4);
                    for (let y = 0; y < ch; y++) {
                        for (let x = 0; x < cw; x++) {
                            const so = ((sy0 + y) * 408 + (sx0 + x)) * 3;
                            const doff = (y * cw + x) * 4;
                            rgba[doff] = rawRgb[so];
                            rgba[doff + 1] = rawRgb[so + 1];
                            rgba[doff + 2] = rawRgb[so + 2];
                            rgba[doff + 3] = 255;
                        }
                    }
                    this._lastCpPrevMtime = cpStat.mtimeMs;
                    this.state.carplayJunction = {
                        active: true,
                        w: cw,
                        h: ch,
                        hash: 'cp:' + Math.round(cpStat.mtimeMs),
                        rgba,
                    };
                } else {
                    this.state.carplayJunction.active = true;
                }
            } else {
                this.state.carplayJunction.active = false;
            }
        } catch (e) {
            this.state.carplayJunction.active = false;
        }

        return this.state;
    }

    syncHudJunctionCrop(spec) {
        const s = spec || {};
        const on = s.on ? 1 : 0;
        const preview = (s.preview || (this._webInfo && this._webInfo.active)) ? 1 : 0;
        const hj = this.layout.hudJunction || DEFAULT_LAYOUT.hudJunction;
        const cp = this.layout.carplayJunction || DEFAULT_LAYOUT.carplayJunction;
        const x = Math.round(typeof s.x === 'number' ? s.x : hj.x);
        const y = Math.round(typeof s.y === 'number' ? s.y : hj.y);
        const w = Math.round(typeof s.w === 'number' ? s.w : hj.w);
        const h = Math.round(typeof s.h === 'number' ? s.h : hj.h);
        const cx = Math.round((cp.x || 32) * 10);
        const cy = Math.round((cp.y || 22) * 10);
        const cw = Math.round((cp.w || 36) * 10);
        const ch = Math.round((cp.h || 56) * 10);
        const line = 'on=' + on + ' x=' + x + ' y=' + y + ' w=' + w + ' h=' + h +
            ' cx=' + cx + ' cy=' + cy + ' cw=' + cw + ' ch=' + ch + ' preview=' + preview + '\n';
        if (line === this.lastHudJuncLine) return false;
        this.lastHudJuncLine = line;
        return writeAtomic(this.hudJunctionPath, line);
    }

    startPhoneCalibration(opts) {
        const o = opts || {};
        this.stopPhoneCalibration();
        const port = typeof o.port === 'number' ? o.port : 18777;
        const ttlSec = typeof o.ttlSec === 'number' ? o.ttlSec : 600;
        const token = crypto.randomBytes(8).toString('hex');
        const hs = detectHotspotInfo();
        const ip = o.host || hs.ip;
        const iface = o.iface || hs.iface;
        const urlStr = 'http://' + ip + ':' + port + '/?t=' + token;
        const qrPng = renderQrPng(urlStr, { size: 280 });

        let scriptPath = null;
        for (let i = 0; i < this.webScriptPaths.length; i++) {
            if (fs.existsSync(this.webScriptPaths[i])) {
                scriptPath = this.webScriptPaths[i];
                break;
            }
        }
        const cfgPath = this.cfgPaths[0] || '/data/cockpit-vision-config.json';
        if (scriptPath && !o.dryRun) {
            try {
                const args = [
                    scriptPath,
                    '--host', ip === '172.16.222.1' ? '0.0.0.0' : ip,
                    '--iface', iface,
                    '--port', String(port),
                    '--token', token,
                    '--ttl', String(ttlSec),
                    '--config', cfgPath,
                    '--shm', this.shmDir,
                ];
                this._webProc = childProcess.spawn(process.execPath || 'node', args, {
                    stdio: 'ignore',
                    detached: false,
                });
                this._webProc.on('exit', () => {
                    this._webProc = null;
                    if (this._webInfo) this._webInfo.active = false;
                });
            } catch (e) {
                this._webProc = null;
            }
        }

        const now = Date.now();
        this._webInfo = {
            active: true,
            url: urlStr,
            token,
            ip,
            port,
            startedAt: now,
            expiresAt: now + ttlSec * 1000,
            qrPng,
        };
        return this.getPhoneCalibrationStatus(now);
    }

    stopPhoneCalibration() {
        if (this._webProc) {
            try { this._webProc.kill('SIGTERM'); } catch (e) { /* ignore */ }
            this._webProc = null;
        }
        if (this._webInfo) {
            this._webInfo.active = false;
        }
        this.syncHudJunctionCrop({ on: false, preview: false });
    }

    getPhoneCalibrationStatus(nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        if (!this._webInfo || !this._webInfo.active) {
            return { active: false, url: '', token: '', remainSec: 0, qrPng: null };
        }
        const remainSec = Math.max(0, Math.ceil((this._webInfo.expiresAt - now) / 1000));
        if (remainSec <= 0) {
            this.stopPhoneCalibration();
            return { active: false, url: '', token: '', remainSec: 0, qrPng: null };
        }
        return {
            active: true,
            url: this._webInfo.url,
            token: this._webInfo.token,
            remainSec,
            qrPng: this._webInfo.qrPng,
        };
    }

    shutdown() {
        this.stopPhoneCalibration();
        this.updateControl({ active: false, needLane: false, needJunction: false, calibrate: false }, Date.now());
        this.syncHudJunctionCrop({ on: false, preview: false });
    }
}

module.exports = {
    CidVisionClient,
    DEFAULT_LAYOUT,
    detectHotspotInfo,
    detectHotspotIp,
    buildDemoLaneRgba,
    buildDemoJunctionRgba,
};
