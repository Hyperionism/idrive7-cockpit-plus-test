// SPDX-License-Identifier: GPL-3.0-only
// Studio uses the panel painters with deterministic example data. No sockets,
// live-layer state, extra sensor subscriptions or animation timers.
'use strict';
const { getLanguage, t } = require('./kit/i18n');
const { resolveUnits, formatSpeed, formatEvEff, formatFuelEff } = require('./units');
const { resolveWidgetRect } = require('./layout_config');
const { getForeground } = require('./studio_assets');
const {
    OverlayRenderer, scaleFactorOf, SPEED_BASE, TURN_CARD_BASE, ETA_PILL_BASE,
    MAP_TURN_CARD_BASE, MAP_ETA_PILL_BASE, RIGHT_WIDGET_BASE, RW_FG_OX, RW_FG_OY, RW_FG_W, RW_FG_H,
} = require('./overlay_renderer');

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

function wingPage(s, focus) {
    if (focus === 'widgetTrip' || focus === 'tripArcTheme') return s.widgetTrip ? 'trip' : '';
    if (focus === 'widgetTpms') return s.widgetTpms ? 'tpms' : '';
    if (focus === 'cidJunctionCluster' && s.cidJunctionCluster) return 'junction';
    if (focus === 'widgetMedia' || focus === 'mediaBackdrop' || focus === 'mediaShowAlbum') return s.widgetMedia ? 'media' : '';
    const pages = { trip: s.widgetTrip, media: s.widgetMedia, tpms: s.widgetTpms };
    if (pages[s.bcDefaultPage]) return s.bcDefaultPage;
    return Object.keys(pages).find(k => pages[k]) || '';
}

function drawCluster(cv, s, focus, asset, text, lanes) {
    const native = s.mapHostMode === 'native' || s.mapHostMode === 'off';
    const full = !native && s.mapHostMode !== 'center_panel' && s.mapHostMode !== 'center';
    // One standard reference dial for all profiles, independent of live M geometry.
    const bg = asset(full ? 'full260' : 'center260');
    if (!bg) return false;
    const units = resolveUnits(s);
    const type = s.vehicle === 'bev' || s.vehicle === 'phev' ? s.vehicle : 'ice';
    const ev = type === 'bev';
    const profile = { vehicleType: type, isEv: ev, mode: ev ? 'ev_drive' : 'gas_warm' };
    const painter = Object.create(OverlayRenderer.prototype);
    const dx = clamp(Number(s.clusterNudgeX) || 0, -12, 12);
    const dy = clamp(Number(s.clusterNudgeY) || 0, -12, 12);
    const X = x => 572 + x * 676 / 1920;
    const Y = y => 76 + y * 254 / 720;
    cv.image(bg, 572, 76, 676, 254);
    cv.strokeRoundRect(572, 76, 676, 254, 12, 1.2, '#1f3348');
    function tile(name, rect, values, paint) {
        const key = JSON.stringify([getLanguage(), units, rect.w, rect.h, values]);
        const fg = getForeground(name, key, rect.w, rect.h, paint);
        cv.image(fg, X(rect.x), Y(rect.y), rect.w * 676 / 1920, rect.h * 254 / 720);
    }
    const speed = s.clusterSpeedOverlay;
    const enhanced = !native && (speed === 'on' || speed === true || (full && speed !== false && speed !== 'off'));
    if (enhanced || !full) {
        const k = enhanced ? scaleFactorOf(s.speedScale) : 1;
        const base = SPEED_BASE;
        const w = Math.round(base.w * k), h = Math.round(base.h * k);
        const rect = enhanced ? resolveWidgetRect(null, 'speed', {
            x: base.x + base.w / 2 - Math.round(w / 2), y: base.y + base.h / 2 - Math.round(h / 2), w, h,
        }, dx + (Number(s.speedOverlayNudgeX) || 0), dy + (Number(s.speedOverlayNudgeY) || 0),
        { minX: 140, maxX: 1780 - w, minY: 40, maxY: 580 - h }) : { x: 196, y: base.y, w, h };
        const size = Math.round(84 * k);
        const spd = formatSpeed(68, units, enhanced ? s.speedDisplayOffset : 'oem');
        const font = enhanced ? s.speedFontStyle : 'oem';
        const plate = enhanced ? s.speedPlate : 'none';
        tile('speed', rect, [size, font, plate, spd], c =>
            painter._paintClusterSpeed(c, spd, true, size, plate, font, false));
    }
    if (!enhanced && ['speedFontStyle', 'speedScale', 'speedPlate', 'speedDisplayOffset'].indexOf(focus) >= 0) {
        const note = getLanguage() === 'zh-CN' ? '当前未启用增强车速' :
            (getLanguage() === 'zh-TW' ? '目前未啟用增強車速' : 'Digital speed overlay inactive');
        text(note, 1238, 41, 18, '#97aec4', 'right', 380);
    }

    // On the preview artwork the visible 0x100 opening starts at y=139.
    // Restrict both cards to the opening even at the largest setting.
    function card(isTurn) {
        const name = isTurn ? 'guidance_turn_card' : 'eta_pill';
        const prefix = isTurn ? 'turnCard' : 'etaPill';
        const k = scaleFactorOf(s[prefix + 'Scale']);
        const base = native ? (isTurn ? MAP_TURN_CARD_BASE : MAP_ETA_PILL_BASE) : (isTurn ? TURN_CARD_BASE : ETA_PILL_BASE);
        const w = Math.round(base.w * k), h = Math.round(base.h * k);
        const nx = dx + (Number(s[prefix + 'NudgeX']) || 0), ny = dy + (Number(s[prefix + 'NudgeY']) || 0);
        const rect = native ? {
            x: clamp(960 - Math.round(w / 2) + nx, 640, 1280 - w),
            y: isTurn ? 139 : 490 - Math.round((h - base.h) / 2), w, h,
        } : resolveWidgetRect(null, name, {
            x: 960 - Math.round(w / 2), y: base.y - (isTurn ? 0 : Math.round((h - base.h) / 2)), w, h,
        }, nx, ny, { minX: 220, maxX: 1740 - w, minY: 0, maxY: isTurn ? 540 : 720 - h });
        const plate = s[prefix + 'Plate'] || 'glass_light';
        if (isTurn) {
            const guide = { kind: 'turn', dir: 'RIGHT', road: t('Example road'), dist: units.distUnit === 'mi' ? '0.2' : '300', unit: units.distUnit === 'mi' ? 'mi' : 'm' };
            tile('turn', rect, [plate, k, s.turnCardAlign, s.turnCardTextOffsetX], c =>
                painter._paintClusterTurnCard(c, guide, units, plate, k, s.turnCardAlign, s.turnCardTextOffsetX));
        } else {
            tile('eta', rect, [plate, k], c => painter._paintClusterEtaPill(c,
                { text: '19:46', remainSec: 1560, remainMeters: 18500 }, units, plate, k));
        }
    }
    if (s.clusterTurnCard !== false) card(true);
    if (s.clusterEtaPill !== false) card(false);
    if (!native && s.amapLaneOutput !== 'off') {
        const k = scaleFactorOf(s.clusterCidLaneScale);
        lanes(X(960 + dx + (Number(s.clusterCidLaneNudgeX) || 0)), Y(580 + dy + (Number(s.clusterCidLaneNudgeY) || 0)), 4, 0.78 * k);
    }
    const below = s.gearDisplay === 'below_speed' && !native;
    text(below ? 'D4' : (s.gearDisplay === 'next_to_d' && !native ? 'D 4' : 'D'),
        X(below ? 494 : 1442), Y(below ? 498 : 690), 15, '#f2f6fd', 'center');
    const page = native ? 'oem' : wingPage(s, focus);
    if (page === 'oem') {
        text('TOTAL', X(1510), Y(293), 15, '#a5bfd4', 'center');
        text(units.distUnit === 'mi' ? '18 264 mi' : '29 394 km', X(1510), Y(362), 18, '#f2f6fd', 'center');
    } else if (page === 'junction') {
        const j = asset('junc');
        if (j) cv.image(j, X(1300), Y(204), 121, 93);
    } else if (page) {
        const rect = { x: RIGHT_WIDGET_BASE.x + dx + RW_FG_OX, y: clamp(RIGHT_WIDGET_BASE.y + dy, 86, 96) + RW_FG_OY, w: RW_FG_W, h: RW_FG_H };
        const opts = { offX: RW_FG_OX, offY: RW_FG_OY, profile, isIce: type === 'ice', showAlbum: s.mediaShowAlbum };
        const key = [page, type, ev, page === 'trip' && s.tripArcTheme, page === 'media' && s.mediaShowAlbum,
            page === 'media' && s.mediaBackdrop];
        if (page === 'media' && s.mediaBackdrop) cv.roundRect(X(1260), Y(146), 141, 144, 24, '#17304aca');
        tile('wing', rect, key, c => {
            const tel = { tripDistKm: 32.5, tripMinutes: 45, bcAvgSpeedKmh: 43, avgFuelL100: 7.4, avgEvKmPerKwh: 6.1,
                v12: 14.1, soc12: 86, oilTempC: 92, gearboxOilC: 78, bcEdriveKm: 12.4 };
            if (type !== 'ice') Object.assign(tel, { hvVolts: 378, hvSocPct: 74, battTempC: 27, erangeKm: 265 });
            if (type === 'bev') delete tel.gearboxOilC;
            if (page === 'trip') {
                const eff = { fuelLPer100km: 6.8, evKmPerKwh: 6.4 };
                const hero = ev ? formatEvEff(eff.evKmPerKwh, units) : formatFuelEff(eff.fuelLPer100km, false, units);
                painter._paintRightTrip(c, tel, hero, profile, units, eff, s.tripArcTheme, opts);
            } else if (page === 'tpms') {
                tel.tpms = {};
                ['FL', 'FR', 'RL', 'RR'].forEach((p, i) => {
                    tel.tpms[p] = { pressureBar: i < 2 ? 2.4 : 2.6, tempC: 28 + i };
                });
                painter._paintRightTpmsAlerts(c, tel, null, units, opts);
            } else {
                painter._paintRightMedia(c, { active: true, title: 'Night Drive', artist: 'Cockpit+', album: 'Studio',
                    progress: 0.4, remainingSec: 132 }, null, rect.x, rect.y, s.mediaBackdrop, opts);
            }
        });
    }
    return true;
}

module.exports = { drawCluster };
