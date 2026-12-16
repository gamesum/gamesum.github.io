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
import * as admin from "firebase-admin";
import * as crypto from "crypto";
import { trustedClientIp } from "../clientIp";
import { computeScore, ratingAvg } from "./score";

let dbOverride: FirebaseFirestore.Firestore | null = null;
export const db = (): FirebaseFirestore.Firestore => dbOverride || admin.firestore();
/** Tests only: run against an in-memory Firestore. */
export function _setDbForTests(f: any): void { dbOverride = f; }
export const ITEMS = "communityItems";
export const REVIEWS = "communityReviews";
export const INSTALLS = "communityInstalls";
export const REPORTS = "communityReports";
export const APPLIES = "communityApplies";
export const DEDUPE = "communityDedupe";
export const CONTROLLER_BANS = "communityControllerBans";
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
  return (trustedClientIp(req) || "unknown");
}

// ── Identity ────────────────────────────────────────────────────────────────

export interface Install {
  id: string; name: string; banned: boolean; bannedReason?: string; bannedUntil?: number | null;
  /** Controllers (12 hex) this install has posted from. */
  controllers?: string[];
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
    controllers: Array.isArray(d.controllers) ? d.controllers.filter((c: unknown) => typeof c === "string") : [],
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

// ── Controller gate ─────────────────────────────────────────────────────────
// Posting and reviewing need a real AFTERGLO controller. The app sends
// "X-AG-Controller: <mac12hex>[,<mac12hex>...]" (the MACs of the controllers
// it has talked to, or "none"). A MAC counts when that controller has
// reported to us: its run hours (controllerHours/{MAC}, fw 1.1.0+, sent by
// the app) or a remote-support check-in (supportDevices/{mac}, fw 1.4.0+).
// This is a soft proof (a MAC is not a secret) but it ties every post to a
// controller we sold, lets limits and bans follow the controller instead of
// an app install, and keeps out people with no AFTERGLO lights at all.

export const REQUIRE_CONTROLLER = true;
const HOURS_VERIFY_CUTOFF_MS = Date.parse("2026-12-17T00:00:00Z");
const CONTROLLER_ID = /^[0-9a-f]{12}$/;
const MAX_CONTROLLERS = 8;

export const MSG_UPDATE_APP = "Please update the AFTERGLO app to share and review looks.";
export const MSG_NEED_CONTROLLER =
  "Sharing and reviews need your AFTERGLO lights. Open the app at home with your lights on, then try again.";

/** Null when the header is absent (an older app); else the valid ids in it. */
export function parseControllerHeader(value: unknown): string[] | null {
  if (value == null) return null;
  const out: string[] = [];
  for (const part of String(value).split(",").slice(0, MAX_CONTROLLERS)) {
    const id = part.trim().replace(/[:-]/g, "").toLowerCase();
    if (CONTROLLER_ID.test(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The ids that belong to controllers that have reported to us. */
export async function knownControllers(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const checks = await Promise.all(ids.map(async (id) => {
    const sd = await db().collection("supportDevices").doc(id).get();
    if (sd.exists) return sd.get("blocked") === true ? null : id;
    const ch = await db().collection("controllerHours").doc(id.toUpperCase()).get();
    if (!ch.exists) return null;
    // App-reported hours are unauthenticated: only a record the controller
    // itself confirmed (or one that predates the split) proves the MAC.
    const verified = !!ch.get("verifiedAtMs");
    const first = Number(ch.get("firstSeenMs") || 0);
    return verified || first < HOURS_VERIFY_CUTOFF_MS ? id : null;
  }));
  return checks.filter((x): x is string => !!x);
}

/** Throws when any of these controllers carries an active ban. */
export async function assertControllersNotBanned(ids: string[], now: number = Date.now()): Promise<void> {
  if (!ids.length) return;
  const snaps = await Promise.all(ids.map((id) => db().collection(CONTROLLER_BANS).doc(id).get()));
  for (const s of snaps) {
    if (!s.exists) continue;
    const until = s.get("until");
    if (typeof until === "number" && until <= now) continue;
    assertNotBanned({ id: "", name: "", banned: true, bannedUntil: typeof until === "number" ? until : null });
  }
}

/**
 * The controller a post or review is made from, or throws a plain 403.
 * Remembers it on the install so moderators (and bans) can see it.
 */
export async function requireController(req: any, me: Install): Promise<string> {
  const ids = parseControllerHeader(req.headers?.["x-ag-controller"]);
  if (ids == null) {
    if (REQUIRE_CONTROLLER) throw new HttpError(403, MSG_UPDATE_APP);
    return "";
  }
  const known = await knownControllers(ids);
  if (!known.length) {
    if (REQUIRE_CONTROLLER) throw new HttpError(403, MSG_NEED_CONTROLLER);
    return "";
  }
  await assertControllersNotBanned(known);
  const have = me.controllers || [];
  const add = known.filter((k) => !have.includes(k));
  if (add.length) {
    const next = [...have, ...add].slice(-16);
    await db().collection(INSTALLS).doc(me.id).update({ controllers: next });
    me.controllers = next;
  }
  return known[0];
}

/**
 * The controller this request comes from when the server knows it, else one
 * the install proved earlier, else "". Never throws for a missing, unknown or
 * banned controller: callers use it to decide whether a vote counts.
 */
export async function countingController(req: any, me: Install): Promise<string> {
  try {
    const ctl = await requireController(req, me);
    if (ctl) return ctl;
  } catch (e) {
    if (!(e instanceof HttpError)) throw e;
    if (e.status === 403 && /access is paused/i.test(e.message)) return ""; // banned controller
  }
  return me.controllers && me.controllers.length ? me.controllers[0] : "";
}

// ── Duplicate uploads ───────────────────────────────────────────────────────

/** Optional client upload id: 16-64 of [A-Za-z0-9_-]. Null when absent or bad. */
export function parseClientId(raw: unknown): string | null {
  const v = typeof raw === "string" ? raw.trim() : "";
  return /^[A-Za-z0-9_-]{16,64}$/.test(v) ? v : null;
}

/** The item id for a client upload id: the same retry always lands on the same doc. */
export function itemIdForClient(installId: string, clientId: string): string {
  return sha256(`item|${installId}|${clientId}`).slice(0, 28);
}

function stripMeta(look: any) {
  if (!look || typeof look !== "object") return null;
  const { id: _i, name: _n, description: _d, category: _c, ...rest } = look;
  return rest;
}

function stable(v: any): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * Key for "the same author posted the same thing": title (case-insensitive),
 * kind and the light settings. Validated looks only, so it is canonical.
 */
export function dedupeKey(installId: string, p: { title: string; kind: string; look: any; steps: any[] | null }): string {
  const body = {
    t: p.title.trim().toLowerCase(), k: p.kind,
    l: p.kind === "sequence" ? null : stripMeta(p.look),
    s: p.steps ? p.steps.map((s: any) => ({ l: stripMeta(s.look), sec: s.seconds })) : null,
  };
  return sha256(`dup|${installId}|${stable(body)}`).slice(0, 32);
}

/** How long a repeated identical upload returns the first one. */
export const DEDUPE_MS = 24 * 3600 * 1000;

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
