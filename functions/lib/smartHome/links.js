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
exports.LINK_CODE = exports.LINK_CODE_TTL_MS = void 0;
exports.smartHomeEnabled = smartHomeEnabled;
exports.sha256 = sha256;
exports.newLinkCode = newLinkCode;
exports.normalizeLinkCode = normalizeLinkCode;
exports.createLinkCode = createLinkCode;
exports.consumeLinkCode = consumeLinkCode;
exports.listLinks = listLinks;
exports.revokeLink = revokeLink;
/**
 * Alexa / Google Home account linking: the parts with NO secrets, used by the
 * app endpoints in cloudCommands.ts (link code, list, remove) and by the
 * authorize step in ./index.ts.
 *
 * There are no customer accounts. Linking works like this:
 *   1. In the app (paired with the controller, see cloudCommands.ts), the
 *      customer taps "Get link code". The server makes a 6-character code,
 *      valid 10 minutes, single use, for every controller that phone holds a
 *      valid pairing key for. Only the code's SHA-256 is stored.
 *   2. Alexa / Google opens afterglolighting.org/link.html; the customer types
 *      the code; the server swaps it for an OAuth authorization code bound to
 *      that client and redirect URI (./core.ts), then for tokens.
 *   3. A link (an OAuth "grant") covers those controllers at their current
 *      pairing epoch. "Remove all phones" or turning cloud control off on the
 *      controller changes the epoch, which ends every link for it. The app can
 *      also remove one link (Remove), as can the customer in Alexa / Google.
 *
 * Enabled only when the functions environment has AG_SMART_HOME=1 (see
 * tools/smart-home/SETUP.md); until then the app does not show the card.
 */
const admin = __importStar(require("firebase-admin"));
const crypto = __importStar(require("crypto"));
const db = () => admin.firestore();
exports.LINK_CODE_TTL_MS = 10 * 60 * 1000;
// No 0/O, 1/I/L: read aloud and typed by people of every age.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
exports.LINK_CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
function smartHomeEnabled() {
    return process.env.AG_SMART_HOME === "1";
}
function sha256(s) {
    return crypto.createHash("sha256").update(s).digest("hex");
}
function newLinkCode() {
    let out = "";
    while (out.length < 6) {
        const b = crypto.randomBytes(1)[0];
        // Rejection sampling: no modulo bias.
        if (b < 256 - (256 % ALPHABET.length))
            out += ALPHABET[b % ALPHABET.length];
    }
    return out;
}
/** "ab3-k9q" / "AB3K9Q " -> "AB3K9Q", or "" if it cannot be a code. */
function normalizeLinkCode(s) {
    const c = String(s || "").toUpperCase().replace(/[\s-]/g, "");
    return exports.LINK_CODE.test(c) ? c : "";
}
async function createLinkCode(devices) {
    const code = newLinkCode();
    const now = Date.now();
    await db().collection("smartHomeLinkCodes").doc(sha256("ag-link:" + code)).set({
        devices: devices.slice(0, 8),
        createdAtMs: now,
        expiresAtMs: now + exports.LINK_CODE_TTL_MS,
        used: false,
        // Firestore TTL policy on smartHomeLinkCodes.expireAt deletes it later.
        expireAt: admin.firestore.Timestamp.fromMillis(now + 24 * 3600 * 1000),
    });
    return { code, expiresInS: exports.LINK_CODE_TTL_MS / 1000 };
}
/** Use a link code once. The controllers it covers, or null. */
async function consumeLinkCode(raw) {
    const code = normalizeLinkCode(raw);
    if (!code)
        return null;
    const ref = db().collection("smartHomeLinkCodes").doc(sha256("ag-link:" + code));
    return db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const d = snap.exists ? snap.data() : null;
        if (!d || d.used === true || Date.now() > d.expiresAtMs)
            return null;
        tx.update(ref, { used: true, usedAtMs: Date.now() });
        return Array.isArray(d.devices) ? d.devices : [];
    });
}
async function listLinks(ids) {
    if (!ids.length)
        return [];
    const snap = await db().collection("smartHomeGrants")
        .where("deviceIds", "array-contains-any", ids.slice(0, 10)).limit(50).get();
    return snap.docs
        .filter((g) => g.data().revoked !== true)
        .map((g) => ({
        link: g.id,
        platform: g.data().platform === "google" ? "google" : "alexa",
        createdAtMs: g.data().createdAtMs || null,
        lastUsedMs: g.data().lastUsedMs || null,
    }));
}
/** Revoke one link, if it covers one of [ids] (the caller's controllers). */
async function revokeLink(grantId, ids) {
    if (!/^[0-9a-f]{32}$/.test(grantId))
        return false;
    const ref = db().collection("smartHomeGrants").doc(grantId);
    const snap = await ref.get();
    const d = snap.exists ? snap.data() : null;
    if (!d || !Array.isArray(d.deviceIds) || !d.deviceIds.some((x) => ids.includes(x)))
        return false;
    await ref.update({ revoked: true, revokedAtMs: Date.now(), revokedBy: "app" });
    return true;
}
//# sourceMappingURL=links.js.map