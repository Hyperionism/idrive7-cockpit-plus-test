'use strict';
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Hyperionism (ID7 Cockpit+ Contributors)
//
// On-demand ring trace recorder (with periodic visual thumbnail PNG captures)
// + Unix socket client for cockpit-logs.socket (phone QR log download).
// Strict Node 8.16.2 / ES2017, zero external dependencies.

const fs = require('fs');
const net = require('net');
const path = require('path');
const zlib = require('zlib');
const perfSampler = require('./perf_sampler');
const { setCoverProbe } = require('./image_decode');
const { setCoverDiagProbe } = require('./media_tracker');
const { renderQrPng } = require('./qr_gen');

const DEFAULT_TRACE_PATH = '/tmp/cockpit-plus-trace.jsonl';
const DEFAULT_FRAMES_DIR = '/tmp/cockpit-plus-frames';
const DEFAULT_DIAG_DIR = '/tmp/cockpit-plus-diag';
const DEFAULT_SHM_DIR = '/dev/shm/cockpit-vision';
const DEFAULT_LOGS_SOCK = '/run/cockpit-logs.sock';

const MAX_TRACE_BYTES = 1024 * 1024; // 1 MiB (+ 1 MiB rotated .1 = 2 MiB max on /tmp)
const MAX_RECORD_MS = 30 * 60 * 1000; // Auto-stop after 30 minutes
const MAX_FRAME_SETS = 4;

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const tb = Buffer.from(type, 'ascii');
    const body = Buffer.concat([tb, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rawScanlines, colorType) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = colorType; // 2 = RGB, 6 = RGBA
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', zlib.deflateSync(rawScanlines, { level: 1 })),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function encodeRgb24HalfSizePng(rgbBuf, srcW, srcH) {
    const dw = Math.max(1, Math.floor(srcW / 2));
    const dh = Math.max(1, Math.floor(srcH / 2));
    if (!rgbBuf || rgbBuf.length < srcW * srcH * 3) return null;
    const stride = dw * 3 + 1;
    const raw = Buffer.allocUnsafe(stride * dh);
    for (let y = 0; y < dh; y++) {
        const dstRow = y * stride;
        raw[dstRow] = 0;
        const srcRow = (y * 2) * srcW;
        for (let x = 0; x < dw; x++) {
            const si = (srcRow + x * 2) * 3;
            const di = dstRow + 1 + x * 3;
            raw[di] = rgbBuf[si];
            raw[di + 1] = rgbBuf[si + 1];
            raw[di + 2] = rgbBuf[si + 2];
        }
    }
    return encodePng(dw, dh, raw, 2);
}

function encodeRgbaPng(rgbaBuf, w, h) {
    if (!rgbaBuf || w <= 0 || h <= 0 || rgbaBuf.length < w * h * 4) return null;
    const stride = w * 4 + 1;
    const raw = Buffer.allocUnsafe(stride * h);
    for (let y = 0; y < h; y++) {
        const dstRow = y * stride;
        raw[dstRow] = 0;
        rgbaBuf.copy(raw, dstRow + 1, y * w * 4, (y + 1) * w * 4);
    }
    return encodePng(w, h, raw, 6);
}

function ensureDir(dir) {
    try {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o755 });
    } catch (e) {
        try {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir);
        } catch (e2) { /* ignore */ }
    }
}

class DiagRecorder {
    constructor(opts) {
        const o = opts || {};
        this.tracePath = o.tracePath || DEFAULT_TRACE_PATH;
        this.framesDir = o.framesDir || DEFAULT_FRAMES_DIR;
        this.diagDir = o.diagDir || DEFAULT_DIAG_DIR;
        this.shmDir = o.shmDir || DEFAULT_SHM_DIR;
        this.logsSock = o.logsSock || DEFAULT_LOGS_SOCK;
        this.dataDir = o.dataDir || '';
        this.appVersion = o.appVersion || '';
        this.maxRecordMs = typeof o.maxRecordMs === 'number' ? o.maxRecordMs : MAX_RECORD_MS;
        this.active = false;
        this.startedAt = 0;
        this.expiresAt = 0;
        this.eventsWritten = 0;
        this.framesWritten = 0;
        this._recoveredFromCrash = false;
        this._priorStartTs = 0;
        this._priorSegments = 0;
        this._preCrashFrames = 0;
        this._preCrashSession = '';
        this.sessionStatePath = path.join(this.diagDir, 'session_state.json');
        this._queue = [];
        this._lastFlushMs = 0;
        this._lastSnapMs = 0;
        this._lastFrameMs = 0;
        this._lastPreviewMtime = 0;
        this._lastNavSig = '';
        this._exportState = {
            busy: false,
            active: false,
            url: '',
            qrPng: null,
            error: '',
            archiveName: '',
            archiveSize: 0,
            expiresAt: 0,
        };
        this._sock = null;
    }

    start(nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        if (this.active) return true;
        this.active = true;
        this.startedAt = now;
        const prior = this._inspectPriorTrace();
        this.session = require('crypto').randomBytes(8).toString('hex');
        if (prior.recovered) {
            this._recoveredFromCrash = true;
            this._priorStartTs = prior.startTs || now;
            this._priorSegments = prior.segments || 1;
            const existingPcSid = this._readSessionMarker(path.join(this.diagDir, 'frames_pre_crash'));
            // Always prefer the immediately interrupted prior.session over any older chain session.
            if (prior.session && existingPcSid === prior.session) {
                this._preCrashSession = prior.session;
            } else if (prior.session && this._readSessionMarker(this.framesDir) === prior.session) {
                const snapCount = this._snapshotPreCrashFrames(prior.session);
                if (snapCount > 0) {
                    this._preCrashSession = prior.session;
                } else if (prior.preCrashSession && existingPcSid === prior.preCrashSession) {
                    this._preCrashSession = prior.preCrashSession;
                } else {
                    this._clearPreCrashFrames();
                    this._preCrashSession = '';
                }
            } else if (prior.preCrashSession && existingPcSid === prior.preCrashSession) {
                this._preCrashSession = prior.preCrashSession;
            } else {
                this._clearPreCrashFrames();
                this._preCrashSession = '';
            }
            this._preCrashFrames = this._countPreCrashFrames(this._preCrashSession);
        } else {
            this._clearPreCrashFrames();
            this._recoveredFromCrash = false;
            this._priorStartTs = 0;
            this._priorSegments = 0;
            this._preCrashSession = '';
            this._preCrashFrames = 0;
        }
        this._junctionStart = 0; this._junctionEpoch = null;
        // Peak accepted decoded RGBA output size (convertedKB) during this recording; rejected decodes report 0.
        this._coverPeakKB = 0;
        setCoverProbe(data => {
            const ckb = Number(data && data.convertedKB) || 0;
            if (ckb > (this._coverPeakKB || 0)) this._coverPeakKB = ckb;
            this.recordEvent('cover_decode', data, Date.now());
        });
        this._lastCoverDiagSig = '';
        this._lastCoverDiagAt = 0;
        setCoverDiagProbe(data => {
            if (!this.active || !data) return;
            const nowDiag = Date.now();
            const sig = [
                data.ev, data.source, data.ownerInst, data.rawShape, data.sink,
                data.hasBuf ? 1 : 0, data.bufLen, data.magic, data.totalSize,
                data.offset, data.scheme, data.stage, data.result,
                data.cacheHit ? 1 : 0, data.rejectReason, data.coverRev, data.coverNull ? 1 : 0,
            ].join('|');
            if (sig === this._lastCoverDiagSig && (nowDiag - this._lastCoverDiagAt) < 10000) return;
            this._lastCoverDiagSig = sig;
            this._lastCoverDiagAt = nowDiag;
            this.recordEvent('cover_diag', data, nowDiag);
        });
        this._perf = null;
        this._nextPerf = now;
        this._lastNavSig = '';
        this._lastMediaSource = '';
        this.framesWritten = 0;
        this.eventsWritten = 0;
        this._hasTraceCache = false;
        this._hasTraceCheckedAt = 0;
        this.expiresAt = now + this.maxRecordMs;
        this._lastFlushMs = now;
        this._lastSnapMs = 0;
        this._lastFrameMs = 0;
        ensureDir(this.framesDir);
        ensureDir(this.diagDir);
        try {
            const marker = path.join(this.framesDir, 'session');
            fs.writeFileSync(marker + '.tmp', this.session);
            fs.renameSync(marker + '.tmp', marker);
        } catch (e) { this.session = ''; }
        this._writeSessionState({
            session: this.session,
            startedAt: this._recoveredFromCrash ? this._priorStartTs : now,
            segments: this._recoveredFromCrash ? (this._priorSegments + 1) : 1,
            active: true,
            stopReason: '',
            stoppedAt: 0,
            recovered: Boolean(this._recoveredFromCrash),
            preCrashSession: this._preCrashSession || '',
        });
        this.recordEvent('rec_start', { version: this.appVersion || '', session: this.session }, now);
        this.flush(now);
        return true;
    }

    stop(reason, nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        if (!this.active) return false;
        setCoverProbe(null);
        setCoverDiagProbe(null);
        this._lastCoverDiagSig = '';
        this._lastCoverDiagAt = 0;
        this._preview = this._perf = null;
        this._coverPeakKB = 0;
        const stopReason = reason || 'manual';
        const isCleanStop = (stopReason === 'manual' || stopReason === 'ttl_30m' || stopReason === 'vehicle_sleep');
        this._durationSec = this._priorStartTs > 0
            ? Math.max(0, Math.round((now - this._priorStartTs) / 1000))
            : Math.max(0, Math.round((now - this.startedAt) / 1000));
        this.recordEvent('rec_stop', {
            reason: stopReason,
            events: this.eventsWritten,
            frames: this.framesWritten,
            recovered: Boolean(this._recoveredFromCrash),
            priorSegments: this._priorSegments || 0,
            totalElapsedSec: this._durationSec,
        }, now);
        this.flush(now);
        this.active = false;
        this.expiresAt = 0;
        if (isCleanStop) {
            // Preserve verified pre-crash frames strictly for exporting this just-ended recovered chain
            // (main.js exportLogs calls stop('manual') before packing). The next start() clears them.
            const keepExportPcSid = (this._recoveredFromCrash && this._preCrashSession &&
                this._readSessionMarker(path.join(this.diagDir, 'frames_pre_crash')) === this._preCrashSession)
                ? this._preCrashSession
                : '';
            if (!keepExportPcSid) this._clearPreCrashFrames();
            this._writeSessionState({
                session: this.session,
                startedAt: 0,
                segments: 0,
                active: false,
                stopReason,
                stoppedAt: now,
                recovered: false,
                preCrashSession: '',
                exportPreCrashSession: keepExportPcSid,
            });
            this._recoveredFromCrash = false;
            this._priorStartTs = 0;
            this._priorSegments = 0;
            this._preCrashSession = '';
        } else {
            const keepPcSid = this._preCrashSession || this.session || '';
            this._writeSessionState({
                session: this.session,
                startedAt: this._priorStartTs || this.startedAt,
                segments: Math.max(1, (this._priorSegments || 0) + 1),
                active: false,
                stopReason,
                stoppedAt: now,
                recovered: Boolean(this._recoveredFromCrash),
                preCrashSession: keepPcSid,
                exportPreCrashSession: '',
            });
        }
        this._hasTraceCheckedAt = 0;
        return true;
    }

    _readChunk(filePath, fromEnd, maxBytes) {
        try {
            if (!filePath || !fs.existsSync(filePath)) return '';
            const st = fs.statSync(filePath);
            if (!st.isFile() || st.size <= 0) return '';
            const len = Math.min(st.size, maxBytes);
            const off = fromEnd ? Math.max(0, st.size - len) : 0;
            const buf = Buffer.allocUnsafe(len);
            const fd = fs.openSync(filePath, 'r');
            try {
                const n = fs.readSync(fd, buf, 0, len, off);
                return buf.slice(0, n).toString('utf8');
            } finally {
                fs.closeSync(fd);
            }
        } catch (e) {
            return '';
        }
    }

    _isCleanStopReason(reason) {
        return reason === 'manual' || reason === 'ttl_30m' || reason === 'vehicle_sleep';
    }

    _readSessionMarker(dir) {
        try {
            if (!dir) return '';
            const id = fs.readFileSync(path.join(dir, 'session'), 'utf8').trim();
            return /^[a-f0-9]{16}$/.test(id) ? id : '';
        } catch (e) {
            return '';
        }
    }

    _readSessionState() {
        try {
            if (!this.sessionStatePath || !fs.existsSync(this.sessionStatePath)) return null;
            const st = fs.statSync(this.sessionStatePath);
            if (!st.isFile() || st.size <= 0 || st.size > 16384) return null;
            const obj = JSON.parse(fs.readFileSync(this.sessionStatePath, 'utf8'));
            return (obj && typeof obj === 'object') ? obj : null;
        } catch (e) {
            return null;
        }
    }

    _writeSessionState(state) {
        if (!this.sessionStatePath || !this.diagDir) return;
        try {
            ensureDir(this.diagDir);
            const tmp = this.sessionStatePath + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
            fs.renameSync(tmp, this.sessionStatePath);
        } catch (e) { /* ignore */ }
    }

    _clearPreCrashFrames() {
        const dstDir = path.join(this.diagDir, 'frames_pre_crash');
        try {
            if (!fs.existsSync(dstDir)) {
                this._preCrashFrames = 0;
                return;
            }
            const oldFiles = fs.readdirSync(dstDir);
            for (let i = 0; i < oldFiles.length; i++) {
                try { fs.unlinkSync(path.join(dstDir, oldFiles[i])); } catch (e) { /* ignore */ }
            }
        } catch (e) { /* ignore */ }
        this._preCrashFrames = 0;
    }

    _inspectTraceSegment(filePath) {
        const out = { hasAny: false, lastKind: '', lastReason: '', startTsAfterClean: 0, segmentsAfterClean: 0, sawCleanStop: false };
        const text = this._readChunk(filePath, true, 16384);
        if (!text) return out;
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const ln = lines[i].trim();
            if (!ln || ln.charAt(0) !== '{') continue;
            let obj = null;
            try { obj = JSON.parse(ln); } catch (e) { continue; }
            if (!obj || typeof obj.k !== 'string') continue;
            out.hasAny = true;
            out.lastKind = obj.k;
            if (obj.k === 'rec_stop') {
                const r = (obj.d && obj.d.reason) ? String(obj.d.reason) : '';
                out.lastReason = r;
                if (this._isCleanStopReason(r)) {
                    out.sawCleanStop = true;
                    out.startTsAfterClean = 0;
                    out.segmentsAfterClean = 0;
                }
            } else if (obj.k === 'rec_start' && typeof obj.ts === 'number') {
                if (!out.startTsAfterClean) out.startTsAfterClean = obj.ts;
                out.segmentsAfterClean++;
            }
        }
        return out;
    }

    _inspectPriorTrace() {
        const res = { recovered: false, startTs: 0, segments: 0, session: '', preCrashSession: '' };
        // Prefer authoritative persisted session state (never confuses clean sleep/stop or crosses sessions).
        const saved = this._readSessionState();
        if (saved) {
            const cleanStopped = saved.active === false && this._isCleanStopReason(String(saved.stopReason || ''));
            if (cleanStopped) return res;
            if (saved.active === true || (saved.active === false && saved.stopReason)) {
                res.recovered = true;
                res.startTs = (typeof saved.startedAt === 'number' && saved.startedAt > 0) ? saved.startedAt : 0;
                res.segments = (typeof saved.segments === 'number' && saved.segments >= 1) ? saved.segments : 1;
                res.session = /^[a-f0-9]{16}$/.test(String(saved.session || '')) ? String(saved.session) : '';
                res.preCrashSession = /^[a-f0-9]{16}$/.test(String(saved.preCrashSession || '')) ? String(saved.preCrashSession) : '';
                return res;
            }
            return res;
        }
        // Fallback when upgrading from an older version without session_state.json:
        // inspect ONLY tail lines since the last clean stop (manual / ttl_30m / vehicle_sleep).
        if (!this.tracePath) return res;
        const cur = this._inspectTraceSegment(this.tracePath);
        if (!cur.hasAny) return res;
        if (cur.lastKind === 'rec_stop' && this._isCleanStopReason(cur.lastReason)) return res;
        res.recovered = true;
        res.startTs = cur.startTsAfterClean;
        res.segments = cur.segmentsAfterClean;
        if (!res.startTs && !cur.sawCleanStop && fs.existsSync(this.tracePath + '.1')) {
            const prev = this._inspectTraceSegment(this.tracePath + '.1');
            res.startTs = prev.startTsAfterClean;
            res.segments += prev.segmentsAfterClean;
        }
        if (res.segments < 1) res.segments = 1;
        return res;
    }

    _countPreCrashFrames(expectedSession) {
        const dstDir = path.join(this.diagDir, 'frames_pre_crash');
        try {
            const sid = /^[a-f0-9]{16}$/.test(String(expectedSession || ''))
                ? String(expectedSession)
                : this._readSessionMarker(dstDir);
            if (!sid || !fs.existsSync(dstDir)) return 0;
            if (this._readSessionMarker(dstDir) !== sid) return 0;
            const re = new RegExp('^(?:cid|junc|lane)_\\d+_' + sid + '\\.png$');
            return fs.readdirSync(dstDir).filter((n) => re.test(n)).length;
        } catch (e) {
            return 0;
        }
    }

    _snapshotPreCrashFrames(targetSession) {
        const sid = /^[a-f0-9]{16}$/.test(String(targetSession || '')) ? String(targetSession) : '';
        if (!sid || !this.framesDir || !this.diagDir) return 0;
        const dstDir = path.join(this.diagDir, 'frames_pre_crash');
        const stagedNames = [];
        try {
            if (!fs.existsSync(this.framesDir)) return 0;
            const re = new RegExp('^(?:cid|junc|lane)_\\d+_' + sid + '\\.png$');
            // 1. Validate candidate files BEFORE touching any existing snapshot directory contents.
            const validFiles = [];
            const candidates = fs.readdirSync(this.framesDir).filter((n) => re.test(n)).sort();
            for (let i = 0; i < candidates.length; i++) {
                const name = candidates[i];
                try {
                    const st = fs.lstatSync(path.join(this.framesDir, name));
                    if (st.isFile() && st.size > 0 && st.size <= 512 * 1024) validFiles.push(name);
                } catch (e) { /* skip unreadable */ }
            }
            if (!validFiles.length) return 0;
            const keep = validFiles.slice(Math.max(0, validFiles.length - 12));
            // 2. Stage new files as *.new so a read/write failure never wipes an older verified snapshot.
            ensureDir(dstDir);
            for (let i = 0; i < keep.length; i++) {
                const name = keep[i];
                try {
                    const data = fs.readFileSync(path.join(this.framesDir, name));
                    if (!data || data.length <= 0 || data.length > 512 * 1024) continue;
                    fs.writeFileSync(path.join(dstDir, name + '.new'), data);
                    stagedNames.push(name);
                } catch (e) { /* skip failed copy */ }
            }
            if (!stagedNames.length) return 0;
            // 3. Commit staged files, write new marker atomically, then prune superseded files.
            const committedSet = Object.create(null);
            let committed = 0;
            for (let i = 0; i < stagedNames.length; i++) {
                const name = stagedNames[i];
                try {
                    fs.renameSync(path.join(dstDir, name + '.new'), path.join(dstDir, name));
                    committedSet[name] = true;
                    committed++;
                } catch (e) {
                    try { fs.unlinkSync(path.join(dstDir, name + '.new')); } catch (e2) { /* ignore */ }
                }
            }
            if (!committed) return 0;
            const marker = path.join(dstDir, 'session');
            fs.writeFileSync(marker + '.tmp', sid);
            fs.renameSync(marker + '.tmp', marker);
            committedSet.session = true;
            const allFiles = fs.readdirSync(dstDir);
            for (let i = 0; i < allFiles.length; i++) {
                const fn = allFiles[i];
                if (!committedSet[fn]) {
                    try { fs.unlinkSync(path.join(dstDir, fn)); } catch (e) { /* ignore */ }
                }
            }
            this._preCrashSession = sid;
            this._preCrashFrames = committed;
            return committed;
        } catch (e) {
            for (let i = 0; i < stagedNames.length; i++) {
                try { fs.unlinkSync(path.join(dstDir, stagedNames[i] + '.new')); } catch (e2) { /* ignore */ }
            }
            return 0;
        }
    }

    _probeTraceFilesOnDisk() {
        if (!this.tracePath) return false;
        const paths = [this.tracePath, this.tracePath + '.1'];
        for (let i = 0; i < paths.length; i++) {
            try {
                if (fs.existsSync(paths[i]) && fs.statSync(paths[i]).size > 0) return true;
            } catch (e) { /* ignore */ }
        }
        return false;
    }

    getStatus(nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        if (this.active && this.expiresAt > 0 && now >= this.expiresAt) {
            this.stop('ttl_30m', now);
        }
        const remainSec = this.active ? Math.max(0, Math.ceil((this.expiresAt - now) / 1000)) : 0;
        let hasTrace = Boolean(this.eventsWritten > 0);
        if (!hasTrace) {
            if (!this._hasTraceCheckedAt || (now - this._hasTraceCheckedAt) >= 5000 || now < this._hasTraceCheckedAt) {
                this._hasTraceCache = this._probeTraceFilesOnDisk();
                this._hasTraceCheckedAt = now;
            }
            hasTrace = Boolean(this._hasTraceCache);
        }
        return {
            active: this.active,
            hasTrace,
            remainSec,
            events: this.eventsWritten,
            frames: this.framesWritten,
            recovered: Boolean(this._recoveredFromCrash),
            priorStartTs: this._priorStartTs || 0,
            priorSegments: this._priorSegments || 0,
            totalElapsedSec: this.active
                ? Math.max(0, Math.round((now - (this._priorStartTs || this.startedAt || now)) / 1000))
                : (this._durationSec || 0),
            preCrashFrames: this._preCrashFrames || 0,
            exportState: this._exportState,
        };
    }

    recordEvent(kind, data, nowMs) {
        if (!this.active) return;
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        this._queue.push(JSON.stringify({ ts: now, k: kind, d: data || {} }));
        if (this._queue.length >= 24) {
            this.flush(now);
        }
    }

    tick(model, sum, nowMs) {
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        if (!this.active) return;
        if (model && model.telemetry && (model.telemetry.carLocked || model.telemetry.huPowerOff)) {
            this.stop('vehicle_sleep', now);
            return;
        }
        if (this.expiresAt > 0 && now >= this.expiresAt) {
            this.stop('ttl_30m', now);
            return;
        }

        const t = (model && model.telemetry) || {};
        const hn = t.hudNav || {};
        if (now >= this._nextPerf) {
            this._nextPerf = now + 5000;
            const perf = perfSampler.sample(this._perf, now);
            this._perf = perf && perf.next;
            if (perf) {
                perf.data.resident = perfSampler.resident();
                perf.data.uploadKB = sum && sum.uploadKB;
                perf.data.layerKB = sum && sum.layerKB;
                perf.data.marquee = sum && sum.marqueeStats;
                perf.data.packets = sum && sum.imageStats;
                perf.data.coverPeakKB = this._coverPeakKB || 0;
                perf.data.mpRawCoverKB = Math.round(((t.media && t.media.mpRawCoverBytes) || 0) / 1024);
                perf.data.renderSampled = Boolean(perf.next.tasks.render);
                this.recordEvent('perf', perf.data, now);
            }
        }
        const cv = (model && model.cidVision) || {};
        // Only record the transition, never the media source label or metadata.
        const source = (t.media && t.media.source) || '';
        const mediaSourceChanged = Boolean(source && this._lastMediaSource && source !== this._lastMediaSource);
        if (source) this._lastMediaSource = source;
        const hudSlots = typeof hn.hudSlots === 'string' ? hn.hudSlots.slice(0, 256) : '';
        const hudJunction = sum && sum.hudCidJuncActive ? 'cid' :
            (sum && sum.hudCarplayJuncActive ? 'carplay_requested' : 'none');
        const hud = sum || {};
        if (!hn.junctionTrigger || this._junctionEpoch !== hn.laneEpoch) {
            this._junctionStart = 0;
            this._junctionEpoch = hn.laneEpoch;
        }
        if (hn.junctionTrigger && !this._junctionStart) this._junctionStart=now;
        const navSig = [
            hud.hudJunctionMode, hud.hudNavMode, hud.coverRejected,
            hudSlots, hud.hudLayoutProfile, hud.hudYieldReason, hud.hudLaneSource, hudJunction,
            hud.showHudMain, hud.showOwnHudNav, hud.turnCardReason, hud.mapHeld, hud.mapSlotLocked,
            hud.hostingState, hud.wazeStatus && hud.wazeStatus.state, hud.independentPanel, cv.capture,
            cv.oemLane && cv.oemLane.sequence, hn.laneEpoch, cv.laneHeld, hud.sportPaused, hud.phoneCallYield,
            hn.routeActive ? 1 : 0,
            hn.guide || '',
            hn.hasLanes ? 1 : 0,
            hn.junctionTrigger ? 1 : 0,
            cv.daemonAlive ? 1 : 0,
            cv.app || '',
            cv.side || '',
            cv.lane && cv.lane.active ? cv.lane.roi : '-',
            cv.junction && cv.junction.active ? cv.junction.roi : '-',
            cv.oemLane && cv.oemLane.active ? ('oem:' + cv.oemLane.laneCount) : '-',
            sum && sum.rightWidgetPage ? sum.rightWidgetPage : '-',
        ].join('|');

        if (mediaSourceChanged || navSig !== this._lastNavSig || (now - this._lastSnapMs >= 2000)) {
            this._lastNavSig = navSig;
            this._lastSnapMs = now;
            const mem = process.memoryUsage();
            this.recordEvent('snap', {
                spd: typeof t.speedKmh === 'number' ? Math.round(t.speedKmh) : null,
                stage: t.stage || null,
                gear: t.gear !== undefined ? t.gear : null,
                guide: hn.guide || null,
                route: Boolean(hn.routeActive),
                turnM: typeof hn.turnDistMeters === 'number' ? hn.turnDistMeters : null,
                jTrig: Boolean(hn.junctionTrigger),
                hasLanes: Boolean(hn.hasLanes),
                hudSlots, mediaSourceChanged, hudJunction,
                hudNavMode:hud.hudNavMode, hudLaneRect:hud.hudLaneRect,
                junctionMode:hud.hudJunctionMode, cidCandidate:!!(cv.junction && cv.junction.active),
                coverRejected:hud.coverRejected, junctionElapsedMs:this._junctionStart ? now-this._junctionStart : null,
                junctionSubmitted:!!hud.junctionSubmitted, laneRangeValid:!!hn.laneRange,
                hudProfile: hud.hudLayoutProfile || null,
                hudYield: hud.hudYieldReason || '',
                hudLane: hud.hudLaneSource || null,
                hudMain: Boolean(hud.showHudMain),
                hudNav: Boolean(hud.showOwnHudNav),
                cidAlive: Boolean(cv.daemonAlive),
                cidFrames: cv.frames || 0,
                capture: cv.capture, needLane: cv.needLane, needJunc: cv.needJunction,
                cardBox: cv.detected && cv.detected.card,
                independentPanel: hud.independentPanel, hostReason: hud.hostingReason,
                mapReason: hud.wazeStatus && hud.wazeStatus.reason,
                app: cv.app || 'unknown',
                side: cv.side || 'unknown',
                laneRoi: cv.lane && cv.lane.active ? cv.lane.roi : null,
                juncRoi: cv.junction && cv.junction.active ? (cv.junction.roi || 'unknown') : null,
                screenOwner: cv.screenOwner, captureStats: cv.captureStats,
                laneHeld: cv.laneHeld || undefined, laneGrid: hud.laneGrid || undefined,
                laneEpoch: hn.laneEpoch, sportPaused: hud.sportPaused,
                imagePoolKB: cv.imagePoolKB, callYield: hud.phoneCallYield,
                oem: cv.oemLane || null,
                err: cv.lastError || '',
                rw: sum ? sum.rightWidgetPage : 'off',
                peakDetail: mem.rss >= 175 * 1048576 ? Object.assign(perfSampler.resident() || {}, {
                    heapTotalMB: Math.round(mem.heapTotal / 1048576),
                    packets: hud.imageStats,
                    layerKB: hud.layerKB,
                    marquee: hud.marqueeStats,
                    coverPeakKB: this._coverPeakKB || 0,
                    mpRawCoverKB: Math.round(((t.media && t.media.mpRawCoverBytes) || 0) / 1024),
                }) : undefined,
                rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576),
                externalMB: Math.round((mem.external || 0) / 1048576),
                coverKB: Math.round((t.media && t.media.coverCacheBytes || 0) / 1024),
                host: hud.hostingState, mapState: hud.wazeStatus && hud.wazeStatus.state,
                mapVisible: hud.mapVisible, mapHeld: hud.mapHeld, locked: hud.mapSlotLocked,
                card: hud.turnCardReason, font: hud.fontSource,
            }, now);
        }

        // Capture visual thumbnail PNGs every ~4s while CID vision is active
        if (cv.daemonAlive && (now - this._lastFrameMs >= 4000)) {
            this._captureThumbnails(cv, now);
        }

        if (now - this._lastFlushMs >= 2000) {
            this.flush(now);
        }
    }

    _captureThumbnails(cv, now) {
        this._lastFrameMs = now;
        try {
            const pPath = path.join(this.shmDir, 'cid_preview.rgb');
            if (!fs.existsSync(pPath)) return;
            const st = fs.statSync(pPath);
            if (st.mtimeMs === this._lastPreviewMtime || st.size !== 640 * 240 * 3) return;
            this._lastPreviewMtime = st.mtimeMs;
            ensureDir(this.framesDir);

            const stamp = String(now) + '_' + this.session;
            if (!this._preview) this._preview = Buffer.allocUnsafe(st.size);
            const rgb = this._preview;
            const fd = fs.openSync(pPath, 'r');
            try {
                if (fs.readSync(fd, rgb, 0, rgb.length, 0) !== rgb.length) return;
            } finally { fs.closeSync(fd); }
            const png = encodeRgb24HalfSizePng(rgb, 640, 240);
            if (png) {
                fs.writeFileSync(path.join(this.framesDir, 'cid_' + stamp + '.png'), png);
                this.framesWritten++;
            }
            if (cv && cv.junction && cv.junction.active && Buffer.isBuffer(cv.junction.rgba)) {
                const jPng = encodeRgbaPng(cv.junction.rgba, cv.junction.w, cv.junction.h);
                if (jPng) fs.writeFileSync(path.join(this.framesDir, 'junc_' + stamp + '.png'), jPng);
            }
            if (cv && cv.lane && cv.lane.active && Buffer.isBuffer(cv.lane.rgba)) {
                const lPng = encodeRgbaPng(cv.lane.rgba, cv.lane.w, cv.lane.h);
                if (lPng) fs.writeFileSync(path.join(this.framesDir, 'lane_' + stamp + '.png'), lPng);
            }

            // Prune oldest frames so disk use stays bounded
            for (const pfx of ['cid_', 'junc_', 'lane_']) {
                const list = fs.readdirSync(this.framesDir).filter((n) => n.indexOf(pfx) === 0).sort();
                while (list.length > MAX_FRAME_SETS) {
                    const old = list.shift();
                    try { fs.unlinkSync(path.join(this.framesDir, old)); } catch (e) { /* ignore */ }
                }
            }
        } catch (e) { /* non-fatal thumbnail capture */ }
    }

    flush(nowMs) {
        if (!this._queue.length) return;
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        this._lastFlushMs = now;
        const lines = this._queue.splice(0, this._queue.length);
        try {
            if (fs.existsSync(this.tracePath)) {
                const st = fs.statSync(this.tracePath);
                if (st.size >= MAX_TRACE_BYTES) {
                    try { fs.renameSync(this.tracePath, this.tracePath + '.1'); } catch (e) { /* ignore */ }
                }
            }
            fs.appendFileSync(this.tracePath, lines.join('\n') + '\n', 'utf8');
            this.eventsWritten += lines.length;
            this._hasTraceCache = true;
            this._hasTraceCheckedAt = now;
        } catch (e) { /* ignore write failure */ }
    }

    prepareSnapshot(info) {
        ensureDir(this.diagDir);
        try {
            const payload = JSON.stringify(info || {}, (k, v) => {
                if (Buffer.isBuffer(v)) return '[Binary ' + v.length + 'B]';
                if (ArrayBuffer.isView(v)) return '[Binary ' + v.byteLength + 'B]';
                if (v && typeof v === 'object' && v.type === 'Buffer' && Array.isArray(v.data)) {
                    return '[Binary ' + v.data.length + 'B]';
                }
                return v;
            }, 2) + '\n';
            fs.writeFileSync(path.join(this.diagDir, 'app_snapshot.json'), payload, 'utf8');
        } catch (e) { /* ignore */ }

        if (this.dataDir) {
            const stageCopies = [
                ['id7_cockpit_plus.log', 'id7_cockpit_plus.log'],
                ['id7_cockpit_plus.log.1', 'id7_cockpit_plus.log.1'],
                ['settings.json', 'app_settings.json'],
                ['driver_profiles.json', 'driver_profiles.json'],
            ];
            for (let i = 0; i < stageCopies.length; i++) {
                const src = path.join(this.dataDir, stageCopies[i][0]);
                const dst = path.join(this.diagDir, stageCopies[i][1]);
                try {
                    if (!fs.existsSync(src)) continue;
                    const st = fs.statSync(src);
                    if (!st.isFile()) continue;
                    const maxBytes = 512 * 1024;
                    if (st.size <= maxBytes) {
                        fs.writeFileSync(dst, fs.readFileSync(src, 'utf8'), 'utf8');
                    } else {
                        const fd = fs.openSync(src, 'r');
                        try {
                            const tail = Buffer.allocUnsafe(maxBytes);
                            fs.readSync(fd, tail, 0, maxBytes, st.size - maxBytes);
                            fs.writeFileSync(dst, tail.toString('utf8'), 'utf8');
                        } finally {
                            fs.closeSync(fd);
                        }
                    }
                } catch (e) { /* ignore unreadable app file */ }
            }
        }
    }

    requestExport(snapshotInfo, onUpdate) {
        if (this._exportState.busy) return Promise.resolve(this._exportState);
        this._disconnectExport();
        this.flush(Date.now());
        this.prepareSnapshot(snapshotInfo);
        this._exportState.busy = true;
        this._exportState.error = '';
        if (typeof onUpdate === 'function') onUpdate(this._exportState);

        return new Promise((resolve) => {
            let done = false;
            let sawExportStart = false;
            const finish = (st) => {
                if (done) return;
                done = true;
                this._cancelExport = null;
                resolve(st);
            };
            try {
                const sock = this._sock = net.createConnection(this.logsSock);
                sock.on('close', () => {
                    if (this._sock !== sock) return;
                    this._sock=null;
                    clearTimeout(timer);
                    this._applyRemoteState({error:this._exportState.error || (done ? '' : 'disconnected')});
                    finish(this._exportState);
                    if (typeof onUpdate==='function') onUpdate(this._exportState);
                });
                let buf = '';
                const timer = setTimeout(() => {
                    try { sock.destroy(); } catch (e) { /* ignore */ }
                    if (this._exportState.busy) {
                        this._exportState.busy = false;
                        this._exportState.error = 'timeout';
                    }
                    if (typeof onUpdate === 'function') onUpdate(this._exportState);
                    finish(this._exportState);
                }, 40000);

                this._cancelExport = () => {
                    clearTimeout(timer);
                    sock.destroy();
                    finish(this._exportState);
                };
                sock.on('connect', () => {
                    if (done) return;
                    const tel = snapshotInfo && snapshotInfo.telemetry ? snapshotInfo.telemetry : null;
                    const rawOffset = tel && typeof tel.localClockOffsetMin === 'number'
                        ? tel.localClockOffsetMin
                        : (tel && typeof tel.carClockOffsetMin === 'number' ? tel.carClockOffsetMin : null);
                    const clockOffsetMin = (typeof rawOffset === 'number' && isFinite(rawOffset))
                        ? Math.round(rawOffset) : null;
                    const version = (snapshotInfo && snapshotInfo.version) ? String(snapshotInfo.version) : '';
                    sock.write(JSON.stringify({
                        cmd: 'export',
                        durationSec: this._durationSec,
                        clockOffsetMin,
                        version,
                    }) + '\n');
                });
                sock.on('data', (chunk) => {
                    if (this._sock!==sock) return;
                    buf += chunk.toString('utf8');
                    let nl;
                    while ((nl = buf.indexOf('\n')) >= 0) {
                        const line = buf.slice(0, nl).trim();
                        buf = buf.slice(nl + 1);
                        if (!line) continue;
                        try {
                            const msg = JSON.parse(line);
                            if (msg && msg.ev === 'state') {
                                if (msg.reason === 'connect') continue;
                                if (done) {
                                    if (msg.reason==='stopped') sock.destroy();
                                    continue;
                                }
                                if (msg.saving || msg.reason === 'export_start') {
                                    sawExportStart = true;
                                    this._applyRemoteState(msg);
                                    if (typeof onUpdate === 'function') onUpdate(this._exportState);
                                    continue;
                                }
                                if (msg.reason === 'export_done' || sawExportStart) {
                                    this._applyRemoteState(msg);
                                    clearTimeout(timer);
                                    // Keep one idle subscription so a phone-side stop or TTL
                                    // immediately hides the code. Repacking replaces it.
                                    if (!this._exportState.active) sock.end();
                                    if (typeof onUpdate === 'function') onUpdate(this._exportState);
                                    finish(this._exportState);
                                }
                            }
                        } catch (e) { /* ignore malformed line */ }
                    }
                });
                sock.on('error', (err) => {
                    if (done) return;
                    clearTimeout(timer);
                    this._exportState.busy = false;
                    this._exportState.error = (err && err.code) ? String(err.code) : 'sock_error';
                    if (typeof onUpdate === 'function') onUpdate(this._exportState);
                    finish(this._exportState);
                });
            } catch (e) {
                this._exportState.busy = false;
                this._exportState.error = String((e && e.message) || e);
                if (typeof onUpdate === 'function') onUpdate(this._exportState);
                finish(this._exportState);
            }
        });
    }

    _disconnectExport() {
        if (this._cancelExport) this._cancelExport();
        if (this._sock) this._sock.destroy();
        this._sock=null;
    }

    stopExportServer() {
        this._disconnectExport();
        this._exportState.busy = false;
        this._exportState.active = false;
        this._exportState.error = '';
        this._exportState.url = '';
        this._exportState.qrPng = null;
        this._exportState.expiresAt = 0;
        try {
            const sock = net.createConnection(this.logsSock);
            sock.on('connect', () => {
                sock.write(JSON.stringify({ cmd: 'stop' }) + '\n');
                setTimeout(() => { try { sock.end(); } catch (e) { /* ignore */ } }, 100);
            });
            sock.on('error', () => { /* ignore */ });
        } catch (e) { /* ignore */ }
    }

    _applyRemoteState(msg) {
        const url = typeof msg.url === 'string' ? msg.url : '';
        const prevUrl = this._exportState.url;
        this._exportState.busy = Boolean(msg.saving);
        this._exportState.active = Boolean(url);
        this._exportState.url = url;
        this._exportState.error = msg.error ? String(msg.error) : '';
        this._exportState.archiveName = msg.saved ? String(msg.saved) : '';
        this._exportState.archiveSize = typeof msg.savedSize === 'number' ? msg.savedSize : 0;
        this._exportState.expiresAt = typeof msg.expiresAt === 'number' ? msg.expiresAt : 0;
        this._exportState.localTime = msg.localTime ? String(msg.localTime) : '';
        this._exportState.durationSec = typeof msg.durationSec === 'number' ? msg.durationSec : 0;
        this._exportState.version = msg.version ? String(msg.version) : '';
        if (url && url !== prevUrl) {
            this._exportState.qrPng = renderQrPng(url, { size: 280 });
        } else if (!url) {
            this._exportState.qrPng = null;
        }
    }

    recordShutdownSnapshot(summary, mediaTracker, nowMs) {
        if (!this.active) return false;
        const now = typeof nowMs === 'number' ? nowMs : Date.now();
        const mem = process.memoryUsage();
        const sum = summary || {};
        const coverCacheBytes = (mediaTracker && Array.isArray(mediaTracker.coverCache))
            ? mediaTracker.coverCache.reduce((n, c) => n + (c && c.cover && c.cover.d ? c.cover.d.byteLength : 0), 0)
            : 0;
        const mpRawCoverBytes = (mediaTracker && typeof mediaTracker._mpRawCoverBytes === 'function')
            ? mediaTracker._mpRawCoverBytes()
            : 0;
        this.recordEvent('shutdown', {
            rssMB: Math.round(mem.rss / 1048576),
            heapMB: Math.round(mem.heapUsed / 1048576),
            heapTotalMB: Math.round(mem.heapTotal / 1048576),
            externalMB: Math.round((mem.external || 0) / 1048576),
            uploadKB: sum.uploadKB || 0,
            layerKB: sum.layerKB || undefined,
            marquee: sum.marqueeStats || undefined,
            packets: sum.imageStats || undefined,
            coverCacheKB: Math.round(coverCacheBytes / 1024),
            coverPeakKB: this._coverPeakKB || 0,
            mpRawCoverKB: Math.round(mpRawCoverBytes / 1024),
        }, now);
        this.flush(now);
        this._snapshotPreCrashFrames(this.session);
        return true;
    }

    shutdown() {
        if (this.active) this._snapshotPreCrashFrames(this.session);
        this.stop('shutdown', Date.now());
        if (this._exportState.active || this._exportState.busy) {
            this.stopExportServer();
        }
    }
}

module.exports = {
    DiagRecorder,
    encodeRgb24HalfSizePng,
    encodeRgbaPng,
    DEFAULT_TRACE_PATH,
    DEFAULT_FRAMES_DIR,
    DEFAULT_DIAG_DIR,
    DEFAULT_LOGS_SOCK,
};
