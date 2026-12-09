/**
 * Per-install and per-network daily limits. The pure part (limitFor,
 * dayKey, overLimit) is unit tested; takeQuota() does the counting in a
 * Firestore transaction.
 *
 * Counters live in communityLimits/{key}_{day} with an expiresAt field so a
 * Firestore TTL policy on communityLimits.expiresAt can sweep them.
 */
import { Timestamp } from "firebase-admin/firestore";
import { db } from "./store";

export type LimitKind = "submit" | "submitController" | "review" | "report" | "rename" | "register" | "apply" | "webReport";

export const LIMITS: Record<LimitKind, { max: number; message: string }> = {
  submit:    { max: 5,   message: "That's 5 posts today. You can post more tomorrow." },
  // Per controller, across every phone and reinstall in the house.
  submitController: { max: 10, message: "That's 10 posts from these lights today. You can post more tomorrow." },
  review:    { max: 30,  message: "That's 30 reviews today. You can review more tomorrow." },
  report:    { max: 20,  message: "You've sent a lot of reports today. Thank you. Try again tomorrow." },
  rename:    { max: 5,   message: "You've changed your name a lot today. Try again tomorrow." },
  register:  { max: 10,  message: "Too many sign-ups from this network today. Try again tomorrow." },
  apply:     { max: 500, message: "Too many requests today." },
  webReport: { max: 10,  message: "You've sent a lot of reports today. Thank you. Try again tomorrow." },
};

export class LimitError extends Error {
  status = 429;
  constructor(message: string) { super(message); }
}

/** UTC day, "2026-12-08". */
export function dayKey(now: number = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function limitFor(kind: LimitKind): number {
  return LIMITS[kind].max;
}

/** True when one more action would go past the limit. */
export function overLimit(kind: LimitKind, usedToday: number): boolean {
  return (Number(usedToday) || 0) >= limitFor(kind);
}

/**
 * Count one action against `who` (an install id or "ip_<hash>") or throw
 * LimitError with a plain message. Runs inside its own transaction.
 */
export async function takeQuota(kind: LimitKind, who: string, now: number = Date.now()): Promise<void> {
  await db().runTransaction(async (tx) => {
    const q = await readQuota(tx, kind, who, now);
    writeQuota(tx, q, now);
  });
}

export interface QuotaRead { ref: FirebaseFirestore.DocumentReference; used: number; }

/** Inside a caller's transaction: read a counter, throw LimitError when full. */
export async function readQuota(tx: FirebaseFirestore.Transaction, kind: LimitKind, who: string,
  now: number = Date.now()): Promise<QuotaRead> {
  const ref = db().collection("communityLimits").doc(`${kind}_${who}_${dayKey(now)}`);
  const snap = await tx.get(ref);
  const used = snap.exists ? Number(snap.get("count")) || 0 : 0;
  if (overLimit(kind, used)) throw new LimitError(LIMITS[kind].message);
  return { ref, used };
}

/** Count one use of a counter read with readQuota (after all reads). */
export function writeQuota(tx: FirebaseFirestore.Transaction, q: QuotaRead, now: number = Date.now()): void {
  tx.set(q.ref, { count: q.used + 1, expiresAt: Timestamp.fromMillis(now + 3 * 86400000) }, { merge: true });
}
