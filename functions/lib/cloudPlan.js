"use strict";
/**
 * Control from anywhere — the optional cloud plan (first year free, then
 * $19/year), website side. Porchlight owns the Stripe account and the
 * subscriptions (Porchlight functions/cloud_plan.js); this side keeps the
 * entitlement per controller (cloudPlanCheck.js) and serves the sign-up page
 * for customers who are already installed (docs/cloud.html).
 *
 * ONE HTTPS function, `cloudPlan`:
 *   /app/status    the app (X-AG-Owner, cloud control's pairing): plan per controller
 *   /app/link      the app: a short-lived signed link to the page for its controllers
 *   /page/info     the page ({t}): which controllers, and their plan
 *   /page/checkout the page ({t}): asks Porchlight (server to server) for a Stripe
 *                  Checkout in subscription mode with a 365-day trial -> {url}
 *   /page/cancel   the page ({t}): asks Porchlight to stop the renewal
 *   /sync          Porchlight only (x-ag-link-key = AG_SUPPORT_LINK_KEY): a plan changed
 *
 * No accounts, no passwords. The page knows the controllers only through the
 * token the app made, signed with a key derived from AG_SUPPORT_LINK_KEY
 * (already set in this project), valid 30 minutes, carried in the URL
 * fragment so it never reaches a server log or a Referer. No Stripe key here.
 *
 * Also: supportSetCloudPlan (admin callable): "comp" a controller (free
 * forever) or take the comp off, from admin.html > Controllers.
 *
 * Firestore (server only; the default-deny rules cover them):
 *   supportDevices/{mac}.cloudPlan   the entitlement (cloudPlanCheck.js)
 *   cloudPlanSerials/{serial}        the last plan Porchlight sent for a label
 *                                    serial, so a controller that reports its
 *                                    serial later still gets it (cloudPlanMatch)
 */
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const { trustedClientIp } = require("./clientIp");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");
const { _internal: ds } = require("./deviceSupport");
const { planEnforced, planView, cleanPlan } = require("./cloudPlanCheck");
const AG_SUPPORT_LINK_KEY = defineSecret("AG_SUPPORT_LINK_KEY");
const PORCHLIGHT_LINK_URL = "https://us-central1-porchlight-f1d62.cloudfunctions.net/cloudPlanLink";
const PAGE_URL = "https://afterglolighting.org/cloud.html";
const SITE_ORIGINS = ["https://afterglolighting.org", "https://www.afterglolighting.org"];
const TOKEN_TTL_MS = 30 * 60 * 1000;
const MAX_DEVICES = 8;
const USER_AGENT = "AFTERGLO-Lighting/1.0 (afterglolighting.org)";
const db = () => admin.firestore();
const FieldValue = admin.firestore.FieldValue;
// ── Page tokens ──────────────────────────────────────────────────────────────
function tokenKey(linkKey) {
    return crypto.createHmac("sha256", String(linkKey || "")).update("ag-cloud-plan-page-v1").digest();
}
/** Signed, short-lived: which controllers the page is about. Pure. */
function signToken(ids, linkKey, now = Date.now(), epochs = null) {
    const t = { v: 1, ids: ids.slice(0, MAX_DEVICES), exp: now + TOKEN_TTL_MS };
    // The pairing each controller had when the link was made: removing the
    // phones on the controller (a new epoch) kills the link.
    if (epochs)
        t.ep = epochs;
    const body = Buffer.from(JSON.stringify(t)).toString("base64url");
    const sig = crypto.createHmac("sha256", tokenKey(linkKey)).update(body).digest("base64url");
    return `${body}.${sig}`;
}
/** The controller ids in a valid, unexpired token, or null. Pure. */
function verifyToken(token, linkKey, now = Date.now()) {
    if (typeof token !== "string" || token.length > 1200 || !linkKey || String(linkKey).length < 32)
        return null;
    const [body, sig] = token.split(".");
    if (!body || !sig)
        return null;
    const want = crypto.createHmac("sha256", tokenKey(linkKey)).update(body).digest();
    let got;
    try {
        got = Buffer.from(sig, "base64url");
    }
    catch (_) {
        return null;
    }
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want))
        return null;
    let j;
    try {
        j = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    }
    catch (_) {
        return null;
    }
    if (!j || j.v !== 1 || !(Number(j.exp) > now) || !Array.isArray(j.ids))
        return null;
    const ids = j.ids.filter((x) => typeof x === "string" && ds.DEVICE_ID.test(x)).slice(0, MAX_DEVICES);
    return ids.length ? ids : null;
}
/** The pairing epochs a verified token was minted for ({} for old tokens). Pure. */
function tokenEpochs(token) {
    try {
        const j = JSON.parse(Buffer.from(String(token).split(".")[0], "base64url").toString("utf8"));
        return j && j.ep && typeof j.ep === "object" ? j.ep : {};
    }
    catch (_) {
        return {};
    }
}
/** Still the same paired controller the link was made for. Pure. */
function stillPaired(d, epoch) {
    if (!d || d.blocked === true || d.cloudControl !== true)
        return false;
    if (!d.owners || typeof d.owners !== "object" || !Object.keys(d.owners).length)
        return false;
    return typeof epoch === "number" && (Number(d.pairEpoch) || 0) === epoch;
}
function sameKey(given, want) {
    if (!given || !want || String(want).length < 32)
        return false;
    const h = (v) => crypto.createHash("sha256").update(String(v)).digest();
    return crypto.timingSafeEqual(h(given), h(want));
}
function ipOf(req) {
    return trustedClientIp(req);
}
// The admin-set serial wins; the controller's own report is a claim (any
// controller can say any serial), so it is only used where a wrong one can't
// cost a customer anything (see applySync and /page/cancel).
const serialOf = (d) => (d && typeof d.assignedSerial === "string" && ds.SERIAL.test(d.assignedSerial) ? d.assignedSerial
    : d && typeof d.serial === "string" && ds.SERIAL.test(d.serial) ? d.serial : "");
/** The app and the page see this per controller. */
function deviceOut(id, d, now = Date.now()) {
    return { id, name: typeof d.name === "string" ? d.name.slice(0, 64) : "", plan: planView(d, now) };
}
// ── Sync from Porchlight ─────────────────────────────────────────────────────
/** Writes [plan] onto every controller named by MAC or label serial. A comp is never overwritten. */
async function applySync(body, now = Date.now()) {
    const plan = cleanPlan(body && body.plan);
    if (!plan)
        return { error: "plan" };
    const entry = { ...plan, updatedAtMs: now };
    const macs = (Array.isArray(body.macs) ? body.macs : []).map((x) => String(x || "").toLowerCase()).filter((x) => ds.DEVICE_ID.test(x)).slice(0, 50);
    const serials = (Array.isArray(body.serials) ? body.serials : []).map((x) => String(x || "").toUpperCase()).filter((x) => ds.SERIAL.test(x)).slice(0, 50);
    const refs = new Map();
    for (const id of macs)
        refs.set(id, db().collection("supportDevices").doc(id));
    for (const s of serials) {
        const [a, b] = await Promise.all([
            db().collection("supportDevices").where("serial", "==", s).limit(5).get(),
            db().collection("supportDevices").where("assignedSerial", "==", s).limit(5).get(),
        ]);
        // An admin-bound serial is trusted outright. A self-reported one only
        // when exactly one controller claims it: two claims means one is lying,
        // and neither gets the plan until an admin assigns the serial.
        const bound = b.docs;
        const claimed = a.docs.filter((x) => !bound.some((y) => y.id === x.id));
        const found = bound.length ? bound : (claimed.length === 1 ? claimed : []);
        found.forEach((x) => refs.set(x.id, x.ref));
        await db().collection("cloudPlanSerials").doc(s).set({ ...entry, matched: found.length > 0,
            conflict: !bound.length && claimed.length > 1 });
    }
    let updated = 0;
    for (const ref of refs.values()) {
        const ok = await db().runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            if (!snap.exists)
                return false;
            const cur = snap.data().cloudPlan;
            if (cur && cur.source === "comp")
                return false;
            tx.update(ref, { cloudPlan: entry });
            return true;
        });
        if (ok)
            updated++;
    }
    return { updated };
}
/** Plans Porchlight sent for serials no controller had reported yet. */
async function matchPending(now = Date.now()) {
    const snap = await db().collection("cloudPlanSerials").where("matched", "==", false).limit(200).get();
    let matched = 0;
    for (const s of snap.docs) {
        const p = s.data();
        const r = await applySync({ serials: [s.id], plan: p }, now);
        if (r.updated)
            matched++;
    }
    return { checked: snap.size, matched };
}
// ── Porchlight, server to server ─────────────────────────────────────────────
async function askPorchlight(body, key) {
    const r = await fetch(PORCHLIGHT_LINK_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-ag-link-key": key, "user-agent": USER_AGENT },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, j };
}
// ── The function ─────────────────────────────────────────────────────────────
async function route(path, req, res, key, now) {
    if (req.method !== "POST") {
        res.status(405).json({ error: "method" });
        return;
    }
    if ((req.rawBody ? req.rawBody.length : 0) > 8 * 1024) {
        res.status(413).json({ error: "too large" });
        return;
    }
    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (path === "/sync") {
        if (!sameKey(String(req.headers["x-ag-link-key"] || ""), key)) {
            res.status(403).json({ error: "forbidden" });
            return;
        }
        const r = await applySync(body, now);
        res.status(r.error ? 400 : 200).json(r);
        return;
    }
    if (path === "/app/status" || path === "/app/link") {
        // Lazy: the cloud control module (and its Firestore helpers) only here.
        const cc = require("./cloudCommands");
        const verified = await cc.verifyOwners(cc.parseOwnerHeader(req.headers["x-ag-owner"]));
        if (!verified.length) {
            if (!(await cc.rateHit("owner-fail:" + ipOf(req), 300, 3600000))) {
                res.status(429).json({ error: "slow down" });
                return;
            }
            res.status(403).json({ error: "not paired", paired: false });
            return;
        }
        if (path === "/app/status") {
            res.status(200).json({ enforced: planEnforced(), devices: verified.map((v) => deviceOut(v.id, v.d, now)) });
            return;
        }
        if (!key || key.length < 32) {
            res.status(503).json({ error: "not set up" });
            return;
        }
        if (!(await cc.rateHit("plan-link:" + verified[0].id, 20, 3600000))) {
            res.status(429).json({ error: "slow down" });
            return;
        }
        const ep = {};
        for (const v of verified)
            ep[v.id] = Number(v.d.pairEpoch) || 0;
        const t = signToken(verified.map((v) => v.id), key, now, ep);
        res.status(200).json({ url: `${PAGE_URL}#t=${t}` });
        return;
    }
    if (path.startsWith("/page/")) {
        const ids = verifyToken(body.t, key, now);
        if (!ids) {
            res.status(401).json({ error: "This link has run out. Open it again from the AFTERGLO app." });
            return;
        }
        const snaps = await Promise.all(ids.map((id) => db().collection("supportDevices").doc(id).get()));
        const ep = tokenEpochs(body.t);
        const devices = snaps.filter((s) => s.exists && stillPaired(s.data(), ep[s.id])).map((s) => ({ id: s.id, d: s.data() }));
        if (!devices.length) {
            res.status(404).json({ error: "We could not find your lights. Please call or text (385) 337-4144." });
            return;
        }
        if (path === "/page/info") {
            res.status(200).json({ enforced: planEnforced(), devices: devices.map((x) => deviceOut(x.id, x.d, now)) });
            return;
        }
        const cc = require("./cloudCommands");
        if (!(await cc.rateHit("plan-page:" + ids[0], 20, 3600000))) {
            res.status(429).json({ error: "Please wait a little and try again." });
            return;
        }
        if (path === "/page/checkout") {
            const r = await askPorchlight({
                op: "checkout",
                devices: devices.map((x) => ({ id: x.id, serial: serialOf(x.d), serialBound: !!x.d.assignedSerial, name: typeof x.d.name === "string" ? x.d.name.slice(0, 40) : "" })),
            }, key);
            if (!r.ok) {
                res.status(502).json({ error: "Could not open the secure checkout. Please try again, or call or text (385) 337-4144." });
                return;
            }
            if (r.j.already) {
                res.status(200).json({ already: true, until: Number(r.j.until) || 0 });
                return;
            }
            if (typeof r.j.url !== "string" || !r.j.url.startsWith("https://checkout.stripe.com/")) {
                res.status(502).json({ error: "Could not open the secure checkout. Please try again." });
                return;
            }
            res.status(200).json({ url: r.j.url });
            return;
        }
        if (path === "/page/cancel") {
            // Cancel by controller id only: a self-reported serial could name
            // someone else's plan.
            const r = await askPorchlight({ op: "cancel", ids: devices.map((x) => x.id) }, key);
            if (!r.ok) {
                res.status(502).json({ error: "Could not cancel just now. Please call or text (385) 337-4144 and we will do it." });
                return;
            }
            res.status(200).json({ canceled: Number(r.j.canceled) || 0, until: Number(r.j.until) || 0 });
            return;
        }
    }
    res.status(404).json({ error: "not found" });
}
exports.cloudPlan = onRequest({ region: "us-central1", memory: "256MiB", maxInstances: 5, timeoutSeconds: 30, cors: SITE_ORIGINS, secrets: [AG_SUPPORT_LINK_KEY] }, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        let key = "";
        try {
            key = AG_SUPPORT_LINK_KEY.value() || "";
        }
        catch (_) {
            key = "";
        }
        await route(String(req.path || "/"), req, res, key, Date.now());
    }
    catch (e) {
        console.error("cloudPlan failed", String(e && e.message).slice(0, 200));
        if (!res.headersSent)
            res.status(500).json({ error: "server" });
    }
});
/** Once a day: plans for label serials that a controller has reported since. */
exports.cloudPlanMatch = onSchedule({ schedule: "every day 04:30", timeZone: "America/Denver", region: "us-central1", memory: "256MiB", timeoutSeconds: 120 }, async () => { console.log("cloudPlanMatch", JSON.stringify(await matchPending())); });
/** Admin: comp a controller (Control from anywhere free forever), or take it off. */
exports.supportSetCloudPlan = onCall(ds.callOpts, async (request) => {
    const uid = await ds.requireAdmin(request);
    const id = String((request.data && request.data.deviceId) || "").toLowerCase();
    if (!ds.DEVICE_ID.test(id))
        throw new HttpsError("invalid-argument", "deviceId");
    const comp = request.data.comp === true;
    const ref = db().collection("supportDevices").doc(id);
    const snap = await ref.get();
    if (!snap.exists)
        throw new HttpsError("not-found", "Unknown controller.");
    let plan;
    if (comp) {
        plan = { status: "active", until: 0, source: "comp", updatedAtMs: Date.now(), compBy: request.auth.token.email || uid };
    }
    else {
        // Back to whatever Porchlight last sent for its serial, or none.
        const s = serialOf(snap.data());
        const prev = s ? await db().collection("cloudPlanSerials").doc(s).get() : null;
        const p = prev && prev.exists ? cleanPlan(prev.data()) : null;
        plan = p ? { ...p, updatedAtMs: Date.now() } : null;
    }
    await ref.update({ cloudPlan: plan || FieldValue.delete() });
    try {
        await db().collection("admin_audit").add({
            actor: uid, actorEmail: request.auth.token.email || null, action: comp ? "cloud_plan_comp" : "cloud_plan_uncomp",
            target: id, targetCollection: "supportDevices", extra: null, createdAt: FieldValue.serverTimestamp(),
        });
    }
    catch (_) { /* audit is best effort, like deviceSupport */ }
    return { ok: true, plan: planView({ cloudPlan: plan }) };
});
// Exposed for tests only.
exports._test = { signToken, verifyToken, tokenEpochs, stillPaired, sameKey, applySync, route, deviceOut, TOKEN_TTL_MS };
//# sourceMappingURL=cloudPlan.js.map