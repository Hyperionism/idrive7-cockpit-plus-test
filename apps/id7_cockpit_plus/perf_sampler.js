'use strict';
// SPDX-License-Identifier: GPL-3.0-only

// All CPU percentages use the entire machine as 100%. Read only counters,
// never command lines. A new PID/start time always requires a fresh baseline.
const fs = require('fs');
function read(file) {
    try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; }
}
function task(stat) {
    const end = stat.lastIndexOf(')');
    if (end < 0) return null;
    const f = stat.slice(end + 2).trim().split(/\s+/);
    const ticks = Number(f[11]) + Number(f[12]);
    if (!f[19] || !Number.isFinite(ticks)) return null;
    return { name: stat.slice(stat.indexOf('(') + 1, end), id: stat.split(' ')[0] + ':' + f[19], ticks };
}
function sample(prev, now, root) {
    const dir = root || '/proc';
    const stat = read(dir + '/stat');
    const cpu = /^cpu\s+([^\n]+)/.exec(stat);
    if (!cpu) return null;
    const counts = cpu[1].trim().split(/\s+/).slice(0, 8).map(Number);
    if (counts.length < 5 || !counts.every(Number.isFinite)) return null;
    const cores = (stat.match(/^cpu\d+\s/gm) || []).length;
    const next = { now, cores, total: counts.reduce((a,b) => a+b, 0), idle: counts[3], wait: counts[4], tasks: {} };
    const data = { cores, cpuBasis: 'machine', cpuPct: {}, intervalMs: prev ? now - prev.now : null };
    const mem = /^MemAvailable:\s+(\d+)/m.exec(read(dir + '/meminfo'));
    if (mem) data.availableMB = Math.round(Number(mem[1]) / 1024);
    const load = read(dir + '/loadavg').trim().split(/\s+/).slice(0,3).map(Number);
    if (load.length === 3 && load.every(Number.isFinite)) data.loadAvg = load;
    next.tasks.oap = task(read(dir + '/self/stat'));
    const names = { vision: 'cockpit-cid-vis', map: 'waze-on-cluster', render: 'cluster-render' };
    // The launcher execs cluster-render-idrive7. Linux comm is 15 bytes.
    const matches = (key, name) => name === names[key] || (key === 'render' && name === 'cluster-render-');
    // Reuse verified PIDs on normal ticks and rediscover only missing workers.
    let scan = !prev || now < prev.scan || now - prev.scan >= 30000;
    next.scan = scan ? now : prev.scan;
    for (const key of Object.keys(names)) {
        const old = prev && prev.tasks[key];
        if (!old) continue;
        const p = task(read(dir + '/' + old.id.split(':')[0] + '/stat'));
        if (p && matches(key, p.name)) next.tasks[key] = p;
        else scan = true;
    }
    if (scan && Object.keys(names).some(key => !next.tasks[key])) {
        next.scan = now;
        let ids = [];
        try { ids = fs.readdirSync(dir); } catch (e) { /* restricted proc */ }
        for (const id of ids) {
            if (!/^\d+$/.test(id)) continue;
            if (next.tasks.map && next.tasks.render && next.tasks.vision) break;
            const name = read(dir + '/' + id + '/comm').trim();
            for (const key of Object.keys(names)) {
                if (!matches(key, name)) continue;
                const p = task(read(dir + '/' + id + '/stat'));
                if (p && p.name === name) next.tasks[key] = p;
            }
        }
    }
    const dt = prev && next.total - prev.total;
    if (dt > 0 && prev.cores === cores && now > prev.now) {
        const pct = n => Math.round(n * 1000 / dt) / 10;
        const wait = next.wait - prev.wait, idle = next.idle - prev.idle;
        if (wait >= 0 && idle >= 0 && wait + idle <= dt) {
            data.busyPct = pct(dt - idle - wait);
            data.ioWaitPct = pct(wait);
        }
        for (const key of Object.keys(next.tasks)) {
            const p = next.tasks[key], old = prev.tasks[key];
            if (p && old && p.id === old.id && p.ticks >= old.ticks)
                data.cpuPct[key] = pct(p.ticks - old.ticks);
        }
    }
    return { next, data };
}
function resident() {
    const s = read('/proc/self/status');
    const result = {};
    s.replace(/^(VmHWM|RssAnon|RssFile|RssShmem):\s+(\d+) kB/gm, (line, k, v) => {
        result[k + 'MB'] = Math.round(Number(v) / 1024);
        return line;
    });
    return result;
}
module.exports = { sample, resident };
