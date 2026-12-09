"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.weatherTick = exports.ALERT_EVENTS = void 0;
exports.alertsUrl = alertsUrl;
exports.parseAlerts = parseAlerts;
exports.alertForHouse = alertForHouse;
exports.isSnowingNow = isSnowingNow;
exports.placeFromPoints = placeFromPoints;
exports.runWeather = runWeather;
/**
 * WEATHER. Houses that switch on "React to weather" show falling snow while
 * it snows, and a slow red/amber pulse during a tornado, severe thunderstorm
 * or winter storm WARNING for their area (each can be switched off). When the
 * weather passes, the house goes back to its own look. Off by default.
 *
 * Source: the free US National Weather Service API (api.weather.gov, no key;
 * NWS asks for a User-Agent that names the app). Per 10-minute check:
 *  - ONE nationwide request for active warnings of those kinds, matched to
 *    each house by its forecast zone and county codes;
 *  - one hourly forecast per NWS grid square that has a house wanting snow,
 *    cached 30 minutes in nwsCache/{grid} and shared by every house in it.
 * The house's coarse location (2 decimals, ~1 km) is turned into its grid
 * square and zone codes once, then kept.
 */
const admin = __importStar(require("firebase-admin"));
const scheduler_1 = require("firebase-functions/v2/scheduler");
const houseFeatures_1 = require("./houseFeatures");
const gameDay_1 = require("./gameDay");
const NWS = "https://api.weather.gov";
/** NWS event names -> the switch that covers them. Advisories and watches are ignored. */
exports.ALERT_EVENTS = {
    "Tornado Warning": "tornado",
    "Severe Thunderstorm Warning": "thunderstorm",
    "Winter Storm Warning": "winterStorm",
    "Blizzard Warning": "winterStorm",
    "Ice Storm Warning": "winterStorm",
};
const KIND_ORDER = ["tornado", "thunderstorm", "winterStorm"];
function alertsUrl() {
    const events = Object.keys(exports.ALERT_EVENTS).map(encodeURIComponent).join(",");
    return `${NWS}/alerts/active?status=actual&message_type=alert,update&event=${events}`;
}
/** Pure: the warnings in an /alerts/active response that are in force now. */
function parseAlerts(json, nowMs) {
    const feats = json?.features;
    if (!Array.isArray(feats))
        return [];
    const out = [];
    for (const f of feats) {
        const p = f?.properties || {};
        const kind = exports.ALERT_EVENTS[String(p.event || "")];
        if (!kind)
            continue;
        if (String(p.status || "Actual") !== "Actual")
            continue;
        if (String(p.messageType || "") === "Cancel")
            continue;
        const endStr = p.ends || p.expires;
        const ends = endStr ? Date.parse(String(endStr)) : NaN;
        if (Number.isFinite(ends) && ends <= nowMs)
            continue;
        const onset = p.onset ? Date.parse(String(p.onset)) : NaN;
        if (Number.isFinite(onset) && onset > nowMs)
            continue; // not started yet
        const ugc = Array.isArray(p.geocode?.UGC) ? p.geocode.UGC.map(String) : [];
        if (!ugc.length)
            continue;
        out.push({ id: String(p.id || f.id || ""), kind, ugc, ends: Number.isFinite(ends) ? ends : null });
    }
    return out;
}
/** Pure: the warning to show for a house in [zones], strongest kind first. */
function alertForHouse(alerts, zones, enabled) {
    if (!zones.length)
        return null;
    const here = alerts.filter((a) => (enabled[a.kind] ?? true) && a.ugc.some((z) => zones.includes(z)));
    for (const kind of KIND_ORDER) {
        const hit = here.filter((a) => a.kind === kind);
        if (hit.length) {
            const ends = hit.some((a) => a.ends === null) ? null : Math.max(...hit.map((a) => a.ends));
            return { kind, key: `warn:${kind}`, ends };
        }
    }
    return null;
}
const SNOW = /\b(snow|flurries|blizzard|sleet)\b/i;
/**
 * Pure: snowing now, by the hourly forecast's current hour. "Chance" and
 * "Slight Chance" do not count, and neither does anything under 50%
 * precipitation when the forecast gives a number.
 */
function isSnowingNow(json, nowMs) {
    const periods = json?.properties?.periods;
    if (!Array.isArray(periods))
        return false;
    for (const per of periods) {
        const a = Date.parse(String(per?.startTime || "")), b = Date.parse(String(per?.endTime || ""));
        if (!(a <= nowMs && nowMs < b))
            continue;
        const text = String(per.shortForecast || "");
        if (!SNOW.test(text) || /\bchance\b/i.test(text))
            return false;
        const pop = per.probabilityOfPrecipitation?.value;
        return typeof pop === "number" ? pop >= 50 : true;
    }
    return false;
}
/** Pure: grid square and zone codes from a /points response. */
function placeFromPoints(json) {
    const p = json?.properties;
    if (!p)
        return null;
    const hourly = String(p.forecastHourly || "");
    if (!hourly.startsWith(`${NWS}/gridpoints/`))
        return null;
    const code = (u) => {
        const m = /\/zones\/[a-z]+\/([A-Z]{2}[CZ]\d{3})$/.exec(String(u || ""));
        return m ? m[1] : null;
    };
    const zones = [code(p.forecastZone), code(p.county)].filter((z) => !!z);
    const gridKey = `${p.gridId}_${p.gridX}_${p.gridY}`.replace(/[^A-Za-z0-9_]/g, "");
    return { forecastHourly: hourly, gridKey, zones };
}
async function nwsJson(url) {
    try {
        const r = await fetch(url, {
            headers: { "User-Agent": gameDay_1.USER_AGENT, Accept: "application/geo+json" },
            signal: AbortSignal.timeout(10000),
        });
        if (!r.ok) {
            console.warn(`weather: ${r.status} from ${url}`);
            return null;
        }
        return await r.json();
    }
    catch (e) {
        console.warn("weather: fetch failed", url, String(e?.message).slice(0, 120));
        return null;
    }
}
const SNOW_CACHE_MS = 30 * 60 * 1000;
async function runWeather(nowMs) {
    const db = admin.firestore();
    const houses = await (0, houseFeatures_1.housesFor)("weather");
    if (!houses.size)
        return;
    const on = [...houses.values()].filter((h) => h.weather?.enabled);
    const wantsAlerts = on.some((h) => Object.values({ tornado: true, thunderstorm: true, winterStorm: true,
        ...(h.weather?.alerts || {}) }).some(Boolean));
    const alertsJson = wantsAlerts ? await nwsJson(alertsUrl()) : null;
    const alerts = alertsJson ? parseAlerts(alertsJson, nowMs) : null; // null = unknown, keep status
    // Places for houses that do not have one yet, one request per location.
    const places = new Map();
    for (const h of on) {
        const w = h.weather;
        if (w.place || typeof w.lat !== "number" || typeof w.lon !== "number")
            continue;
        const k = `${w.lat},${w.lon}`;
        if (!places.has(k))
            places.set(k, placeFromPoints(await nwsJson(`${NWS}/points/${k}`)));
    }
    const placeOf = (h) => {
        const w = h.weather || {};
        return w.place || places.get(`${w.lat},${w.lon}`) || null;
    };
    // Snow per grid square, cached.
    const snowByGrid = new Map();
    const grids = new Map();
    for (const h of on) {
        const pl = placeOf(h);
        if (pl && (h.weather.snow ?? true))
            grids.set(pl.gridKey, pl.forecastHourly);
    }
    const cacheWrites = db.batch();
    let cacheDirty = false;
    for (const [gridKey, url] of grids) {
        const ref = db.collection("nwsCache").doc(gridKey);
        const c = await ref.get();
        const cd = c.exists ? c.data() : null;
        if (cd && typeof cd.snow === "boolean" && nowMs - (cd.fetchedAt || 0) < SNOW_CACHE_MS) {
            snowByGrid.set(gridKey, cd.snow);
            continue;
        }
        const j = await nwsJson(url);
        const snow = j === null ? null : isSnowingNow(j, nowMs);
        snowByGrid.set(gridKey, snow);
        if (snow !== null) {
            cacheWrites.set(ref, { snow, fetchedAt: nowMs });
            cacheDirty = true;
        }
    }
    if (cacheDirty)
        await cacheWrites.commit();
    for (const [deviceId, h] of houses) {
        const w = h.weather || {};
        const pl = w.enabled ? placeOf(h) : null;
        const prevStatus = w.status ?? null;
        let status = null;
        if (w.enabled && pl) {
            const warning = alerts === null ? (prevStatus?.warning ?? null) : alertForHouse(alerts, pl.zones, w.alerts || {});
            const s = snowByGrid.get(pl.gridKey);
            status = { warning, snow: (w.snow ?? true) && (s === null || s === undefined ? !!prevStatus?.snow : s) };
        }
        const placeChanged = !!pl && !w.place;
        const hNext = { ...h, weather: { ...w, status } };
        const want = (0, houseFeatures_1.wantFor)(hNext, (0, houseFeatures_1.deviceView)(null, nowMs));
        const o = h.override || null;
        const needs = placeChanged || JSON.stringify(prevStatus) !== JSON.stringify(status) ||
            o?.phase === "restoring" || (want ? !o || o.key !== want.key : !!o);
        if (!needs)
            continue;
        try {
            await (0, houseFeatures_1.settleHouse)({
                deviceId, source: "weather", nowMs,
                patch: (cur) => ({ weather: { ...(cur.weather || {}), status, ...(placeChanged ? { place: pl } : {}) } }),
            });
        }
        catch (e) {
            console.error("weather: house failed", deviceId, String(e?.message).slice(0, 160));
        }
    }
}
exports.weatherTick = (0, scheduler_1.onSchedule)({ schedule: "every 10 minutes", region: "us-central1", memory: "256MiB", timeoutSeconds: 120, maxInstances: 1 }, async () => { await runWeather(Date.now()); });
//# sourceMappingURL=weather.js.map