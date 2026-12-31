'use strict';
/**
 * bench/run-app.js - Child worker launching the staged dist/id7_cockpit_plus bundle
 * inside MGU App Kit's hu-stub runtime and streaming telemetry, resolved units,
 * BC/call/drive-mode feeds, fuel replay, and interactive CID Studio menu frames
 * to bench/server.js.
 */

const fs = require('fs');
const path = require('path');

const stageDir = process.argv[2];
const dataRoot = process.argv[3];
if (!stageDir || !dataRoot) {
    console.error('usage: node bench/run-app.js <dist/id7_cockpit_plus> <dataDir>');
    process.exit(2);
}

const APP_JS_DIR = path.join(stageDir, 'source', 'javascript');
const VENDOR_TOOLS = path.join(__dirname, '..', 'vendor', 'cauliflowermossgrape-idrive7-apps', 'kit', 'tools');

function postToParent(msg) {
    if (typeof process.send === 'function' && process.connected) process.send(msg);
}

function formatArgs(args) {
    const out = [];
    for (let i = 0; i < args.length; i++) {
        const item = args[i];
        if (item && item.stack) out.push(item.stack);
        else if (typeof item === 'object') out.push(JSON.stringify(item));
        else out.push(String(item));
    }
    return out.join(' ');
}

const benchLogger = {
    info() {
        const s = formatArgs(arguments);
        console.log('[id7_cockpit_plus] ' + s);
        postToParent({ t: 'log', level: 'info', s });
    },
    warn() {
        const s = formatArgs(arguments);
        console.warn('[id7_cockpit_plus] WARN ' + s);
        postToParent({ t: 'log', level: 'warn', s });
    },
    error() {
        const s = formatArgs(arguments);
        console.warn('[id7_cockpit_plus] ERROR ' + s);
        postToParent({ t: 'log', level: 'error', s });
    },
    debug() {},
};

process.on('uncaughtException', (err) => {
    benchLogger.error('uncaught exception: ' + ((err && err.stack) || err));
    process.exit(1);
});

const ipcDir = path.join(dataRoot, 'ipc');
fs.mkdirSync(ipcDir, { recursive: true });
const wazeStatusFile = path.join(ipcDir, 'waze_status.json');
process.env.CLUSTER_INFO_DIR = ipcDir;
process.env.WAZE_STATUS_PATH = wazeStatusFile;
process.env.COCKPIT_PLUS_BENCH = '1';
process.env.CLUSTER_METRICS_BENCH = '1';

const { headUnit } = require(path.join(VENDOR_TOOLS, 'hu-stub.js'));
const { Canvas } = require(path.join(APP_JS_DIR, 'kit', 'canvas.js'));
const recMod = require(path.join(APP_JS_DIR, 'kit', 'record.js'));
const { DemoGenerator, computeFrictionBrake } = require(path.join(APP_JS_DIR, 'signals.js'));
const { resolveUnits } = require(path.join(APP_JS_DIR, 'units.js'));
const { setLanguage } = require(path.join(APP_JS_DIR, 'kit', 'i18n.js'));
const hudMapLayout = require(path.join(APP_JS_DIR, 'hud_map_layout.js'));
const { resolveWocHudPreset } = require(path.join(APP_JS_DIR, 'overlay_renderer.js'));

function syncBenchWazeStatus(vals) {
    try {
        const s = vals || {};
        const hudMapOn = s.hudNavMode === 'map_projection';
        const plan = hudMapLayout(s);
        const hx = Math.max(-40, Math.min(40, Number(s.hudNudgeX) || 0));
        const hy = Math.max(-40, Math.min(80, Number(s.hudNudgeY) || 0));
        const preset = resolveWocHudPreset(s.hudMapSize === 'compact' ? 'compact' : 'standard', hx, hy, plan.compat, s.hudMapZoom, plan.tallHeader);
        // In real ID7 pure 'native' mode, WOC still streams to 0x100 (target: 'map'); only 'off' stops it.
        const mapOff = s.mapHostMode === 'off';
        const st = {
            state: mapOff ? 'stopped' : 'showing',
            target: mapOff ? 'none' : 'map',
            hud: hudMapOn ? 1 : 0,
            hud_state: hudMapOn ? 'showing' : 'off',
            hud_width_pct: preset.pct,
            hud_w: preset.w,
            hud_h: preset.h,
            hud_crop: preset.crop,
            hud_zoom: preset.zoom,
            hud_x: preset.dx,
            hud_y: preset.dy,
            hud_keep_shown: 0,
            hud_filter: (s.hudMapPureFilter === 'off' || s.hudMapPureFilter === false) ? 'off' : (s.hudMapPureFilter === 'pure' ? 'pure' : 'auto'),
            turn_card: s.clusterTurnCard === false ? 'off' : 'top',
        };
        fs.writeFileSync(wazeStatusFile, JSON.stringify(st));
    } catch (e) { /* ignore */ }
}

const STUDIO_W = 1600;
const STUDIO_H = 520;
let studioTargets = [];
let studioOpen = false;
let studioLastPng = null;
let studioFrameTimer = null;
let studioPendingRec = null;

function flushStudioFrame() {
    studioFrameTimer = null;
    if (!studioOpen || !studioPendingRec) return;
    const item = studioPendingRec;
    studioPendingRec = null;
    try {
        let cv = item.cv;
        if (!cv && item.words) {
            cv = new Canvas(item.w || STUDIO_W, item.h || STUDIO_H);
            recMod.play(item.words, cv);
        }
        if (!cv) return;
        const pngBuf = Buffer.isBuffer(cv) ? cv : cv.png(2);
        studioLastPng = pngBuf;
        postToParent({
            t: 'studio',
            open: studioOpen,
            w: (cv && cv.w) || STUDIO_W,
            h: (cv && cv.h) || STUDIO_H,
            png: pngBuf.toString('base64'),
            targets: studioTargets.map((tg) => ({ key: tg.key, x: tg.x, y: tg.y, w: tg.w, h: tg.h })),
        });
    } catch (e) {
        benchLogger.warn('studio frame encode: ' + (e.message || e));
    }
}

function queueStudioFrame(payload) {
    studioPendingRec = payload;
    if (!studioFrameTimer) {
        studioFrameTimer = setTimeout(flushStudioFrame, 30);
    }
}

const hu = headUnit(stageDir, {
    live: true,
    dataDir: dataRoot,
    log: benchLogger,
    image: (name, cv) => {
        if (name === 'STUDIO_GFX') {
            if (!hu.ui._img) hu.ui._img = {};
            hu.ui._img.STUDIO_GFX = { shown: true, lastPx: Buffer.alloc(4), lastPush: Date.now() };
            queueStudioFrame({ cv });
        }
        return Promise.resolve();
    },
});

// Intercept the real cockpit_menu.js Recorder pipeline for STUDIO without modifying app/vendor files.
// This renders exact 1600x520 CID menu frames (including Codex's studio_assets full260/center260/junc)
// AND captures cv.target() hitboxes so clicking directly on the browser CID canvas works identically to touch.
const origDisplayActive = hu.display.active.bind(hu.display);
const origDisplayOwn = hu.display.own.bind(hu.display);
const origDisplayPresent = hu.display.present.bind(hu.display);
const origDisplayCanvas = hu.display.canvas.bind(hu.display);

hu.display.gpu = Object.assign(hu.display.gpu || {}, {
    ready: true,
    native: true,
    touch: true,
    visible: true,
    screen: { w: STUDIO_W, h: STUDIO_H },
    info: { pixmap: true, pixmapSide: 2048, controller: false },
    grab() {},
    dropLayer() {},
    show() {},
    close() {},
    claim() {},
    place() {},
    frame() {},
});

hu.display.active = (stateName) => {
    if (stateName === 'STUDIO') return studioOpen;
    if (!stateName && studioOpen) return true;
    return origDisplayActive(stateName);
};
hu.display.own = () => (studioOpen ? true : origDisplayOwn());
hu.display.canvas = (w, h) => {
    if (w === STUDIO_W && h === STUDIO_H && studioOpen) {
        const r = new recMod.Recorder(w, h, { textScale: 1 });
        r.own = true;
        r.chrome = null;
        r.place = null;
        r.extra = 0;
        r.tabRects = null;
        return r;
    }
    return origDisplayCanvas(w, h);
};
hu.display.present = (name, r, softImage) => {
    if (name === 'STUDIO_GFX' && r instanceof recMod.Recorder) {
        studioTargets = Array.isArray(r.targets) ? r.targets.slice() : [];
        if (!hu.ui._img) hu.ui._img = {};
        hu.ui._img.STUDIO_GFX = { shown: true, lastPx: Buffer.alloc(4), lastPush: Date.now() };
        queueStudioFrame({ w: r.w, h: r.h, words: new Uint32Array(r.words()) });
        return Promise.resolve();
    }
    return origDisplayPresent(name, r, softImage);
};

const origUiText = hu.ui.text;
hu.ui.text = (compName, value, row, cell) => {
    if (compName === 'STATUS' && !row) postToParent({ t: 'status', s: String(value) });
    return origUiText(compName, value, row, cell);
};

function publishSettings() {
    syncBenchWazeStatus(hu.settings.values);
    postToParent({
        t: 'settings',
        schema: hu.spec.settings,
        values: Object.assign({}, hu.settings.values),
        units: resolveUnits(hu.settings.values),
    });
}
hu.settings.onChange(() => {
    const lang = hu.settings.get('uiLanguage');
    if (lang && lang !== 'auto') {
        try { setLanguage(lang); } catch (e) { /* ignore */ }
    }
    publishSettings();
});

function applyBenchSetting(key, val) {
    const meta = hu.settings.item(key);
    if (!meta) return benchLogger.warn('unknown setting key: ' + key);
    const widget = hu.ui.comp('SET_' + key.toUpperCase());
    if (meta.type === 'bool') {
        if (Boolean(hu.settings.get(key)) !== Boolean(val)) widget.emit('action', {});
        return;
    }
    const candidates = meta.type === 'choice' ? meta.options.map((opt) => opt[0]) : meta.steps;
    const idx = candidates.indexOf(val);
    if (idx < 0) return benchLogger.warn('invalid value for ' + key + ': ' + JSON.stringify(val));
    widget.emit('action', { row: idx });
}

function handleStudioAction(msg) {
    const act = msg.action;
    if (act === 'open') {
        if (!studioOpen) {
            studioOpen = true;
            hu.ui.open('STUDIO');
        } else if (studioLastPng) {
            postToParent({
                t: 'studio',
                open: true,
                w: STUDIO_W,
                h: STUDIO_H,
                png: studioLastPng.toString('base64'),
                targets: studioTargets.map((tg) => ({ key: tg.key, x: tg.x, y: tg.y, w: tg.w, h: tg.h })),
            });
        }
        return;
    }
    if (act === 'close') {
        studioOpen = false;
        studioTargets = [];
        hu.ui.close('STUDIO');
        postToParent({ t: 'studio', open: false });
        return;
    }
    if (!studioOpen) {
        studioOpen = true;
        hu.ui.open('STUDIO');
    }
    if (act === 'prev') hu.ui.comp('ST_PREV').emit('action', {});
    else if (act === 'next') hu.ui.comp('ST_NEXT').emit('action', {});
    else if (act === 'ok') hu.ui.comp('ST_OK').emit('action', {});
    else if (act === 'back') hu.ui.comp('ST_BACK').emit('action', {});
    else if (act === 'tap') {
        const x = Number(msg.x), y = Number(msg.y);
        if (!isFinite(x) || !isFinite(y)) return;
        const hit = studioTargets.find((tg) => x >= tg.x && x < tg.x + tg.w && y >= tg.y && y < tg.y + tg.h);
        if (hit && typeof hit.run === 'function') {
            try { Promise.resolve(hit.run()).catch((e) => benchLogger.warn('studio tap: ' + e)); }
            catch (e) { benchLogger.warn('studio tap: ' + e); }
        }
    }
}

const demoSource = new DemoGenerator();

const ENCODE = {
    rpm: [0.25, 0],
    speed: [0.015625, 0],
    accel: [0.002, -65],
    temp: [1, -48],
    boost: [0.01, 0],
    battTemp: [1, -50],
    pedal: [0.025, 0],
    torque: [0.5, -1023.5],
};
const encodeSignal = (k, physical) => Math.round((physical - ENCODE[k][1]) / ENCODE[k][0]);

// Deterministic fuel consumption replay scenario (C067 / C070 §3):
// 0-4s: steady 8.0 L/100km | 4-8s: ramp 8->14 | 8-12s: steady 14.0 | 12-16s: +/-0.4 jitter | 16-20s: DFCO lift-off (0)
const REPLAY_DURATION_SEC = 20;
let fuelReplay = { active: false, paused: false, tSec: 0, phase: 'idle', targetFuelL100: null, dfco: false };

function stepFuelReplay(dtSec) {
    if (!fuelReplay.active || fuelReplay.paused) return;
    fuelReplay.tSec += dtSec;
    if (fuelReplay.tSec >= REPLAY_DURATION_SEC) fuelReplay.tSec = 0;
    const t = fuelReplay.tSec;
    let f = 8.0, phase = 'steady_8', dfco = false, pedal = 20, gLong = 0.01, spd = 72, rpm = 1850;
    if (t < 4) {
        f = 8.0; phase = 'steady_8'; pedal = 18; gLong = 0.0; spd = 70; rpm = 1750;
    } else if (t < 8) {
        const u = (t - 4) / 4;
        f = 8.0 + 6.0 * u; phase = 'ramp_8_14'; pedal = 20 + 26 * u; gLong = 0.12; spd = 70 + 26 * u; rpm = 1750 + 1150 * u;
    } else if (t < 12) {
        f = 14.0; phase = 'steady_14'; pedal = 42; gLong = 0.03; spd = 96; rpm = 2500;
    } else if (t < 16) {
        const wave = Math.sin((t - 12) * Math.PI * 2.5) * 0.4;
        f = 14.0 + wave; phase = 'jitter_14'; pedal = 42 + wave * 4; gLong = wave * 0.03; spd = 96; rpm = 2500 + wave * 120;
    } else {
        f = 0; phase = 'dfco_lift'; dfco = true; pedal = 0; gLong = -0.09; spd = Math.max(48, 96 - (t - 16) * 8); rpm = 1550;
    }
    fuelReplay.phase = phase;
    fuelReplay.targetFuelL100 = Number(f.toFixed(2));
    fuelReplay.dfco = dfco;
    manualState.speed = Math.round(spd);
    manualState.rpm = Math.round(rpm);
    manualState.pedalPct = Math.round(pedal);
    manualState.gLong = Number(gLong.toFixed(2));
}

let simMode = 'manual';
let vehicleKind = 'ice'; // 'ice' | 'phev' | 'bev'
let callState = 0;       // 0=idle, 1=ringing, 2=active
let junctionDemo = false;
let driveModeCode = 4;   // 4=COMFORT, 5=COMFORT_PLUS, 7=ECO_PRO, 1=SPORT, 2=SPORT_PLUS
let manualState = {
    speed: 62, rpm: 1850, gear: 5, stage: 'D', program: 'D',
    oil: 92, coolant: 90, boost: 0.24, gLong: 0.02, pedalPct: 20,
    driverBraking: false, absActive: false, torqueNm: 165, massKg: 1580,
    brakeBar: null, tyreFlBar: 2.4, navActive: true, soc: 68, hvKw: 0,
};
let fuelCounterRaw = 10000;
let mediaSec = 78;
let tickStep = 0;
let bcPressTimer = null;

function readNum(key, fallback) {
    const v = manualState[key];
    return typeof v === 'number' && isFinite(v) ? v : fallback;
}

function feedBcClick() {
    const iface = 'de.bmw.body.Light';
    hu.feed(iface, 'IndicatorSteeringColumn', 0x40);
    if (bcPressTimer) clearTimeout(bcPressTimer);
    bcPressTimer = setTimeout(() => {
        bcPressTimer = null;
        hu.feed(iface, 'IndicatorSteeringColumn', 0x00);
    }, 120);
    benchLogger.info('bench: simulated BC stalk press');
}

function feedCallState(st) {
    callState = st === 1 || st === 2 ? st : 0;
    hu.feed('de.bmw.infotainment.connectivity.telephony.ConnectivityAggregator', 'aggregatedCallState', {
        aggregatedCallState: callState,
    });
    benchLogger.info('bench: callState -> ' + callState);
}

function pushUnitsForSettings() {
    const pref = hu.settings.get('unitSystem') || 'metric';
    const isUs = pref === 'us';
    const isUk = pref === 'uk';
    hu.feed('de.bmw.infrastructure.EnvironmentalInformation', 'UnitBN2020', {
        temperature: isUs ? 2 : 1,
        pressure: isUs ? 2 : 1,
        distance: (isUs || isUk) ? 2 : 1,
        unitOfMeasurementConsumptionFuel: isUs ? 2 : (isUk ? 3 : 1),
    });
}

function pushManualSignals(dtSec) {
    const gear = Math.round(readNum('gear', 5));
    const speed = readNum('speed', 62);
    const isBev = vehicleKind === 'bev';
    const isPhev = vehicleKind === 'phev';
    const rpm = isBev ? 0 : readNum('rpm', 1850);

    if (fuelReplay.active && !isBev) {
        if (!fuelReplay.dfco && fuelReplay.targetFuelL100 > 0) {
            // 1 unit = 0.00429153 mL (DME 0x5656 factor). Convert L/100km * km/h -> mL/s.
            const mlPerSec = (fuelReplay.targetFuelL100 / 100) * (speed / 3600) * 1000;
            fuelCounterRaw = (fuelCounterRaw + Math.round((mlPerSec * dtSec) / 0.00429153)) & 0xffff;
        }
    } else if (rpm > 350) {
        fuelCounterRaw = (fuelCounterRaw + Math.round(rpm * 0.14)) & 0xffff;
    }

    pushUnitsForSettings();
    hu.feed('de.bmw.infotainment.KombiIF', 'statusRangeTankStatus', {
        range: isBev ? 0 : 410,
        mileageKilometre: 38240,
    });
    hu.feed('de.bmw.infotainment.KombiIF', 'statusBordcomputerTravelData', { wayPassed: 28, rideDurationHours: 0, rideDurationMinutes: 36 });
    hu.feed('de.bmw.infotainment.KombiIF', 'statusBordcomputerAverage', {
        consumptionAverage1BC1: fuelReplay.active && fuelReplay.targetFuelL100 !== null ? Math.round(fuelReplay.targetFuelL100 * 10) : 86,
        statusUnitOfMeasurementConsumptionBC: 'L_100KM',
    });

    hu.feed('de.bmw.infotainment.vehicle.CDS', 'statusEngineSpeed2', { actualValueRPMEngineCrankshaft: encodeSignal('rpm', rpm) });
    hu.feed('de.bmw.infotainment.vehicle.CDS', 'statusBattery2', { conditionBatteryChargingCondition: 86 });
    hu.feed('de.bmw.infotainment.vehicle.CDS', 'statusEngineTemperature', {
        temperatureEngineDrive: encodeSignal('temp', readNum('coolant', 90)),
        temperatureEngineOilDrive: encodeSignal('temp', isBev ? 32 : readNum('oil', 92)),
    });
    if (!isBev) {
        hu.feed('de.bmw.infotainment.vehicle.CDS2', 'statusInjectionVolume', {
            injectionVolumeFuelEngine: fuelCounterRaw,
            oilTemperature: encodeSignal('temp', readNum('oil', 92)),
        });
    }
    hu.feed('de.bmw.infotainment.vehicle.CDS2', 'statusLongitudinalAccelerationMassCenter', {
        longitudinalAccelerationCentreOfGravity: encodeSignal('accel', readNum('gLong', 0.02) * 9.80665),
    });
    hu.feed('de.bmw.infotainment.vehicle.Vehicle2', 'statusCarSpeed2', { speedVehicleCentreOfGravity: encodeSignal('speed', speed) });
    hu.feed('de.bmw.infotainment.vehicle.Vehicle2', 'statusVehicleMass', { massVehicle: Math.round(readNum('massKg', isBev ? 2120 : 1580)) });
    hu.feed('de.bmw.infrastructure.VehicleInformation', 'statusGearboxDrive', {
        statusActualGearDrive: (manualState.stage === 'P' || gear <= 0 || isBev) ? 'N_OR_P' : ('G' + gear),
        statusActualStageDrive: manualState.stage || 'D',
    });
    hu.feed('de.bmw.infotainment.misc.MDrive', 'dataDisplayGearbox', {
        displayProgramGearbox: manualState.program === 'S' ? 'S_MINUS_PROGRAMM' : manualState.program === 'M' ? 'M_MINUS_PROGRAMM' : 'D_PROGRAMM',
    });
    hu.feed('de.bmw.infotainment.drivingexcitement.FES', 'statusSwitchDriveDynamicSport2', {
        displayBoostPressure: encodeSignal('boost', isBev ? 0 : Math.max(0, readNum('boost', 0))),
    });
    const effMode = manualState.program === 'S' && driveModeCode === 4 ? 1 : driveModeCode;
    hu.feed('de.bmw.infotainment.drivingexcitement.FES', 'statusFESVehicleDynamicSwitchHMI', {
        actualValueModeDrivingExperience: effMode,
    });
    hu.feed('de.bmw.infotainment.drivingexcitement.FES', 'statusActualValueTorque2', {
        actualValueTorqueCrankshaft: encodeSignal('torque', rpm > 350 ? readNum('torqueNm', 165) : 0),
    });
    if (isPhev || isBev) {
        const socVal = Math.max(0, Math.min(100, readNum('soc', 68)));
        const hvKw = readNum('hvKw', isBev ? Math.round((readNum('pedalPct', 22) - 10) * 1.4) : 12);
        hu.feed('de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusChargeOfBatteryHybrid', {
            chargeOfBatteryHybrid: Math.round(socVal * 2),
        });
        hu.feed('de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusBatteryTemperature', {
            batteryTemperature: encodeSignal('battTemp', 27),
        });
        hu.feed('de.bmw.infotainment.drivingexcitement.Efficiencytainment2', 'statusPowerRelativHybrid', {
            powerRelativeHybrid: Math.round(hvKw),
        });
        hu.feed('de.bmw.infotainment.lsc.LSCDataSink', 'statusHighVoltageStorage', {
            voltage: isBev ? 392 : 368,
            current: Math.round((hvKw * 1000) / (isBev ? 392 : 368)),
        });
    }
    hu.feed('de.bmw.chassis.VehicleStabilizationManagement', 'StabilizationManagement', {
        statusBrakingDriver: manualState.driverBraking ? 1 : 0,
        qualifierFunctionABS: manualState.absActive ? 1 : 0,
    });
    hu.feed('de.bmw.powertrain.AcceleratorPedal', 'AngleAcceleratorPedal', {
        actualValueAngleAcceleratorPedal: encodeSignal('pedal', readNum('pedalPct', 22)),
    });
    const flBar = readNum('tyreFlBar', 2.4);
    hu.feed('de.bmw.infotainment.vehicle.TPMS', 'statusTyrePressure', {
        actualValuePressureTyreFLH: Math.round(flBar * 10),
        actualValuePressureTyreFRH: 24,
        actualValuePressureTyreRLH: 26,
        actualValuePressureTyreRRH: 26,
    });
    hu.feed('de.bmw.infotainment.vehicle.TPMS', 'statusTargetTyrePressure', {
        targetPressureTyreFLH: 24, targetPressureTyreFRH: 24, targetPressureTyreRLH: 26, targetPressureTyreRRH: 26,
    });

    if (manualState.navActive !== false) {
        const distM = junctionDemo ? 160 : 220;
        const lang = hu.settings.get('uiLanguage') || 'zh-CN';
        const roadTxt = lang === 'en' ? 'Tianfu Ave' : (lang === 'zh-TW' ? '天府大道中段' : '天府大道中段');
        hu.feed('de.bmw.infotainment.navigation.guiding.Guidance', 'guidanceState', 'ACTIVE');
        hu.feed('de.bmw.infotainment.navigation.guiding.Guidance', 'guidingProvider', 'CAR_PLAY');
        hu.feed('de.bmw.infotainment.navigation.guiding.Guidance', 'conclusiveDart', {
            maneuver: {
                intersection: {
                    direction: junctionDemo ? 'HIGHWAY_OUT_RIGHT' : 'RIGHT',
                    formattedDistance: { rawDistance: distM, distance: String(distM), unit: 'METER' },
                    description: { elements: [{ text: roadTxt }] },
                },
            },
        });
        hu.feed('de.bmw.infotainment.navigation.guiding.Guidance', 'nextIntersection', {
            distance: { rawDistance: distM, distance: String(distM), unit: 'METER' },
            intersection: { elements: [{ text: roadTxt }] },
        });
        hu.feed('de.bmw.infotainment.navigation.guiding.Guidance', 'finalDestinationInfo', {
            estimatedArrivalTime: { time: { hour: 20, minute: 45, invalid: false } },
            travelTime: 1320,
            formattedDistance: { rawDistance: 12400 },
        });
        hu.feed('de.bmw.infotainment.navigation.projectedmodeguiding.ProjectedModeGuiding', 'currentLaneGuiding', {
            rows: [{
                lanes: [
                    { directionToFollow: 'LEFT', otherDirections: [], isHighlighted: false },
                    { directionToFollow: 'STRAIGHT_ON', otherDirections: [], isHighlighted: false },
                    { directionToFollow: 'STRAIGHT_ON', otherDirections: ['RIGHT'], isHighlighted: true },
                    { directionToFollow: 'RIGHT', otherDirections: [], isHighlighted: true },
                ],
                laneMarkers: ['SOLID', 'DASHED', 'DASHED', 'DASHED', 'SOLID'],
                recommendedCarPositionLaneIndex: 2,
            }],
        });
        hu.feed('de.bmw.infotainment.a4a.carplay.CarPlayManager', 'projectedGuidanceActive', true);
    } else {
        hu.feed('de.bmw.infotainment.navigation.guiding.Guidance', 'guidanceState', 'INACTIVE');
        hu.feed('de.bmw.infotainment.a4a.carplay.CarPlayManager', 'projectedGuidanceActive', false);
    }

    const edrivePath = path.join(ipcDir, 'edrive.json');
    if (typeof manualState.brakeBar === 'number' && isFinite(manualState.brakeBar)) {
        fs.writeFileSync(edrivePath, JSON.stringify({
            t: Date.now(), app: 'dsc_bench', brake: { bar: manualState.brakeBar },
        }));
    } else {
        try { if (fs.existsSync(edrivePath)) fs.unlinkSync(edrivePath); } catch (e) { /* ignore */ }
    }

    // Feed real BMW MediaPlayer + HmiMediaState wire format so BC cycling shows playing Media card ("Night Drive")
    if (tickStep % 10 === 1) {
        mediaSec = (mediaSec + 1) % 214;
        const mpIface = 'de.bmw.infotainment.entertainment.mediaplayer.MediaPlayer';
        hu.feed(mpIface, 'playerState', 'PLAYING');
        hu.feed(mpIface, 'currentItemMetadata', {
            metadata: [
                { key: 'TITLE', value: 'Night Drive' },
                { key: 'ARTIST', value: 'Cockpit+ Studio' },
                { key: 'ALBUM', value: 'KOMBI4 Sessions' },
            ],
        });
        hu.feed(mpIface, 'currentItemTime', { elapsedTime: mediaSec, totalTime: 214, hasProgress: true });
        hu.feed('de.bmw.infotainment.hmi.hmimediastate.HmiMediaState', 'playerMetadata', {
            firstLineText: 'Night Drive',
            firstLineType: 'TITLE',
            secondLineText: 'Cockpit+ Studio',
            secondLineType: 'ARTIST',
            trackId: 101,
        });
        hu.feed('de.bmw.infotainment.hmi.hmimediastate.HmiMediaState', 'trackProgress', {
            elapsedTime: mediaSec,
            totalTime: 214,
            hasProgress: true,
        });
    }
}

function publishTelemetrySnapshot() {
    const resolvedUnits = resolveUnits(hu.settings.values);
    const driveModeLabel = driveModeCode === 5 ? 'comfort_plus'
        : driveModeCode === 7 ? 'eco_pro'
            : driveModeCode === 2 ? 'sport_plus'
                : (driveModeCode === 1 || manualState.program === 'S') ? 'sport' : 'comfort';
    if (simMode === 'manual') {
        const gear = Math.round(readNum('gear', 5));
        const isBev = vehicleKind === 'bev';
        const isPhev = vehicleKind === 'phev';
        const rpm = isBev ? 0 : readNum('rpm', 1850);
        const speedKmh = readNum('speed', 62);
        const fb = computeFrictionBrake({
            speedKmh, rpm, gear,
            hvKw: (isBev || isPhev) ? readNum('hvKw', 12) : null,
            gLong: readNum('gLong', 0.02),
            pedalPct: readNum('pedalPct', 22),
            driverBraking: Boolean(manualState.driverBraking),
            absActive: Boolean(manualState.absActive),
            torqueNm: rpm > 350 ? readNum('torqueNm', 165) : 0,
            massKg: readNum('massKg', isBev ? 2120 : 1580),
            brakeBar: typeof manualState.brakeBar === 'number' ? manualState.brakeBar : null,
        });
        postToParent({
            t: 'telemetry',
            v: {
                mode: 'manual',
                vehicleKind,
                units: resolvedUnits,
                mapHostMode: hu.settings.get('mapHostMode') || 'fullview_dials',
                speedKmh, rpm, gear,
                stage: manualState.stage || 'D',
                program: manualState.program || 'D',
                hvKw: (isBev || isPhev) ? readNum('hvKw', 12) : null,
                soc: (isBev || isPhev) ? readNum('soc', 68) : null,
                battTempC: (isBev || isPhev) ? 27 : null,
                oilTempC: isBev ? null : readNum('oil', 92),
                coolantTempC: readNum('coolant', 90),
                boostBar: isBev ? 0 : readNum('boost', 0.28),
                gLong: readNum('gLong', 0.02),
                pedalPct: readNum('pedalPct', 22),
                driverBraking: Boolean(manualState.driverBraking),
                absActive: Boolean(manualState.absActive),
                frictionG: fb.frictionG,
                frictionKw: fb.frictionKw,
                pureRegen: isBev && readNum('gLong', 0) < -0.02 && !manualState.driverBraking,
                erangeKm: (isBev || isPhev) ? (isBev ? 318 : 42) : null,
                frangeKm: isBev ? null : 410,
                ambientC: 18.5,
                driveMode: driveModeLabel,
                driveModeCode,
                callState,
                junctionDemo,
                isEv: isBev || (isPhev && rpm < 450),
                replay: Object.assign({}, fuelReplay),
            },
        });
    } else {
        const simPref = hu.settings.get('demo') || 'ice';
        const simKind = vehicleKind === 'bev' ? 'bev' : (vehicleKind === 'phev' || simPref === 'phev' || simPref === 'charging' ? 'phev' : 'ice');
        const sample = demoSource.sample(simKind === 'bev' ? 'phev' : simKind, Date.now());
        postToParent({
            t: 'telemetry',
            v: Object.assign({
                mode: 'demo',
                vehicleKind,
                simKind,
                units: resolvedUnits,
                mapHostMode: hu.settings.get('mapHostMode') || 'fullview_dials',
                callState,
                junctionDemo,
                driveModeCode,
                isEv: vehicleKind === 'bev' || (simKind === 'phev' && (sample.rpm || 0) < 450),
                replay: Object.assign({}, fuelReplay),
            }, sample),
        });
    }
}

setInterval(() => {
    tickStep++;
    if (fuelReplay.active) stepFuelReplay(0.1);
    if (simMode === 'manual') pushManualSignals(0.1);
    if (tickStep % 2 === 0) publishTelemetrySnapshot();
}, 100);

process.on('message', (msg) => {
    if (!msg) return;
    if (msg.t === 'signals') {
        simMode = msg.mode === 'manual' ? 'manual' : 'demo';
        manualState = Object.assign({}, manualState, msg.values || {});
        if (hu.settings.get('demo') !== (simMode === 'manual' ? 'off' : (vehicleKind === 'phev' ? 'phev' : 'ice'))) {
            applyBenchSetting('demo', simMode === 'manual' ? 'off' : (vehicleKind === 'phev' ? 'phev' : 'ice'));
        }
    } else if (msg.t === 'set') {
        applyBenchSetting(msg.key, msg.value);
    } else if (msg.t === 'bc') {
        feedBcClick();
    } else if (msg.t === 'call') {
        feedCallState(msg.state);
    } else if (msg.t === 'driveMode') {
        const map = { comfort: 4, comfort_plus: 5, eco_pro: 7, sport: 1, sport_plus: 2 };
        driveModeCode = map[msg.mode] || 4;
        if (driveModeCode === 1 || driveModeCode === 2) manualState.program = 'S';
        else manualState.program = 'D';
    } else if (msg.t === 'vehicle') {
        if (msg.kind === 'ice' || msg.kind === 'phev' || msg.kind === 'bev') {
            vehicleKind = msg.kind;
            applyBenchSetting('vehicle', msg.kind);
            if (msg.kind === 'ice') applyBenchSetting('hvSocGauge', false);
            else applyBenchSetting('hvSocGauge', true);
            if (simMode === 'demo') applyBenchSetting('demo', msg.kind === 'phev' ? 'phev' : 'ice');
        }
    } else if (msg.t === 'junction') {
        junctionDemo = Boolean(msg.active);
    } else if (msg.t === 'replay') {
        if (msg.action === 'start') {
            simMode = 'manual';
            fuelReplay = { active: true, paused: false, tSec: 0, phase: 'steady_8', targetFuelL100: 8.0, dfco: false };
            applyBenchSetting('demo', 'off');
        } else if (msg.action === 'pause') {
            fuelReplay.paused = true;
        } else if (msg.action === 'resume') {
            fuelReplay.paused = false;
        } else if (msg.action === 'reset') {
            fuelReplay = { active: false, paused: false, tSec: 0, phase: 'idle', targetFuelL100: null, dfco: false };
        }
    } else if (msg.t === 'studio') {
        handleStudioAction(msg);
    }
});

const exitNow = () => process.exit(0);
process.on('disconnect', exitNow);
process.on('SIGTERM', exitNow);

const settingsFile = path.join(dataRoot, 'settings.json');
const hadSavedSettings = fs.existsSync(settingsFile);
studioOpen = true;
hu.start();
if (!hadSavedSettings) {
    applyBenchSetting('vehicle', 'ice');
    applyBenchSetting('unitSystem', 'metric');
    applyBenchSetting('demo', 'off');
    applyBenchSetting('hvSocGauge', false);
} else if (hu.settings.get('demo') !== 'off') {
    applyBenchSetting('demo', 'off');
}
publishSettings();
pushManualSignals(0.1);
publishTelemetrySnapshot();
benchLogger.info('Cockpit+ PC bench active (' + path.relative(process.cwd(), stageDir) + ')');
