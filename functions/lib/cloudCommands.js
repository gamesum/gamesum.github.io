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
exports._test = exports.checkTypedBody = exports.queueDeviceCommand = exports.cloudControl = void 0;
exports.rateHit = rateHit;
exports.parseOwnerHeader = parseOwnerHeader;
exports.matchOwner = matchOwner;
exports.verifyOwners = verifyOwners;
exports.fastLive = fastLive;
exports.publicState = publicState;
exports.waitForResult = waitForResult;
exports.sendAndWait = sendAndWait;
exports.waitAgain = waitAgain;
/**
 * Cloud control: "Control from anywhere" in the AFTERGLO app, and the fast
 * channel that Alexa and Google Home commands also ride on.
 *
 * ONE HTTPS function, `cloudControl`, with two kinds of caller:
 *
 *   /device/take   the controller fetching its commands (firmware 1.9.1+),
 *                  right after a Realtime Database poke (rtdbChannel.js).
 *                  Authenticated exactly like the check-in: X-AG-Mac +
 *                  X-AG-Secret (the controller's own 256-bit secret; only its
 *                  SHA-256 is stored). Answers at once; results of the
 *                  commands come back on the next take.
 *   /device/wait   the old 25 s long-poll (1.9.1 test builds only). Answers
 *                  410, which makes those builds back off for an hour.
 *   /app/...       the customer's app, away from home. Authenticated by a
 *                  pairing key in the X-AG-Owner header (NOT Authorization:
 *                  Google's front end treats any Bearer value there as a
 *                  Google identity token and refuses the request).
 *
 * One function on purpose: the app's command request warms the instance the
 * controller's take lands on a second later.
 *
 * PAIRING (no customer accounts, no passwords):
 *   1. Only on the home network, the app asks the controller to pair
 *      (POST /api/v1/cloud/pair, a local route no cloud command can reach;
 *      refused over the setup hotspot, whose password is shared).
 *   2. The controller makes a random 256-bit key, keeps only its SHA-256, and
 *      hands the key to the app once.
 *   3. At its next check-in (made at once) the controller reports the hashes
 *      of every paired phone. The server stores exactly that list: the
 *      controller is the source of truth. "Remove all phones" or switching
 *      the feature off on the controller empties it, and every phone and
 *      every Alexa / Google link for that controller stops working at the
 *      next check-in (the pairing epoch changes too).
 *   4. The app sends the key in X-AG-Owner; the server hashes it and compares
 *      against that list in constant time.
 *
 * WHAT A PAIRED PHONE CAN DO: read the state the controller last reported,
 * and queue typed lighting commands (state / preset). Nothing else: the
 * controller maps each type to one fixed local route and refuses the rest,
 * and it never sends WiFi credentials or its location anywhere.
 *
 * Header format: X-AG-Owner: <deviceId>.<key>[,<deviceId>.<key>...]
 *   deviceId = the MAC as 12 lowercase hex, key = 64 lowercase hex. A house
 *   with several controllers sends one pair per controller (at most 8).
 */
const admin = __importStar(require("firebase-admin"));
const https_1 = require("firebase-functions/v2/https");
const clientIp_1 = require("./clientIp");
const links_1 = require("./smartHome/links");
// Control from anywhere plan (off until CLOUD_PLAN_ENFORCED=true; see cloudPlanCheck.js).
// eslint-disable-next-line @typescript-eslint/no-var-requires
const plan = require("./cloudPlanCheck");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ds = require("./deviceSupport");
const { MAC, DEVICE_ID, SECRET, sha256Hex, sameHash, field, takeCommands, recordResults, typedBody, } = ds._internal;
const db = () => admin.firestore();
const FAST_LIVE_MS = 75000; // an old long-poll seen this recently = online
// The stream is reported at every check-in (every 2 min) and proved on every
// take: two missed check-ins and a little slack = offline.
const STREAM_LIVE_MS = 330000;
// Poll mode (fw 1.9.7+, no stream): the controller checks in every 45 s idle,
// 15 s in a session. Three missed idle check-ins and a little slack = offline.
const POLL_LIVE_MS = 150000;
// A phone using the lights away from home keeps the controller on 15 s
// check-ins for this long after its last call (like an admin support session).
const APP_SESSION_MS = 5 * 60000;
const APP_WAIT_MS = 9000; // the app waits this long for the result
const KEY = /^[0-9a-f]{64}$/;
const MAX_OWNER_PAIRS = 8;
const MAX_BODY_BYTES = 16 * 1024;
// ── Rate limits ───────────────────────────────────────────────────────────────
function ipOf(req) {
    return (0, clientIp_1.trustedClientIp)(req);
}
/** Count one hit against [key] in a fixed window; false once over [limit]. */
async function rateHit(key, limit, windowMs) {
    const win = Math.floor(Date.now() / windowMs);
    const ref = db().collection("cloudRate").doc(`${sha256Hex("ag-rate:" + key).slice(0, 32)}_${win}`);
    return db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const n = snap.exists ? (snap.data()?.n || 0) : 0;
        if (n >= limit)
            return false;
        tx.set(ref, {
            n: n + 1,
            // Firestore TTL policy on cloudRate.expireAt deletes old windows.
            expireAt: admin.firestore.Timestamp.fromMillis((win + 2) * windowMs),
        }, { merge: true });
        return true;
    });
}
function parseOwnerHeader(v) {
    const raw = String(v || "");
    if (!raw || raw.length > MAX_OWNER_PAIRS * 80)
        return [];
    const out = [];
    for (const part of raw.split(",").slice(0, MAX_OWNER_PAIRS)) {
        const [id, key] = part.trim().split(".");
        if (DEVICE_ID.test(id || "") && KEY.test(key || "") && !out.some((o) => o.id === id)) {
            out.push({ id, key });
        }
    }
    return out;
}
/** The phone id whose key hash matches, or null. Constant-time per compare. */
function matchOwner(owners, key) {
    if (!owners || typeof owners !== "object")
        return null;
    const h = sha256Hex(key);
    let found = null;
    for (const [pid, hash] of Object.entries(owners)) {
        if (typeof hash === "string" && SECRET.test(hash) && sameHash(hash, h))
            found = pid;
    }
    return found;
}
/** Every controller in the header whose key is currently paired with it. */
async function verifyOwners(pairs) {
    const out = [];
    for (const p of pairs) {
        const ref = db().collection("supportDevices").doc(p.id);
        const snap = await ref.get();
        const d = snap.exists ? snap.data() : null;
        if (!d || d.blocked === true || d.cloudControl !== true)
            continue;
        const phone = matchOwner(d.owners, p.key);
        if (phone)
            out.push({ id: p.id, phone, d, ref });
    }
    return out;
}
function fastLive(d, now = Date.now()) {
    return (d.pollMode === true && typeof d.checkinAtMs === "number" && now - d.checkinAtMs < POLL_LIVE_MS) ||
        (typeof d.streamAtMs === "number" && now - d.streamAtMs < STREAM_LIVE_MS) ||
        (typeof d.waitAtMs === "number" && now - d.waitAtMs < FAST_LIVE_MS);
}
function parseField(s) {
    if (typeof s !== "string")
        return null;
    try {
        return JSON.parse(s);
    }
    catch (_) {
        return null;
    }
}
/** Poll mode: note that a phone is using the lights away from home, so the
 *  next check-in answers "come back in 15 s". At most one write a minute. */
async function touchAppSession(v) {
    if (v.d.pollMode !== true)
        return;
    const now = Date.now();
    if ((Number(v.d.appUntilMs) || 0) > now + APP_SESSION_MS - 60000)
        return;
    await v.ref.update({ appUntilMs: now + APP_SESSION_MS }).catch(() => undefined);
}
/** What the app (and the smart-home handlers) may know about a controller. */
function publicState(d, now = Date.now()) {
    const snap = d.snapshot || {};
    return {
        name: typeof d.name === "string" ? d.name : "",
        fw: typeof d.fw === "string" ? d.fw : "",
        online: fastLive(d, now),
        lastSeenMs: d.lastSeen?.toMillis?.() || null,
        stateAtMs: typeof d.stateAtMs === "number" ? d.stateAtMs : null,
        state: parseField(snap.state),
        segments: parseField(snap.segments),
        schedule: parseField(snap.schedule),
    };
}
/** Wait until [cref] reaches a final status, or [ms] pass. Returns its data. */
function waitForResult(cref, ms) {
    return new Promise((resolve) => {
        let done = false;
        let unsub = () => undefined;
        let last = null;
        const finish = () => {
            if (done)
                return;
            done = true;
            clearTimeout(t);
            unsub();
            resolve(last);
        };
        const t = setTimeout(finish, ms);
        unsub = cref.onSnapshot((s) => {
            last = s.exists ? s.data() : null;
            const st = last && last.status;
            if (st && !["queued", "sent"].includes(st))
                finish();
        }, () => finish());
    });
}
const cmdRef = (id, cid) => db().collection("supportDevices").doc(id).collection("commands").doc(cid);
/** What the app sees for a command record after a wait. */
async function resultOf(id, cid, r) {
    if (r && r.status === "cancelled" && r.result?.body === "replaced") {
        return { status: "replaced", httpStatus: 0, state: null, id: cid };
    }
    if (!r || r.status === "queued" || r.status === "sent") {
        // Never even fetched: the stream is gone, whatever the last check-in
        // said. Show the lights offline until the controller proves otherwise.
        if (r && r.status === "queued") {
            await db().collection("supportDevices").doc(id)
                .update({ streamAtMs: admin.firestore.FieldValue.delete() }).catch(() => undefined);
        }
        // The command stays queued until its deadline: the app (wait: true)
        // keeps watching it by id through /app/result.
        return { status: "timeout", httpStatus: 0, state: null, id: cid };
    }
    const httpStatus = Number(r.result?.status) || 0;
    let state = null;
    try {
        const parsed = JSON.parse(String(r.result?.body || ""));
        if (parsed && typeof parsed === "object" && typeof parsed.power === "boolean")
            state = parsed;
    }
    catch (_) { /* not JSON (truncated or an error text) */ }
    return { status: r.status === "done" ? "done" : "failed", httpStatus, state, id: cid };
}
/** A newer tap replaces what this phone is still waiting on: its queued
 *  commands of the same type are cancelled, so an old preset can never land
 *  after a newer choice once the controller reconnects. */
async function replaceQueued(id, type, by) {
    const q = await db().collection("supportDevices").doc(id).collection("commands")
        .where("status", "==", "queued").limit(50).get();
    await Promise.all(q.docs
        .filter((c) => { const d = c.data(); return d.source === "app" && d.by === by && d.type === type; })
        .map((c) => db().runTransaction(async (tx) => {
        const f = await tx.get(c.ref);
        if (!f.exists || f.data()?.status !== "queued")
            return;
        tx.update(c.ref, { status: "cancelled", doneAt: admin.firestore.FieldValue.serverTimestamp(),
            result: { status: 0, body: "replaced" } });
    })));
}
/** Queue a typed command for a controller on the fast channel and wait for
 *  its result. Shared by the app endpoint and the smart-home handlers. */
async function sendAndWait(id, type, body, source, by, waitMs = APP_WAIT_MS, opts = {}) {
    if (opts.replace)
        await replaceQueued(id, type, by);
    const cid = await ds.queueDeviceCommand(id, { type, body, source, by, ttlMs: 60000 });
    return resultOf(id, cid, await waitForResult(cmdRef(id, cid), waitMs));
}
/** Keep waiting on a command this phone sent earlier (it timed out once). */
async function waitAgain(id, cid, by, waitMs = APP_WAIT_MS) {
    const ref = cmdRef(id, cid);
    const snap = await ref.get();
    const d = snap.exists ? snap.data() : null;
    if (!d || d.source !== "app" || d.by !== by)
        return null;
    if (!["queued", "sent"].includes(d.status))
        return resultOf(id, cid, d);
    return resultOf(id, cid, await waitForResult(ref, waitMs));
}
// ── The controller's take (after a poke) ──────────────────────────────────────
async function deviceTake(req, res) {
    if (req.method !== "POST") {
        res.status(405).json({ error: "method" });
        return;
    }
    const mac = String(req.headers["x-ag-mac"] || "").toUpperCase();
    const secret = String(req.headers["x-ag-secret"] || "");
    if (!MAC.test(mac) || !SECRET.test(secret)) {
        res.status(400).json({ error: "bad request" });
        return;
    }
    if ((req.rawBody?.length || 0) > MAX_BODY_BYTES) {
        res.status(413).json({ error: "too large" });
        return;
    }
    const id = mac.replace(/:/g, "").toLowerCase();
    const ref = db().collection("supportDevices").doc(id);
    const snap = await ref.get();
    const d = snap.exists ? snap.data() : null;
    // No enrollment here: a controller enrolls through its check-in only.
    if (!d || !d.secretHash || !sameHash(d.secretHash, sha256Hex(secret))) {
        if (!(await rateHit("wait-fail:" + ipOf(req), 30, 3600000))) {
            res.status(429).json({ error: "slow down" });
            return;
        }
        res.status(401).json({ error: "refused" });
        return;
    }
    if (d.blocked === true) {
        res.status(410).json({ error: "refused" });
        return;
    }
    const body = (req.body && typeof req.body === "object" ? req.body : {});
    await recordResults(ref, body.results);
    // Switched off (or the check-in that says it is on has not landed yet):
    // tell the controller to come back later. It also re-checks its own switch.
    if (d.cloudControl !== true) {
        res.status(200).json({ commands: [], retry: 60 });
        return;
    }
    const now = Date.now();
    // A take proves the stream is up (the controller takes once after every
    // reconnect the server does not know about yet).
    const upd = { streamAtMs: now };
    // The controller sends its state only when it changed since the last take.
    const st = body.state;
    if (st && typeof st === "object" && !Array.isArray(st) && typeof st.power === "boolean") {
        upd["snapshot.state"] = field(st);
        upd.stateAtMs = now;
    }
    await ref.update(upd);
    const taken = await takeCommands(ref, now, { supportOn: d.supportOff !== true, typedOk: d.cloudFw === true });
    res.status(200).json({ commands: taken.out });
}
// ── The app, away from home ──────────────────────────────────────────────────
async function appRoute(sub, req, res) {
    if (req.method !== "POST") {
        res.status(405).json({ error: "method" });
        return;
    }
    if ((req.rawBody?.length || 0) > MAX_BODY_BYTES) {
        res.status(413).json({ error: "too large" });
        return;
    }
    const pairs = parseOwnerHeader(req.headers["x-ag-owner"]);
    if (!pairs.length) {
        res.status(400).json({ error: "pairing key required" });
        return;
    }
    const body = (req.body && typeof req.body === "object" ? req.body : {});
    const verified = await verifyOwners(pairs);
    if (!verified.length) {
        // Bounded per IP, generous: phones on one mobile-carrier address share it.
        if (!(await rateHit("owner-fail:" + ipOf(req), 300, 3600000))) {
            res.status(429).json({ error: "slow down" });
            return;
        }
        res.status(403).json({ error: "not paired", paired: false });
        return;
    }
    const want = String(body.device || "").toLowerCase();
    const one = verified.find((v) => v.id === want) || null;
    switch (sub) {
        case "status": {
            if (!one) {
                res.status(403).json({ error: "not paired", paired: false });
                return;
            }
            res.status(200).json({ paired: true, online: fastLive(one.d), smartHome: (0, links_1.smartHomeEnabled)(),
                plan: plan.planView(one.d), planEnforced: plan.planEnforced() });
            return;
        }
        case "state": {
            if (!one) {
                res.status(403).json({ error: "not paired", paired: false });
                return;
            }
            if (!plan.planAllows(one.d)) {
                res.status(402).json({ error: "plan", plan: plan.planView(one.d) });
                return;
            }
            if (!(await rateHit("state:" + one.id + ":" + one.phone, 40, 60000))) {
                res.status(429).json({ error: "slow down" });
                return;
            }
            await touchAppSession(one);
            res.status(200).json({ paired: true, ...publicState(one.d) });
            return;
        }
        case "command": {
            if (!one) {
                res.status(403).json({ error: "not paired", paired: false });
                return;
            }
            if (!plan.planAllows(one.d)) {
                res.status(402).json({ error: "plan", plan: plan.planView(one.d) });
                return;
            }
            const type = String(body.type || "");
            if (type !== "state" && type !== "preset") {
                res.status(400).json({ error: "type" });
                return;
            }
            try {
                typedBody(type, body.body);
            }
            catch (e) {
                res.status(400).json({ error: String(e.message).slice(0, 80) });
                return;
            }
            if (!(await rateHit("cmd:" + one.id, 60, 60000)) || !(await rateHit("cmd-day:" + one.id, 3000, 86400000))) {
                res.status(429).json({ error: "slow down" });
                return;
            }
            // wait: true (app 5.5.1+) queues even while the stream is down and keeps
            // watching through /app/result: the controller takes it as soon as it
            // reconnects (commands live 60 s). Older apps get 409 as before.
            const wait = body.wait === true;
            await touchAppSession(one);
            if (!wait && !fastLive(one.d)) {
                res.status(409).json({ error: "offline", online: false });
                return;
            }
            const r = await sendAndWait(one.id, type, body.body, "app", one.phone, APP_WAIT_MS, { replace: wait });
            if (!wait)
                delete r.id;
            res.status(200).json(r);
            return;
        }
        case "result": {
            if (!one) {
                res.status(403).json({ error: "not paired", paired: false });
                return;
            }
            if (!plan.planAllows(one.d)) {
                res.status(402).json({ error: "plan", plan: plan.planView(one.d) });
                return;
            }
            const cid = String(body.id || "");
            if (!/^[A-Za-z0-9]{1,40}$/.test(cid)) {
                res.status(400).json({ error: "id" });
                return;
            }
            if (!(await rateHit("result:" + one.id + ":" + one.phone, 60, 60000))) {
                res.status(429).json({ error: "slow down" });
                return;
            }
            await touchAppSession(one);
            const r = await waitAgain(one.id, cid, one.phone);
            if (!r) {
                res.status(404).json({ error: "not found" });
                return;
            }
            res.status(200).json(r);
            return;
        }
        case "smart-home/code":
        case "smart-home/links":
        case "smart-home/revoke": {
            if (!(0, links_1.smartHomeEnabled)()) {
                res.status(404).json({ error: "not available" });
                return;
            }
            if (sub === "smart-home/code") {
                if (!verified.every((v) => plan.planAllows(v.d))) {
                    res.status(402).json({ error: "plan" });
                    return;
                }
                for (const v of verified) {
                    if (!(await rateHit("linkcode:" + v.id, 12, 3600000))) {
                        res.status(429).json({ error: "slow down" });
                        return;
                    }
                }
                res.status(200).json(await (0, links_1.createLinkCode)(verified.map((v) => ({ id: v.id, epoch: Number(v.d.pairEpoch) || 0 }))));
            }
            else if (sub === "smart-home/links") {
                res.status(200).json({ links: await (0, links_1.listLinks)(verified.map((v) => v.id)) });
            }
            else {
                const ok = await (0, links_1.revokeLink)(String(body.link || ""), verified.map((v) => v.id));
                res.status(ok ? 200 : 404).json({ ok });
            }
            return;
        }
        default:
            res.status(404).json({ error: "not found" });
    }
}
exports.cloudControl = (0, https_1.onRequest)({
    region: "us-central1",
    // Short requests now (takes and the app); concurrency lets one warm
    // instance carry a burst. The app's command waits up to 9 s.
    concurrency: 80,
    cpu: 1,
    memory: "512MiB",
    timeoutSeconds: 30,
    maxInstances: 10,
    cors: false,
}, async (req, res) => {
    const r = req;
    const s = res;
    try {
        const path = String(req.path || "/");
        if (path === "/device/take") {
            await deviceTake(r, s);
            return;
        }
        // The 25 s long-poll is gone: 1.9.1 test builds back off an hour on 410.
        if (path === "/device/wait") {
            s.status(410).json({ error: "gone", commands: [] });
            return;
        }
        if (path.startsWith("/app/")) {
            await appRoute(path.slice(5), r, s);
            return;
        }
        s.status(404).json({ error: "not found" });
    }
    catch (e) {
        console.error("cloudControl failed", String(e?.message).slice(0, 200));
        if (!res.headersSent)
            s.status(500).json({ error: "server" });
    }
});
/** Re-exported so every server feature imports one helper (BRIEF_COMMON.md). */
exports.queueDeviceCommand = ds.queueDeviceCommand;
/** Throws Error(reason) unless [body] is valid for typed command [type]. */
exports.checkTypedBody = typedBody;
// Exposed for tests only.
exports._test = { parseOwnerHeader, matchOwner, fastLive, publicState, STREAM_LIVE_MS };
//# sourceMappingURL=cloudCommands.js.map