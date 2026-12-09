/**
 * Community library — public HTTP API (contract: BRIEF_COMMUNITY_CONTRACT.md).
 *
 *   GET  communityList     browse (live only), sort top|new|trending
 *   GET  communityGet      one item + newest 50 live reviews
 *   POST communityRegister {name} -> {installId, token}
 *   POST communityRename   {name}
 *   POST communitySubmit   {title, description, category, kind, look?, steps?}
 *   POST communityReview   {id, stars, text}
 *   POST communityReport   {id, reviewId?, reason}   (header optional: the website reports by IP)
 *   POST communityApplied  {id}
 *   POST communityDelete   {id}
 *
 * Callers identify with "X-AG-Install: <installId>.<token>". Errors are
 * HTTP 4xx {error: "<plain message>"}.
 */
import { onRequest } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import * as crypto from "crypto";

import { checkText, cleanMultiline, cleanText, searchWords } from "./filter";
import { LimitError, takeQuota, dayKey } from "./limits";
import { decodeCursor, encodeCursor, filterAndSort, parseSort, querySignature } from "./listing";
import {
  APPLIES, HttpError, INSTALLS, ITEMS, REPORTS, REPORT_HIDE_AT, REVIEWS,
  assertNotBanned, clientIp, db, derived, invalidateCache, ipKey, liveItems, optionalInstall,
  publicItem, publicReview, recomputeItem, requireInstall, reviewIdFor, sha256,
} from "./store";
import {
  CATEGORIES, InputError, REVIEW_MAX, validateCategory, validateDescription, validateKind,
  validateLook, validateName, validateSteps, validateTitle,
} from "./validate";

const ALLOWED_ORIGINS: (string | RegExp)[] = [
  "https://afterglolighting.org",
  "https://www.afterglolighting.org",
  "https://afterglo-website-fbb89.web.app",
  "https://afterglo-website-fbb89.firebaseapp.com",
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
];

const opts = {
  region: "us-central1",
  memory: "256MiB" as const,
  timeoutSeconds: 20,
  maxInstances: 10,
  cors: ALLOWED_ORIGINS,
};

const MAX_BODY = 64 * 1024;
const ID = /^[A-Za-z0-9]{10,40}$/;

type Handler = (req: any, res: any) => Promise<void>;

/** Method check, body size, and the error -> {error} mapping. */
function endpoint(method: "GET" | "POST", fn: Handler) {
  return onRequest(opts, async (req, res) => {
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    if (req.method !== method) { res.status(405).json({ error: "Method not allowed." }); return; }
    if (method === "POST") {
      let size = 0;
      try { size = JSON.stringify(req.body || {}).length; } catch (_) { size = MAX_BODY + 1; }
      if (size > MAX_BODY) { res.status(413).json({ error: "That's too large to post." }); return; }
      if (req.body == null || typeof req.body !== "object" || Array.isArray(req.body)) {
        res.status(400).json({ error: "Bad request." }); return;
      }
    }
    try {
      await fn(req, res);
    } catch (e: any) {
      if (e instanceof InputError || e instanceof LimitError || e instanceof HttpError) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      console.error("community error", String(e && e.stack || e).slice(0, 800));
      res.status(500).json({ error: "Something went wrong. Please try again." });
    }
  });
}

function idOf(raw: unknown): string {
  const id = String(raw || "");
  if (!ID.test(id)) throw new HttpError(400, "That look wasn't found.");
  return id;
}

// ── Browse ──────────────────────────────────────────────────────────────────

export const communityList = endpoint("GET", async (req, res) => {
  const sort = parseSort(req.query.sort);
  const catRaw = String(req.query.category || "").toLowerCase();
  const category = (CATEGORIES as readonly string[]).includes(catRaw) ? catRaw : "";
  const kindRaw = String(req.query.kind || "").toLowerCase();
  const kind = kindRaw === "look" || kindRaw === "sequence" ? kindRaw : "";
  const q = cleanText(req.query.q, 60);
  let limit = parseInt(String(req.query.limit || "30"), 10);
  if (!Number.isInteger(limit) || limit < 1) limit = 30;
  limit = Math.min(50, limit);
  const sig = querySignature({ sort, category, kind, q });
  const offset = decodeCursor(req.query.cursor, sig);

  const viewer = await optionalInstall(req);
  const rows = await liveItems();
  const { page, nextOffset } = filterAndSort(rows, { sort, category, kind, q, limit, offset });
  res.set("Cache-Control", viewer ? "private, no-store" : "public, max-age=30, s-maxage=30");
  res.json({
    items: page.map((r) => publicItem(r.id, r.d, viewer?.id)),
    next: nextOffset == null ? null : encodeCursor(nextOffset, sig),
  });
});

export const communityGet = endpoint("GET", async (req, res) => {
  const id = idOf(req.query.id);
  const viewer = await optionalInstall(req);
  const snap = await db().collection(ITEMS).doc(id).get();
  const d = snap.data();
  const mine = !!(viewer && d && d.authorId === viewer.id);
  if (!snap.exists || !d || (d.status !== "live" && !(mine && d.status === "hidden"))) {
    throw new HttpError(404, "That look isn't available.");
  }
  const rs = await db().collection(REVIEWS).where("itemId", "==", id)
    .orderBy("createdAt", "desc").limit(120).get();
  const reviews = rs.docs.filter((r) => r.get("status") === "live").slice(0, 50)
    .map((r) => publicReview(r.id, r.data()));
  const out: any = { item: publicItem(id, d, viewer?.id), reviews };
  if (viewer) {
    const mineSnap = await db().collection(REVIEWS).doc(reviewIdFor(id, viewer.id)).get();
    if (mineSnap.exists && mineSnap.get("status") !== "removed") out.myReview = publicReview(mineSnap.id, mineSnap.data());
  }
  res.set("Cache-Control", viewer ? "private, no-store" : "public, max-age=30, s-maxage=30");
  res.json(out);
});

// ── Identity ────────────────────────────────────────────────────────────────

export const communityRegister = endpoint("POST", async (req, res) => {
  const name = validateName(req.body.name);
  await takeQuota("register", ipKey(clientIp(req)));
  const installId = crypto.randomBytes(16).toString("hex");
  const token = crypto.randomBytes(32).toString("hex");
  await db().collection(INSTALLS).doc(installId).set({
    tokenHash: sha256(token),
    name,
    createdAt: Date.now(),
    banned: false,
    ipKey: ipKey(clientIp(req)),
  });
  res.json({ installId, token, name });
});

export const communityRename = endpoint("POST", async (req, res) => {
  const me = await requireInstall(req);
  assertNotBanned(me);
  const name = validateName(req.body.name);
  await takeQuota("rename", me.id);
  await db().collection(INSTALLS).doc(me.id).update({ name, renamedAt: Date.now() });
  // Carry the new name onto their posts and reviews (best effort, capped).
  const [items, reviews] = await Promise.all([
    db().collection(ITEMS).where("authorId", "==", me.id).limit(300).get(),
    db().collection(REVIEWS).where("installId", "==", me.id).limit(300).get(),
  ]);
  const batch = db().batch();
  items.forEach((s) => batch.update(s.ref, {
    authorName: name,
    words: searchWords(s.get("title") || "", s.get("description") || "", name, s.get("category") || ""),
  }));
  reviews.forEach((s) => batch.update(s.ref, { authorName: name }));
  if (items.size || reviews.size) await batch.commit();
  invalidateCache();
  res.json({ ok: true, name });
});

// ── Posting ─────────────────────────────────────────────────────────────────

export const communitySubmit = endpoint("POST", async (req, res) => {
  const me = await requireInstall(req);
  assertNotBanned(me);
  const b = req.body;
  const title = validateTitle(b.title);
  const description = validateDescription(b.description);
  const category = validateCategory(b.category);
  const kind = validateKind(b.kind);
  const ref = db().collection(ITEMS).doc();
  const meta = { id: `community-${ref.id}`, name: title, description, category };
  let look = null;
  let steps = null;
  if (kind === "sequence") {
    steps = validateSteps(b.steps, ref.id, title, category);
    look = b.look ? validateLook(b.look, meta) : { ...steps[0].look, ...meta };
  } else {
    look = validateLook(b.look, meta);
  }
  await takeQuota("submit", me.id);
  const now = Date.now();
  const doc: any = {
    title, description, category, kind, look,
    authorId: me.id, authorName: me.name,
    createdAt: now, updatedAt: now,
    status: "live",
    ratingSum: 0, ratingCount: 0, reviewCount: 0, applyCount: 0, reportCount: 0,
    aiRank: 0,
    words: searchWords(title, description, me.name, category),
  };
  if (steps) doc.steps = steps;
  Object.assign(doc, derived(doc, now));
  await ref.set(doc);
  invalidateCache();
  res.json({ id: ref.id, status: "live" });
});

export const communityDelete = endpoint("POST", async (req, res) => {
  const me = await requireInstall(req);
  const id = idOf(req.body.id);
  const ref = db().collection(ITEMS).doc(id);
  const snap = await ref.get();
  if (!snap.exists || snap.get("authorId") !== me.id) throw new HttpError(404, "That look wasn't found.");
  if (snap.get("status") !== "removed") {
    await ref.update({ status: "removed", removedBy: "author", removedAt: Date.now() });
  }
  invalidateCache();
  res.json({ ok: true });
});

// ── Reviews ─────────────────────────────────────────────────────────────────

export const communityReview = endpoint("POST", async (req, res) => {
  const me = await requireInstall(req);
  assertNotBanned(me);
  const id = idOf(req.body.id);
  const stars = Number(req.body.stars);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new InputError("Pick 1 to 5 stars.");
  const text = cleanMultiline(req.body.text, REVIEW_MAX + 50);
  if (text.length > REVIEW_MAX) throw new InputError(`Reviews are up to ${REVIEW_MAX} characters.`);
  const f = checkText(text);
  if (!f.ok) throw new InputError(f.message);
  await takeQuota("review", me.id);

  const itemRef = db().collection(ITEMS).doc(id);
  const rid = reviewIdFor(id, me.id);
  const revRef = db().collection(REVIEWS).doc(rid);
  const now = Date.now();
  await db().runTransaction(async (tx) => {
    const [itemSnap, revSnap] = await Promise.all([tx.get(itemRef), tx.get(revRef)]);
    const item = itemSnap.data();
    if (!itemSnap.exists || !item || item.status !== "live") throw new HttpError(404, "That look isn't available.");
    if (item.authorId === me.id) throw new HttpError(403, "You can't review your own post.");
    const old = revSnap.exists ? revSnap.data() || {} : null;
    if (old && old.status === "removed") throw new HttpError(403, "Your review of this post was removed by a moderator.");
    const status = old && old.status === "hidden" ? "hidden" : "live";
    let { ratingSum = 0, ratingCount = 0, reviewCount = 0 } = item;
    if (status === "live") {
      if (old && old.status === "live") {
        ratingSum += stars - (Number(old.stars) || 0);
        reviewCount += (text ? 1 : 0) - (old.text ? 1 : 0);
      } else {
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
    tx.update(itemRef, { ratingSum, ratingCount, reviewCount, reviewsChangedAt: now, ...derived(next, now) });
  });
  invalidateCache();
  res.json({ ok: true });
});

// ── Reports ─────────────────────────────────────────────────────────────────

const REASONS = new Set(["hate", "harassment", "sexual", "violence", "spam", "personal", "impersonation", "copyright", "illegal", "other"]);

export const communityReport = endpoint("POST", async (req, res) => {
  const me = await optionalInstall(req);
  let reporter: string, via: string;
  if (me) {
    assertNotBanned(me);
    reporter = me.id; via = "app";
    await takeQuota("report", me.id);
  } else {
    reporter = ipKey(clientIp(req)); via = "web";
    await takeQuota("webReport", reporter);
  }
  const id = idOf(req.body.id);
  const reviewId = req.body.reviewId ? String(req.body.reviewId) : null;
  if (reviewId && !/^[0-9a-f]{24}$/.test(reviewId)) throw new HttpError(400, "That review wasn't found.");
  const reasonRaw = cleanText(req.body.reason, 200);
  const code = reasonRaw.toLowerCase().split(/[^a-z]/)[0];
  const reason = REASONS.has(code) ? reasonRaw : (reasonRaw || "other");

  const targetRef = reviewId ? db().collection(REVIEWS).doc(reviewId) : db().collection(ITEMS).doc(id);
  const reportRef = db().collection(REPORTS).doc(sha256(`report|${id}|${reviewId || ""}|${reporter}`).slice(0, 32));
  const now = Date.now();
  let hidden = false;
  await db().runTransaction(async (tx) => {
    const [t, r] = await Promise.all([tx.get(targetRef), tx.get(reportRef)]);
    const td = t.data();
    if (!t.exists || !td || (reviewId && td.itemId !== id)) throw new HttpError(404, "That wasn't found.");
    if (r.exists) return;   // one report per person per target
    const count = (Number(td.reportCount) || 0) + 1;
    tx.set(reportRef, {
      itemId: id, reviewId, reason, reporter, via, createdAt: now, open: true,
      targetType: reviewId ? "review" : "item",
    });
    const upd: any = { reportCount: count, lastReportAt: now };
    if (count >= REPORT_HIDE_AT && td.status === "live") {
      upd.status = "hidden"; upd.hiddenReason = "reports"; upd.hiddenAt = now;
      hidden = true;
    }
    tx.update(targetRef, upd);
  });
  if (hidden) {
    if (reviewId) await recomputeItem(id);
    invalidateCache();
  }
  res.json({ ok: true });
});

// ── Uses ────────────────────────────────────────────────────────────────────

export const communityApplied = endpoint("POST", async (req, res) => {
  const me = await requireInstall(req);
  const id = idOf(req.body.id);
  const now = Date.now();
  const markRef = db().collection(APPLIES).doc(`${id}_${me.id}_${dayKey(now)}`);
  const itemRef = db().collection(ITEMS).doc(id);
  await db().runTransaction(async (tx) => {
    const [mark, item] = await Promise.all([tx.get(markRef), tx.get(itemRef)]);
    const d = item.data();
    if (mark.exists || !item.exists || !d || d.status !== "live") return;
    tx.set(markRef, { expiresAt: Timestamp.fromMillis(now + 2 * 86400000) });
    const applyCount = (Number(d.applyCount) || 0) + (d.authorId === me.id ? 0 : 1);
    tx.update(itemRef, { applyCount, ...derived({ ...d, applyCount }, now) });
  });
  res.json({ ok: true });
});
