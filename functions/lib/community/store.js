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
exports.MAX_LIVE = exports.DEDUPE_MS = exports.MSG_NEED_CONTROLLER = exports.MSG_UPDATE_APP = exports.REQUIRE_CONTROLLER = exports.sha256 = exports.HttpError = exports.REPORT_HIDE_AT = exports.CONTROLLER_BANS = exports.DEDUPE = exports.APPLIES = exports.REPORTS = exports.INSTALLS = exports.REVIEWS = exports.ITEMS = exports.db = void 0;
exports._setDbForTests = _setDbForTests;
exports.reviewIdFor = reviewIdFor;
exports.ipKey = ipKey;
exports.clientIp = clientIp;
exports.parseInstallHeader = parseInstallHeader;
exports.optionalInstall = optionalInstall;
exports.requireInstall = requireInstall;
exports.isBanned = isBanned;
exports.assertNotBanned = assertNotBanned;
exports.parseControllerHeader = parseControllerHeader;
exports.knownControllers = knownControllers;
exports.assertControllersNotBanned = assertControllersNotBanned;
exports.requireController = requireController;
exports.countingController = countingController;
exports.parseClientId = parseClientId;
exports.itemIdForClient = itemIdForClient;
exports.dedupeKey = dedupeKey;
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
 *   communityDedupe/{hash}         author + content -> item, so a repeated upload returns the first
 *   communityControllerBans/{id}   a ban carried to the controllers a banned install posted from
 */
const admin = __importStar(require("firebase-admin"));
const crypto = __importStar(require("crypto"));
const clientIp_1 = require("../clientIp");
const score_1 = require("./score");
let dbOverride = null;
const db = () => dbOverride || admin.firestore();
exports.db = db;
/** Tests only: run against an in-memory Firestore. */
function _setDbForTests(f) { dbOverride = f; }
exports.ITEMS = "communityItems";
exports.REVIEWS = "communityReviews";
exports.INSTALLS = "communityInstalls";
exports.REPORTS = "communityReports";
exports.APPLIES = "communityApplies";
exports.DEDUPE = "communityDedupe";
exports.CONTROLLER_BANS = "communityControllerBans";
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
    return ((0, clientIp_1.trustedClientIp)(req) || "unknown");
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
        controllers: Array.isArray(d.controllers) ? d.controllers.filter((c) => typeof c === "string") : [],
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
// ── Controller gate ─────────────────────────────────────────────────────────
// Posting and reviewing need a real AFTERGLO controller. The app sends
// "X-AG-Controller: <mac12hex>[,<mac12hex>...]" (the MACs of the controllers
// it has talked to, or "none"). A MAC counts when that controller has
// reported to us: its run hours (controllerHours/{MAC}, fw 1.1.0+, sent by
// the app) or a remote-support check-in (supportDevices/{mac}, fw 1.4.0+).
// This is a soft proof (a MAC is not a secret) but it ties every post to a
// controller we sold, lets limits and bans follow the controller instead of
// an app install, and keeps out people with no AFTERGLO lights at all.
exports.REQUIRE_CONTROLLER = true;
const HOURS_VERIFY_CUTOFF_MS = Date.parse("2026-12-17T00:00:00Z");
const CONTROLLER_ID = /^[0-9a-f]{12}$/;
const MAX_CONTROLLERS = 8;
exports.MSG_UPDATE_APP = "Please update the AFTERGLO app to share and review looks.";
exports.MSG_NEED_CONTROLLER = "Sharing and reviews need your AFTERGLO lights. Open the app at home with your lights on, then try again.";
/** Null when the header is absent (an older app); else the valid ids in it. */
function parseControllerHeader(value) {
    if (value == null)
        return null;
    const out = [];
    for (const part of String(value).split(",").slice(0, MAX_CONTROLLERS)) {
        const id = part.trim().replace(/[:-]/g, "").toLowerCase();
        if (CONTROLLER_ID.test(id) && !out.includes(id))
            out.push(id);
    }
    return out;
}
/** The ids that belong to controllers that have reported to us. */
async function knownControllers(ids) {
    if (!ids.length)
        return [];
    const checks = await Promise.all(ids.map(async (id) => {
        const sd = await (0, exports.db)().collection("supportDevices").doc(id).get();
        if (sd.exists)
            return sd.get("blocked") === true ? null : id;
        const ch = await (0, exports.db)().collection("controllerHours").doc(id.toUpperCase()).get();
        if (!ch.exists)
            return null;
        // App-reported hours are unauthenticated: only a record the controller
        // itself confirmed (or one that predates the split) proves the MAC.
        const verified = !!ch.get("verifiedAtMs");
        const first = Number(ch.get("firstSeenMs") || 0);
        return verified || first < HOURS_VERIFY_CUTOFF_MS ? id : null;
    }));
    return checks.filter((x) => !!x);
}
/** Throws when any of these controllers carries an active ban. */
async function assertControllersNotBanned(ids, now = Date.now()) {
    if (!ids.length)
        return;
    const snaps = await Promise.all(ids.map((id) => (0, exports.db)().collection(exports.CONTROLLER_BANS).doc(id).get()));
    for (const s of snaps) {
        if (!s.exists)
            continue;
        const until = s.get("until");
        if (typeof until === "number" && until <= now)
            continue;
        assertNotBanned({ id: "", name: "", banned: true, bannedUntil: typeof until === "number" ? until : null });
    }
}
/**
 * The controller a post or review is made from, or throws a plain 403.
 * Remembers it on the install so moderators (and bans) can see it.
 */
async function requireController(req, me) {
    const ids = parseControllerHeader(req.headers?.["x-ag-controller"]);
    if (ids == null) {
        if (exports.REQUIRE_CONTROLLER)
            throw new HttpError(403, exports.MSG_UPDATE_APP);
        return "";
    }
    const known = await knownControllers(ids);
    if (!known.length) {
        if (exports.REQUIRE_CONTROLLER)
            throw new HttpError(403, exports.MSG_NEED_CONTROLLER);
        return "";
    }
    await assertControllersNotBanned(known);
    const have = me.controllers || [];
    const add = known.filter((k) => !have.includes(k));
    if (add.length) {
        const next = [...have, ...add].slice(-16);
        await (0, exports.db)().collection(exports.INSTALLS).doc(me.id).update({ controllers: next });
        me.controllers = next;
    }
    return known[0];
}
/**
 * The controller this request comes from when the server knows it, else one
 * the install proved earlier, else "". Never throws for a missing, unknown or
 * banned controller: callers use it to decide whether a vote counts.
 */
async function countingController(req, me) {
    try {
        const ctl = await requireController(req, me);
        if (ctl)
            return ctl;
    }
    catch (e) {
        if (!(e instanceof HttpError))
            throw e;
        if (e.status === 403 && /access is paused/i.test(e.message))
            return ""; // banned controller
    }
    return me.controllers && me.controllers.length ? me.controllers[0] : "";
}
// ── Duplicate uploads ───────────────────────────────────────────────────────
/** Optional client upload id: 16-64 of [A-Za-z0-9_-]. Null when absent or bad. */
function parseClientId(raw) {
    const v = typeof raw === "string" ? raw.trim() : "";
    return /^[A-Za-z0-9_-]{16,64}$/.test(v) ? v : null;
}
/** The item id for a client upload id: the same retry always lands on the same doc. */
function itemIdForClient(installId, clientId) {
    return (0, exports.sha256)(`item|${installId}|${clientId}`).slice(0, 28);
}
function stripMeta(look) {
    if (!look || typeof look !== "object")
        return null;
    const { id: _i, name: _n, description: _d, category: _c, ...rest } = look;
    return rest;
}
function stable(v) {
    if (Array.isArray(v))
        return `[${v.map(stable).join(",")}]`;
    if (v && typeof v === "object") {
        return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
    }
    return JSON.stringify(v);
}
/**
 * Key for "the same author posted the same thing": title (case-insensitive),
 * kind and the light settings. Validated looks only, so it is canonical.
 */
function dedupeKey(installId, p) {
    const body = {
        t: p.title.trim().toLowerCase(), k: p.kind,
        l: p.kind === "sequence" ? null : stripMeta(p.look),
        s: p.steps ? p.steps.map((s) => ({ l: stripMeta(s.look), sec: s.seconds })) : null,
    };
    return (0, exports.sha256)(`dup|${installId}|${stable(body)}`).slice(0, 32);
}
/** How long a repeated identical upload returns the first one. */
exports.DEDUPE_MS = 24 * 3600 * 1000;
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