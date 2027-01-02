// SPDX-License-Identifier: GPL-3.0-only
'use strict';

// Coalesce samples only until the next display slot. A duplicate rounded
// digit must not delay the next real change by another 33 ms.
function speedUpdates(draw, session, clock) {
    const now = clock || (() => Math.floor(process.uptime() * 1000));
    let timer = null, pending = null, due = 0;
    let key = null, stats = null, lastSample = null, lastDraw = null;
    function windowStats() {
        const id = session();
        if (id !== key) {
            key = id;
            stats = lastSample = lastDraw = null;
        }
        if (id && !stats) stats = {
            samples: 0, changes: 0, maxInputGapMs: 0, maxLateMs: 0,
            coalesced: 0, skipped: 0, fast: 0, regular: 0, maxUpdateGapMs: 0,
        };
        return stats;
    }
    function cancel() {
        if (timer) clearTimeout(timer);
        timer = pending = null;
    }
    function updated(at, path) {
        due = at + 33;
        const s = windowStats();
        if (!s) return;
        s[path]++;
        if (lastDraw !== null) s.maxUpdateGapMs = Math.max(s.maxUpdateGapMs, at - lastDraw);
        lastDraw = at;
    }
    function flush() {
        const value = pending;
        if (value === null) return;
        const at = now();
        const s = windowStats();
        if (timer && s) s.maxLateMs = Math.max(s.maxLateMs, at - due);
        cancel();
        if (draw(value)) updated(at, 'fast');
        else if (s) s.skipped++;
    }
    return {
        sample(changed) {
            const s = windowStats();
            if (!s) return;
            const at = now();
            if (lastSample !== null) s.maxInputGapMs = Math.max(s.maxInputGapMs, at - lastSample);
            lastSample = at;
            s.samples++;
            if (changed) s.changes++;
        },
        change(value) {
            const s = windowStats();
            if (pending !== null && s) s.coalesced++;
            pending = value;
            const wait = due - now();
            if (wait <= 0) flush();
            else if (!timer) {
                timer = setTimeout(flush, wait);
                if (timer && timer.unref) timer.unref();
            }
        },
        regular() {
            // The full render already read the latest signal synchronously.
            cancel();
            updated(now(), 'regular');
        },
        // Hiding the overlay resets drawing only. The input stream continues
        // in OEM mode and windowStats handles recording session changes.
        reset() { cancel(); due = 0; lastDraw = null; },
        take() {
            const result = windowStats();
            stats = null;
            return result;
        },
    };
}

module.exports = speedUpdates;
