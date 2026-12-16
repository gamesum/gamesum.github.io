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
exports.submitLead = void 0;
exports.validateLead = validateLead;
exports.botReason = botReason;
const crypto_1 = require("crypto");
const firestore_1 = require("firebase-admin/firestore");
const functions = __importStar(require("firebase-functions"));
const clientIp_1 = require("./clientIp");
/**
 * POST /api/lead (hosting rewrite) from the website's quote forms.
 *
 * Two jobs:
 *  1. { kind: "bot", reason, ... }: the page caught a bot (honeypot filled or
 *     sent too fast) and shows it a fake success. Logged to contact_spam
 *     (server-only writes), nothing else happens.
 *  2. { doc, token, hp, elapsedMs }: a quote request, written to
 *     contact_submissions with exactly the same fields the pages write
 *     directly today, after a Cloudflare Turnstile check. onContactSubmissionCreated
 *     (contactNotify.ts) then emails / forwards it exactly as before.
 *
 * Pages only use job 2 once a Turnstile site key is set in docs/js/lead-guard.js.
 * Until then they keep writing to Firestore directly, as before.
 *
 * TURNING TURNSTILE ON (see the report / docs/js/lead-guard.js):
 *   firebase functions:secrets:set TURNSTILE_SECRET
 *   set TURNSTILE_SECRET_SET = true below, and the site key in lead-guard.js
 *   firebase deploy --only functions:submitLead,hosting
 * The secret is only declared when TURNSTILE_SECRET_SET is true, because a
 * declared secret that does not exist makes every functions deploy fail.
 * Without it the token is not checked (process.env.TURNSTILE_SECRET is empty).
 */
const TURNSTILE_SECRET_SET = true;
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const MIN_FILL_MS = 3000;
const SPAM_LOG_DAYS = 90;
const SOURCES = ["contact form", "landing page", "controller upgrade page", "model home", "mockup-offer"];
const PREFERRED = ["text", "call", "either"];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
/** Max length (exclusive, as in firestore.rules) of each optional string field. */
const OPTIONAL_STRINGS = {
    addressStreet: 200, addressCity: 100, addressState: 50, addressZip: 20,
    consentText: 600, smsMarketingConsentText: 600, promoCode: 40,
    status: 40, userAgent: 400,
};
const ALLOWED_KEYS = new Set([
    "name", "email", "phone", "address", "interest", "message",
    "addressStreet", "addressCity", "addressState", "addressZip",
    "marketingOptIn", "preferredContact", "source", "submittedAt",
    "status", "userAgent", "attribution", "promoCode", "consentText",
    "smsMarketingConsentText",
]);
const isStr = (v, max) => typeof v === "string" && v.length < max;
/**
 * Same checks firestore.rules applies to a direct create of
 * contact_submissions, so both paths accept and store the same documents.
 * Returns the document to store (submittedAt left to the caller) or an error.
 */
function validateLead(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return { error: "no lead" };
    const d = raw;
    for (const k of Object.keys(d))
        if (!ALLOWED_KEYS.has(k))
            return { error: `unknown field ${k}` };
    if (!isStr(d.name, 200) || d.name.length === 0)
        return { error: "name" };
    if (!isStr(d.email, 320) || (d.email.length > 0 && !EMAIL_RE.test(d.email)))
        return { error: "email" };
    if (!isStr(d.phone, 40))
        return { error: "phone" };
    if (!isStr(d.address, 300))
        return { error: "address" };
    if (!isStr(d.interest, 100))
        return { error: "interest" };
    if (!isStr(d.message, 5000))
        return { error: "message" };
    for (const [k, max] of Object.entries(OPTIONAL_STRINGS)) {
        if (k in d && !isStr(d[k], max))
            return { error: k };
    }
    if ("marketingOptIn" in d && typeof d.marketingOptIn !== "boolean")
        return { error: "marketingOptIn" };
    if ("source" in d && !SOURCES.includes(d.source))
        return { error: "source" };
    if ("preferredContact" in d && !PREFERRED.includes(d.preferredContact))
        return { error: "preferredContact" };
    if ("attribution" in d) {
        const a = d.attribution;
        if (!a || typeof a !== "object" || Array.isArray(a) || Object.keys(a).length >= 16)
            return { error: "attribution" };
        for (const v of Object.values(a)) {
            if (!["string", "number", "boolean"].includes(typeof v) || (typeof v === "string" && v.length > 2000)) {
                return { error: "attribution" };
            }
        }
    }
    const doc = { ...d };
    delete doc.submittedAt; // always the server's clock
    return { doc };
}
/** What the page tells us about how the form was filled. */
function botReason(hp, elapsedMs) {
    if (typeof hp === "string" && hp.trim() !== "")
        return "honeypot";
    if (typeof elapsedMs === "number" && elapsedMs >= 0 && elapsedMs < MIN_FILL_MS)
        return "too-fast";
    return "";
}
const clip = (v, max) => String(v ?? "").slice(0, max);
function clientIp(req) {
    // /api/lead arrives through Firebase Hosting. Turnstile, not this, stops bots.
    return (0, clientIp_1.hostingClientIp)(req);
}
/** Logs a caught bot. Server-only collection; nothing is sent anywhere. */
async function logSpam(reason, body, req) {
    const doc = (body.doc && typeof body.doc === "object" ? body.doc : {});
    const ip = clientIp(req);
    try {
        await (0, firestore_1.getFirestore)().collection("contact_spam").add({
            reason: clip(reason, 40),
            source: clip(body.source ?? doc.source, 60),
            page: clip(body.page, 120),
            elapsedMs: typeof body.elapsedMs === "number" ? Math.round(body.elapsedMs) : null,
            name: clip(doc.name, 200),
            email: clip(doc.email, 320),
            phone: clip(doc.phone, 40),
            message: clip(doc.message, 2000),
            userAgent: clip(req.headers["user-agent"], 300),
            // Hashed, enough to spot one sender hammering the form.
            ipHash: ip ? (0, crypto_1.createHash)("sha256").update(ip).digest("hex").slice(0, 16) : "",
            at: firestore_1.FieldValue.serverTimestamp(),
            // For a Firestore TTL policy on contact_spam.expireAt, if one is set up.
            expireAt: firestore_1.Timestamp.fromMillis(Date.now() + SPAM_LOG_DAYS * 86400000),
        });
    }
    catch (err) {
        functions.logger.error("contact_spam log failed", err);
    }
}
/**
 * Cloudflare Turnstile check. "" = passed or not configured; otherwise a
 * short reason. If Cloudflare itself cannot be reached, the lead passes:
 * an outage there must never cost a real customer.
 */
async function turnstileProblem(token, ip) {
    const secret = process.env.TURNSTILE_SECRET;
    if (!secret)
        return "";
    if (typeof token !== "string" || !token)
        return "turnstile: no token";
    try {
        const form = new URLSearchParams({ secret, response: token.slice(0, 2048) });
        if (ip)
            form.set("remoteip", ip);
        const r = await fetch(SITEVERIFY, {
            method: "POST",
            headers: { "user-agent": "AFTERGLO-Lighting/1.0 (afterglolighting.org)" },
            body: form,
            signal: AbortSignal.timeout(8000),
        });
        const j = (await r.json());
        if (j.success)
            return "";
        return `turnstile: ${(j["error-codes"] || []).join(",") || "failed"}`.slice(0, 120);
    }
    catch (err) {
        functions.logger.warn("Turnstile siteverify unreachable; lead allowed", err);
        return "";
    }
}
exports.submitLead = functions
    .runWith({ secrets: TURNSTILE_SECRET_SET ? ["TURNSTILE_SECRET"] : [] })
    .https.onRequest(async (req, res) => {
    if (req.method === "OPTIONS") {
        res.status(204).send("");
        return;
    }
    if (req.method !== "POST") {
        res.status(405).json({ error: "POST only" });
        return;
    }
    const body = (typeof req.body === "object" && req.body ? req.body : {});
    // A bot the page already caught: log it, answer like a success.
    if (body.kind === "bot") {
        await logSpam(clip(body.reason, 40) || "page", body, req);
        res.json({ ok: true });
        return;
    }
    // The same checks again here, in case a bot posts straight to this URL.
    const bot = botReason(body.hp, body.elapsedMs);
    if (bot) {
        await logSpam(bot, body, req);
        res.json({ ok: true, id: (0, firestore_1.getFirestore)().collection("contact_submissions").doc().id });
        return;
    }
    const v = validateLead(body.doc);
    if ("error" in v) {
        res.status(400).json({ error: `Please check the form (${v.error}).` });
        return;
    }
    const doc = { ...v.doc, submittedAt: firestore_1.FieldValue.serverTimestamp() };
    // A failed check still saves the lead, marked spam (no email, no
    // Porchlight), so a real person with a broken widget is never lost.
    const problem = await turnstileProblem(body.token, clientIp(req));
    if (problem) {
        doc.spam = true;
        doc.spamReasons = [problem];
    }
    else {
        // Passed Turnstile. Only these leads may start automated texts: a direct
        // Firestore write (the fallback path) cannot set this field (rules hasOnly).
        doc.verified = true;
    }
    try {
        const ref = await (0, firestore_1.getFirestore)().collection("contact_submissions").add(doc);
        res.json({ ok: true, id: ref.id });
    }
    catch (err) {
        functions.logger.error("submitLead write failed", err);
        res.status(500).json({ error: "Could not save. Please call or text us." });
    }
});
//# sourceMappingURL=submitLead.js.map