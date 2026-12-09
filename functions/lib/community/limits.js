"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LimitError = exports.LIMITS = void 0;
exports.dayKey = dayKey;
exports.limitFor = limitFor;
exports.overLimit = overLimit;
exports.takeQuota = takeQuota;
exports.readQuota = readQuota;
exports.writeQuota = writeQuota;
/**
 * Per-install and per-network daily limits. The pure part (limitFor,
 * dayKey, overLimit) is unit tested; takeQuota() does the counting in a
 * Firestore transaction.
 *
 * Counters live in communityLimits/{key}_{day} with an expiresAt field so a
 * Firestore TTL policy on communityLimits.expiresAt can sweep them.
 */
const firestore_1 = require("firebase-admin/firestore");
const store_1 = require("./store");
exports.LIMITS = {
    submit: { max: 5, message: "That's 5 posts today. You can post more tomorrow." },
    // Per controller, across every phone and reinstall in the house.
    submitController: { max: 10, message: "That's 10 posts from these lights today. You can post more tomorrow." },
    review: { max: 30, message: "That's 30 reviews today. You can review more tomorrow." },
    report: { max: 20, message: "You've sent a lot of reports today. Thank you. Try again tomorrow." },
    rename: { max: 5, message: "You've changed your name a lot today. Try again tomorrow." },
    register: { max: 10, message: "Too many sign-ups from this network today. Try again tomorrow." },
    apply: { max: 500, message: "Too many requests today." },
    webReport: { max: 10, message: "You've sent a lot of reports today. Thank you. Try again tomorrow." },
};
class LimitError extends Error {
    constructor(message) {
        super(message);
        this.status = 429;
    }
}
exports.LimitError = LimitError;
/** UTC day, "2026-12-08". */
function dayKey(now = Date.now()) {
    return new Date(now).toISOString().slice(0, 10);
}
function limitFor(kind) {
    return exports.LIMITS[kind].max;
}
/** True when one more action would go past the limit. */
function overLimit(kind, usedToday) {
    return (Number(usedToday) || 0) >= limitFor(kind);
}
/**
 * Count one action against `who` (an install id or "ip_<hash>") or throw
 * LimitError with a plain message. Runs inside its own transaction.
 */
async function takeQuota(kind, who, now = Date.now()) {
    await (0, store_1.db)().runTransaction(async (tx) => {
        const q = await readQuota(tx, kind, who, now);
        writeQuota(tx, q, now);
    });
}
/** Inside a caller's transaction: read a counter, throw LimitError when full. */
async function readQuota(tx, kind, who, now = Date.now()) {
    const ref = (0, store_1.db)().collection("communityLimits").doc(`${kind}_${who}_${dayKey(now)}`);
    const snap = await tx.get(ref);
    const used = snap.exists ? Number(snap.get("count")) || 0 : 0;
    if (overLimit(kind, used))
        throw new LimitError(exports.LIMITS[kind].message);
    return { ref, used };
}
/** Count one use of a counter read with readQuota (after all reads). */
function writeQuota(tx, q, now = Date.now()) {
    tx.set(q.ref, { count: q.used + 1, expiresAt: firestore_1.Timestamp.fromMillis(now + 3 * 86400000) }, { merge: true });
}
//# sourceMappingURL=limits.js.map