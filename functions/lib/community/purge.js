"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.communityPurgeRemoved = exports.REMOVED_KEEP_MS = void 0;
exports.purgeRemoved = purgeRemoved;
/**
 * Removed posts and reviews are kept 90 days (appeals, copyright disputes),
 * then deleted for good. Runs nightly. Stated in privacy.html / guidelines.
 */
const scheduler_1 = require("firebase-functions/v2/scheduler");
const store_1 = require("./store");
exports.REMOVED_KEEP_MS = 90 * 24 * 60 * 60 * 1000;
function removedAt(d) {
    return Number(d.removedAt || d.moderatedAt || d.updatedAt || d.createdAt) || 0;
}
/** Deletes removed items (with their reviews) and removed reviews older than 90 days. */
async function purgeRemoved(now) {
    const cutoff = now - exports.REMOVED_KEEP_MS;
    let items = 0, reviews = 0;
    const gone = await (0, store_1.db)().collection(store_1.ITEMS).where("status", "==", "removed").get();
    for (const s of gone.docs) {
        if (removedAt(s.data()) > cutoff)
            continue;
        const rs = await (0, store_1.db)().collection(store_1.REVIEWS).where("itemId", "==", s.id).get();
        const batch = (0, store_1.db)().batch();
        rs.docs.forEach((r) => { batch.delete(r.ref); reviews++; });
        batch.delete(s.ref);
        await batch.commit();
        items++;
    }
    const oldReviews = await (0, store_1.db)().collection(store_1.REVIEWS).where("status", "==", "removed").get();
    for (const r of oldReviews.docs) {
        if (removedAt(r.data()) > cutoff)
            continue;
        await r.ref.delete();
        reviews++;
    }
    if (items)
        (0, store_1.invalidateCache)();
    return { items, reviews };
}
exports.communityPurgeRemoved = (0, scheduler_1.onSchedule)({ schedule: "every day 04:00", timeZone: "America/Denver", region: "us-central1", memory: "256MiB", maxInstances: 1 }, async () => { const r = await purgeRemoved(Date.now()); console.log("communityPurgeRemoved", r); });
//# sourceMappingURL=purge.js.map