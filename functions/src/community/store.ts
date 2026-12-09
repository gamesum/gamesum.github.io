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
import * as admin from "firebase-admin";
import * as crypto from "crypto";
import { computeScore, ratingAvg } from "./score";

export const db = () => admin.firestore();
export const ITEMS = "communityItems";
export const REVIEWS = "communityReviews";
export const INSTALLS = "communityInstalls";
export const REPORTS = "communityReports";
export const APPLIES = "communityApplies";
export const REPORT_HIDE_AT = 3;

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export function reviewIdFor(itemId: string, installId: string): string {
  return sha256(`review|${itemId}|${installId}`).slice(0, 24);
}

export function ipKey(ip: string): string {
  return "ip_" + sha256("community-ip|" + ip).slice(0, 24);
}

export function clientIp(req: any): string {
  return String(req.headers?.["x-forwarded-for"] || req.ip || "unknown").split(",")[0].trim();
}

// ── Identity ────────────────────────────────────────────────────────────────

export interface Install {
  id: string; name: string; banned: boolean; bannedReason?: string; bannedUntil?: number | null;
}

const INSTALL_ID = /^[0-9a-f]{32}$/;
const TOKEN = /^[0-9a-f]{64}$/;

/** Parse "X-AG-Install: <installId>.<token>". Null when absent or malformed. */
export function parseInstallHeader(value: unknown): { installId: string; token: string } | null {
  const v = String(value || "").trim();
  const dot = v.indexOf(".");
  if (dot < 0) return null;
  const installId = v.slice(0, dot), token = v.slice(dot + 1);
  if (!INSTALL_ID.test(installId) || !TOKEN.test(token)) return null;
  return { installId, token };
}

/** The verified caller, or null when there is no valid header. */
export async function optionalInstall(req: any): Promise<Install | null> {
  const h = parseInstallHeader(req.headers?.["x-ag-install"]);
  if (!h) return null;
  const snap = await db().collection(INSTALLS).doc(h.installId).get();
  if (!snap.exists) return null;
  const d = snap.data() || {};
  const want = Buffer.from(String(d.tokenHash || ""), "hex");
  const got = Buffer.from(sha256(h.token), "hex");
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  return {
    id: h.installId, name: String(d.name || ""), banned: d.banned === true,
    bannedReason: d.bannedReason || "", bannedUntil: typeof d.bannedUntil === "number" ? d.bannedUntil : null,
  };
}

export async function requireInstall(req: any): Promise<Install> {
  const me = await optionalInstall(req);
  if (!me) throw new HttpError(401, "Please open the community again to sign in.");
  return me;
}

export function isBanned(me: Install, now: number = Date.now()): boolean {
  if (!me.banned) return false;
  return !me.bannedUntil || me.bannedUntil > now;
}

export function assertNotBanned(me: Install): void {
  if (!isBanned(me)) return;
  const until = me.bannedUntil
    ? ` until ${new Date(me.bannedUntil).toISOString().slice(0, 10)}`
    : "";
  throw new HttpError(403, `Your community access is paused${until}. See the community guidelines to appeal.`);
}

// ── Items ───────────────────────────────────────────────────────────────────

/** Fields derived from counts — written whenever counts change. */
export function derived(d: any, now: number = Date.now()) {
  const input = {
    ratingSum: Number(d.ratingSum) || 0,
    ratingCount: Number(d.ratingCount) || 0,
    reviewCount: Number(d.reviewCount) || 0,
    applyCount: Number(d.applyCount) || 0,
    createdAt: Number(d.createdAt) || now,
    aiRank: Number(d.aiRank) || 0,
  };
  return { score: computeScore(input, now), ratingAvg: ratingAvg(input.ratingSum, input.ratingCount) };
}

/** Item as the public API returns it (contract "Item"). */
export function publicItem(id: string, d: any, viewer?: string | null) {
  const out: any = {
    id,
    title: d.title || "",
    description: d.description || "",
    category: d.category || "other",
    kind: d.kind === "sequence" ? "sequence" : "look",
    look: d.look || null,
    authorName: d.authorName || "",
    createdAt: Number(d.createdAt) || 0,
    ratingAvg: ratingAvg(Number(d.ratingSum) || 0, Number(d.ratingCount) || 0),
    ratingCount: Number(d.ratingCount) || 0,
    reviewCount: Number(d.reviewCount) || 0,
    applyCount: Number(d.applyCount) || 0,
    score: Number(d.score) || 0,
  };
  if (out.kind === "sequence") out.steps = Array.isArray(d.steps) ? d.steps : [];
  if (d.aiSummary) out.aiSummary = String(d.aiSummary);
  if (viewer && d.authorId === viewer) {
    out.mine = true;
    out.status = d.status;
  }
  return out;
}

export function publicReview(id: string, d: any) {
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
export async function recomputeItem(itemId: string): Promise<void> {
  const ref = db().collection(ITEMS).doc(itemId);
  const reviews = await db().collection(REVIEWS).where("itemId", "==", itemId).get();
  let ratingSum = 0, ratingCount = 0, reviewCount = 0;
  reviews.forEach((r) => {
    const d = r.data();
    if (d.status !== "live") return;
    ratingSum += Number(d.stars) || 0;
    ratingCount += 1;
    if (d.text) reviewCount += 1;
  });
  await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const next = { ...snap.data(), ratingSum, ratingCount, reviewCount };
    tx.update(ref, { ratingSum, ratingCount, reviewCount, ...derived(next), reviewsChangedAt: Date.now() });
  });
}

// ── Live-item cache for listing ─────────────────────────────────────────────
// The library is small enough to hold in memory: one query per instance per
// minute serves every sort, filter and search with no extra indexes.

export interface CachedItem { id: string; d: any; }
let cache: { at: number; items: CachedItem[] } = { at: 0, items: [] };
const CACHE_MS = 60 * 1000;
export const MAX_LIVE = 3000;

export async function liveItems(force = false): Promise<CachedItem[]> {
  if (!force && Date.now() - cache.at < CACHE_MS) return cache.items;
  const snap = await db().collection(ITEMS)
    .where("status", "==", "live").orderBy("score", "desc").limit(MAX_LIVE).get();
  cache = { at: Date.now(), items: snap.docs.map((s) => ({ id: s.id, d: s.data() })) };
  return cache.items;
}

export function invalidateCache(): void { cache.at = 0; }
