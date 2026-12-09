/**
 * Removed posts and reviews are kept 90 days (appeals, copyright disputes),
 * then deleted for good. Runs nightly. Stated in privacy.html / guidelines.
 */
import { onSchedule } from "firebase-functions/v2/scheduler";
import { db, ITEMS, REVIEWS, invalidateCache } from "./store";

export const REMOVED_KEEP_MS = 90 * 24 * 60 * 60 * 1000;

function removedAt(d: any): number {
  return Number(d.removedAt || d.moderatedAt || d.updatedAt || d.createdAt) || 0;
}

/** Deletes removed items (with their reviews) and removed reviews older than 90 days. */
export async function purgeRemoved(now: number): Promise<{ items: number; reviews: number }> {
  const cutoff = now - REMOVED_KEEP_MS;
  let items = 0, reviews = 0;
  const gone = await db().collection(ITEMS).where("status", "==", "removed").get();
  for (const s of gone.docs) {
    if (removedAt(s.data()) > cutoff) continue;
    const rs = await db().collection(REVIEWS).where("itemId", "==", s.id).get();
    const batch = db().batch();
    rs.docs.forEach((r) => { batch.delete(r.ref); reviews++; });
    batch.delete(s.ref);
    await batch.commit();
    items++;
  }
  const oldReviews = await db().collection(REVIEWS).where("status", "==", "removed").get();
  for (const r of oldReviews.docs) {
    if (removedAt(r.data()) > cutoff) continue;
    await r.ref.delete();
    reviews++;
  }
  if (items) invalidateCache();
  return { items, reviews };
}

export const communityPurgeRemoved = onSchedule(
  { schedule: "every day 04:00", timeZone: "America/Denver", region: "us-central1", memory: "256MiB", maxInstances: 1 },
  async () => { const r = await purgeRemoved(Date.now()); console.log("communityPurgeRemoved", r); });
