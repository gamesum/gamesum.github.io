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
exports.MAX_LIVE = exports.sha256 = exports.HttpError = exports.REPORT_HIDE_AT = exports.APPLIES = exports.REPORTS = exports.INSTALLS = exports.REVIEWS = exports.ITEMS = exports.db = void 0;
exports.reviewIdFor = reviewIdFor;
exports.ipKey = ipKey;
exports.clientIp = clientIp;
exports.parseInstallHeader = parseInstallHeader;
exports.optionalInstall = optionalInstall;
exports.requireInstall = requireInstall;
exports.isBanned = isBanned;
exports.assertNotBanned = assertNotBanned;
exports.derived = derived;
exports.publicItem = publicItem;
exports.publicReview = publicReview;
exports.recomputeItem = recomputeItem;
exports.liveItems = liveItems;
exports.invalidateCache = invalidateCache;
/**
 * Shared Firestore helpers for the community library.
 *
 * Collections (all server-only; firestore.rules denies client access):
 *   communityInstalls/{installId}  tokenHash, name, banned, bannedReason, bannedUntil
 *   communityItems/{id}            the posts (status live | hidden | removed)
 *   communityReviews/{rid}         one per install per item; rid = hash(item, install)
 *   communityReports/{hash}        one per reporter per target
 *   communityApplies/{...}         "used it" dedupe, one per install per item per day
 *   communityLimits/{...}          daily counters (limits.ts)
 */
const admin = __importStar(require("firebase-admin"));
const crypto = __importStar(require("crypto"));
const score_1 = require("./score");
const db = () => admin.firestore();
exports.db = db;
exports.ITEMS = "communityItems";
exports.REVIEWS = "communityReviews";
exports.INSTALLS = "communityInstalls";
exports.REPORTS = "communityReports";
exports.APPLIES = "communityApplies";
exports.REPORT_HIDE_AT = 3;
class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
exports.HttpError = HttpError;
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
exports.sha256 = sha256;
function reviewIdFor(itemId, installId) {
    return (0, exports.sha256)(`review|${itemId}|${installId}`).slice(0, 24);
}
function ipKey(ip) {
    return "ip_" + (0, exports.sha256)("community-ip|" + ip).slice(0, 24);
}
function clientIp(req) {
    return String(req.headers?.["x-forwarded-for"] || req.ip || "unknown").split(",")[0].trim();
}
const INSTALL_ID = /^[0-9a-f]{32}$/;
const TOKEN = /^[0-9a-f]{64}$/;
/** Parse "X-AG-Install: <installId>.<token>". Null when absent or malformed. */
function parseInstallHeader(value) {
    const v = String(value || "").trim();
    const dot = v.indexOf(".");
    if (dot < 0)
        return null;
    const installId = v.slice(0, dot), token = v.slice(dot + 1);
    if (!INSTALL_ID.test(installId) || !TOKEN.test(token))
        return null;
    return { installId, token };
}
/** The verified caller, or null when there is no valid header. */
async function optionalInstall(req) {
    const h = parseInstallHeader(req.headers?.["x-ag-install"]);
    if (!h)
        return null;
    const snap = await (0, exports.db)().collection(exports.INSTALLS).doc(h.installId).get();
    if (!snap.exists)
        return null;
    const d = snap.data() || {};
    const want = Buffer.from(String(d.tokenHash || ""), "hex");
    const got = Buffer.from((0, exports.sha256)(h.token), "hex");
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got))
        return null;
    return {
        id: h.installId, name: String(d.name || ""), banned: d.banned === true,
        bannedReason: d.bannedReason || "", bannedUntil: typeof d.bannedUntil === "number" ? d.bannedUntil : null,
    };
}
async function requireInstall(req) {
    const me = await optionalInstall(req);
    if (!me)
        throw new HttpError(401, "Please open the community again to sign in.");
    return me;
}
function isBanned(me, now = Date.now()) {
    if (!me.banned)
        return false;
    return !me.bannedUntil || me.bannedUntil > now;
}
function assertNotBanned(me) {
    if (!isBanned(me))
        return;
    const until = me.bannedUntil
        ? ` until ${new Date(me.bannedUntil).toISOString().slice(0, 10)}`
        : "";
    throw new HttpError(403, `Your community access is paused${until}. See the community guidelines to appeal.`);
}
// ── Items ───────────────────────────────────────────────────────────────────
/** Fields derived from counts — written whenever counts change. */
function derived(d, now = Date.now()) {
    const input = {
        ratingSum: Number(d.ratingSum) || 0,
        ratingCount: Number(d.ratingCount) || 0,
        reviewCount: Number(d.reviewCount) || 0,
        applyCount: Number(d.applyCount) || 0,
        createdAt: Number(d.createdAt) || now,
        aiRank: Number(d.aiRank) || 0,
    };
    return { score: (0, score_1.computeScore)(input, now), ratingAvg: (0, score_1.ratingAvg)(input.ratingSum, input.ratingCount) };
}
/** Item as the public API returns it (contract "Item"). */
function publicItem(id, d, viewer) {
    const out = {
        id,
        title: d.title || "",
        description: d.description || "",
        category: d.category || "other",
        kind: d.kind === "sequence" ? "sequence" : "look",
        look: d.look || null,
        authorName: d.authorName || "",
        createdAt: Number(d.createdAt) || 0,
        ratingAvg: (0, score_1.ratingAvg)(Number(d.ratingSum) || 0, Number(d.ratingCount) || 0),
        ratingCount: Number(d.ratingCount) || 0,
        reviewCount: Number(d.reviewCount) || 0,
        applyCount: Number(d.applyCount) || 0,
        score: Number(d.score) || 0,
    };
    if (out.kind === "sequence")
        out.steps = Array.isArray(d.steps) ? d.steps : [];
    if (d.aiSummary)
        out.aiSummary = String(d.aiSummary);
    if (viewer && d.authorId === viewer) {
        out.mine = true;
        out.status = d.status;
    }
    return out;
}
function publicReview(id, d) {
    return {
        id,
        stars: Number(d.stars) || 0,
        text: d.text || "",
        authorName: d.authorName || "",
        createdAt: Number(d.updatedAt || d.createdAt) || 0,
    };
}
/**
 * Recount an item's ratings from its live reviews and store the totals and
 * score. Used after moderation changes a review's status.
 */
async function recomputeItem(itemId) {
    const ref = (0, exports.db)().collection(exports.ITEMS).doc(itemId);
    const reviews = await (0, exports.db)().collection(exports.REVIEWS).where("itemId", "==", itemId).get();
    let ratingSum = 0, ratingCount = 0, reviewCount = 0;
    reviews.forEach((r) => {
        const d = r.data();
        if (d.status !== "live")
            return;
        ratingSum += Number(d.stars) || 0;
        ratingCount += 1;
        if (d.text)
            reviewCount += 1;
    });
    await (0, exports.db)().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists)
            return;
        const next = { ...snap.data(), ratingSum, ratingCount, reviewCount };
        tx.update(ref, { ratingSum, ratingCount, reviewCount, ...derived(next), reviewsChangedAt: Date.now() });
    });
}
let cache = { at: 0, items: [] };
const CACHE_MS = 60 * 1000;
exports.MAX_LIVE = 3000;
async function liveItems(force = false) {
    if (!force && Date.now() - cache.at < CACHE_MS)
        return cache.items;
    const snap = await (0, exports.db)().collection(exports.ITEMS)
        .where("status", "==", "live").orderBy("score", "desc").limit(exports.MAX_LIVE).get();
    cache = { at: Date.now(), items: snap.docs.map((s) => ({ id: s.id, d: s.data() })) };
    return cache.items;
}
function invalidateCache() { cache.at = 0; }
//# sourceMappingURL=store.js.map