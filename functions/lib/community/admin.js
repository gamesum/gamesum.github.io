"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminCommunityStats = exports.adminCommunityUnban = exports.adminCommunityBan = exports.adminCommunitySetStatus = exports.adminCommunityList = void 0;
exports.longestTerm = longestTerm;
/**
 * Community moderation callables for docs/admin.html (Firebase Auth admin
 * claim; same requireAdmin as the remote-support callables). Every change is
 * written to admin_audit.
 *
 *   adminCommunityList      {type: items|reviews|reports|installs, status?, installId?, itemId?, limit?}
 *   adminCommunitySetStatus {type: item|review, id, status: live|hidden|removed, note?}
 *   adminCommunityBan       {installId, reason, days? (0 = permanent), hideContent?}
 *                           (also bans the controllers that install posted from, so a
 *                           reinstall does not get around it)
 *   adminCommunityUnban     {installId}
 *   adminCommunityStats     {}
 */
const https_1 = require("firebase-functions/v2/https");
const firestore_1 = require("firebase-admin/firestore");
const store_1 = require("./store");
const filter_1 = require("./filter");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { _internal } = require("../deviceSupport");
const requireAdmin = _internal.requireAdmin;
const callOpts = { region: "us-central1", memory: "256MiB", maxInstances: 5 };
const STATUSES = new Set(["live", "hidden", "removed"]);
const SAFE_ID = /^[A-Za-z0-9_]{6,64}$/;
async function audit(request, action, target, extra) {
    try {
        await (0, store_1.db)().collection("admin_audit").add({
            actor: request.auth?.uid || null, actorEmail: request.auth?.token?.email || null,
            action, target, targetCollection: "community", extra: extra || null,
            createdAt: firestore_1.FieldValue.serverTimestamp(),
        });
    }
    catch (e) {
        console.error("audit failed", String(e && e.message).slice(0, 200));
    }
}
function safeId(raw, what) {
    const id = String(raw || "");
    if (!SAFE_ID.test(id))
        throw new https_1.HttpsError("invalid-argument", `Bad ${what}.`);
    return id;
}
const rowOf = (s) => {
    const d = { id: s.id, ...s.data() };
    delete d.tokenHash;
    delete d.words;
    return d;
};
exports.adminCommunityList = (0, https_1.onCall)(callOpts, async (request) => {
    await requireAdmin(request);
    const data = request.data || {};
    const type = String(data.type || "items");
    const limit = Math.min(500, Math.max(1, parseInt(String(data.limit || "200"), 10) || 200));
    const status = STATUSES.has(String(data.status)) ? String(data.status) : "";
    if (type === "items" || type === "reviews") {
        let q = (0, store_1.db)().collection(type === "items" ? store_1.ITEMS : store_1.REVIEWS);
        if (data.installId)
            q = q.where(type === "items" ? "authorId" : "installId", "==", safeId(data.installId, "install"));
        else if (type === "reviews" && data.itemId)
            q = q.where("itemId", "==", safeId(data.itemId, "item"));
        else if (status)
            q = q.where("status", "==", status);
        const snap = await q.orderBy("createdAt", "desc").limit(limit).get();
        let rows = snap.docs.map(rowOf);
        if (status && (data.installId || data.itemId))
            rows = rows.filter((r) => r.status === status);
        if (type === "reviews") {
            // Attach the item title so the admin can see what a review is about.
            const ids = [...new Set(rows.map((r) => r.itemId).filter(Boolean))].slice(0, 300);
            const titles = {};
            for (let i = 0; i < ids.length; i += 100) {
                const refs = ids.slice(i, i + 100).map((id) => (0, store_1.db)().collection(store_1.ITEMS).doc(id));
                const snaps = refs.length ? await (0, store_1.db)().getAll(...refs) : [];
                snaps.forEach((s) => { if (s.exists)
                    titles[s.id] = s.get("title"); });
            }
            rows = rows.map((r) => ({ ...r, itemTitle: titles[r.itemId] || "" }));
        }
        return { rows };
    }
    if (type === "reports") {
        const open = data.open === false ? false : true;
        const snap = await (0, store_1.db)().collection(store_1.REPORTS).where("open", "==", open)
            .orderBy("createdAt", "desc").limit(limit).get();
        const rows = snap.docs.map(rowOf);
        // Group by target and attach a short summary of it.
        const targets = new Map();
        for (const r of rows) {
            const key = r.reviewId ? `r:${r.reviewId}` : `i:${r.itemId}`;
            if (!targets.has(key)) {
                targets.set(key, { key, type: r.reviewId ? "review" : "item", itemId: r.itemId, reviewId: r.reviewId || null, reports: [] });
            }
            targets.get(key).reports.push({ id: r.id, reason: r.reason, via: r.via, reporter: r.reporter, createdAt: r.createdAt });
        }
        const list = [...targets.values()].slice(0, 200);
        await Promise.all(list.map(async (t) => {
            const s = await (0, store_1.db)().collection(t.type === "review" ? store_1.REVIEWS : store_1.ITEMS).doc(t.reviewId || t.itemId).get();
            if (!s.exists) {
                t.missing = true;
                return;
            }
            const d = s.data();
            t.status = d.status;
            t.reportCount = d.reportCount || 0;
            t.authorName = d.authorName || "";
            t.authorId = d.authorId || d.installId || "";
            t.title = d.title || "";
            t.text = d.text || d.description || "";
            t.stars = d.stars || null;
            if (t.type === "review") {
                const it = await (0, store_1.db)().collection(store_1.ITEMS).doc(t.itemId).get();
                t.itemTitle = it.exists ? it.get("title") : "";
            }
        }));
        return { rows: list };
    }
    if (type === "installs") {
        let q = (0, store_1.db)().collection(store_1.INSTALLS);
        if (data.installId) {
            const s = await (0, store_1.db)().collection(store_1.INSTALLS).doc(safeId(data.installId, "install")).get();
            return { rows: s.exists ? [rowOf(s)] : [] };
        }
        if (data.banned)
            q = q.where("banned", "==", true);
        else
            q = q.orderBy("createdAt", "desc");
        const snap = await q.limit(limit).get();
        return { rows: snap.docs.map(rowOf) };
    }
    throw new https_1.HttpsError("invalid-argument", "Unknown list type.");
});
/** Close the open reports about one target. */
async function closeReports(itemId, reviewId, resolution) {
    const q = (0, store_1.db)().collection(store_1.REPORTS).where("itemId", "==", itemId).where("open", "==", true);
    const snap = await q.get();
    const batch = (0, store_1.db)().batch();
    let n = 0;
    snap.forEach((s) => {
        if ((s.get("reviewId") || null) !== reviewId)
            return;
        batch.update(s.ref, { open: false, resolution, resolvedAt: Date.now() });
        n++;
    });
    if (n)
        await batch.commit();
}
exports.adminCommunitySetStatus = (0, https_1.onCall)(callOpts, async (request) => {
    const uid = await requireAdmin(request);
    const data = request.data || {};
    const type = data.type === "review" ? "review" : "item";
    const id = safeId(data.id, type);
    const status = String(data.status || "");
    if (!STATUSES.has(status))
        throw new https_1.HttpsError("invalid-argument", "Status must be live, hidden or removed.");
    const ref = (0, store_1.db)().collection(type === "review" ? store_1.REVIEWS : store_1.ITEMS).doc(id);
    const snap = await ref.get();
    if (!snap.exists)
        throw new https_1.HttpsError("not-found", "Not found.");
    const upd = { status, moderatedAt: Date.now(), moderatedBy: uid, moderationNote: (0, filter_1.cleanText)(data.note, 300) };
    // Restoring clears the report count so the next stray report can't re-hide it.
    if (status === "live") {
        upd.reportCount = 0;
        upd.hideVotes = 0;
        upd.hiddenReason = firestore_1.FieldValue.delete();
    }
    else
        upd.hiddenReason = "moderator";
    await ref.update(upd);
    const itemId = type === "review" ? String(snap.get("itemId")) : id;
    if (type === "review")
        await (0, store_1.recomputeItem)(itemId);
    await closeReports(itemId, type === "review" ? id : null, status === "live" ? "kept" : status);
    (0, store_1.invalidateCache)();
    await audit(request, "community_set_status", `${type}:${id}`, { status, note: upd.moderationNote });
    return { ok: true };
});
/** Longest of a set of ban ends; null (permanent) beats any date. */
function longestTerm(terms) {
    let out = 0;
    for (const v of Object.values(terms)) {
        if (v == null)
            return null;
        if (v > out)
            out = v;
    }
    return out || null;
}
exports.adminCommunityBan = (0, https_1.onCall)(callOpts, async (request) => {
    await requireAdmin(request);
    const data = request.data || {};
    const installId = safeId(data.installId, "install");
    const reason = (0, filter_1.cleanText)(data.reason, 300);
    const days = Math.max(0, Math.min(3650, Number(data.days) || 0));
    const ref = (0, store_1.db)().collection(store_1.INSTALLS).doc(installId);
    const snap = await ref.get();
    if (!snap.exists)
        throw new https_1.HttpsError("not-found", "Unknown install.");
    const bannedUntil = days > 0 ? Date.now() + days * 86400000 : null;
    await ref.update({ banned: true, bannedReason: reason, bannedUntil, bannedAt: Date.now() });
    const controllers = (Array.isArray(snap.get("controllers")) ? snap.get("controllers") : [])
        .filter((c) => typeof c === "string" && /^[0-9a-f]{12}$/.test(c));
    // A controller ban is shared by every install that was banned from it: keep
    // the set of installs and the longest term (null = permanent wins), so a
    // later, shorter ban or one unban can't lift another install's ban.
    for (const c of controllers) {
        const cref = (0, store_1.db)().collection(store_1.CONTROLLER_BANS).doc(c);
        await (0, store_1.db)().runTransaction(async (tx) => {
            const cur = await tx.get(cref);
            const d = cur.exists ? cur.data() || {} : {};
            const ids = Array.isArray(d.installIds) ? d.installIds.slice() : (d.installId ? [d.installId] : []);
            const terms = { ...(d.terms || {}) };
            if (d.installId && !(d.installId in terms))
                terms[d.installId] = typeof d.until === "number" ? d.until : null;
            if (!ids.includes(installId))
                ids.push(installId);
            terms[installId] = bannedUntil;
            tx.set(cref, { installId, installIds: ids, terms, reason, until: longestTerm(terms), at: Date.now() });
        });
    }
    let hidden = 0;
    if (data.hideContent === true) {
        const [items, reviews] = await Promise.all([
            (0, store_1.db)().collection(store_1.ITEMS).where("authorId", "==", installId).where("status", "==", "live").limit(500).get(),
            (0, store_1.db)().collection(store_1.REVIEWS).where("installId", "==", installId).where("status", "==", "live").limit(500).get(),
        ]);
        const batch = (0, store_1.db)().batch();
        const touched = new Set();
        items.forEach((s) => { batch.update(s.ref, { status: "hidden", hiddenReason: "ban", moderatedAt: Date.now() }); hidden++; });
        reviews.forEach((s) => {
            batch.update(s.ref, { status: "hidden", hiddenReason: "ban", moderatedAt: Date.now() });
            touched.add(String(s.get("itemId")));
            hidden++;
        });
        if (hidden)
            await batch.commit();
        for (const itemId of touched)
            await (0, store_1.recomputeItem)(itemId);
        (0, store_1.invalidateCache)();
    }
    await audit(request, "community_ban", `install:${installId}`, { reason, days, hidden, controllers });
    return { ok: true, bannedUntil, hidden, controllers };
});
exports.adminCommunityUnban = (0, https_1.onCall)(callOpts, async (request) => {
    await requireAdmin(request);
    const installId = safeId((request.data || {}).installId, "install");
    const ref = (0, store_1.db)().collection(store_1.INSTALLS).doc(installId);
    if (!(await ref.get()).exists)
        throw new https_1.HttpsError("not-found", "Unknown install.");
    await ref.update({ banned: false, bannedUntil: null, unbannedAt: Date.now() });
    const [byList, byLast] = await Promise.all([
        (0, store_1.db)().collection(store_1.CONTROLLER_BANS).where("installIds", "array-contains", installId).get(),
        (0, store_1.db)().collection(store_1.CONTROLLER_BANS).where("installId", "==", installId).get(),
    ]);
    const refs = new Map();
    byList.forEach((s) => refs.set(s.id, s.ref));
    byLast.forEach((s) => refs.set(s.id, s.ref));
    for (const cref of refs.values()) {
        await (0, store_1.db)().runTransaction(async (tx) => {
            const cur = await tx.get(cref);
            if (!cur.exists)
                return;
            const d = cur.data() || {};
            const ids = (Array.isArray(d.installIds) ? d.installIds : [d.installId]).filter((x) => x && x !== installId);
            const terms = { ...(d.terms || {}) };
            delete terms[installId];
            if (!ids.length) {
                tx.delete(cref);
                return;
            }
            tx.set(cref, { ...d, installId: ids[ids.length - 1], installIds: ids, terms, until: longestTerm(terms) });
        });
    }
    await audit(request, "community_unban", `install:${installId}`, null);
    return { ok: true };
});
exports.adminCommunityStats = (0, https_1.onCall)(callOpts, async (request) => {
    await requireAdmin(request);
    const count = async (q) => (await q.count().get()).data().count;
    const weekAgo = Date.now() - 7 * 86400000;
    const [live, hidden, removed, reviews, reports, installs, banned, newItems] = await Promise.all([
        count((0, store_1.db)().collection(store_1.ITEMS).where("status", "==", "live")),
        count((0, store_1.db)().collection(store_1.ITEMS).where("status", "==", "hidden")),
        count((0, store_1.db)().collection(store_1.ITEMS).where("status", "==", "removed")),
        count((0, store_1.db)().collection(store_1.REVIEWS)),
        count((0, store_1.db)().collection(store_1.REPORTS).where("open", "==", true)),
        count((0, store_1.db)().collection(store_1.INSTALLS)),
        count((0, store_1.db)().collection(store_1.INSTALLS).where("banned", "==", true)),
        count((0, store_1.db)().collection(store_1.ITEMS).where("createdAt", ">=", weekAgo)),
    ]);
    return { items: { live, hidden, removed }, reviews, openReports: reports, installs, banned, newItemsWeek: newItems };
});
//# sourceMappingURL=admin.js.map