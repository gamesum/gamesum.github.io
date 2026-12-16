"use strict";
/**
 * AFTERGLO remote support — the server side of the controller check-in
 * (firmware 1.4.0+, lib/agcore/agcloud.h holds the device side).
 *
 * SECURITY MODEL
 *  - Controllers call in; nothing here can call a controller. A controller
 *    checks in every 2 minutes (every 15 seconds while a support session is
 *    open) and collects any commands queued for it.
 *  - Each controller authenticates with its own 256-bit secret, generated on
 *    the device. Only its SHA-256 is stored (supportDevices/{id}.secretHash).
 *    The first check-in from a MAC enrolls it; an admin can reset that.
 *  - Commands are limited TWICE: by ALLOWED below (so the panel cannot even
 *    queue anything else), and by the firmware's own allowlist, which is the
 *    one that matters — it holds even if this server or an admin account is
 *    compromised. Neither allows network/WiFi, firmware, time or device
 *    identity changes, and no route on the controller exposes WiFi passwords.
 *  - The controller strips the home location before anything is sent; this
 *    side strips it again before storing.
 *  - Data is admin-read-only (firestore.rules) and every command records who
 *    queued it. Diagnostics are dropped when the customer switches remote
 *    support off.
 *
 * Cloud control (control from anywhere, Alexa, Google Home) rides on the same
 * documents: typed commands ({type:"state"|"preset"|"flash"}) are queued by
 * queueDeviceCommand below and delivered here or on the fast channel in
 * cloudCommands.ts (a Realtime Database poke, rtdbChannel.js, then the
 * controller's take). See cloudCommands.ts for the pairing model.
 *
 * Firestore:
 *   supportDevices/{macHex}            one per controller (admin read only)
 *   supportDevices/{macHex}/commands/* queued/sent/done/failed/expired
 *   supportCheckinIp/{ipHash_hour}     abuse counter
 */
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const { trustedClientIp } = require("./clientIp");
const admin = require("firebase-admin");
const crypto = require("crypto");
const { recordControllerHours } = require("./reportHours");
const rtdbChannel = require("./rtdbChannel");
const db = () => admin.firestore();
const FieldValue = admin.firestore.FieldValue;
const OWNER_EMAIL = "shaneward852@gmail.com";
const MAC = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/;
const DEVICE_ID = /^[0-9a-f]{12}$/;
const SECRET = /^[0-9a-f]{64}$/;
// Label serial as Porchlight issues them; must match its SERIAL_RE.
const SERIAL = /^AG-\d{4}-\d{4,}$/;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_FIELD_BYTES = 24 * 1024;
const MAX_COMMAND_BODY = 12 * 1024;
// The controller refuses any reply over 16 KB (kCloudMaxReplyBytes) without
// reading it, so commands are packed into replies well under that.
const MAX_REPLY_BYTES = 14 * 1024;
const MAX_RESULT_BODY = 2048;
const COMMANDS_PER_REPLY = 8;
const COMMAND_TTL_MS = 24 * 3600 * 1000;
const POLL_IDLE_S = 120; // 2 min: queued commands are picked up quickly without a session
const POLL_SESSION_S = 15;
// Cloud control on firmware 1.9.7+ ("poll": no always-open stream, commands
// ride the check-in like support commands do). Idle: under the app's 48 s
// patience and the 60 s life of an app command. While a phone is using the
// lights away from home (appUntilMs, set by cloudCommands) it is a session.
const POLL_CLOUD_IDLE_S = 45;
const SESSION_DEFAULT_MIN = 30;
const SESSION_MAX_MIN = 120;
// Applies only to traffic that is NOT an already-enrolled controller with its
// right secret (enrollments and failed secrets), so an enrolled controller is
// never throttled and a neighbourhood behind one shared IP still works.
const UNVERIFIED_PER_IP_HOURLY = 30;
const SENT_REPLY_TIMEOUT_MS = 60 * 60 * 1000;
// Mirror of the firmware allowlist (agcloud.cpp remoteCommandAllowed). Keep the
// two in step; the firmware wins if they ever disagree.
function plainId(s) {
    return typeof s === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(s);
}
function commandAllowed(method, path) {
    if (typeof method !== "string" || typeof path !== "string")
        return false;
    if (path.length > 96 || path.includes("?") || path.includes("..") || path.includes("//"))
        return false;
    const tail = (p) => path.startsWith(p) ? path.slice(p.length) : null;
    if (method === "GET") {
        return ["/api/v1/state", "/api/v1/presets", "/api/v1/patterns", "/api/v1/schedules",
            "/api/v1/schedules/status", "/api/v1/leds", "/api/v1/segments", "/api/v1/connect",
            "/cloud/network"]
            .includes(path) || plainId(tail("/api/v1/patterns/"));
    }
    const one = (...ms) => ms.includes(method);
    if (path === "/api/v1/state")
        return one("PATCH", "POST");
    if (path === "/api/v1/presets/apply")
        return method === "POST";
    if (path === "/api/v1/patterns")
        return method === "POST";
    if (tail("/api/v1/patterns/") !== null)
        return one("PUT", "DELETE") && plainId(tail("/api/v1/patterns/"));
    if (path === "/api/v1/schedules")
        return one("PUT", "POST");
    if (path === "/api/v1/leds")
        return one("PUT", "POST");
    if (path === "/api/v1/segments")
        return one("PUT", "POST");
    if (tail("/api/v1/segments/") !== null)
        return one("PATCH", "POST") && plainId(tail("/api/v1/segments/"));
    if (path === "/api/v1/locate")
        return one("POST", "PUT", "DELETE");
    // Security flash (fw 1.9.0+): a timed overlay, nothing saved.
    if (path === "/api/v1/flash")
        return method === "POST";
    if (path === "/cloud/restart")
        return method === "POST";
    // Firmware 1.6.0+. forget-wifi needs the body {"confirm":"forget-wifi"}
    // (checked here AND on the controller); the controller restarts into its
    // setup network and is offline to support until set up again on site.
    if (path === "/cloud/forget-wifi")
        return method === "POST";
    if (path === "/cloud/name")
        return method === "POST";
    // Firmware 1.8.6+: {"locked":true|false}. A locked controller refuses app updates.
    if (path === "/cloud/update-lock")
        return method === "POST";
    return false;
}
// ── Typed commands (cloud control, firmware with the "cloud" check-in block) ──
// The shared contract (BRIEF_COMMON.md): { type, body, source, createdAt }.
// The controller maps each type to ONE fixed local route (agcloud.cpp
// typedCommandRoute), so a typed command can never reach anything else:
//   state  -> POST /api/v1/state          (power, brightness, speed, reverse, paused)
//   preset -> POST /api/v1/presets/apply  (a look: built-in id, or an inline spec)
//   flash  -> POST /api/v1/flash          (security flash; added on another branch)
const TYPED = ["state", "preset", "flash"];
const TYPED_MAX_BODY = 4096; // the controller refuses bigger (kCloudTypedMaxBody)
const TYPED_TTL_DEFAULT_MS = 10 * 60 * 1000;
const TYPED_TTL_MAX_MS = 60 * 60 * 1000;
const HEX = /^#[0-9a-fA-F]{6}$/;
function isPlainObject(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
}
/** Strict check of a typed command body. Returns the body as a JSON string, or
 *  throws Error(reason). The controller validates again; this keeps junk (and
 *  anything that is not lighting) out of the queue in the first place. */
function typedBody(type, body) {
    if (!TYPED.includes(type))
        throw new Error("unknown type");
    let b = body;
    if (typeof b === "string") {
        try {
            b = JSON.parse(b);
        }
        catch (_) {
            throw new Error("body must be JSON");
        }
    }
    if (!isPlainObject(b))
        throw new Error("body must be an object");
    const keys = Object.keys(b);
    if (type === "state") {
        const ok = { power: "boolean", brightness: "number", speed: "number", reverse: "boolean", paused: "boolean" };
        if (!keys.length)
            throw new Error("empty state");
        for (const k of keys) {
            if (!(k in ok) || typeof b[k] !== ok[k])
                throw new Error(`bad state key ${k}`);
        }
        if ("brightness" in b && !(Number.isInteger(b.brightness) && b.brightness >= 0 && b.brightness <= 100))
            throw new Error("brightness 0-100");
        if ("speed" in b && !(Number.isFinite(b.speed) && b.speed >= 0.1 && b.speed <= 5))
            throw new Error("speed 0.1-5");
    }
    else if (type === "preset") {
        const allowed = ["id", "name", "description", "category", "subcategory", "effect", "speed", "density", "colors", "colorCounts", "perLed"];
        for (const k of keys)
            if (!allowed.includes(k))
                throw new Error(`bad preset key ${k}`);
        if ("id" in b && !(typeof b.id === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(b.id)))
            throw new Error("bad id");
        for (const k of ["name", "description", "category", "subcategory"]) {
            if (k in b && !(typeof b[k] === "string" && b[k].length <= 64))
                throw new Error(`bad ${k}`);
        }
        if ("effect" in b && !(Number.isInteger(b.effect) && b.effect >= 0 && b.effect < 64))
            throw new Error("bad effect");
        if ("speed" in b && !(typeof b.speed === "number" && b.speed >= 0.1 && b.speed <= 5))
            throw new Error("bad speed");
        if ("density" in b && !(Number.isInteger(b.density) && b.density >= 1 && b.density <= 64))
            throw new Error("bad density");
        if ("colors" in b && !(Array.isArray(b.colors) && b.colors.length <= 16 && b.colors.every((c) => typeof c === "string" && HEX.test(c))))
            throw new Error("bad colors");
        if ("perLed" in b && !(Array.isArray(b.perLed) && b.perLed.length <= 300 && b.perLed.every((c) => typeof c === "string" && HEX.test(c))))
            throw new Error("bad perLed");
        if ("colorCounts" in b && !(Array.isArray(b.colorCounts) && b.colorCounts.length <= 16 && b.colorCounts.every((n) => Number.isInteger(n) && n >= 0 && n <= 1000)))
            throw new Error("bad colorCounts");
        // Either a known look by id, or a full spec (the controller needs name + effect).
        if (!("effect" in b) && !("id" in b))
            throw new Error("preset needs an id or a spec");
        if ("effect" in b && !("name" in b))
            throw new Error("preset spec needs a name");
    }
    else if (type === "flash") {
        // Mirrors handleFlash in the firmware (agflash.cpp); seconds:0 stops it.
        for (const k of keys)
            if (!["color", "seconds", "pattern"].includes(k))
                throw new Error(`bad flash key ${k}`);
        if ("color" in b && !(typeof b.color === "string" && HEX.test(b.color)))
            throw new Error("bad color");
        if ("seconds" in b && !(Number.isInteger(b.seconds) && b.seconds >= 0 && b.seconds <= 600))
            throw new Error("bad seconds");
        if ("pattern" in b && !["solid", "pulse", "strobe-soft"].includes(b.pattern))
            throw new Error("bad pattern");
    }
    const s = JSON.stringify(b);
    if (Buffer.byteLength(s) > TYPED_MAX_BODY)
        throw new Error("body too large");
    return s;
}
/**
 * Queue a typed lighting command for one controller (the helper every server
 * feature uses: the app's cloud control, Alexa, Google Home, game day,
 * weather). Returns the command id. Throws Error on a bad command.
 *   mac: "AA:BB:CC:DD:EE:FF" or "aabbccddeeff"
 *   cmd: { type, body, source, by?, ttlMs? }
 *   opts: { tx?, nowMs? }  tx: queue inside a Firestore transaction (the
 *         caller's reads are done; this only writes). nowMs: the clock to
 *         stamp, so several commands from one caller keep their order
 *         (delivery is oldest createdAtMs first).
 */
async function queueDeviceCommand(mac, cmd, opts) {
    const id = String(mac || "").replace(/:/g, "").toLowerCase();
    if (!DEVICE_ID.test(id))
        throw new Error("bad mac");
    const type = String((cmd && cmd.type) || "");
    const body = typedBody(type, cmd && cmd.body);
    const source = clean(cmd && cmd.source, 16) || "server";
    const ttl = Math.max(10000, Math.min(TYPED_TTL_MAX_MS, Number(cmd && cmd.ttlMs) || TYPED_TTL_DEFAULT_MS));
    const now = opts && Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
    const cref = db().collection("supportDevices").doc(id).collection("commands").doc();
    const doc = {
        type,
        body: JSON.parse(body),
        source,
        // Who asked: a paired phone's id, or a smart-home grant id. Never a name.
        by: clean(cmd && cmd.by, 40) || null,
        status: "queued",
        createdAt: FieldValue.serverTimestamp(),
        createdAtMs: now,
        deadlineMs: now + ttl,
        // Firestore TTL policy on commands.expireAt deletes it a day later.
        expireAt: admin.firestore.Timestamp.fromMillis(now + 24 * 3600 * 1000),
    };
    if (opts && opts.tx) {
        // Inside the caller's transaction: the caller pokes after it commits
        // (rtdbChannel.pokeDevice), or the next check-in delivers it.
        opts.tx.set(cref, doc);
    }
    else {
        await cref.set(doc);
        await rtdbChannel.pokeDevice(id);
    }
    return cref.id;
}
/** The "cloud" block a controller with cloud control sends at check-in. */
function parseCloudBlock(v) {
    if (!isPlainObject(v))
        return null;
    const phones = Array.isArray(v.phones) ? v.phones.slice(0, 8) : [];
    const owners = {};
    for (const p of phones) {
        if (!isPlainObject(p))
            continue;
        const pid = String(p.id || "");
        const h = String(p.h || "");
        if (/^[0-9a-f]{16}$/.test(pid) && SECRET.test(h))
            owners[pid] = h;
    }
    const epoch = Number.isInteger(v.epoch) && v.epoch >= 0 ? v.epoch : 0;
    // live (fw 1.9.1+): the controller's fast-channel stream is up.
    // poll (fw 1.9.7+): no stream; commands are fetched at each check-in.
    return { enabled: v.enabled === true, support: v.support !== false, epoch, owners, live: v.live === true,
        poll: v.poll === true };
}
/** Hand out queued commands, oldest first, and mark them sent, all in one
 *  transaction so two requests can never deliver the same command. Expires
 *  stale ones. opts.supportOn: method/path (support) commands may go out.
 *  opts.typedOk: this controller understands typed commands.
 *  opts.cloudOn: false = cloud control is switched off (typed commands expire). */
async function takeCommands(ref, now, opts) {
    return db().runTransaction(async (tx) => {
        const snap = await tx.get(ref.collection("commands").where("status", "==", "queued").limit(50));
        const queued = snap.docs
            .map((c) => ({ ref: c.ref, id: c.id, ...c.data() }))
            .sort((a, b) => (a.createdAtMs || a.createdAt?.toMillis?.() || 0) - (b.createdAtMs || b.createdAt?.toMillis?.() || 0));
        const out = [];
        let replyBytes = 64;
        let more = false;
        for (const c of queued) {
            const created = c.createdAtMs || c.createdAt?.toMillis?.() || now;
            let item = null;
            let why = "";
            if (c.type !== undefined) {
                let body = "";
                try {
                    body = typedBody(String(c.type), c.body);
                }
                catch (e) {
                    why = "invalid";
                }
                if (!why && !opts.typedOk)
                    why = "firmware too old";
                // Typed commands exist only for cloud control: none run once the
                // customer has switched it off (the firmware would still run them
                // while remote support is on).
                if (!why && opts.cloudOn === false)
                    why = "cloud control off";
                if (!why && now > (c.deadlineMs || created + TYPED_TTL_DEFAULT_MS))
                    why = "too late";
                if (!why)
                    item = { id: c.id, type: c.type, body };
            }
            else {
                if (now - created > COMMAND_TTL_MS || !commandAllowed(c.method, c.path))
                    why = "expired";
                else if (!opts.supportOn)
                    why = "customer switched remote support off";
                else
                    item = { id: c.id, method: c.method, path: c.path, body: c.body || "" };
            }
            if (why) {
                tx.update(c.ref, { status: why === "customer switched remote support off" ? "cancelled" : "expired",
                    doneAt: FieldValue.serverTimestamp(), result: { status: 0, body: why } });
                continue;
            }
            if (out.length >= COMMANDS_PER_REPLY) {
                more = true;
                continue;
            }
            const size = Buffer.byteLength(JSON.stringify(item)) + 1;
            if (replyBytes + size > MAX_REPLY_BYTES) {
                more = true;
                continue;
            }
            replyBytes += size;
            out.push(item);
            tx.update(c.ref, { status: "sent", sentAt: FieldValue.serverTimestamp() });
        }
        return { out, more };
    });
}
/** Record results the controller reports for commands sent earlier. A state
 *  or preset result carries the controller's new state: it becomes the
 *  stored state, so the app away from home sees the change at once. */
async function recordResults(ref, rawResults) {
    const results = Array.isArray(rawResults) ? rawResults.slice(0, 16) : [];
    for (const r of results) {
        const cid = clean(r && r.id, 40);
        if (!/^[A-Za-z0-9]{1,40}$/.test(cid))
            continue;
        const cref = ref.collection("commands").doc(cid);
        const status = Number.isInteger(r.status) ? r.status : 0;
        const bodyText = clean(r.body, MAX_RESULT_BODY);
        await db().runTransaction(async (tx) => {
            const c = await tx.get(cref);
            if (!c.exists || c.data().status !== "sent")
                return;
            tx.update(cref, {
                status: status >= 200 && status < 300 ? "done" : "failed",
                doneAt: FieldValue.serverTimestamp(),
                result: { status, body: bodyText },
            });
            const t = c.data().type;
            if ((t === "state" || t === "preset") && status >= 200 && status < 300) {
                try {
                    const st = JSON.parse(bodyText);
                    if (isPlainObject(st) && typeof st.power === "boolean") {
                        tx.update(ref, { "snapshot.state": field(st), stateAtMs: Date.now() });
                    }
                }
                catch (_) { /* a truncated body is not JSON: keep the old state */ }
            }
        });
    }
}
function sha256Hex(s) {
    return crypto.createHash("sha256").update(s).digest("hex");
}
function sameHash(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length)
        return false;
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
/** Remove the home location at any depth. */
function scrub(v) {
    if (Array.isArray(v))
        return v.map(scrub);
    if (v && typeof v === "object") {
        const out = {};
        for (const [k, x] of Object.entries(v)) {
            if (["latitude", "longitude", "lat", "lon", "password", "pass", "wifi_pass"].includes(k))
                continue;
            out[k] = scrub(x);
        }
        return out;
    }
    return v;
}
/** A snapshot field stored as a JSON string: no device-chosen Firestore keys. */
function field(v) {
    if (v === undefined || v === null)
        return null;
    const s = JSON.stringify(scrub(v));
    return s.length > MAX_FIELD_BYTES ? JSON.stringify({ truncated: true }) : s;
}
function clean(s, max) {
    return String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}
function clientIpHash(req) {
    const ip = trustedClientIp(req);
    return sha256Hex("ag-support-ip:" + ip).slice(0, 24);
}
async function ipAllowed(req, limit) {
    const hour = new Date().toISOString().slice(0, 13);
    const ref = db().collection("supportCheckinIp").doc(`${clientIpHash(req)}_${hour}`);
    return db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const n = snap.exists ? snap.data().n || 0 : 0;
        if (n >= limit)
            return false;
        tx.set(ref, {
            n: n + 1,
            expireAt: admin.firestore.Timestamp.fromMillis(Date.now() + 2 * 3600 * 1000),
        }, { merge: true });
        return true;
    });
}
// ── Controller check-in ──────────────────────────────────────────────────────
exports.deviceCheckin = onRequest({ region: "us-central1", memory: "256MiB", maxInstances: 10, timeoutSeconds: 30, cors: false }, async (req, res) => {
    try {
        if (req.method !== "POST") {
            res.status(405).json({ error: "method" });
            return;
        }
        const mac = String(req.headers["x-ag-mac"] || "").toUpperCase();
        // A custom header, not Authorization: Google's front end treats a Bearer
        // value there as a Google identity token and rejects it before this runs.
        const secret = String(req.headers["x-ag-secret"] || "");
        if (!MAC.test(mac) || !SECRET.test(secret)) {
            res.status(400).json({ error: "bad request" });
            return;
        }
        const raw = req.rawBody ? req.rawBody.length : 0;
        if (raw > MAX_BODY_BYTES) {
            res.status(413).json({ error: "too large" });
            return;
        }
        const body = req.body && typeof req.body === "object" ? req.body : {};
        const id = mac.replace(/:/g, "").toLowerCase();
        const ref = db().collection("supportDevices").doc(id);
        const hash = sha256Hex(secret);
        const now = Date.now();
        // Anything other than a known controller with its right secret counts
        // against the per-IP budget: that is where abuse would come from
        // (spamming fake enrollments, guessing secrets).
        const pre = await ref.get();
        const preD = pre.exists ? pre.data() : null;
        const known = !!(preD && preD.secretHash && sameHash(preD.secretHash, hash));
        if (!known && !(await ipAllowed(req, UNVERIFIED_PER_IP_HOURLY))) {
            res.status(429).json({ error: "slow down" });
            return;
        }
        // Authenticate (and enroll on first contact) in one transaction, so two
        // racing first check-ins cannot both enroll. A wrong secret is counted
        // for the panel but never locks the controller out: the right secret
        // always works, so nobody can deny service just by knowing a MAC.
        const verdict = await db().runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const d = snap.exists ? snap.data() : null;
            if (d && d.blocked === true)
                return { code: 410 };
            if (!d || !d.secretHash) {
                tx.set(ref, {
                    mac,
                    secretHash: hash,
                    enrolledAt: FieldValue.serverTimestamp(),
                    authFailures: 0,
                }, { merge: true });
                return { code: 200, enrolled: true, d: d || {} };
            }
            if (!sameHash(d.secretHash, hash)) {
                tx.update(ref, {
                    authFailures: FieldValue.increment(1),
                    lastAuthFailureAt: FieldValue.serverTimestamp(),
                });
                return { code: 401 };
            }
            return { code: 200, d };
        });
        if (verdict.code !== 200) {
            res.status(verdict.code).json({ error: "refused" });
            return;
        }
        // The customer switched remote support off: keep only the enrollment.
        if (body.optOut === true) {
            await ref.set({
                optedOut: true,
                optedOutAt: FieldValue.serverTimestamp(),
                lastSeen: FieldValue.serverTimestamp(),
                snapshot: FieldValue.delete(),
                supportUntil: FieldValue.delete(),
                // Sent only when remote support AND cloud control are both off.
                cloudControl: false,
                owners: FieldValue.delete(),
                streamAtMs: FieldValue.delete(),
                pollMode: FieldValue.delete(),
                checkinAtMs: FieldValue.delete(),
                appUntilMs: FieldValue.delete(),
                rtdbCh: FieldValue.delete(),
                rtdbChAtMs: FieldValue.delete(),
                rtdbChEpoch: FieldValue.delete(),
            }, { merge: true });
            await rtdbChannel.dropChannel(preD);
            const queued = await ref.collection("commands").where("status", "in", ["queued", "sent"]).get();
            const b = db().batch();
            queued.forEach((c) => b.update(c.ref, { status: "cancelled", doneAt: FieldValue.serverTimestamp(),
                result: { status: 0, body: "customer switched remote support off" } }));
            await b.commit();
            res.status(200).json({ poll: 3600, commands: [] });
            return;
        }
        const device = body.device && typeof body.device === "object" ? body.device : {};
        // Cloud control (control from anywhere). Present only from firmware
        // that has it; the controller is the source of truth for which phones
        // are paired (owners = hashes of their keys) and for its switches.
        const cloud = parseCloudBlock(body.cloud);
        const supportOn = !cloud || cloud.support;
        const upd = {
            mac,
            lastSeen: FieldValue.serverTimestamp(),
            optedOut: false,
            name: clean(device.name, 64),
            prop: clean(device.prop, 16),
            fw: clean(device.fw || req.headers["x-ag-fw"], 16),
            // Set on the controller by the app when its label is scanned.
            serial: typeof device.serial === "string" && SERIAL.test(device.serial) ? device.serial : "",
            // Remote support switched off but cloud control on: keep only what the
            // customer's own app needs (state, segments, timer status), not the
            // health readings or LED setup support would look at.
            snapshot: supportOn ? {
                device: field(device),
                state: field(body.state),
                leds: field(body.leds),
                segments: field(body.segments),
                schedule: field(body.schedule),
                diag: field(body.diag),
                // The app-chosen look (inline spec) when that is what is playing.
                inline: field(body.inline),
            } : {
                state: field(body.state),
                segments: field(body.segments),
                schedule: field(body.schedule),
                inline: field(body.inline),
            },
            stateAtMs: now,
        };
        if (cloud) {
            upd.cloudFw = true;
            upd.cloudControl = cloud.enabled;
            upd.supportOff = !cloud.support;
            upd.pairEpoch = cloud.epoch;
            upd.owners = cloud.enabled ? cloud.owners : {};
            // Online for the app / Alexa / Google: the stream was up when the
            // controller closed it for this check-in (it also proves it on a take).
            upd.streamAtMs = cloud.enabled && cloud.live ? now : FieldValue.delete();
            // Poll mode: online = a check-in this recently (cloudCommands.fastLive).
            if (cloud.enabled && cloud.poll) {
                upd.pollMode = true;
                upd.checkinAtMs = now;
            }
            else {
                upd.pollMode = FieldValue.delete();
                upd.checkinAtMs = FieldValue.delete();
            }
            // Every phone removed with cloud control on ("Remove all phones": the
            // house changing hands): the house feature settings (game day,
            // weather) go too, once, so a new owner starts clean. Switching cloud
            // control off and on keeps them.
            if (cloud.enabled && !Object.keys(cloud.owners).length)
                upd.houseCleared = true;
            else if (Object.keys(cloud.owners).length)
                upd.houseCleared = FieldValue.delete();
        }
        else {
            // No cloud block: firmware without cloud control (or rolled back to
            // one). Nothing it reports pairs a phone, so drop any pairing left
            // from before: removed phones and smart-home links must not keep
            // reading or driving it.
            upd.cloudFw = false;
            upd.cloudControl = false;
            upd.owners = {};
            upd.streamAtMs = FieldValue.delete();
            upd.pollMode = FieldValue.delete();
            upd.checkinAtMs = FieldValue.delete();
        }
        // The fast channel's stream id: issued, kept, rotated or dropped.
        const chan = await rtdbChannel.channelForCheckin(verdict.d, cloud, now, () => FieldValue.delete());
        Object.assign(upd, chan.upd);
        // update(), not set(merge): snapshot and owners are replaced whole, so a
        // phone removed on the controller is gone here too. The enrollment
        // transaction above guarantees the document exists.
        await ref.update(upd);
        if (upd.houseCleared === true && !(verdict.d && verdict.d.houseCleared === true)) {
            await db().collection("houseFeatures").doc(id).delete();
        }
        // LED type watch: an update must never change what strip the controller
        // drives (a customer's RGB came back as RGBW after one). The last setup
        // seen is kept with the firmware it ran; a change ACROSS a firmware
        // change is flagged for admin. A change on the same firmware is the
        // customer or support editing it on purpose, and clears nothing.
        {
            const ledsNow = body.leds && typeof body.leds === "object" ? body.leds : null;
            const fwNow = clean(device.fw || req.headers["x-ag-fw"], 16);
            if (ledsNow && typeof ledsNow.ledType === "string") {
                const now2 = { ledType: clean(ledsNow.ledType, 8), colorOrder: clean(ledsNow.colorOrder, 4), fw: fwNow };
                const prev = verdict.d && verdict.d.ledSetup;
                const upd = { ledSetup: now2 };
                if (prev && prev.fw && prev.fw !== fwNow &&
                    (prev.ledType !== now2.ledType || prev.colorOrder !== now2.colorOrder)) {
                    upd.ledAlert = {
                        from: { ledType: prev.ledType || "", colorOrder: prev.colorOrder || "" },
                        to: { ledType: now2.ledType, colorOrder: now2.colorOrder },
                        fwFrom: prev.fw, fwTo: fwNow, atMs: now, restored: false,
                    };
                    console.warn(`LED setup changed across update ${mac}: ${prev.ledType}/${prev.colorOrder} (${prev.fw}) -> ${now2.ledType}/${now2.colorOrder} (${fwNow})`);
                }
                else {
                    const a = verdict.d && verdict.d.ledAlert;
                    if (a && !a.restored && a.from && a.from.ledType === now2.ledType &&
                        a.from.colorOrder === now2.colorOrder) {
                        upd.ledAlert = { ...a, restored: true, restoredAtMs: now };
                    }
                }
                await ref.set(upd, { merge: true });
            }
        }
        // Warranty hours: the controller's own (authenticated) odometer feeds
        // controllerHours, max-only. A summary is copied here for the panel.
        const hours = await recordControllerHours(mac, device, body.diag, now);
        if (hours.summary)
            await ref.set({ hours: hours.summary }, { merge: true });
        // Results for commands sent earlier.
        await recordResults(ref, body.results);
        // Sent but never answered (the controller restarted mid-command, or the
        // reply was lost): close them out so the panel does not wait forever.
        const sentSnap = await ref.collection("commands").where("status", "==", "sent").limit(20).get();
        const stale = sentSnap.docs.filter((c) => now - (c.data().sentAt?.toMillis?.() || now) > SENT_REPLY_TIMEOUT_MS);
        if (stale.length) {
            const sb = db().batch();
            stale.forEach((c) => sb.update(c.ref, { status: "no-reply", doneAt: FieldValue.serverTimestamp() }));
            await sb.commit();
        }
        // Hand out queued commands, oldest first; expire stale ones.
        const { out, more } = await takeCommands(ref, now, { supportOn, typedOk: !!cloud, cloudOn: !!cloud && cloud.enabled });
        const until = verdict.d.supportUntil?.toMillis?.() || 0;
        const pollMode = !!cloud && cloud.enabled && cloud.poll;
        const appUntil = pollMode ? Number(verdict.d.appUntilMs) || 0 : 0;
        const poll = until > now || appUntil > now || more || out.length ? POLL_SESSION_S
            : pollMode ? POLL_CLOUD_IDLE_S : POLL_IDLE_S;
        const reply = { poll, commands: out };
        if (hours.meter)
            reply.meter = hours.meter; // firmware 1.6.0+ adds it back
        if (chan.ch)
            reply.ch = chan.ch; // firmware 1.9.1+; older firmware ignores it
        res.status(200).json(reply);
    }
    catch (e) {
        console.error("deviceCheckin failed", String(e && e.message).slice(0, 200));
        res.status(500).json({ error: "server" });
    }
});
// ── Admin callables (the support panel in admin.html) ───────────────────────
async function requireAdmin(request) {
    const tok = request.auth && request.auth.token;
    if (!tok)
        throw new HttpsError("unauthenticated", "Sign-in required.");
    // Re-verify with revocation checked, so a removed admin is out at once.
    const header = String(request.rawRequest?.headers?.authorization || "");
    if (header.startsWith("Bearer ")) {
        try {
            await admin.auth().verifyIdToken(header.slice(7), true);
        }
        catch (_) {
            throw new HttpsError("permission-denied", "Session revoked. Sign in again.");
        }
    }
    if (tok.admin === true)
        return request.auth.uid;
    if (String(tok.email || "").toLowerCase() === OWNER_EMAIL && tok.email_verified === true) {
        return request.auth.uid;
    }
    throw new HttpsError("permission-denied", "Admin access required.");
}
function deviceIdOf(data) {
    const id = String((data && data.deviceId) || "").toLowerCase();
    if (!DEVICE_ID.test(id))
        throw new HttpsError("invalid-argument", "deviceId");
    return id;
}
async function audit(uid, email, action, target, extra) {
    try {
        await db().collection("admin_audit").add({
            actor: uid, actorEmail: email || null, action, target,
            targetCollection: "supportDevices", extra: extra || null,
            createdAt: FieldValue.serverTimestamp(),
        });
    }
    catch (e) {
        console.error("audit failed", String(e && e.message).slice(0, 200));
    }
}
const callOpts = { region: "us-central1", memory: "256MiB", maxInstances: 5 };
exports.supportQueueCommand = onCall(callOpts, async (request) => {
    const uid = await requireAdmin(request);
    const id = deviceIdOf(request.data);
    const method = String(request.data.method || "").toUpperCase();
    const path = String(request.data.path || "");
    const body = request.data.body == null ? "" : String(request.data.body);
    if (!commandAllowed(method, path))
        throw new HttpsError("invalid-argument", "That command is not allowed remotely.");
    if (path === "/cloud/forget-wifi" && body !== JSON.stringify({ confirm: "forget-wifi" })) {
        throw new HttpsError("invalid-argument", 'Forget WiFi needs the body {"confirm":"forget-wifi"}.');
    }
    if (path === "/cloud/update-lock" && body !== '{"locked":true}' && body !== '{"locked":false}') {
        throw new HttpsError("invalid-argument", 'Update lock needs the body {"locked":true} or {"locked":false}.');
    }
    if (body.length > MAX_COMMAND_BODY)
        throw new HttpsError("invalid-argument", "Body too large.");
    if (body) {
        try {
            JSON.parse(body);
        }
        catch (_) {
            throw new HttpsError("invalid-argument", "Body must be JSON.");
        }
    }
    const ref = db().collection("supportDevices").doc(id);
    const snap = await ref.get();
    if (!snap.exists)
        throw new HttpsError("not-found", "Unknown controller.");
    if (snap.data().optedOut === true || snap.data().supportOff === true)
        throw new HttpsError("failed-precondition", "The customer has switched remote support off.");
    const cref = ref.collection("commands").doc();
    await cref.set({
        method, path, body, status: "queued",
        note: clean(request.data.note, 200),
        createdAt: FieldValue.serverTimestamp(),
        createdBy: uid,
        createdByEmail: request.auth.token.email || null,
    });
    // A queued command opens a short session so it is picked up within ~15 s
    // of the controller's next check-in rather than waiting out the idle poll.
    const until = Date.now() + SESSION_DEFAULT_MIN * 60 * 1000;
    const cur = snap.data().supportUntil?.toMillis?.() || 0;
    if (cur < until)
        await ref.update({ supportUntil: admin.firestore.Timestamp.fromMillis(until) });
    // On the fast channel (cloud control on): picked up in seconds.
    await rtdbChannel.pokeDevice(id, snap.data());
    await audit(uid, request.auth.token.email, "support_command", id, { method, path, commandId: cref.id });
    return { commandId: cref.id };
});
exports.supportSession = onCall(callOpts, async (request) => {
    const uid = await requireAdmin(request);
    const id = deviceIdOf(request.data);
    const minutes = Math.max(0, Math.min(SESSION_MAX_MIN, Number.parseInt(request.data.minutes, 10) || 0));
    const ref = db().collection("supportDevices").doc(id);
    if (!(await ref.get()).exists)
        throw new HttpsError("not-found", "Unknown controller.");
    await ref.update({
        supportUntil: minutes ? admin.firestore.Timestamp.fromMillis(Date.now() + minutes * 60000) : FieldValue.delete(),
    });
    await audit(uid, request.auth.token.email, minutes ? "support_session_start" : "support_session_end", id, { minutes });
    return { ok: true };
});
/** Forget the stored secret: the next check-in from this MAC enrolls afresh.
 *  Use after a controller is factory-reset or replaced. */
exports.supportResetEnrollment = onCall(callOpts, async (request) => {
    const uid = await requireAdmin(request);
    const id = deviceIdOf(request.data);
    const ref = db().collection("supportDevices").doc(id);
    if (!(await ref.get()).exists)
        throw new HttpsError("not-found", "Unknown controller.");
    // The next check-in re-enrolls whoever sends it, so nothing from the old
    // enrollment may carry over: paired phones (and with them every app and
    // smart-home link, which all need owners + cloudControl) go too.
    await ref.update({
        secretHash: FieldValue.delete(), authFailures: 0,
        enrollmentResetAt: FieldValue.serverTimestamp(),
        owners: {}, cloudControl: false, pairEpoch: FieldValue.delete(),
        streamAtMs: FieldValue.delete(), pollMode: FieldValue.delete(), checkinAtMs: FieldValue.delete(),
    });
    await audit(uid, request.auth.token.email, "support_reset_enrollment", id, null);
    return { ok: true };
});
exports.supportSetBlocked = onCall(callOpts, async (request) => {
    const uid = await requireAdmin(request);
    const id = deviceIdOf(request.data);
    const blocked = request.data.blocked === true;
    const ref = db().collection("supportDevices").doc(id);
    if (!(await ref.get()).exists)
        throw new HttpsError("not-found", "Unknown controller.");
    await ref.update({ blocked });
    await audit(uid, request.auth.token.email, blocked ? "support_block" : "support_unblock", id, null);
    return { ok: true };
});
/** Admin sets the label serial for a controller that has none stored (one
 *  installed before labels were scanned). The controller's own serial, once
 *  it reports one, takes priority in the panel. "" clears. */
exports.supportAssignSerial = onCall(callOpts, async (request) => {
    const uid = await requireAdmin(request);
    const id = deviceIdOf(request.data);
    const serial = String(request.data.serial || "").trim().toUpperCase();
    if (serial && !SERIAL.test(serial))
        throw new HttpsError("invalid-argument", "A serial looks like AG-2026-0012.");
    const ref = db().collection("supportDevices").doc(id);
    if (!(await ref.get()).exists)
        throw new HttpsError("not-found", "Unknown controller.");
    await ref.update({ assignedSerial: serial || FieldValue.delete() });
    await audit(uid, request.auth.token.email, "support_assign_serial", id, { serial });
    return { ok: true };
});
exports.queueDeviceCommand = queueDeviceCommand;
// Shared with supportOwners.js and cloudCommands.ts.
exports._internal = {
    requireAdmin, callOpts, SERIAL, MAC, DEVICE_ID, SECRET, sha256Hex, sameHash, field, clean,
    ipAllowed, takeCommands, recordResults, typedBody, TYPED,
};
// Exposed for tests only.
exports._test = { commandAllowed, scrub, field, sameHash, typedBody, parseCloudBlock };
//# sourceMappingURL=deviceSupport.js.map