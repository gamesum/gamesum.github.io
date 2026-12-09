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
exports.LOOKS = exports.PALETTE = exports.CLIENTS = exports.AUTH_CODE_TTL_MS = exports.ACCESS_TTL_S = void 0;
exports.redirectAllowed = redirectAllowed;
exports.issueAuthCode = issueAuthCode;
exports.exchangeAuthCode = exchangeAuthCode;
exports.refreshAccess = refreshAccess;
exports.verifyAccess = verifyAccess;
exports.revokeGrant = revokeGrant;
exports.grantIdOf = grantIdOf;
exports.rgbToHsv = rgbToHsv;
exports.hsvToRgb = hsvToRgb;
exports.snapToPalette = snapToPalette;
exports.colorLook = colorLook;
exports.lookById = lookById;
exports.lightState = lightState;
/**
 * Smart home core: OAuth codes and tokens for Alexa / Google account linking,
 * and the light model both platforms share. No secrets in this file: client
 * secrets are checked in ./index.ts, which passes the verified client id here.
 *
 * TOKENS. Every token is "<grantId>.<random 32 bytes, base64url>". Only the
 * SHA-256 of the random part is stored, in smartHomeGrants/{grantId}, so a
 * copy of the database does not give working tokens. Access tokens last one
 * hour; refresh tokens until the link is removed. A grant covers a list of
 * controllers at the pairing epoch they had when it was made: a controller
 * whose epoch has moved on ("Remove all phones", cloud control off) silently
 * drops out of every grant.
 */
const admin = __importStar(require("firebase-admin"));
const crypto = __importStar(require("crypto"));
const links_1 = require("./links");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planAllows } = require("../cloudPlanCheck");
const db = () => admin.firestore();
exports.ACCESS_TTL_S = 3600;
exports.AUTH_CODE_TTL_MS = 5 * 60 * 1000;
// Our own OAuth client ids (not secret). Shane enters these, and the matching
// secrets, in the Alexa and Google consoles (tools/smart-home/SETUP.md).
exports.CLIENTS = {
    "afterglo-alexa": "alexa",
    "afterglo-google": "google",
};
/** Redirect URIs the codes may go to: Amazon's and Google's only. */
function redirectAllowed(platform, uri) {
    if (platform === "alexa") {
        return /^https:\/\/(pitangui\.amazon\.com|layla\.amazon\.com|alexa\.amazon\.co\.jp)\/api\/skill\/link\/[A-Z0-9]{6,32}$/.test(uri);
    }
    return /^https:\/\/oauth-redirect(-sandbox)?\.googleusercontent\.com\/r\/[a-z0-9-]{4,40}$/.test(uri);
}
function rand() {
    return crypto.randomBytes(32).toString("base64url");
}
function sameHex(a, b) {
    if (typeof a !== "string" || a.length !== b.length)
        return false;
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
// ── OAuth ─────────────────────────────────────────────────────────────────────
async function issueAuthCode(devices, clientId, redirectUri) {
    const code = rand();
    const now = Date.now();
    await db().collection("smartHomeAuthCodes").doc((0, links_1.sha256)("ag-auth:" + code)).set({
        devices, clientId, redirectUri, used: false,
        expiresAtMs: now + exports.AUTH_CODE_TTL_MS,
        expireAt: admin.firestore.Timestamp.fromMillis(now + 24 * 3600 * 1000),
    });
    return code;
}
/** authorization_code grant. Null = invalid_grant. */
async function exchangeAuthCode(code, clientId, redirectUri) {
    if (!code || code.length > 64)
        return null;
    const ref = db().collection("smartHomeAuthCodes").doc((0, links_1.sha256)("ag-auth:" + code));
    const devices = await db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const d = snap.exists ? snap.data() : null;
        if (!d || d.used === true || Date.now() > d.expiresAtMs)
            return null;
        if (d.clientId !== clientId || d.redirectUri !== redirectUri)
            return null;
        tx.update(ref, { used: true });
        return d.devices;
    });
    if (!devices || !devices.length)
        return null;
    const grantId = crypto.randomBytes(16).toString("hex");
    const access = rand();
    const refresh = rand();
    const now = Date.now();
    await db().collection("smartHomeGrants").doc(grantId).set({
        platform: exports.CLIENTS[clientId],
        clientId,
        deviceIds: devices.map((x) => x.id),
        epochs: Object.fromEntries(devices.map((x) => [x.id, x.epoch])),
        accessHash: (0, links_1.sha256)(access),
        accessExpMs: now + exports.ACCESS_TTL_S * 1000,
        refreshHash: (0, links_1.sha256)(refresh),
        createdAtMs: now,
        lastUsedMs: now,
        revoked: false,
    });
    return {
        token_type: "Bearer",
        access_token: `${grantId}.${access}`,
        refresh_token: `${grantId}.${refresh}`,
        expires_in: exports.ACCESS_TTL_S,
    };
}
function splitToken(t) {
    const m = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/.exec(String(t || ""));
    return m ? { grantId: m[1], secret: m[2] } : null;
}
/** refresh_token grant. The refresh token itself stays the same. */
async function refreshAccess(refreshToken, clientId) {
    const p = splitToken(refreshToken);
    if (!p)
        return null;
    const ref = db().collection("smartHomeGrants").doc(p.grantId);
    const snap = await ref.get();
    const g = snap.exists ? snap.data() : null;
    if (!g || g.revoked === true || g.clientId !== clientId || !sameHex(g.refreshHash, (0, links_1.sha256)(p.secret)))
        return null;
    const access = rand();
    await ref.update({ accessHash: (0, links_1.sha256)(access), accessExpMs: Date.now() + exports.ACCESS_TTL_S * 1000 });
    return { token_type: "Bearer", access_token: `${p.grantId}.${access}`, expires_in: exports.ACCESS_TTL_S };
}
/** The grant behind an access token, with the controllers still covered.
 *  "expired" lets the platform refresh; null = not valid at all. */
async function verifyAccess(token) {
    const p = splitToken(token);
    if (!p)
        return null;
    const ref = db().collection("smartHomeGrants").doc(p.grantId);
    const snap = await ref.get();
    const g = snap.exists ? snap.data() : null;
    if (!g || g.revoked === true || !sameHex(g.accessHash, (0, links_1.sha256)(p.secret)))
        return null;
    if (Date.now() > g.accessExpMs)
        return "expired";
    const devices = [];
    for (const id of (g.deviceIds || [])) {
        const ds = await db().collection("supportDevices").doc(id).get();
        const d = ds.exists ? ds.data() : null;
        if (!d || d.blocked === true || d.cloudControl !== true)
            continue;
        if (!d.owners || !Object.keys(d.owners).length)
            continue;
        // Control from anywhere plan (inert until CLOUD_PLAN_ENFORCED=true).
        if (!planAllows(d))
            continue;
        if ((Number(d.pairEpoch) || 0) !== Number(g.epochs?.[id] ?? -1))
            continue;
        devices.push({ id, d });
    }
    if (Date.now() - (g.lastUsedMs || 0) > 3600000)
        await ref.update({ lastUsedMs: Date.now() });
    return { grantId: p.grantId, platform: g.platform === "google" ? "google" : "alexa", devices };
}
async function revokeGrant(grantId, by) {
    if (!/^[0-9a-f]{32}$/.test(grantId))
        return;
    await db().collection("smartHomeGrants").doc(grantId).set({ revoked: true, revokedAtMs: Date.now(), revokedBy: by }, { merge: true });
}
function grantIdOf(token) {
    const p = splitToken(token);
    return p ? p.grantId : null;
}
// ── The light model ───────────────────────────────────────────────────────────
// Approved colours (the app's kLedPalette): [screen] is what a person means by
// the colour, [led] is what the lights are sent. Dim white and the darkest
// tones are left out: a voice request for a colour wants it at full strength.
exports.PALETTE = [
    { name: "Red", led: "#ff0000", screen: "#ff0000" },
    { name: "Orange-red", led: "#ff2200", screen: "#ff4500" },
    { name: "Orange", led: "#ff4000", screen: "#ff8000" },
    { name: "Gold", led: "#ffa400", screen: "#ffd700" },
    { name: "Yellow", led: "#ffc800", screen: "#ffe100" },
    { name: "Lime", led: "#64ff00", screen: "#64ff00" },
    { name: "Green", led: "#00c800", screen: "#00c800" },
    { name: "Mint", led: "#00ff1c", screen: "#3cffa0" },
    { name: "Teal", led: "#00b4a0", screen: "#00b4a0" },
    { name: "Cyan", led: "#19c8d8", screen: "#19c8d8" },
    { name: "Sky blue", led: "#0080ff", screen: "#0080ff" },
    { name: "Blue", led: "#0028ff", screen: "#0028ff" },
    { name: "Purple", led: "#8000ff", screen: "#8000ff" },
    { name: "Violet", led: "#4b0082", screen: "#4b0082" },
    { name: "Magenta", led: "#ff00ff", screen: "#ff00ff" },
    { name: "Pink", led: "#ff1478", screen: "#ff1478" },
    { name: "Hot pink", led: "#ff0050", screen: "#ff0050" },
    { name: "Bright white", led: "#ffffff", screen: "#ffffff" },
    { name: "Warm white", led: "#ffdca3", screen: "#ffdca3" },
];
function hexToRgb(h) {
    const v = parseInt(h.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
function rgbToHsv(r, g, b) {
    const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255;
    const d = mx - mn;
    let h = 0;
    if (d > 0) {
        const R = r / 255, G = g / 255, B = b / 255;
        if (mx === R)
            h = 60 * (((G - B) / d) % 6);
        else if (mx === G)
            h = 60 * ((B - R) / d + 2);
        else
            h = 60 * ((R - G) / d + 4);
    }
    if (h < 0)
        h += 360;
    return [h, mx === 0 ? 0 : d / mx, mx];
}
function hsvToRgb(h, s, v) {
    const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
        : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
/** The approved colour nearest what was asked for (by hue for colours, warm or
 *  bright white for pale requests). */
function snapToPalette(r, g, b) {
    const [h, s] = rgbToHsv(r, g, b);
    const warm = exports.PALETTE.find((p) => p.name === "Warm white");
    const white = exports.PALETTE.find((p) => p.name === "Bright white");
    if (s < 0.25)
        return s > 0.08 && h >= 15 && h <= 60 ? warm : white;
    let best = exports.PALETTE[0];
    let bestD = Infinity;
    for (const p of exports.PALETTE) {
        const [ph, ps] = rgbToHsv(...hexToRgb(p.screen));
        if (ps < 0.25)
            continue;
        let dh = Math.abs(ph - h);
        if (dh > 180)
            dh = 360 - dh;
        const d = dh + Math.abs(ps - s) * 30;
        if (d < bestD) {
            bestD = d;
            best = p;
        }
    }
    return best;
}
/** A solid look in one approved colour, as the controller's preset body. */
function colorLook(p) {
    return {
        id: "color-" + p.name.toLowerCase().replace(/[^a-z]+/g, "-"),
        name: p.name, category: "custom", effect: 0, speed: 1, density: 4, colors: [p.led],
    };
}
/** Voice looks: built-in firmware presets (lib/agcore/agcore.cpp buildCurated),
 *  applied by id, with the names people say. Keep ids in step with the firmware. */
exports.LOOKS = [
    { id: "warm-white", names: ["Warm White", "White", "Normal"] },
    { id: "bright-white", names: ["Bright White", "Cool White"] },
    { id: "classic", names: ["Christmas", "Classic Christmas"] },
    { id: "candy-cane", names: ["Candy Cane"] },
    { id: "icicle", names: ["Icicle", "Snow"] },
    { id: "christmas-fade", names: ["Christmas Fade"] },
    { id: "hanukkah", names: ["Hanukkah"] },
    { id: "new-year", names: ["New Year", "New Years"] },
    { id: "valentine", names: ["Valentine", "Valentines"] },
    { id: "st-patrick", names: ["Saint Patrick", "St Patrick", "Saint Patricks"] },
    { id: "easter", names: ["Easter"] },
    { id: "patriot", names: ["Fourth of July", "Patriot", "Independence Day"] },
    { id: "halloween", names: ["Halloween"] },
    { id: "thanksgiving", names: ["Thanksgiving"] },
    { id: "birthday", names: ["Birthday", "Party"] },
    { id: "golden-glow", names: ["Golden Glow", "Gold"] },
    { id: "ocean", names: ["Ocean"] },
    { id: "aurora", names: ["Aurora", "Rainbow"] },
];
function lookById(id) {
    return exports.LOOKS.find((l) => l.id === id) || null;
}
/** The controller's last reported state, in the shape both platforms use. */
function lightState(d) {
    let st = {};
    try {
        st = JSON.parse(String(d.snapshot?.state || "{}")) || {};
    }
    catch (_) {
        st = {};
    }
    const activeId = typeof st.activeId === "string" ? st.activeId : "";
    const pal = activeId.startsWith("color-")
        ? exports.PALETTE.find((p) => "color-" + p.name.toLowerCase().replace(/[^a-z]+/g, "-") === activeId) || null
        : null;
    return {
        on: st.power === true,
        brightness: Number.isFinite(Number(st.brightness)) ? Math.max(0, Math.min(100, Number(st.brightness))) : 100,
        lookId: lookById(activeId) ? activeId : null,
        color: pal ? pal.screen : null,
    };
}
//# sourceMappingURL=core.js.map