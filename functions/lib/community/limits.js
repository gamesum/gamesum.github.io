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
exports.LimitError = exports.LIMITS = void 0;
exports.dayKey = dayKey;
exports.limitFor = limitFor;
exports.overLimit = overLimit;
exports.takeQuota = takeQuota;
/**
 * Per-install and per-network daily limits. The pure part (limitFor,
 * dayKey, overLimit) is unit tested; takeQuota() does the counting in a
 * Firestore transaction.
 *
 * Counters live in communityLimits/{key}_{day} with an expiresAt field so a
 * Firestore TTL policy on communityLimits.expiresAt can sweep them.
 */
const admin = __importStar(require("firebase-admin"));
const firestore_1 = require("firebase-admin/firestore");
exports.LIMITS = {
    submit: { max: 5, message: "That's 5 posts today. You can post more tomorrow." },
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
    const db = admin.firestore();
    const ref = db.collection("communityLimits").doc(`${kind}_${who}_${dayKey(now)}`);
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const used = snap.exists ? Number(snap.get("count")) || 0 : 0;
        if (overLimit(kind, used))
            throw new LimitError(exports.LIMITS[kind].message);
        tx.set(ref, {
            count: used + 1,
            expiresAt: firestore_1.Timestamp.fromMillis(now + 3 * 86400000),
        }, { merge: true });
    });
}
//# sourceMappingURL=limits.js.map