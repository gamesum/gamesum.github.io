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
exports.houseFeatures = exports.HOUSES = exports.CONFIRM_MS = exports.BadInput = exports.DEFAULT_QUIET = exports.MAX_TEAMS = exports.SPORTS = exports.UNLIT = exports.LED_PALETTE = void 0;
exports.snapToPalette = snapToPalette;
exports.normalizeTeam = normalizeTeam;
exports.coarse = coarse;
exports.normalizeSettings = normalizeSettings;
exports.publicView = publicView;
exports.deviceView = deviceView;
exports.houseMinute = houseMinute;
exports.inQuietHours = inQuietHours;
exports.gamePattern = gamePattern;
exports.warningPattern = warningPattern;
exports.snowPattern = snowPattern;
exports.wantFor = wantFor;
exports.restoreBody = restoreBody;
exports.planLook = planLook;
exports.defined = defined;
exports.settleHouse = settleHouse;
exports.housesFor = housesFor;
/**
 * House features run by the server: GAME DAY (gameDay.ts) and WEATHER
 * (weather.ts). This file holds what both share:
 *
 *  - the settings endpoint the app calls (houseFeatures), owner-checked by
 *    houseAuth.verifyOwner (cloud control's pairing key) and inert unless
 *    cloud control is on;
 *  - the per-house document houseFeatures/{deviceId} (server-only, see
 *    firestore.rules);
 *  - the LOOK PLANNER: one "override" slot per house. When a feature wants a
 *    look, the current look is saved and the feature's look is sent; when no
 *    feature wants one any more, the saved look is put back. If the customer
 *    picks something else meanwhile, the override is dropped and their choice
 *    is left alone. Priority: severe-weather warning > game > snow.
 *
 * Rules every look change obeys:
 *  - Quiet hours (default 22:00-07:00 house time): no new looks and no
 *    flashes. Putting the old look back is always allowed.
 *  - By default lights that are off are never turned on. Game day has an
 *    option to allow it; weather never turns lights on.
 *  - Nothing at all is queued unless cloud control is on for the controller
 *    and its firmware runs typed commands (cloudFw).
 *
 * Firestore houseFeatures/{deviceId}:
 *   gameDay  {enabled, teams[], scoreFlash, onlyWhenOn, status, lastFlashAt}
 *   weather  {enabled, lat, lon, snow, alerts{tornado,thunderstorm,winterStorm},
 *             place{forecastHourly, gridKey, zones[]}, status{warning, snow}}
 *   quiet    {start, end}  minutes after midnight, house time
 *   utcOffsetMinutes      fallback clock when the controller has not reported one
 *   override              see Override below
 *   overrideActive        true while override is set (so ticks can query it)
 */
const admin = __importStar(require("firebase-admin"));
const https_1 = require("firebase-functions/v2/https");
const clientIp_1 = require("./clientIp");
const cloudCommands_1 = require("./cloudCommands");
const houseAuth_1 = require("./houseAuth");
const houseCommands_1 = require("./houseCommands");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { pokeDevice } = require("./rtdbChannel");
// ── Approved LED colours (app: kLedPalette in app/lib/data/device_api.dart) ──
exports.LED_PALETTE = [
    "#ff0000", "#a00000", "#ff2200", "#ff4000", "#ffa400", "#ffc800", "#8b220a",
    "#64ff00", "#00c800", "#002800", "#00ff1c", "#00b4a0", "#19c8d8", "#0080ff",
    "#0028ff", "#000096", "#8000ff", "#4b0082", "#ff00ff", "#ff1478", "#ff0050",
    "#ff8cc8", "#8cc8ff", "#ffe68c", "#8cffb4", "#c88cff", "#ffffff", "#ffdca3",
    "#606060",
];
/** A deliberate unlit gap, as the team presets use for black/silver teams. */
exports.UNLIT = "#000000";
/** The nearest approved colour (plain RGB distance); UNLIT stays UNLIT. */
function snapToPalette(hex) {
    const h = String(hex || "").trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(h))
        return null;
    if (h === exports.UNLIT || exports.LED_PALETTE.includes(h))
        return h;
    // Compare hue (each colour scaled to full strength) and brightness
    // separately: plain RGB distance sends dark screen colours (a team navy
    // like #0b162a) to whatever palette entry is darkest, deep green.
    const rgb = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
    const norm = (c) => {
        const m = Math.max(...c, 1);
        return { v: c.map((x) => (x * 255) / m), m };
    };
    const a = norm(rgb(h));
    let best = exports.LED_PALETTE[0];
    let bestD = Infinity;
    for (const p of exports.LED_PALETTE) {
        const q = norm(rgb(p));
        const d = (a.v[0] - q.v[0]) ** 2 + (a.v[1] - q.v[1]) ** 2 + (a.v[2] - q.v[2]) ** 2 + (a.m - q.m) ** 2;
        if (d < bestD) {
            bestD = d;
            best = p;
        }
    }
    return best;
}
// ── Settings ────────────────────────────────────────────────────────────────
exports.SPORTS = ["nfl", "nba", "mlb", "nhl", "mls", "nwsl", "college"];
exports.MAX_TEAMS = 3;
exports.DEFAULT_QUIET = { start: 22 * 60, end: 7 * 60 };
class BadInput extends Error {
}
exports.BadInput = BadInput;
function bool(v, dflt) {
    return typeof v === "boolean" ? v : dflt;
}
function minuteOfDay(v, dflt) {
    if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1440)
        return v;
    if (typeof v === "string") {
        const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
        if (m && +m[1] < 24 && +m[2] < 60)
            return +m[1] * 60 + +m[2];
    }
    return dflt;
}
function normalizeTeam(t) {
    const o = (t && typeof t === "object" ? t : {});
    const sport = String(o.sport || "");
    if (!exports.SPORTS.includes(sport))
        throw new BadInput("sport");
    const espnId = String(o.espnId || "");
    if (!/^\d{1,7}$/.test(espnId))
        throw new BadInput("espnId");
    const name = String(o.name || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40);
    const raw = Array.isArray(o.colors) ? o.colors.slice(0, 4) : [];
    const colors = raw.map((c) => snapToPalette(String(c))).filter((c) => !!c);
    if (!colors.some((c) => c !== exports.UNLIT))
        throw new BadInput("colors");
    return { sport, espnId, name, colors };
}
/** Round to ~1 km: the most the server ever keeps. */
function coarse(v) {
    return Math.round(v * 100) / 100;
}
/**
 * The settings part of a POST, merged over [prev]. Throws BadInput.
 * Returns the fields to write (status fields are left to the ticks).
 */
function normalizeSettings(input, prev) {
    const out = {};
    if (input.gameDay && typeof input.gameDay === "object") {
        const g = input.gameDay;
        const p = prev.gameDay || {};
        const teams = Array.isArray(g.teams) ? g.teams.slice(0, exports.MAX_TEAMS + 1).map(normalizeTeam) : (p.teams || []);
        if (teams.length > exports.MAX_TEAMS)
            throw new BadInput("teams");
        const seen = new Set(teams.map((t) => `${t.sport}:${t.espnId}`));
        if (seen.size !== teams.length)
            throw new BadInput("teams");
        out.gameDay = {
            enabled: bool(g.enabled, p.enabled ?? false),
            teams,
            scoreFlash: bool(g.scoreFlash, p.scoreFlash ?? true),
            onlyWhenOn: bool(g.onlyWhenOn, p.onlyWhenOn ?? true),
        };
        if (!out.gameDay.enabled || !out.gameDay.teams.length)
            out.gameDay.status = null;
    }
    if (input.weather && typeof input.weather === "object") {
        const w = input.weather;
        const p = prev.weather || {};
        const a = (w.alerts && typeof w.alerts === "object" ? w.alerts : {});
        const pa = p.alerts || {};
        out.weather = {
            enabled: bool(w.enabled, p.enabled ?? false),
            snow: bool(w.snow, p.snow ?? true),
            alerts: {
                tornado: bool(a.tornado, pa.tornado ?? true),
                thunderstorm: bool(a.thunderstorm, pa.thunderstorm ?? true),
                winterStorm: bool(a.winterStorm, pa.winterStorm ?? true),
            },
        };
        if (w.lat !== undefined || w.lon !== undefined) {
            const lat = Number(w.lat), lon = Number(w.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon))
                throw new BadInput("location");
            // api.weather.gov covers the US and its territories only.
            if (lat < 13 || lat > 72 || lon < -180 || lon > -60)
                throw new BadInput("us-only");
            const la = coarse(lat), lo = coarse(lon);
            out.weather.lat = la;
            out.weather.lon = lo;
            if (la !== p.lat || lo !== p.lon)
                out.weather.place = null;
        }
        if (out.weather.enabled && (out.weather.lat ?? p.lat) === undefined)
            throw new BadInput("location");
        if (!out.weather.enabled)
            out.weather.status = null;
    }
    if (input.quiet && typeof input.quiet === "object") {
        const q = input.quiet;
        const pq = prev.quiet || exports.DEFAULT_QUIET;
        out.quiet = { start: minuteOfDay(q.start, pq.start), end: minuteOfDay(q.end, pq.end) };
    }
    if (typeof input.utcOffsetMinutes === "number" && Number.isInteger(input.utcOffsetMinutes) &&
        Math.abs(input.utcOffsetMinutes) <= 14 * 60) {
        out.utcOffsetMinutes = input.utcOffsetMinutes;
    }
    return out;
}
/** What the app is shown: settings only, never internals or coordinates. */
function publicView(h) {
    const g = h.gameDay || {};
    const w = h.weather || {};
    const q = h.quiet || exports.DEFAULT_QUIET;
    const o = h.override && !h.override.dismissed ? h.override : null;
    return {
        gameDay: {
            enabled: g.enabled ?? false, teams: g.teams || [],
            scoreFlash: g.scoreFlash ?? true, onlyWhenOn: g.onlyWhenOn ?? true,
        },
        weather: {
            enabled: w.enabled ?? false, snow: w.snow ?? true,
            alerts: { tornado: true, thunderstorm: true, winterStorm: true, ...(w.alerts || {}) },
            hasLocation: typeof w.lat === "number",
        },
        quiet: { start: q.start, end: q.end },
        showing: o ? o.by : null,
    };
}
function parseField(v) {
    if (typeof v !== "string" || !v)
        return null;
    try {
        const j = JSON.parse(v);
        return j && typeof j === "object" && !Array.isArray(j) ? j : null;
    }
    catch (_) {
        return null;
    }
}
function tsMillis(v) {
    if (v && typeof v.toMillis === "function") {
        return v.toMillis();
    }
    return typeof v === "number" ? v : null;
}
function deviceView(d, nowMs) {
    const snap = (d && d.snapshot) || {};
    const st = parseField(snap.state) || {};
    const sched = parseField(snap.schedule) || {};
    const lastSeenMs = tsMillis(d && d.lastSeen);
    let localMinute = null;
    const m = typeof sched.time === "string" ? /^(\d{2}):(\d{2})$/.exec(sched.time) : null;
    if (m && sched.clockSynced !== false && lastSeenMs !== null) {
        const elapsed = Math.max(0, Math.round((nowMs - lastSeenMs) / 60000));
        if (elapsed < 24 * 60)
            localMinute = (+m[1] * 60 + +m[2] + elapsed) % 1440;
    }
    return {
        lightsOn: typeof st.power === "boolean" ? st.power : null,
        activeKind: typeof st.activeKind === "string" ? st.activeKind : "",
        activeId: typeof st.activeId === "string" ? st.activeId : "",
        inline: parseField(snap.inline),
        lastSeenMs,
        stateAtMs: d && typeof d.stateAtMs === "number" ? d.stateAtMs : null,
        fw: String((d && d.fw) || ""),
        localMinute,
    };
}
function houseMinute(h, dev, nowMs) {
    if (dev.localMinute !== null)
        return dev.localMinute;
    if (typeof h.utcOffsetMinutes !== "number")
        return null;
    const utc = Math.floor(nowMs / 60000) % 1440;
    return (((utc + h.utcOffsetMinutes) % 1440) + 1440) % 1440;
}
/** Inside quiet hours. Unknown house time counts as quiet: never surprise anyone. */
function inQuietHours(minute, quiet) {
    if (quiet.start === quiet.end)
        return false;
    if (minute === null)
        return true;
    return quiet.start < quiet.end
        ? minute >= quiet.start && minute < quiet.end
        : minute >= quiet.start || minute < quiet.end;
}
/** Firmware that draws the Snow effect (app: Effects.newEffectsFw). */
const NEW_EFFECTS_FW = [1, 8, 7];
function fwAtLeast(fw, min) {
    const a = (fw.match(/\d+/g) || []).map(Number);
    if (!a.length)
        return false;
    for (let i = 0; i < 3; i++) {
        const x = a[i] || 0, y = min[i] || 0;
        if (x !== y)
            return x > y;
    }
    return true;
}
function gamePattern(s) {
    return {
        id: `gameday-${s.sport}-${s.espnId}`,
        name: "Game day",
        description: s.name ? `${s.name} game` : "Game day",
        category: "sports",
        effect: 1, // chase, as the team presets
        speed: 0.7,
        density: 5,
        colors: s.colors,
    };
}
function warningPattern() {
    return {
        id: "weather-warning",
        name: "Weather warning",
        description: "Slow red and amber pulse",
        category: "other",
        effect: 4, // breathe
        speed: 0.4,
        density: 5,
        colors: ["#ff0000", "#ff4000"],
    };
}
function snowPattern(fw) {
    return {
        id: "weather-snow",
        name: "Snow",
        description: "Falling snow",
        category: "other",
        effect: fwAtLeast(fw, NEW_EFFECTS_FW) ? 18 : 2, // snow, else twinkle
        speed: 0.6,
        density: 5,
        colors: ["#ffffff", "#8cc8ff"],
    };
}
/** The look this house should show now, from both features' stored status. */
function wantFor(h, dev) {
    const w = h.weather || {};
    const g = h.gameDay || {};
    const warn = w.enabled ? w.status?.warning : null;
    if (warn && (w.alerts?.[warn.kind] ?? true)) {
        return { by: "warning", key: `warn:${warn.kind}`, pattern: warningPattern() };
    }
    if (g.enabled && g.status)
        return { by: "game", key: g.status.key, pattern: gamePattern(g.status) };
    if (w.enabled && (w.snow ?? true) && w.status?.snow) {
        return { by: "snow", key: "snow", pattern: snowPattern(dev.fw) };
    }
    return null;
}
const OWN_LOOK = /^(gameday-|weather-)/;
/** After this, a look of ours that the controller does not show was changed by the customer. */
exports.CONFIRM_MS = 5 * 60 * 1000;
/** The keys a typed preset command carries (deviceSupport.js typedBody). */
const PRESET_KEYS = ["id", "name", "description", "category", "subcategory", "effect", "speed", "density",
    "colors", "colorCounts", "perLed"];
function validPreset(b) {
    try {
        (0, cloudCommands_1.checkTypedBody)("preset", b);
        return true;
    }
    catch (_) {
        return false;
    }
}
function restoreBody(saved) {
    if (saved.activeId && !OWN_LOOK.test(saved.activeId)) {
        if (saved.activeKind === "preset" || saved.activeKind === "pattern") {
            const b = { id: saved.activeId };
            if (validPreset(b))
                return b;
        }
        if (saved.activeKind === "inline" && saved.inline && "effect" in saved.inline) {
            const b = {};
            for (const k of PRESET_KEYS)
                if (k in saved.inline)
                    b[k] = saved.inline[k];
            b.id = saved.activeId;
            if (validPreset(b))
                return b;
        }
    }
    // An app look the controller has not reported in full (firmware before the
    // check-in carries the inline pattern), or no look known: warm white, the
    // controller's own default.
    return { id: "warm-white" };
}
function lookGone(o, dev) {
    const seen = Math.max(dev.lastSeenMs ?? -1, dev.stateAtMs ?? -1);
    if (seen < 0 || seen < o.appliedAt + exports.CONFIRM_MS)
        return false;
    return !(dev.activeKind === "inline" && dev.activeId === o.lookId);
}
/** Pure: what to send and what the override slot becomes. */
function planLook(p) {
    const { want, dev, nowMs } = p;
    let o = p.override;
    if (o && !o.dismissed && lookGone(o, dev))
        o = { ...o, dismissed: true };
    if (want) {
        if (o && o.key === want.key)
            return { commands: [], override: o };
        if (p.quiet)
            return { commands: [], override: o };
        const on = dev.lightsOn === true;
        if (!on && !p.allowTurnOn)
            return { commands: [], override: o };
        const keep = o && !o.dismissed;
        const saved = keep ? o.saved : {
            power: dev.lightsOn, activeKind: dev.activeKind, activeId: dev.activeId, inline: dev.inline,
        };
        return {
            commands: [{ type: "preset", body: want.pattern }],
            override: {
                by: want.by, key: want.key, lookId: want.pattern.id, saved,
                appliedAt: nowMs, turnedOn: keep ? o.turnedOn : !on,
            },
        };
    }
    if (!o)
        return { commands: [], override: null };
    if (o.dismissed)
        return { commands: [], override: null };
    const restore = { type: "preset", body: restoreBody(o.saved) };
    // presets/apply always switches the lights on, so lights that should end up
    // off get a power off right after the restore. Both are typed commands with
    // createdAtMs (queued as nowMs, nowMs+1), handed out oldest first and run
    // in order, so the power off never lands before the restore.
    const powerOff = dev.lightsOn === false || (o.turnedOn && o.saved.power === false);
    if (powerOff)
        return { commands: [restore, { type: "state", body: { power: false } }], override: null };
    return { commands: [restore], override: null };
}
// ── Applying a plan to one house (transaction) ──────────────────────────────
const db = () => admin.firestore();
exports.HOUSES = "houseFeatures";
/** Drops undefined values (Firestore refuses them) inside plain objects and arrays. */
function defined(v) {
    if (Array.isArray(v))
        return v.map(defined);
    if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
        const out = {};
        for (const [k, x] of Object.entries(v))
            if (x !== undefined)
                out[k] = defined(x);
        return out;
    }
    return v;
}
function merge(a, b) {
    const out = { ...a, ...b };
    if (b.gameDay)
        out.gameDay = { ...(a.gameDay || {}), ...b.gameDay };
    if (b.weather)
        out.weather = { ...(a.weather || {}), ...b.weather };
    for (const k of Object.keys(out))
        if (out[k] === undefined)
            delete out[k];
    return out;
}
/** Writes the feature's status, plans the look and queues any commands, atomically. */
async function settleHouse(args) {
    const ref = db().collection(exports.HOUSES).doc(args.deviceId);
    const devRef = db().collection("supportDevices").doc(args.deviceId);
    const queued = await db().runTransaction(async (tx) => {
        const [hs, ds] = await Promise.all([tx.get(ref), tx.get(devRef)]);
        if (!hs.exists)
            return 0;
        const prev = hs.data();
        let h = merge(prev, args.patch(prev));
        const device = ds.exists ? ds.data() : undefined;
        const dev = deviceView(device, args.nowMs);
        if (!(0, houseAuth_1.cloudControlEnabled)(device)) {
            // Inert: keep the status current but never send anything.
            tx.set(ref, defined({ ...h, override: null, overrideActive: false }), { merge: false });
            return 0;
        }
        const o = h.override || null;
        const quiet = inQuietHours(houseMinute(h, dev, args.nowMs), h.quiet || exports.DEFAULT_QUIET);
        const want = wantFor(h, dev);
        const plan = planLook({
            override: o, want, dev, nowMs: args.nowMs, quiet,
            allowTurnOn: want?.by === "game" && h.gameDay?.onlyWhenOn === false,
        });
        const commands = [...plan.commands];
        if (args.extra) {
            const ex = args.extra(h, dev, plan, quiet);
            commands.push(...ex.commands);
            if (ex.patch)
                h = merge(h, ex.patch);
        }
        // All reads are done above: queueing only writes.
        await (0, houseCommands_1.queueInTx)(tx, args.deviceId, commands, args.source, args.nowMs);
        const override = plan.override;
        const next = { ...h, override, overrideActive: !!override };
        // Nothing changed (say, waiting for the lights to come on): no write.
        if (!commands.length && JSON.stringify(next) === JSON.stringify({ ...prev, override: prev.override ?? null,
            overrideActive: !!prev.override }))
            return 0;
        tx.set(ref, defined(next), { merge: false });
        return commands.length;
    });
    // Queued inside the transaction: poke the fast channel once it committed.
    if (queued > 0)
        await pokeDevice(args.deviceId);
    return queued;
}
/** Houses a tick must look at: those with the feature on, plus any with a look to undo. */
async function housesFor(feature) {
    const col = db().collection(exports.HOUSES);
    const [on, active] = await Promise.all([
        col.where(`${feature}.enabled`, "==", true).get(),
        col.where("overrideActive", "==", true).get(),
    ]);
    const out = new Map();
    for (const s of [...on.docs, ...active.docs])
        out.set(s.id, s.data());
    return out;
}
// ── Settings endpoint ───────────────────────────────────────────────────────
// GET  ?deviceId=<12 hex>               -> publicView
// POST {deviceId, gameDay?, weather?, quiet?, utcOffsetMinutes?} -> publicView
// Header X-AG-Owner: <deviceId>.<pairing key>[,...], as cloud control sends it.
exports.houseFeatures = (0, https_1.onRequest)({ region: "us-central1", memory: "256MiB", maxInstances: 5, timeoutSeconds: 20, cors: false }, async (req, res) => {
    try {
        if (req.method !== "GET" && req.method !== "POST") {
            res.status(405).json({ error: "method" });
            return;
        }
        if ((req.rawBody?.length || 0) > 8 * 1024) {
            res.status(413).json({ error: "too large" });
            return;
        }
        const owner = await (0, houseAuth_1.verifyOwner)(req);
        if (!owner) {
            // Bounded per IP like cloud control's own app routes.
            const ip = (0, clientIp_1.trustedClientIp)(req);
            if (!(await (0, cloudCommands_1.rateHit)("owner-fail:" + ip, 300, 3600000))) {
                res.status(429).json({ error: "slow down" });
                return;
            }
            res.status(403).json({ error: "cloud control is off for this controller" });
            return;
        }
        const ref = db().collection(exports.HOUSES).doc(owner.deviceId);
        if (req.method === "GET") {
            const s = await ref.get();
            res.status(200).json(publicView(s.exists ? s.data() : {}));
            return;
        }
        const body = (req.body && typeof req.body === "object" ? req.body : {});
        let view = {};
        let gone = false;
        await db().runTransaction(async (tx) => {
            // Re-check the pairing inside the transaction: a "Remove all phones"
            // check-in racing this write must win, so a removed phone's settings
            // never survive for the next owner.
            const devSnap = await tx.get(db().collection("supportDevices").doc(owner.deviceId));
            const dev = devSnap.exists ? devSnap.data() : null;
            if (!dev || dev.houseCleared === true || !(0, houseAuth_1.cloudControlEnabled)(dev) ||
                !Object.prototype.hasOwnProperty.call(dev.owners || {}, owner.phone)) {
                gone = true;
                return;
            }
            const s = await tx.get(ref);
            const prev = (s.exists ? s.data() : {});
            const next = normalizeSettings(body, prev);
            const merged = merge({ ...prev, deviceId: owner.deviceId }, next);
            tx.set(ref, defined({ ...merged, override: merged.override ?? null, overrideActive: !!merged.override,
                updatedAt: admin.firestore.FieldValue.serverTimestamp() }), { merge: false });
            view = publicView(merged);
        });
        if (gone) {
            res.status(403).json({ error: "cloud control is off for this controller" });
            return;
        }
        // A changed team list takes effect at the next minute, not at the next
        // scheduled scoreboard check.
        if (body.gameDay) {
            await db().collection("gameDayMeta").doc("state").set({ nextCheckAt: 0 }, { merge: true });
        }
        res.status(200).json(view);
    }
    catch (e) {
        if (e instanceof BadInput) {
            const msg = e.message === "us-only" ? "Weather works for US addresses only." : `Check ${e.message}.`;
            res.status(400).json({ error: msg });
            return;
        }
        console.error("houseFeatures failed", String(e?.message).slice(0, 200));
        res.status(500).json({ error: "server" });
    }
});
//# sourceMappingURL=houseFeatures.js.map