#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Hyperionism (ID7 Cockpit+ Contributors)
//
// Socket-activated diagnostic log collector, privacy scrubber, and hotspot
// QR download HTTP server (runs ONLY on demand; zero idle/sleep footprint).
// Strict Node 8.16.2 / ES2017, zero external dependencies.
'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const childProcess = require('child_process');

const DEFAULT_LOGS_DIR = '/var/opt/cockpit-fullview/logs';
const DEFAULT_SHM_DIR = '/dev/shm/cockpit-vision';
const DEFAULT_PORT = 18778;
const NFT_COMMENT = 'cockpit-logs';
const TTL_MS = 15 * 60 * 1000;
const MAX_ARCHIVES = 5;
const TOTAL_MAX_BYTES = 16 * 1024 * 1024;
const MIN_FREE_BYTES = 16 * 1024 * 1024;

function detectHotspotInfo() {
    const ifaces = os.networkInterfaces();
    // If wlan0 is connected to an iPhone Personal Hotspot (172.20.10.x), iOS cannot run
    // wireless CarPlay simultaneously; prefer wlan0 over static wlan_bridge 172.16.222.1.
    if (Array.isArray(ifaces.wlan0)) {
        for (let j = 0; j < ifaces.wlan0.length; j++) {
            const addr = ifaces.wlan0[j];
            if ((addr.family === 'IPv4' || addr.family === 4) && !addr.internal && /^172\.20\.10\./.test(addr.address)) {
                return { ip: addr.address, iface: 'wlan0' };
            }
        }
    }
    const preferred = ['wlan_bridge', 'ap0', 'wlan0', 'uap0'];
    for (let i = 0; i < preferred.length; i++) {
        const list = ifaces[preferred[i]];
        if (!Array.isArray(list)) continue;
        for (let j = 0; j < list.length; j++) {
            if ((list[j].family === 'IPv4' || list[j].family === 4) && !list[j].internal) {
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
                if ((list[j].family === 'IPv4' || list[j].family === 4) && !list[j].internal && patterns[p].test(list[j].address)) {
                    return { ip: list[j].address, iface: keys[i] };
                }
            }
        }
    }
    return { ip: '172.16.222.1', iface: 'wlan_bridge' };
}

function buildNftInsertArgs(port, iface, family) {
    const fam = family || 'ip';
    const args = ['insert', 'rule', fam, 'filter', 'input'];
    if (iface && iface !== 'any') {
        args.push('iifname', String(iface));
    }
    args.push('tcp', 'dport', String(port), 'accept', 'comment', NFT_COMMENT);
    return args;
}

function manageFirewall(port, open, iface) {
    if (process.platform !== 'linux') return;
    let nftHandled = false;
    const families = ['ip', 'inet'];
    for (let f = 0; f < families.length; f++) {
        const fam = families[f];
        try {
            const list = childProcess.spawnSync('nft', ['-a', 'list', 'chain', fam, 'filter', 'input'], {
                encoding: 'utf8',
                timeout: 2000,
            });
            if (list.status === 0) {
                nftHandled = true;
                const lines = String(list.stdout || '').split('\n');
                for (let i = 0; i < lines.length; i++) {
                    if (lines[i].indexOf('comment "' + NFT_COMMENT + '"') >= 0) {
                        const m = /# handle (\d+)\s*$/.exec(lines[i]);
                        if (m) {
                            childProcess.spawnSync('nft', ['delete', 'rule', fam, 'filter', 'input', 'handle', m[1]], { timeout: 1500 });
                        }
                    }
                }
                if (open) {
                    // Open port across active wireless interfaces; 24-hex CSPRNG token guards access
                    childProcess.spawnSync('nft', buildNftInsertArgs(port, '', fam), { timeout: 1500 });
                }
            }
        } catch (e) { /* try next family or fall back */ }
    }
    if (nftHandled) return;
    try {
        const flag = open ? '-I' : '-D';
        childProcess.spawnSync('iptables', [flag, 'INPUT', '-p', 'tcp', '--dport', String(port), '-j', 'ACCEPT'], { timeout: 1500 });
    } catch (e) { /* best-effort */ }
}

function scrubText(text) {
    return String(text || '')
        // BMW 17-char VINs (Germany W**, China LBV, Mexico 3MW, USA 5UX/5YM, South Africa NC0)
        .replace(/\b(?:W[A-Z0-9]{2}|LBV|3MW|5UX|5YM|NC0)[A-HJ-NPR-Z0-9]{14}\b/g, '[VIN_REDACTED]')
        // MAC addresses
        .replace(/\b([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\b/g, '[MAC_REDACTED]')
        // Private LAN / hotspot / carrier IPv4 (preserve 127.0.0.1 & 0.0.0.0 & 172.16.222.1)
        .replace(/\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g, (ip) => {
            return ip === '172.16.222.1' ? ip : '[IP_REDACTED]';
        })
        // Tokens / secrets in URLs, JSON, or CLI flags
        .replace(/([?&]t=|"token"\s*:\s*")[0-9a-f]{12,}/gi, '$1[TOKEN]')
        .replace(/(https?:\/\/[^/\s]+\/)[0-9a-f]{16,}(\/|\b)/gi, '$1[TOKEN]$2')
        .replace(/((?:--?(?:token|password|passwd|secret|auth|api[-_]?key)|(?:token|password|passwd|secret))\s*[=:]\s*|Bearer\s+)([^\s'"&,;]+)/gi, '$1[REDACTED]')
        .replace(/(--?(?:token|password|passwd|secret|auth|api[-_]?key)\s+)([^\s-][^\s'"&,;]*)/gi, '$1[REDACTED]');
}

function mkdirp(dirPath) {
    if (!dirPath || fs.existsSync(dirPath)) return;
    const parent = path.dirname(dirPath);
    if (parent && parent !== dirPath) mkdirp(parent);
    try {
        fs.mkdirSync(dirPath, 0o755);
    } catch (e) {
        if (!e || e.code !== 'EEXIST') throw e;
    }
}

const ARCHIVE_RE = /^cockpit-logs-\d{8}-\d{6}(?:-v[0-9A-Za-z._-]+)?\.tar\.gz$/;
const META_FILENAME = 'archives_meta.json';

function readArchivesMeta(dir) {
    try {
        const raw = fs.readFileSync(path.join(dir, META_FILENAME), 'utf8');
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
        return {};
    }
}

function writeArchivesMeta(dir, meta) {
    try {
        const tmp = path.join(dir, '.' + META_FILENAME + '.' + process.pid + '.tmp');
        fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, path.join(dir, META_FILENAME));
    } catch (e) { /* non-fatal metadata write */ }
}

function parseArchiveNameMeta(name) {
    const m = /^cockpit-logs-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-v([0-9A-Za-z._-]+))?\.tar\.gz$/.exec(String(name || ''));
    if (!m) return { localTime: '', version: '' };
    return {
        localTime: m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5] + ':' + m[6],
        version: m[7] ? ('v' + m[7]) : '',
    };
}

function formatDurationZh(sec) {
    const s = Math.max(0, Math.round(Number(sec) || 0));
    if (!s) return '';
    if (s < 60) return s + ' 秒';
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return rem ? (m + ' 分 ' + rem + ' 秒') : (m + ' 分钟');
}

function listArchives(dir) {
    try {
        const names = fs.readdirSync(dir).filter((n) => ARCHIVE_RE.test(n)).sort().reverse();
        const meta = readArchivesMeta(dir);
        const out = [];
        for (let i = 0; i < names.length; i++) {
            try {
                const st = fs.lstatSync(path.join(dir, names[i]));
                if (st.isFile()) {
                    const m = meta[names[i]] || {};
                    const parsed = parseArchiveNameMeta(names[i]);
                    out.push({
                        name: names[i],
                        size: st.size,
                        mtime: st.mtime.getTime(),
                        localTime: m.localTime || parsed.localTime,
                        durationSec: typeof m.durationSec === 'number' ? m.durationSec : 0,
                        version: m.version || parsed.version,
                    });
                }
            } catch (e) { /* ignore */ }
        }
        out.sort((a, b) => (b.mtime - a.mtime) || (a.name < b.name ? 1 : (a.name > b.name ? -1 : 0)));
        return out;
    } catch (e) {
        return [];
    }
}

function pruneArchives(dir, keepName) {
    const list = listArchives(dir);
    let total = 0;
    for (let i = 0; i < list.length; i++) total += list[i].size;
    let changed = false;
    const removed = [];
    while (list.length && (list.length > MAX_ARCHIVES || total > TOTAL_MAX_BYTES)) {
        const tail = list[list.length - 1];
        if (tail.name === keepName && list.length === 1) break;
        list.pop();
        if (tail.name === keepName) continue;
        total -= tail.size;
        try { fs.unlinkSync(path.join(dir, tail.name)); removed.push(tail.name); changed = true; } catch (e) { /* ignore */ }
    }
    if (changed) {
        const meta = readArchivesMeta(dir);
        for (let i = 0; i < removed.length; i++) delete meta[removed[i]];
        writeArchivesMeta(dir, meta);
    }
}

function checkFreeBytes(dir) {
    try {
        const res = childProcess.spawnSync('df', ['-kP', dir], { encoding: 'utf8', timeout: 3000 });
        if (res.status === 0) {
            const cols = String(res.stdout || '').trim().split('\n').pop().trim().split(/\s+/);
            const kb = cols && cols.length >= 4 ? Number(cols[3]) : NaN;
            if (isFinite(kb)) return kb * 1024;
        }
    } catch (e) { /* ignore */ }
    return null;
}

function safeCopyScrubbed(srcPath, destPath) {
    try {
        const st = fs.lstatSync(srcPath);
        if (!st.isFile() || st.size > 4 * 1024 * 1024) return;
        const data = fs.readFileSync(srcPath, 'utf8');
        fs.writeFileSync(destPath, scrubText(data), 'utf8');
    } catch (e) { /* ignore missing/unreadable */ }
}

function safeCopyBinary(srcPath, destPath, maxBytes) {
    try {
        const st = fs.lstatSync(srcPath);
        if (!st.isFile() || st.size > (maxBytes || 2 * 1024 * 1024)) return;
        fs.copyFileSync(srcPath, destPath);
    } catch (e) { /* ignore */ }
}

function rmDirSync(dirPath) {
    try {
        if (!fs.existsSync(dirPath)) return;
        const ents = fs.readdirSync(dirPath);
        for (let i = 0; i < ents.length; i++) {
            const fp = path.join(dirPath, ents[i]);
            if (fs.lstatSync(fp).isDirectory()) rmDirSync(fp);
            else fs.unlinkSync(fp);
        }
        fs.rmdirSync(dirPath);
    } catch (e) { /* ignore */ }
}

function sessionId(dir) {
    const marker = path.join(dir, 'session');
    try {
        if (!fs.lstatSync(marker).isFile() || fs.statSync(marker).size !== 16) return '';
        const id = fs.readFileSync(marker, 'utf8');
        return /^[a-f0-9]{16}$/.test(id) ? id : '';
    } catch (e) { return ''; }
}

function sessionImages(dir) {
    const id = sessionId(dir);
    if (!id) return [];
    return fs.readdirSync(dir).filter(n => /^(cid|junc|lane)_\d+_[0-9a-f]{16}\.png$/.test(n) &&
        n.endsWith('_' + id + '.png') && fs.lstatSync(path.join(dir, n)).isFile()).sort();
}

let _pmgSchemaCache = null;

function formatSchemaVersion(ver) {
    if (ver && typeof ver === 'object') {
        const maj = Number(ver.major);
        const min = Number(ver.minor);
        if (isFinite(maj) && isFinite(min)) return Math.floor(maj) + '.' + Math.floor(min);
        return '-';
    }
    if (typeof ver === 'number' && isFinite(ver)) return String(ver);
    if (typeof ver === 'string' && /^\d+(?:\.\d+)?$/.test(ver.trim())) return ver.trim();
    return '-';
}

function extractNumericInstances(rawInst) {
    const out = [];
    const seen = Object.create(null);
    const pushNum = (v) => {
        const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);
        if (isFinite(n) && n === Math.floor(n) && n >= 0 && n <= 65535 && !seen[n]) {
            seen[n] = true;
            out.push(n);
        }
    };
    if (Array.isArray(rawInst)) {
        for (let i = 0; i < rawInst.length; i++) pushNum(rawInst[i]);
    } else if (rawInst && typeof rawInst === 'object') {
        const keys = Object.keys(rawInst);
        for (let i = 0; i < keys.length; i++) pushNum(rawInst[keys[i]]);
    } else {
        pushNum(rawInst);
    }
    return out;
}

function formatProbeError(cmd, r) {
    const safeCmd = /^[A-Za-z0-9._-]+$/.test(String(cmd || '')) ? String(cmd) : 'cmd';
    if (!r) return '[' + safeCmd + ' err]';
    const rawCode = r.error && r.error.code ? String(r.error.code) : String(r.status != null ? r.status : 'err');
    const safeCode = /^[A-Za-z0-9._-]+$/.test(rawCode) ? rawCode : 'err';
    return '[' + safeCmd + ' ' + safeCode + ']';
}

function formatUnitList(raw) {
    const lines = String(raw || '').split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length && out.length < 30; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const cols = line.split(/\s+/);
        if (cols.length < 4 || !/\.service$/.test(cols[0])) continue;
        let ok = true;
        for (let j = 0; j < 4; j++) {
            if (!/^[A-Za-z0-9@._:-]+$/.test(cols[j])) { ok = false; break; }
        }
        if (ok) {
            const unitName = cols[0].replace(/@[^\s]+(\.service)$/, '@<inst>$1');
            out.push([unitName, cols[1], cols[2], cols[3]].join(' '));
        }
    }
    return out.join('\n');
}

function formatUnitProbeResult(r) {
    if (!r || r.error || r.status !== 0) return formatProbeError('systemctl', r);
    return formatUnitList(r.stdout);
}

const VALID_UNIT_STATES = /^(?:enabled|enabled-runtime|linked|linked-runtime|alias|masked|masked-runtime|static|indirect|disabled|generated|transient|active|reloading|inactive|failed|activating|deactivating|maintenance|not-found|unknown)$/;

function formatUnitStatesResult(r) {
    if (!r) return formatProbeError('systemctl', r);
    const lines = String(r.stdout || '').split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length && out.length < 20; i++) {
        const tok = lines[i].trim();
        if (VALID_UNIT_STATES.test(tok)) out.push(tok);
    }
    if (out.length) return out.join('\n');
    if (r.error || r.status !== 0) return formatProbeError('systemctl', r);
    return '';
}

function formatUptimeResult(r) {
    if (!r || r.error || r.status !== 0) return formatProbeError('uptime', r);
    const first = String(r.stdout || '').split(/\r?\n/)[0].trim();
    return scrubText(first.slice(0, 160));
}

function formatDfResult(r) {
    if (!r || r.error || r.status !== 0) return formatProbeError('df', r);
    const lines = String(r.stdout || '').split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length && out.length < 16; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const cols = line.split(/\s+/);
        if (cols[0] === 'Filesystem' || /^(?:\/dev\/|tmpfs|overlay|none)/.test(cols[0])) {
            out.push(scrubText(cols.slice(0, 6).join(' ')));
        }
    }
    return out.join('\n');
}

function formatProcLinesResult(r) {
    if (!r || r.error || r.status !== 0) return formatProbeError('sh', r);
    const lines = String(r.stdout || '').split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length && out.length < 40; i++) {
        const line = lines[i].trim();
        if (/^\d+\s+[A-Za-z0-9._:+-]{1,32}$/.test(line)) out.push(line);
    }
    return out.join('\n');
}

function formatFontPathsResult(r) {
    if (!r || r.error || r.status !== 0) return formatProbeError('sh', r);
    const lines = String(r.stdout || '').split(/\r?\n/);
    const out = [];
    for (let i = 0; i < lines.length && out.length < 40; i++) {
        const line = lines[i].trim();
        if (/^\/(?:mnt\/dataro|opt\/hmi|usr\/share\/fonts)\/[A-Za-z0-9._\/-]+\.(?:ttf|ttc)$/i.test(line)) out.push(line);
    }
    return out.join('\n');
}

function probePmgSchemaIds(ifacesPath) {
    try {
        const p = ifacesPath || '/etc/oap/someip/someip-interfaces.json';
        if (!fs.existsSync(p)) return 'missing';
        const st = fs.statSync(p);
        if (_pmgSchemaCache && _pmgSchemaCache.path === p &&
            _pmgSchemaCache.mtimeMs === st.mtimeMs && _pmgSchemaCache.size === st.size) {
            return _pmgSchemaCache.value;
        }
        const all = JSON.parse(fs.readFileSync(p, 'utf8'));
        const ifaces = (all && all.interfaces) || {};
        const targets = [
            ['de.bmw.infotainment.navigation.projectedmodeguiding.ProjectedModeGuiding', 'ProjectedModeGuiding'],
            ['de.bmw.infotainment.navigation.guiding.Guidance', 'Guidance'],
        ];
        const numOrDash = (v) => (typeof v === 'number' && isFinite(v) && v === Math.floor(v) ? v : '-');
        const parts = [];
        for (let i = 0; i < targets.length; i++) {
            const full = targets[i][0];
            const label = targets[i][1];
            const def = ifaces[full];
            if (!def) continue;
            const f = def.fields && def.fields.currentLaneGuiding;
            const gId = numOrDash(f && f.getter ? f.getter.id : null);
            const sId = numOrDash(f && f.setter ? f.setter.id : null);
            const nId = numOrDash(f && f.notifier ? f.notifier.id : null);
            const inst = extractNumericInstances(all.instanceIDs && all.instanceIDs[full]);
            parts.push(label + ' svc=' + numOrDash(def.serviceId) + ' ver=' + formatSchemaVersion(def.version) +
                ' inst=[' + inst.join(',') + '] clg(g=' + gId + ',s=' + sId + ',n=' + nId + ')');
        }
        const val = parts.length ? parts.join(' ; ') : 'not_found';
        _pmgSchemaCache = { path: p, mtimeMs: st.mtimeMs, size: st.size, value: val };
        return val;
    } catch (e) {
        return 'err:' + (e && e.code ? e.code : 'parse');
    }
}

function probeCarplayLibs(procDir) {
    try {
        const root = procDir || '/proc';
        const ents = fs.readdirSync(root);
        let cpPid = '';
        for (let i = 0; i < ents.length; i++) {
            if (!/^\d+$/.test(ents[i])) continue;
            try {
                const comm = fs.readFileSync(path.join(root, ents[i], 'comm'), 'utf8').trim();
                if (/^carplay$/i.test(comm)) { cpPid = ents[i]; break; }
            } catch (e) { /* ignore */ }
        }
        if (!cpPid) return 'no_carplay_pid';
        const maps = fs.readFileSync(path.join(root, cpPid, 'maps'), 'utf8').split('\n');
        const seen = Object.create(null);
        const libs = [];
        for (let i = 0; i < maps.length && libs.length < 25; i++) {
            const m = /\/([^\/\s]+\.so(?:\.[0-9]+)*)\s*$/.exec(maps[i]);
            if (!m) continue;
            const bn = m[1];
            if (/(vsomeip|commonapi|someip|projected|nav|carplay|iap)/i.test(bn) && !seen[bn]) {
                seen[bn] = true;
                libs.push(bn);
            }
        }
        return 'pid=' + cpPid + ' libs=' + (libs.length ? libs.join(',') : 'none');
    } catch (e) {
        return 'err:' + (e && e.code ? e.code : 'read');
    }
}

function collectAndPack(opts) {
    const o = opts || {};
    const logsDir = o.logsDir || DEFAULT_LOGS_DIR;
    const shmDir = o.shmDir || DEFAULT_SHM_DIR;
    const tracePath = o.tracePath || '/tmp/cockpit-plus-trace.jsonl';
    const framesDir = o.framesDir || '/tmp/cockpit-plus-frames';
    const diagDir = o.diagDir || '/tmp/cockpit-plus-diag';

    let targetLogsDir = logsDir;
    try { mkdirp(targetLogsDir); } catch (e) { /* ignore */ }

    let free = checkFreeBytes(targetLogsDir);
    if (free !== null && free < MIN_FREE_BYTES) {
        const fallbackDir = path.join(os.tmpdir(), 'cockpit-logs');
        if (fallbackDir !== targetLogsDir) {
            try { mkdirp(fallbackDir); } catch (e) { /* ignore */ }
            const fbFree = checkFreeBytes(fallbackDir);
            if (fbFree === null || fbFree >= MIN_FREE_BYTES) {
                targetLogsDir = fallbackDir;
                free = fbFree;
            }
        }
        if (free !== null && free < MIN_FREE_BYTES) {
            return { error: 'no-space', saved: null, savedSize: 0, archiveDir: targetLogsDir };
        }
    }

    const nowMs = Date.now();
    const hasOffset = typeof o.clockOffsetMin === 'number' && isFinite(o.clockOffsetMin) &&
        o.clockOffsetMin >= -840 && o.clockOffsetMin <= 840;
    const d = hasOffset ? new Date(nowMs + Math.round(o.clockOffsetMin) * 60000) : new Date(nowMs);
    const pad = (n) => (n < 10 ? '0' + n : String(n));
    const yr = hasOffset ? d.getUTCFullYear() : d.getFullYear();
    const mo = (hasOffset ? d.getUTCMonth() : d.getMonth()) + 1;
    const da = hasOffset ? d.getUTCDate() : d.getDate();
    const hr = hasOffset ? d.getUTCHours() : d.getHours();
    const mi = hasOffset ? d.getUTCMinutes() : d.getMinutes();
    const se = hasOffset ? d.getUTCSeconds() : d.getSeconds();
    const stamp = yr + pad(mo) + pad(da) + '-' + pad(hr) + pad(mi) + pad(se);
    const localTime = yr + '-' + pad(mo) + '-' + pad(da) + ' ' + pad(hr) + ':' + pad(mi) + ':' + pad(se);
    const cleanVer = String(o.version || '').replace(/^v/i, '').replace(/[^0-9A-Za-z._-]/g, '').slice(0, 24);
    const verLabel = cleanVer ? ('v' + cleanVer) : '';
    const bundleName = 'cockpit-logs-' + stamp + (cleanVer ? ('-v' + cleanVer) : '');
    const archiveName = bundleName + '.tar.gz';
    const durationSec = Math.max(0, Math.min(1800, Math.round(Number(o.durationSec) || 0)));
    const stageRoot = path.join(o.stageRoot || os.tmpdir(), '.cockpit-log-stage-' + process.pid + '-' + Date.now());
    const stageDir = path.join(stageRoot, bundleName);

    try {
        mkdirp(path.join(stageDir, 'frames'));

        safeCopyScrubbed(tracePath, path.join(stageDir, 'trace.jsonl'));
        safeCopyScrubbed(tracePath + '.1', path.join(stageDir, 'trace.1.jsonl'));
        safeCopyScrubbed(path.join(diagDir, 'app_snapshot.json'), path.join(stageDir, 'app_snapshot.json'));
        safeCopyScrubbed(path.join(diagDir, 'id7_cockpit_plus.log'), path.join(stageDir, 'id7_cockpit_plus.log'));
        safeCopyScrubbed(path.join(diagDir, 'id7_cockpit_plus.log.1'), path.join(stageDir, 'id7_cockpit_plus.log.1'));
        safeCopyScrubbed(path.join(diagDir, 'app_settings.json'), path.join(stageDir, 'app_settings.json'));
        safeCopyScrubbed(path.join(diagDir, 'driver_profiles.json'), path.join(stageDir, 'driver_profiles.json'));
        safeCopyScrubbed(path.join(shmDir, 'state.json'), path.join(stageDir, 'cid_vision_state.json'));
        safeCopyScrubbed(path.join(shmDir, 'control.json'), path.join(stageDir, 'cid_vision_control.json'));
        const id = sessionId(framesDir);
        if (id) for (const name of ['lane_protocol.jsonl', 'lane_protocol.jsonl.1']) {
            try {
                const src = path.join(shmDir, name);
                const st = fs.lstatSync(src);
                if (!st.isFile() || st.size > 1024 * 1024) continue;
                const rows = fs.readFileSync(src, 'utf8').split('\n').filter(line =>
                    line.indexOf('"session":"' + id + '"') >= 0);
                if (rows.length) fs.writeFileSync(path.join(stageDir, name), scrubText(rows.join('\n')) + '\n');
            } catch (e) { /* optional lane recording */ }
        }
        safeCopyScrubbed(path.join(shmDir, 'oem_lane_status.json'), path.join(stageDir, 'oem_lane_status.json'));
        safeCopyScrubbed('/var/opt/cockpit-fullview/vision_config.json', path.join(stageDir, 'vision_config.json'));
        safeCopyScrubbed('/run/cluster-render/status.txt', path.join(stageDir, 'cluster_render_status.txt'));
        safeCopyScrubbed('/run/cluster-render/counters.txt', path.join(stageDir, 'cluster_render_counters.txt'));
        safeCopyScrubbed('/run/waze-on-cluster/status.json', path.join(stageDir, 'waze_on_cluster_status.json'));

        // App settings & profile (scrubbed)
        const appDataCandidates = ['/var/opt/id7_cockpit_plus', '/data/id7_cockpit_plus', '/var/opt/oap/apps/id7_cockpit_plus'];
        for (let i = 0; i < appDataCandidates.length; i++) {
            safeCopyScrubbed(path.join(appDataCandidates[i], 'settings.json'), path.join(stageDir, 'app_settings_' + i + '.json'));
            safeCopyScrubbed(path.join(appDataCandidates[i], 'driver_profiles.json'), path.join(stageDir, 'driver_profiles_' + i + '.json'));
            safeCopyScrubbed(path.join(appDataCandidates[i], 'layout.json'), path.join(stageDir, 'layout_' + i + '.json'));
        }

        safeCopyScrubbed('/var/opt/cockpit-fullview/fonts/stock_fonts_status.json', path.join(stageDir, 'stock_fonts_status.json'));
        // Visual thumbnails
        try {
            if (fs.existsSync(framesDir)) {
                const imgs = sessionImages(framesDir);
                for (let i = 0; i < imgs.length; i++) {
                    safeCopyBinary(path.join(framesDir, imgs[i]), path.join(stageDir, 'frames', imgs[i]), 512 * 1024);
                }
            }
        } catch (e) { /* ignore */ }

        // System info + journalctl logs (Linux MGU only)
        if (process.platform === 'linux') {
            const spawnProbe = (cmd, args, timeout) => childProcess.spawnSync(cmd, args, {
                encoding: 'utf8',
                timeout: timeout || 2000,
                maxBuffer: 4 * 1024 * 1024,
            });
            const runCmdOut = (cmd, args, timeout) => {
                const r = spawnProbe(cmd, args, timeout);
                if (r.error || r.status !== 0) return formatProbeError(cmd, r);
                return String(r.stdout || '').trim();
            };
            try {
                const sysInfo = [
                    'date: ' + new Date().toISOString(),
                    'uptime: ' + formatUptimeResult(spawnProbe('uptime', [], 2000)),
                    'df: ' + formatDfResult(spawnProbe('df', ['-h', '/var/opt', '/tmp', '/dev/shm'], 2000)),
                    'units_enabled: ' + formatUnitStatesResult(spawnProbe('systemctl', ['is-enabled', 'cockpit-cid-vision.service', 'cockpit-lane-inject.service', 'cockpit-logs.socket'], 2000)),
                    'units_active: ' + formatUnitStatesResult(spawnProbe('systemctl', ['is-active', 'cockpit-cid-vision.service', 'cockpit-lane-inject.service', 'cockpit-logs.socket'], 2000)),
                    'carplay_procs: ' + formatProcLinesResult(spawnProbe('sh', ['-c', 'n=0; for p in /proc/[0-9]*/comm; do [ -r "$p" ] || continue; read -r comm < "$p" 2>/dev/null || continue; case "$comm" in *[Cc]ar[Pp]lay*|*[Ii][Aa][Pp]*|*[Pp]roj*|*[Gg]uid*|*[Oo][Aa][Pp]*|*[Dd][Ii][Oo]*|*[Aa]pple*|*[Cc]onn*|*[Hh][Mm][Ii]*|*[Nn]av*|*[Ww]aze*|*[Cc]luster*|*[Nn]ode*) pid=${p#/proc/}; pid=${pid%/comm}; printf "%s %s\\n" "$pid" "$comm"; n=$((n+1)); [ "$n" -ge 40 ] && break;; esac; done'], 2000)),
                    'carplay_unit: ' + formatUnitProbeResult(spawnProbe('systemctl', ['list-units', '--type=service', '--no-legend', '*carplay*', '*nav*'], 2000)),
                    'carplay_libs: ' + probeCarplayLibs('/proc'),
                    'pmg_schema_ids: ' + probePmgSchemaIds('/etc/oap/someip/someip-interfaces.json'),
                    'font_dirs: ' + formatFontPathsResult(spawnProbe('sh', ['-c', 'find /mnt/dataro /opt/hmi /usr/share/fonts -maxdepth 5 \\( -iname "*.ttf" -o -iname "*.ttc" \\) 2>/dev/null | head -n 40'], 2000)),
                ].join('\n\n');
                fs.writeFileSync(path.join(stageDir, 'system.txt'), scrubText(sysInfo), 'utf8');
            } catch (e) { /* ignore */ }

            try {
                const svcOut = runCmdOut('journalctl', [
                    '--since', '-45 minutes', '-r', '-n', '2000', '--no-pager',
                    '-u', 'cockpit-cid-vision',
                    '-u', 'cockpit-lane-inject',
                    '-u', 'cockpit-logs',
                    '-u', 'waze-on-cluster',
                    '-u', 'cluster-render',
                ], 4000);
                if (svcOut) {
                    fs.writeFileSync(path.join(stageDir, 'journal_services.txt'), scrubText(svcOut), 'utf8');
                }
            } catch (e) { /* ignore */ }
            try {
                const oa7cOut = runCmdOut('journalctl', ['--since', '-45 minutes', '-r', '-n', '800', '--no-pager', '-t', 'OA7C'], 3000);
                if (oa7cOut) {
                    fs.writeFileSync(path.join(stageDir, 'journal_OA7C.txt'), scrubText(oa7cOut), 'utf8');
                }
            } catch (e) { /* ignore */ }
        }

        const outPath = path.join(targetLogsDir, archiveName);
        const partPath = path.join(targetLogsDir, '.' + archiveName + '.part');
        const tarRes = childProcess.spawnSync('tar', ['-czf', partPath, '-C', stageRoot, bundleName], { encoding: 'utf8', timeout: 15000 });
        if (tarRes.status !== 0 || !fs.existsSync(partPath)) {
            return { error: 'failed', saved: null, savedSize: 0, archiveDir: targetLogsDir };
        }
        fs.chmodSync(partPath, 0o644);
        fs.renameSync(partPath, outPath);
        const size = fs.statSync(outPath).size;
        const meta = readArchivesMeta(targetLogsDir);
        meta[archiveName] = { localTime, durationSec, version: verLabel, size };
        writeArchivesMeta(targetLogsDir, meta);
        pruneArchives(targetLogsDir, archiveName);
        return { error: null, saved: archiveName, savedSize: size, archiveDir: targetLogsDir, localTime, durationSec, version: verLabel };
    } catch (e) {
        return { error: 'failed', saved: null, savedSize: 0, archiveDir: targetLogsDir };
    } finally {
        rmDirSync(stageRoot);
    }
}

function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
}

function createLogExportServer(opts) {
    const o = opts || {};
    const logsDir = o.logsDir || DEFAULT_LOGS_DIR;
    const shmDir = o.shmDir || DEFAULT_SHM_DIR;
    const hs = detectHotspotInfo();
    const host = o.host || hs.ip;
    const iface = o.iface || hs.iface;
    const port = typeof o.port === 'number' ? o.port : DEFAULT_PORT;
    const token = o.token || crypto.randomBytes(12).toString('hex');
    const tokenBuf = Buffer.from(token, 'utf8');
    const manageFw = o.manageFirewall === true;
    const onStop = typeof o.onStop === 'function' ? o.onStop : null;
    const sockets = new Set();
    let stopped = false;

    function isAuthed(parsed) {
        const parts = String(parsed.pathname || '/').split('/').filter(Boolean);
        const seg = parts[0] || '';
        const qTok = parsed.query && parsed.query.t;
        const cand = seg.length === token.length ? seg : (typeof qTok === 'string' ? qTok : '');
        if (!cand) return false;
        const pBuf = Buffer.from(cand, 'utf8');
        if (pBuf.length !== tokenBuf.length) return false;
        return crypto.timingSafeEqual(pBuf, tokenBuf);
    }

    const server = http.createServer((req, res) => {
        const parsed = require('url').parse(req.url, true);
        if (!isAuthed(parsed)) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not found');
            return;
        }
        const parts = String(parsed.pathname || '/').split('/').filter(Boolean);
        const sub = parts[0] === token ? parts.slice(1) : parts;

        if (req.method === 'GET' && sub.length === 0) {
            const list = listArchives(logsDir);
            let diagSummary = '';
            try {
                const vst = JSON.parse(fs.readFileSync(path.join(shmDir, 'state.json'), 'utf8'));
                diagSummary = 'CID视觉: ' + (vst.grabberAlive ? '正常' : '离线') +
                    ' | 帧数=' + (vst.frames || 0) +
                    ' | 应用=' + (vst.app || '?') +
                    ' | 方向=' + (vst.side || '?') +
                    (vst.lastError ? (' | 错误=' + vst.lastError) : '');
            } catch (e) { diagSummary = 'CID视觉状态未启动'; }

            let totalBytes = 0;
            for (let i = 0; i < list.length; i++) totalBytes += list[i].size || 0;
            const totalStr = totalBytes >= 1024 * 1024 ? ((totalBytes / (1024 * 1024)).toFixed(2) + ' MB') : (Math.round(totalBytes / 1024) + ' KB');
            const capMb = Math.round(TOTAL_MAX_BYTES / (1024 * 1024));
            const quotaInfo = '自动清理：车机最多保留最近 ' + MAX_ARCHIVES + ' 份日志，总空间以 ' + capMb + ' MB 为清理目标（当前已用 ' +
                list.length + ' / ' + MAX_ARCHIVES + ' 份，共 ' + totalStr + '，至少保留最新 1 份，超出自动清理旧归档）；共享页将在最近一次车机导出后约 15 分钟自动关闭（手机访问不续期）。';

            const rows = list.map((a) => {
                const szStr = a.size >= 1024 * 1024 ? ((a.size / (1024 * 1024)).toFixed(2) + ' MB') : (Math.max(1, Math.round(a.size / 1024)) + ' KB');
                const dur = a.durationSec || (o.recent && o.recent.name === a.name ? o.recent.seconds : 0);
                const durStr = formatDurationZh(dur);
                const metaParts = [];
                if (durStr) metaParts.push('录制 ' + durStr);
                if (a.version) metaParts.push(a.version);
                metaParts.push(szStr);
                const href = '/' + escHtml(token) + '/' + escHtml(a.name);
                return '<li><div class="info"><a href="' + href + '" download>' + escHtml(a.localTime || a.name) + '</a>' +
                    '<div class="sub">' + escHtml(a.name) + '</div>' +
                    '<div class="meta">' + escHtml(metaParts.join(' · ')) + '</div></div>' +
                    '<a class="dl" href="' + href + '" download>下载</a></li>';
            }).join('');
            const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
                '<meta name="viewport" content="width=device-width,initial-scale=1">' +
                '<title>Cockpit+ 诊断日志下载</title>' +
                '<style>body{margin:0;padding:18px;font:15px/1.5 -apple-system,sans-serif;background:#0b111b;color:#e6eef8}' +
                'h1{font-size:18px;color:#7cc4ff;margin:0 0 8px}.st{background:#111c2d;border:1px solid #243854;border-radius:8px;padding:10px;font-size:13px;margin-bottom:10px}' +
                '.note{background:#0e1a28;border:1px solid #1e354d;border-radius:8px;padding:10px 12px;font-size:12.5px;color:#9bb3cc;margin-bottom:14px;line-height:1.55}' +
                'ul{list-style:none;padding:0;margin:0}li{display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid #1e2d42;gap:12px}' +
                '.info{min-width:0;flex:1}.sub{color:#788fa8;font-size:12px;word-break:break-all}.meta{color:#92a6be;font-size:12.5px;margin-top:2px}' +
                'a{color:#5cb3ff;text-decoration:none;font-weight:600}' +
                '.dl{display:inline-block;padding:7px 14px;border-radius:7px;background:#1b5fa8;border:1px solid #3c8be0;color:#fff;font-size:13.5px;font-weight:600;white-space:nowrap}' +
                'button{margin-top:16px;padding:10px 16px;border-radius:8px;border:1px solid #8c3434;background:#541e1e;color:#fff;font-size:14px}</style>' +
                '</head><body><h1>Cockpit+ 诊断日志导出</h1>' +
                '<div class="st">' + escHtml(diagSummary) + '</div>' +
                '<div class="note">' + escHtml(quotaInfo) + '</div>' +
                '<p><a href="">刷新列表 / Refresh</a> · 录制后请在车机上更新下载包</p>' +
                (rows ? '<ul>' + rows + '</ul>' : '<p>暂无可下载的日志归档</p>') +
                '<form method="POST" action="/' + escHtml(token) + '/stop"><button type="submit">下载完成，关闭共享</button></form>' +
                '</body></html>';
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(html);
            return;
        }

        if (req.method === 'POST' && sub[0] === 'stop') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<html><body style="background:#0b111b;color:#e6eef8;font-family:sans-serif;padding:24px"><h3>日志共享已关闭</h3></body></html>');
            setTimeout(() => stop(), 50);
            return;
        }

        if (req.method === 'GET' && sub.length === 1 && ARCHIVE_RE.test(sub[0])) {
            const fp = path.join(logsDir, sub[0]);
            if (fs.existsSync(fp)) {
                const st = fs.statSync(fp);
                res.writeHead(200, {
                    'Content-Type': 'application/gzip',
                    'Content-Length': st.size,
                    'Content-Disposition': 'attachment; filename="' + sub[0] + '"',
                    'Cache-Control': 'no-store',
                });
                fs.createReadStream(fp).pipe(res);
                return;
            }
        }

        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
    });

    server.on('connection', (s) => {
        sockets.add(s);
        s.on('close', () => sockets.delete(s));
    });

    function start(cb) {
        if (manageFw) manageFirewall(port, true, iface);
        const listenHost = o.listenHost || '0.0.0.0';
        let started = false;
        let retriedAny = false;
        let cbDone = false;
        const done = (err, info) => {
            if (cbDone) return;
            cbDone = true;
            if (typeof cb === 'function') cb(err, info);
        };
        server.on('error', (err) => {
            if (!started && !retriedAny && err && err.code === 'EADDRNOTAVAIL' && listenHost !== '0.0.0.0') {
                retriedAny = true;
                try { server.listen(port, '0.0.0.0'); } catch (e) {
                    if (manageFw) manageFirewall(port, false, iface);
                    stopped = true;
                    done(e, null);
                }
                return;
            }
            if (!started) {
                if (manageFw) manageFirewall(port, false, iface);
                stopped = true;
                done(err, null);
            }
        });
        server.listen(port, listenHost, () => {
            started = true;
            const addr = server.address();
            const actualPort = addr && addr.port ? addr.port : port;
            done(null, { url: 'http://' + host + ':' + actualPort + '/' + token + '/', port: actualPort });
        });
    }

    function stop() {
        if (stopped) return;
        stopped = true;
        if (manageFw) manageFirewall(port, false, iface);
        for (const s of sockets) {
            try { s.destroy(); } catch (e) { /* ignore */ }
        }
        sockets.clear();
        try { server.close(); } catch (e) { /* ignore */ }
        if (onStop) onStop();
    }

    return { start, stop, url: () => 'http://' + host + ':' + port + '/' + token + '/' };
}

function runDaemon(opts) {
    const o = opts || {};
    const logsDir = o.logsDir || DEFAULT_LOGS_DIR;
    const shmDir = o.shmDir || DEFAULT_SHM_DIR;
    const diagDir = o.diagDir || '/tmp/cockpit-plus-diag';
    const framesDir = o.framesDir || '/tmp/cockpit-plus-frames';
    const tracePath = o.tracePath || '/tmp/cockpit-plus-trace.jsonl';
    const ttlMs = typeof o.ttlMs === 'number' ? o.ttlMs : TTL_MS;
    const manageFw = o.manageFirewall !== false;
    const httpHost = o.httpHost || undefined;
    const httpPort = typeof o.httpPort === 'number' ? o.httpPort : DEFAULT_PORT;
    const noProcessExit = o.noProcessExit === true;
    let web = null;
    const recent = {name:'', seconds:0};
    let calibration = null;
    function startCalibration(sock) {
        // Only this connection owns the session. Never accept paths, ports or
        // commands from the app and never broadcast the calibration token.
        const reply = data => { if (!sock.destroyed) sock.write(JSON.stringify(data) + '\n'); };
        if (calibration) { reply({ error: 'BUSY' }); return; }
        const hs = o.calibrationHost || detectHotspotInfo();
        if (manageFw && !/^(wlan_bridge|ap0|wlan0|uap0)$/.test(hs.iface)) {
            reply({ error: 'NO_HOTSPOT' }); return;
        }
        resetTimer();
        const srv = require('./cockpit_vision_web').createCalibrationServer({
            host: hs.ip, iface: hs.iface, port: o.calibrationPort === 0 ? 0 : 18777,
            manageFirewall: manageFw, ttlSec: 600, shmDir,
            onStop: () => {
                if (calibration === srv) calibration = null;
                if (!sock.destroyed) sock.end();
            },
        });
        calibration = srv;
        sock.once('close', () => srv.stop());
        srv.start((err, info) => {
            if (calibration !== srv) return;
            if (err) { reply({ error: err.code || 'LISTEN' }); srv.stop(); return; }
            reply({ ev: 'calibration', ip: info.host, port: info.port, token: info.token });
        });
    }
    let idleTimer = null;
    let activeUrl = null;
    let activeLogsDir = logsDir;
    let lastSaved = null;
    let lastSavedSize = 0;
    let lastLocalTime = '';
    let lastDurationSec = 0;
    let lastVersion = '';
    let lastErr = null;
    let expiresAt = 0;
    let shuttingDown = false;
    const clients = new Set();

    function resetTimer() {
        if (idleTimer) clearTimeout(idleTimer);
        expiresAt = Date.now() + ttlMs;
        idleTimer = setTimeout(() => shutdown(), ttlMs);
        if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
    }

    function buildStateMsg(saving, reason) {
        return JSON.stringify({
            ev: 'state',
            reason: reason || '',
            url: activeUrl,
            saving: Boolean(saving),
            error: lastErr,
            saved: lastSaved,
            savedSize: lastSavedSize,
            localTime: lastLocalTime,
            durationSec: lastDurationSec,
            version: lastVersion,
            archives: listArchives(activeLogsDir),
            expiresAt,
        }) + '\n';
    }

    function broadcastState(saving, reason) {
        const msg = buildStateMsg(saving, reason);
        for (const c of clients) {
            try { c.write(msg); } catch (e) { /* ignore */ }
        }
    }

    function shutdown() {
        if (shuttingDown) return;
        shuttingDown = true;
        if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
        activeUrl = null;
        if (calibration) calibration.stop();
        if (web) { const w = web; web = null; w.stop(); }
        for (const c of clients) {
            try { c.end(); } catch (e) { /* ignore */ }
        }
        clients.clear();
        try { ipcServer.close(); } catch (e) { /* ignore */ }
        if (!noProcessExit) {
            setTimeout(() => process.exit(0), 80);
        }
    }

    const ipcServer = net.createServer((sock) => {
        clients.add(sock);
        let buf = '';
        sock.on('close', () => clients.delete(sock));
        sock.on('error', () => clients.delete(sock));
        sock.on('data', (chunk) => {
            buf += chunk.toString('utf8');
            if (buf.length > 4096) { sock.destroy(); return; }
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, nl).trim();
                buf = buf.slice(nl + 1);
                if (!line) continue;
                try {
                    const req = JSON.parse(line);
                    if (req.cmd === 'calibrate') {
                        clients.delete(sock);
                        startCalibration(sock);
                    } else if (req.cmd === 'state') {
                        try { sock.write(buildStateMsg(false, 'state')); } catch (e) { /* ignore */ }
                    } else if (req.cmd === 'stop') {
                        if (web) { web.stop(); web = null; }
                        activeUrl = null;
                        broadcastState(false, 'stopped');
                        if (!calibration) shutdown();
                    } else if (req.cmd === 'export') {
                        resetTimer();
                        broadcastState(true, 'export_start');
                        const pk = collectAndPack({
                            logsDir, shmDir, diagDir, framesDir, tracePath,
                            clockOffsetMin: req.clockOffsetMin,
                            version: req.version,
                            durationSec: req.durationSec,
                        });
                        if (pk.archiveDir) activeLogsDir = pk.archiveDir;
                        lastErr = pk.error;
                        lastSaved = pk.saved;
                        lastLocalTime = pk.localTime || '';
                        lastDurationSec = pk.durationSec || 0;
                        lastVersion = pk.version || '';
                        if (pk.saved) {
                            recent.name = pk.saved;
                            recent.seconds = lastDurationSec;
                        }
                        lastSavedSize = pk.savedSize;
                        if (!web && !pk.error) {
                            web = createLogExportServer({
                                logsDir: activeLogsDir, recent,
                                shmDir,
                                host: httpHost,
                                listenHost: httpHost,
                                port: httpPort,
                                manageFirewall: manageFw,
                                onStop: () => {
                                    web = null;
                                    activeUrl = null;
                                    broadcastState(false, 'stopped');
                                    if (!shuttingDown && !noProcessExit && !calibration) {
                                        shutdown();
                                    }
                                },
                            });
                            web.start((err, info) => {
                                if (err) {
                                    lastErr = (err && err.code) ? String(err.code) : 'listen_error';
                                    web = null;
                                    activeUrl = null;
                                } else if (info) {
                                    activeUrl = info.url;
                                }
                                broadcastState(false, 'export_done');
                            });
                        } else {
                            broadcastState(false, 'export_done');
                        }
                    }
                } catch (e) { /* ignore malformed command */ }
            }
        });
        try { sock.write(buildStateMsg(false, 'connect')); } catch (e) { /* ignore */ }
    });

    resetTimer();
    if (process.env.LISTEN_FDS === '1' && !o.listenPath) {
        ipcServer.listen({ fd: 3 });
    } else {
        const sockPath = o.listenPath || '/run/cockpit-logs.sock';
        try { if (fs.existsSync(sockPath)) fs.unlinkSync(sockPath); } catch (e) { /* ignore */ }
        ipcServer.listen(sockPath, () => {
            if (process.platform !== 'win32') {
                try { fs.chmodSync(sockPath, 0o666); } catch (e) { /* ignore */ }
            }
        });
    }
    if (!noProcessExit) {
        process.on('SIGTERM', shutdown);
        process.on('SIGINT', shutdown);
    }
    ipcServer.shutdownDaemon = shutdown;
    return ipcServer;
}

if (require.main === module) {
    if (process.argv[2] === '--cleanup-fw') {
        manageFirewall(DEFAULT_PORT, false, detectHotspotInfo().iface);
        require('./cockpit_vision_web').manageFirewall(18777, false, detectHotspotInfo().iface);
        process.exit(0);
    } else {
        runDaemon();
    }
}

module.exports = {
    sessionImages,
    mkdirp,
    scrubText,
    detectHotspotInfo,
    buildNftInsertArgs,
    probePmgSchemaIds,
    probeCarplayLibs,
    formatProbeError,
    formatUnitList,
    formatUnitProbeResult,
    formatUnitStatesResult,
    formatUptimeResult,
    formatDfResult,
    formatProcLinesResult,
    formatFontPathsResult,
    collectAndPack,
    createLogExportServer,
    runDaemon,
    listArchives,
    pruneArchives,
    MAX_ARCHIVES,
    TOTAL_MAX_BYTES,
};
