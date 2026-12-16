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
exports._test = exports.communityApplied = exports.communityReport = exports.communityReview = exports.communityDelete = exports.communitySubmit = exports.communityRename = exports.communityRegister = exports.communityGet = exports.communityList = void 0;
exports.runEndpoint = runEndpoint;
/**
 * Community library — public HTTP API (contract: BRIEF_COMMUNITY_CONTRACT.md).
 *
 *   GET  communityList     browse (live only), sort top|new|trending; mine=1: the caller's own (live + hidden)
 *   GET  communityGet      one item + newest 50 live reviews
 *   POST communityRegister {name} -> {installId, token}
 *   POST communityRename   {name}
 *   POST communitySubmit   {title, description, category, kind, look?, steps?, clientId?}
 *                          -> {id, status, duplicate?}. A retry with the same clientId, or the
 *                          same post again within a day, returns the first one (no duplicate).
 *   POST communityReview   {id, stars, text}
 *   POST communityReport   {id, reviewId?, reason}   (header optional: the website reports by IP)
 *   POST communityApplied  {id}
 *   POST communityDelete   {id}
 *
 * Callers identify with "X-AG-Install: <installId>.<token>". Submit and review
 * also need "X-AG-Controller" (store.ts, requireController). Errors are
 * HTTP 4xx {error: "<plain message>"}.
 */
const https_1 = require("firebase-functions/v2/https");
const firestore_1 = require("firebase-admin/firestore");
const crypto = __importStar(require("crypto"));
const filter_1 = require("./filter");
const limits_1 = require("./limits");
const listing_1 = require("./listing");
const store_1 = require("./store");
const validate_1 = require("./validate");
const ALLOWED_ORIGINS = [
    "https://afterglolighting.org",
    "https://www.afterglolighting.org",
    "https://afterglo-website-fbb89.web.app",
    "https://afterglo-website-fbb89.firebaseapp.com",
    /^http:\/\/localhost(:\d+)?$/,
    /^http:\/\/127\.0\.0\.1(:\d+)?$/,
];
const opts = {
    region: "us-central1",
    memory: "256MiB",
    timeoutSeconds: 20,
    maxInstances: 10,
    cors: ALLOWED_ORIGINS,
};
const MAX_BODY = 64 * 1024;
const ID = /^[A-Za-z0-9]{10,40}$/;
/** Method check, body size, and the error -> {error} mapping. */
async function runEndpoint(method, fn, req, res) {
    if (req.method === "OPTIONS") {
        res.status(204).send("");
        return;
    }
    if (req.method !== method) {
        res.status(405).json({ error: "Method not allowed." });
        return;
    }
    if (method === "POST") {
        let size = 0;
        try {
            size = JSON.stringify(req.body || {}).length;
        }
        catch (_) {
            size = MAX_BODY + 1;
        }
        if (size > MAX_BODY) {
            res.status(413).json({ error: "That's too large to post." });
            return;
        }
        if (req.body == null || typeof req.body !== "object" || Array.isArray(req.body)) {
            res.status(400).json({ error: "Bad request." });
            return;
        }
    }
    try {
        await fn(req, res);
    }
    catch (e) {
        if (e instanceof validate_1.InputError || e instanceof limits_1.LimitError || e instanceof store_1.HttpError) {
            res.status(e.status).json({ error: e.message });
            return;
        }
        console.error("community error", String(e && e.stack || e).slice(0, 800));
        res.status(500).json({ error: "Something went wrong. Please try again." });
    }
}
function endpoint(method, fn) {
    return (0, https_1.onRequest)(opts, (req, res) => runEndpoint(method, fn, req, res));
}
function idOf(raw) {
    const id = String(raw || "");
    if (!ID.test(id))
        throw new store_1.HttpError(400, "That look wasn't found.");
    return id;
}
// ── Browse ──────────────────────────────────────────────────────────────────
/** Every post by one install (any status), fresh from Firestore. */
async function ownItems(installId) {
    const snap = await (0, store_1.db)().collection(store_1.ITEMS).where("authorId", "==", installId).limit(300).get();
    return snap.docs.map((s) => ({ id: s.id, d: s.data() }));
}
const listHandler = async (req, res) => {
    const sort = (0, listing_1.parseSort)(req.query.sort);
    const mineOnly = req.query.mine === "1" || req.query.mine === "true";
    const catRaw = String(req.query.category || "").toLowerCase();
    const category = validate_1.CATEGORIES.includes(catRaw) ? catRaw : "";
    const kindRaw = String(req.query.kind || "").toLowerCase();
    const kind = kindRaw === "look" || kindRaw === "sequence" ? kindRaw : "";
    const q = (0, filter_1.cleanText)(req.query.q, 60);
    let limit = parseInt(String(req.query.limit || "30"), 10);
    if (!Number.isInteger(limit) || limit < 1)
        limit = 30;
    limit = Math.min(50, limit);
    const sig = (0, listing_1.querySignature)({ sort, category, kind, q, mine: mineOnly });
    const offset = (0, listing_1.decodeCursor)(req.query.cursor, sig);
    const viewer = await (0, store_1.optionalInstall)(req);
    let rows;
    if (mineOnly) {
        rows = viewer ? (await ownItems(viewer.id)).filter((r) => r.d.status === "live" || r.d.status === "hidden") : [];
    }
    else {
        rows = await (0, store_1.liveItems)();
        if (viewer)
            rows = (0, listing_1.mergeOwn)(rows, await ownItems(viewer.id));
    }
    const { page, nextOffset } = (0, listing_1.filterAndSort)(rows, { sort, category, kind, q, limit, offset });
    res.set("Cache-Control", viewer ? "private, no-store" : "public, max-age=30, s-maxage=30");
    res.json({
        items: page.map((r) => (0, store_1.publicItem)(r.id, r.d, viewer?.id)),
        next: nextOffset == null ? null : (0, listing_1.encodeCursor)(nextOffset, sig),
    });
};
exports.communityList = endpoint("GET", listHandler);
exports.communityGet = endpoint("GET", async (req, res) => {
    const id = idOf(req.query.id);
    const viewer = await (0, store_1.optionalInstall)(req);
    const snap = await (0, store_1.db)().collection(store_1.ITEMS).doc(id).get();
    const d = snap.data();
    const mine = !!(viewer && d && d.authorId === viewer.id);
    if (!snap.exists || !d || (d.status !== "live" && !(mine && d.status === "hidden"))) {
        throw new store_1.HttpError(404, "That look isn't available.");
    }
    const rs = await (0, store_1.db)().collection(store_1.REVIEWS).where("itemId", "==", id)
        .orderBy("createdAt", "desc").limit(120).get();
    const reviews = rs.docs.filter((r) => r.get("status") === "live").slice(0, 50)
        .map((r) => (0, store_1.publicReview)(r.id, r.data()));
    const out = { item: (0, store_1.publicItem)(id, d, viewer?.id), reviews };
    if (viewer) {
        const mineSnap = await (0, store_1.db)().collection(store_1.REVIEWS).doc((0, store_1.reviewIdFor)(id, viewer.id)).get();
        if (mineSnap.exists && mineSnap.get("status") !== "removed")
            out.myReview = (0, store_1.publicReview)(mineSnap.id, mineSnap.data());
    }
    res.set("Cache-Control", viewer ? "private, no-store" : "public, max-age=30, s-maxage=30");
    res.json(out);
});
// ── Identity ────────────────────────────────────────────────────────────────
const registerHandler = async (req, res) => {
    const name = (0, validate_1.validateName)(req.body.name);
    await (0, limits_1.takeQuota)("register", (0, store_1.ipKey)((0, store_1.clientIp)(req)));
    const installId = crypto.randomBytes(16).toString("hex");
    const token = crypto.randomBytes(32).toString("hex");
    await (0, store_1.db)().collection(store_1.INSTALLS).doc(installId).set({
        tokenHash: (0, store_1.sha256)(token),
        name,
        createdAt: Date.now(),
        banned: false,
        ipKey: (0, store_1.ipKey)((0, store_1.clientIp)(req)),
    });
    res.json({ installId, token, name });
};
exports.communityRegister = endpoint("POST", registerHandler);
exports.communityRename = endpoint("POST", async (req, res) => {
    const me = await (0, store_1.requireInstall)(req);
    (0, store_1.assertNotBanned)(me);
    const name = (0, validate_1.validateName)(req.body.name);
    await (0, limits_1.takeQuota)("rename", me.id);
    await (0, store_1.db)().collection(store_1.INSTALLS).doc(me.id).update({ name, renamedAt: Date.now() });
    // Carry the new name onto their posts and reviews (best effort, capped).
    const [items, reviews] = await Promise.all([
        (0, store_1.db)().collection(store_1.ITEMS).where("authorId", "==", me.id).limit(300).get(),
        (0, store_1.db)().collection(store_1.REVIEWS).where("installId", "==", me.id).limit(300).get(),
    ]);
    const batch = (0, store_1.db)().batch();
    items.forEach((s) => batch.update(s.ref, {
        authorName: name,
        words: (0, filter_1.searchWords)(s.get("title") || "", s.get("description") || "", name, s.get("category") || ""),
    }));
    reviews.forEach((s) => batch.update(s.ref, { authorName: name }));
    if (items.size || reviews.size)
        await batch.commit();
    (0, store_1.invalidateCache)();
    res.json({ ok: true, name });
});
// ── Posting ─────────────────────────────────────────────────────────────────
const submitHandler = async (req, res) => {
    const me = await (0, store_1.requireInstall)(req);
    (0, store_1.assertNotBanned)(me);
    const controller = await (0, store_1.requireController)(req, me);
    const b = req.body;
    const title = (0, validate_1.validateTitle)(b.title);
    const description = (0, validate_1.validateDescription)(b.description);
    const category = (0, validate_1.validateCategory)(b.category);
    const kind = (0, validate_1.validateKind)(b.kind);
    const clientId = (0, store_1.parseClientId)(b.clientId);
    const itemId = clientId ? (0, store_1.itemIdForClient)(me.id, clientId) : (0, store_1.db)().collection(store_1.ITEMS).doc().id;
    const meta = { id: `community-${itemId}`, name: title, description, category };
    let look = null;
    let steps = null;
    if (kind === "sequence") {
        steps = (0, validate_1.validateSteps)(b.steps, itemId, title, category);
        look = b.look ? (0, validate_1.validateLook)(b.look, meta) : { ...steps[0].look, ...meta };
    }
    else {
        look = (0, validate_1.validateLook)(b.look, meta);
    }
    const now = Date.now();
    const itemRef = (0, store_1.db)().collection(store_1.ITEMS).doc(itemId);
    const dupRef = (0, store_1.db)().collection(store_1.DEDUPE).doc((0, store_1.dedupeKey)(me.id, { title, kind, look, steps }));
    // One transaction: a retry of the same upload (same clientId) or the same
    // post again within a day returns the first one, and uses no quota.
    const out = await (0, store_1.db)().runTransaction(async (tx) => {
        const [itemSnap, dupSnap] = await Promise.all([tx.get(itemRef), tx.get(dupRef)]);
        if (itemSnap.exists) {
            if (itemSnap.get("authorId") !== me.id)
                throw new store_1.HttpError(409, "Please try again.");
            return { id: itemId, status: String(itemSnap.get("status") || "live"), duplicate: true };
        }
        const dup = dupSnap.exists ? dupSnap.data() || {} : null;
        if (dup && typeof dup.itemId === "string" && now - (Number(dup.at) || 0) < store_1.DEDUPE_MS) {
            const prev = await tx.get((0, store_1.db)().collection(store_1.ITEMS).doc(dup.itemId));
            const st = prev.exists ? String(prev.get("status") || "") : "";
            if (prev.exists && prev.get("authorId") === me.id && st !== "removed") {
                return { id: prev.id, status: st || "live", duplicate: true };
            }
        }
        const qInstall = await (0, limits_1.readQuota)(tx, "submit", me.id, now);
        const qController = controller ? await (0, limits_1.readQuota)(tx, "submitController", controller, now) : null;
        (0, limits_1.writeQuota)(tx, qInstall, now);
        if (qController)
            (0, limits_1.writeQuota)(tx, qController, now);
        const doc = {
            title, description, category, kind, look,
            authorId: me.id, authorName: me.name,
            createdAt: now, updatedAt: now,
            status: "live",
            ratingSum: 0, ratingCount: 0, reviewCount: 0, applyCount: 0, reportCount: 0,
            aiRank: 0,
            words: (0, filter_1.searchWords)(title, description, me.name, category),
        };
        if (steps)
            doc.steps = steps;
        if (controller)
            doc.controllerId = controller;
        if (clientId)
            doc.clientId = clientId;
        Object.assign(doc, (0, store_1.derived)(doc, now));
        tx.set(itemRef, doc);
        tx.set(dupRef, { itemId, installId: me.id, at: now, expiresAt: firestore_1.Timestamp.fromMillis(now + store_1.DEDUPE_MS) });
        return { id: itemId, status: "live", duplicate: false };
    });
    if (!out.duplicate)
        (0, store_1.invalidateCache)();
    const body = { id: out.id, status: out.status };
    if (out.duplicate)
        body.duplicate = true;
    res.json(body);
};
exports.communitySubmit = endpoint("POST", submitHandler);
const deleteHandler = async (req, res) => {
    const me = await (0, store_1.requireInstall)(req);
    const id = idOf(req.body.id);
    const ref = (0, store_1.db)().collection(store_1.ITEMS).doc(id);
    const snap = await ref.get();
    if (!snap.exists || snap.get("authorId") !== me.id)
        throw new store_1.HttpError(404, "That look wasn't found.");
    if (snap.get("status") !== "removed") {
        await ref.update({ status: "removed", removedBy: "author", removedAt: Date.now() });
    }
    (0, store_1.invalidateCache)();
    res.json({ ok: true, status: "removed" });
};
exports.communityDelete = endpoint("POST", deleteHandler);
// ── Reviews ─────────────────────────────────────────────────────────────────
const reviewHandler = async (req, res) => {
    const me = await (0, store_1.requireInstall)(req);
    (0, store_1.assertNotBanned)(me);
    const id = idOf(req.body.id);
    const stars = Number(req.body.stars);
    if (!Number.isInteger(stars) || stars < 1 || stars > 5)
        throw new validate_1.InputError("Pick 1 to 5 stars.");
    const text = (0, filter_1.cleanMultiline)(req.body.text, validate_1.REVIEW_MAX + 50);
    if (text.length > validate_1.REVIEW_MAX)
        throw new validate_1.InputError(`Reviews are up to ${validate_1.REVIEW_MAX} characters.`);
    const f = (0, filter_1.checkText)(text);
    if (!f.ok)
        throw new validate_1.InputError(f.message);
    await (0, store_1.requireController)(req, me);
    await (0, limits_1.takeQuota)("review", me.id);
    const itemRef = (0, store_1.db)().collection(store_1.ITEMS).doc(id);
    const rid = (0, store_1.reviewIdFor)(id, me.id);
    const revRef = (0, store_1.db)().collection(store_1.REVIEWS).doc(rid);
    const now = Date.now();
    await (0, store_1.db)().runTransaction(async (tx) => {
        const [itemSnap, revSnap] = await Promise.all([tx.get(itemRef), tx.get(revRef)]);
        const item = itemSnap.data();
        if (!itemSnap.exists || !item || item.status !== "live")
            throw new store_1.HttpError(404, "That look isn't available.");
        if (item.authorId === me.id)
            throw new store_1.HttpError(403, "You can't review your own post.");
        const old = revSnap.exists ? revSnap.data() || {} : null;
        if (old && old.status === "removed")
            throw new store_1.HttpError(403, "Your review of this post was removed by a moderator.");
        const status = old && old.status === "hidden" ? "hidden" : "live";
        let { ratingSum = 0, ratingCount = 0, reviewCount = 0 } = item;
        if (status === "live") {
            if (old && old.status === "live") {
                ratingSum += stars - (Number(old.stars) || 0);
                reviewCount += (text ? 1 : 0) - (old.text ? 1 : 0);
            }
            else {
                ratingSum += stars;
                ratingCount += 1;
                reviewCount += text ? 1 : 0;
            }
        }
        tx.set(revRef, {
            itemId: id, installId: me.id, authorName: me.name, stars, text, status,
            createdAt: old ? old.createdAt || now : now, updatedAt: now,
            reportCount: old ? old.reportCount || 0 : 0,
        });
        const next = { ...item, ratingSum, ratingCount, reviewCount };
        tx.update(itemRef, { ratingSum, ratingCount, reviewCount, reviewsChangedAt: now, ...(0, store_1.derived)(next, now) });
    });
    (0, store_1.invalidateCache)();
    res.json({ ok: true });
};
exports.communityReview = endpoint("POST", reviewHandler);
// ── Reports ─────────────────────────────────────────────────────────────────
const REASONS = new Set(["hate", "harassment", "sexual", "violence", "spam", "personal", "impersonation", "copyright", "illegal", "other"]);
exports.communityReport = endpoint("POST", async (req, res) => {
    const me = await (0, store_1.optionalInstall)(req);
    let reporter, via;
    if (me) {
        (0, store_1.assertNotBanned)(me);
        reporter = me.id;
        via = "app";
        await (0, limits_1.takeQuota)("report", me.id);
    }
    else {
        reporter = (0, store_1.ipKey)((0, store_1.clientIp)(req));
        via = "web";
        await (0, limits_1.takeQuota)("webReport", reporter);
    }
    const id = idOf(req.body.id);
    const reviewId = req.body.reviewId ? String(req.body.reviewId) : null;
    if (reviewId && !/^[0-9a-f]{24}$/.test(reviewId))
        throw new store_1.HttpError(400, "That review wasn't found.");
    const reasonRaw = (0, filter_1.cleanText)(req.body.reason, 200);
    const code = reasonRaw.toLowerCase().split(/[^a-z]/)[0];
    const reason = REASONS.has(code) ? reasonRaw : (reasonRaw || "other");
    const targetRef = reviewId ? (0, store_1.db)().collection(store_1.REVIEWS).doc(reviewId) : (0, store_1.db)().collection(store_1.ITEMS).doc(id);
    // Only reports from an app install that has proven a controller count
    // toward automatic hiding, once per household (controller). Web and
    // controller-less reports still reach the moderators' queue.
    const ctl = me ? await (0, store_1.countingController)(req, me) : "";
    const counts = !!ctl;
    const voter = ctl ? `ctl_${ctl}` : reporter;
    const reportRef = (0, store_1.db)().collection(store_1.REPORTS).doc((0, store_1.sha256)(`report|${id}|${reviewId || ""}|${voter}`).slice(0, 32));
    const now = Date.now();
    let hidden = false;
    await (0, store_1.db)().runTransaction(async (tx) => {
        const [t, r] = await Promise.all([tx.get(targetRef), tx.get(reportRef)]);
        const td = t.data();
        if (!t.exists || !td || (reviewId && td.itemId !== id))
            throw new store_1.HttpError(404, "That wasn't found.");
        if (r.exists)
            return; // one report per person per target
        const count = (Number(td.reportCount) || 0) + 1;
        const hideVotes = (Number(td.hideVotes) || 0) + (counts ? 1 : 0);
        tx.set(reportRef, {
            itemId: id, reviewId, reason, reporter, via, createdAt: now, open: true,
            targetType: reviewId ? "review" : "item", countsToHide: counts,
        });
        const upd = { reportCount: count, hideVotes, lastReportAt: now };
        if (counts && hideVotes >= store_1.REPORT_HIDE_AT && td.status === "live") {
            upd.status = "hidden";
            upd.hiddenReason = "reports";
            upd.hiddenAt = now;
            hidden = true;
        }
        tx.update(targetRef, upd);
    });
    if (hidden) {
        if (reviewId)
            await (0, store_1.recomputeItem)(id);
        (0, store_1.invalidateCache)();
    }
    res.json({ ok: true });
});
// ── Uses ────────────────────────────────────────────────────────────────────
exports.communityApplied = endpoint("POST", async (req, res) => {
    const me = await (0, store_1.requireInstall)(req);
    (0, store_1.assertNotBanned)(me);
    const id = idOf(req.body.id);
    await (0, limits_1.takeQuota)("apply", me.id);
    const ctl = await (0, store_1.countingController)(req, me);
    const now = Date.now();
    const markRef = (0, store_1.db)().collection(store_1.APPLIES).doc(`${id}_${me.id}_${(0, limits_1.dayKey)(now)}`);
    const itemRef = (0, store_1.db)().collection(store_1.ITEMS).doc(id);
    await (0, store_1.db)().runTransaction(async (tx) => {
        const [mark, item] = await Promise.all([tx.get(markRef), tx.get(itemRef)]);
        const d = item.data();
        if (mark.exists || !item.exists || !d || d.status !== "live")
            return;
        tx.set(markRef, { expiresAt: firestore_1.Timestamp.fromMillis(now + 2 * 86400000) });
        // Uses feed ranking: only installs that have shown a controller count.
        const counts = d.authorId !== me.id && !!ctl;
        const applyCount = (Number(d.applyCount) || 0) + (counts ? 1 : 0);
        tx.update(itemRef, { applyCount, ...(0, store_1.derived)({ ...d, applyCount }, now) });
    });
    res.json({ ok: true });
});
/** Tests only (not deployed: community/index.ts exports the functions by name). */
exports._test = {
    runEndpoint,
    handlers: { list: listHandler, submit: submitHandler, delete: deleteHandler, review: reviewHandler, register: registerHandler },
};
//# sourceMappingURL=api.js.map