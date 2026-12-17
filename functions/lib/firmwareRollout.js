"use strict";
/**
 * Firmware rollout: which firmware version the app may offer to which
 * controller.
 *
 * Every controller is in one group: "test" (gets new firmware first), "normal"
 * (the default), "last" (far away: only after everyone else) or "hold" (never
 * offered anything). Each group except hold is given one of:
 *   "live"    whatever the public v2 manifest on GitHub offers (the default,
 *             also when nothing was ever saved, so deploying this changes
 *             nothing for anyone)
 *   "none"    nothing (paused)
 *   "1.8.3"   one version from CATALOG below
 * A controller can also be pinned to one catalog version, which beats its
 * group's version (but not hold).
 *
 * THE PUBLIC v2 MANIFEST MUST STAY FROZEN at a version that is safe for every
 * controller. Apps older than the first build that calls firmwareOffer read
 * that file directly and know nothing about groups or holds, and so does the
 * USB flasher page. New firmware is released here, per group, and the manifest
 * only moves once a version is fine for everybody, far-away controllers
 * included.
 *
 * To make a new build releasable: publish the GitHub release (not the
 * manifest), add it to CATALOG with the sha256 and size of the published file
 * and its minAppBuild from app_compat.json, deploy, then pick it in the admin
 * page. To stop a bad one for good, mark it withdrawn and deploy: it is then
 * offered to nobody, even if a group is still set to it.
 *
 * Groups and pins live on supportDevices/{mac} (fwGroup, fwPin, fwShort), the
 * per-group choice on firmwareRollout/state. Both are written only here.
 */
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const { trustedClientIp } = require("./clientIp");
const { rateHit } = require("./cloudCommands");
const ds = require("./deviceSupport")._internal;
const db = () => admin.firestore();
const MANIFEST_URL = "https://raw.githubusercontent.com/gamesum/firmware-update/main/afterglo2_manifest_v2.json";
const RELEASES = "https://github.com/gamesum/firmware-update/releases/download/";
const MANIFEST_TTL_MS = 5 * 60 * 1000;
const APP_SLOT_BYTES = 1572864; // one program slot: a larger image can't be flashed
const FAMILIES = ["roofline", "arch", "tree"];
const GROUPS = ["test", "normal", "last", "hold"];
const RELEASE_GROUPS = ["test", "normal", "last"];
// Generous: a household checks each controller at most every 15 minutes, but
// many homes can share one address. Over it, the app keeps its last answer.
const PER_IP_HOURLY = 600;
// Roofline firmware that can be released to a group, newest first. Hash, size
// and minAppBuild come from the published release and app_compat.json.
const image = (version, sha256, size, minAppBuild, withdrawn) => ({
    version, sha256, size, minAppBuild, withdrawn: withdrawn || "",
    asset: "afterglo2_roofline.bin",
    url: `${RELEASES}fw2-${version}/afterglo2_roofline.bin`,
});
const CATALOG = [
    image("1.8.7", "e03e2eab704a59084d9be1de45612e2b10fb04dbc0b229e0fbcd2dcee292f2cd", 1420336, 84, "Stopped 2026-12-11: flicker reports"),
    image("1.8.6", "e666d611ed06a0c2d0085d3e83d4efbaec71e26900ae8134f65b018f001b6abc", 1419088, 84, "Stopped 2026-12-11: same LED output change as 1.8.7"),
    image("1.8.3", "2719feca992dd97d7660eef1b20e91342d52267540b9b356f5569675937a68da", 1405888, 84),
    image("1.8.2", "e5a395d25133c417f891ab2353e5c14ed02ed2052b18f17132f8da92cb96bd2e", 1406528, 84),
];
// ── Pure decisions ────────────────────────────────────────────────────────────
const releasable = (version) => CATALOG.find((v) => v.version === version && !v.withdrawn) || null;
/** True when [latest] is newer than [current], like the app's own isNewer. */
function isNewer(latest, current) {
    const parts = (v) => String(v).replace(/^v/i, "").split(".").map((s) => {
        const m = /\d+/.exec(s);
        return m ? Number(m[0]) : -1;
    });
    const a = parts(latest), b = parts(current);
    if (b.every((n) => n < 0))
        return true;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const av = i < a.length ? a[i] : 0, bv = i < b.length ? b[i] : 0;
        if (av !== bv)
            return av > bv;
    }
    return false;
}
/** One family's entry of the public manifest, or null when it has none we trust. */
function manifestImage(doc, family) {
    const e = doc && doc.images && doc.images[family];
    if (!e || typeof e !== "object")
        return null;
    const version = String(e.version || doc.version || "").replace(/^v/i, "");
    const sha256 = String(e.sha256 || "").toLowerCase();
    const min = e.minAppBuild != null ? e.minAppBuild : doc.minAppBuild;
    if (!version || !/^[0-9a-f]{64}$/.test(sha256) || !String(e.url || "").startsWith(RELEASES))
        return null;
    if (!Number.isInteger(e.size) || e.size <= 0 || e.size > APP_SLOT_BYTES)
        return null;
    return {
        version, sha256, size: e.size, url: e.url, asset: String(e.asset || `afterglo2_${family}.bin`),
        minAppBuild: Number.isInteger(min) ? min : null,
    };
}
const groupOf = (d) => (d && GROUPS.includes(d.fwGroup) ? d.fwGroup : "normal");
/** What a group is set to: "live", "none" or a version. */
function choiceOf(state, group) {
    if (group === "hold")
        return "none";
    const v = state && state.groups && state.groups[group];
    return typeof v === "string" && v ? v : "live";
}
/**
 * The choice that applies to one controller. Only roofline has versions of its
 * own here; the other families follow the public manifest, or nothing.
 */
function choiceFor(state, d, family) {
    const group = groupOf(d);
    if (group === "hold")
        return "none";
    if (family === "roofline" && d && d.fwPin)
        return d.fwPin;
    const c = choiceOf(state, group);
    return family === "roofline" || c === "none" ? c : "live";
}
/** The image behind a choice, or null. [live] is the manifest document. */
function imageFor(choice, family, live) {
    if (choice === "none")
        return null;
    if (choice === "live")
        return manifestImage(live, family);
    return family === "roofline" ? releasable(choice) : null;
}
/** The public answer for one controller: an image it should move to, or null. */
function offerFor(img, { fw, legacy, app }) {
    if (!img || (!legacy && !isNewer(img.version, fw)))
        return null;
    // Too old an app learns only that a newer app is needed, never where the
    // image is.
    if (img.minAppBuild != null && app < img.minAppBuild) {
        return { version: img.version, minAppBuild: img.minAppBuild };
    }
    return {
        version: img.version, asset: img.asset, url: img.url, sha256: img.sha256, size: img.size,
        ...(img.minAppBuild != null ? { minAppBuild: img.minAppBuild } : {}),
    };
}
/** Several controllers can share a short id: the most careful answer wins. */
function strictest(docs) {
    const rank = { hold: 3, last: 2, normal: 1, test: 0 };
    return docs.slice().sort((a, b) => rank[groupOf(b)] - rank[groupOf(a)])[0] || null;
}
/** The request body, checked; null when it isn't one the app would send. */
function parseAsk(b) {
    if (!b || typeof b !== "object")
        return null;
    const id = String(b.id || "").toLowerCase().replace(/^ag-/, "");
    const family = String(b.prop || "").toLowerCase();
    const fw = String(b.fw || "");
    if (!/^([0-9a-f]{12}|[0-9a-f]{6})$/.test(id) || !FAMILIES.includes(family))
        return null;
    if (fw.length > 32 || !Number.isInteger(b.app) || b.app < 0)
        return null;
    return { id, family, fw, legacy: b.legacy === true, app: b.app };
}
// ── Reads ─────────────────────────────────────────────────────────────────────
let manifestMemo = null;
async function liveManifest() {
    if (manifestMemo && Date.now() - manifestMemo.at < MANIFEST_TTL_MS)
        return manifestMemo.doc;
    const r = await fetch(MANIFEST_URL, { cache: "no-store", signal: AbortSignal.timeout(6000) });
    if (!r.ok)
        throw new Error(`manifest HTTP ${r.status}`);
    const doc = await r.json();
    if (!doc || !doc.images || typeof doc.images !== "object")
        throw new Error("manifest malformed");
    manifestMemo = { doc, at: Date.now() };
    return doc;
}
const stateRef = () => db().collection("firmwareRollout").doc("state");
async function controllerFor(id, family) {
    const devices = db().collection("supportDevices");
    if (id.length === 12) {
        const s = await devices.doc(id).get();
        return s.exists ? s.data() : null;
    }
    // Firmware too old to report its whole MAC: the app knows only the last six
    // digits (the AG-XXXXXX code).
    const q = await devices.where("fwShort", "==", id).limit(10).get();
    return strictest(q.docs.map((x) => x.data())
        .filter((d) => !FAMILIES.includes(d.prop) || d.prop === family));
}
// ── The app's question ────────────────────────────────────────────────────────
/**
 * POST { id, prop, fw, legacy, app } -> 200 { offer: {...} | null }
 *
 * null says only "nothing to install": held, paused, already current, wrong
 * family and withdrawn are not told apart; an unknown controller is answered
 * like any normal one, and no group, name or count is ever returned. Anything
 * but a 200 means "ask again later": the app then keeps the last answer it had
 * for that controller.
 */
exports.firmwareOffer = onRequest({ region: "us-central1", cors: false, timeoutSeconds: 20, memory: "256MiB", maxInstances: 10 }, async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.method !== "POST") {
        res.status(405).json({ error: "Method not allowed" });
        return;
    }
    if (!String(req.headers["x-ag-client"] || "").startsWith("afterglo-app/")) {
        res.status(403).json({ error: "Forbidden" });
        return;
    }
    const ask = parseAsk(req.body);
    if (!ask) {
        res.status(400).json({ error: "Bad request" });
        return;
    }
    try {
        if (!(await rateHit("fwoffer:" + (trustedClientIp(req) || "unknown"), PER_IP_HOURLY, 3600000))) {
            res.status(429).json({ error: "Too many requests" });
            return;
        }
        const [d, st] = await Promise.all([controllerFor(ask.id, ask.family), stateRef().get()]);
        let img = null;
        // A controller that told us itself what it is never gets another
        // family's image, whatever the caller says.
        if (!d || !FAMILIES.includes(d.prop) || d.prop === ask.family) {
            const choice = choiceFor(st.exists ? st.data() : null, d, ask.family);
            img = imageFor(choice, ask.family, choice === "live" ? await liveManifest() : null);
        }
        res.json({ offer: offerFor(img, ask) });
    }
    catch (e) {
        console.error("firmwareOffer failed", String(e && e.message).slice(0, 200));
        res.status(503).json({ error: "Unavailable" });
    }
});
// ── Admin ─────────────────────────────────────────────────────────────────────
const DEVICE_FIELDS = ["fwGroup", "fwPin", "fw", "prop", "snapshot.device"];
async function allDevices() {
    const snap = await db().collection("supportDevices").select(...DEVICE_FIELDS).get();
    return snap.docs.map((s) => {
        const d = s.data();
        let locked = false;
        try {
            locked = JSON.parse((d.snapshot && d.snapshot.device) || "{}").updatesLocked === true;
        }
        catch (_) { /* none */ }
        return { fwGroup: d.fwGroup, fwPin: d.fwPin, fw: d.fw || "", prop: d.prop || "", locked };
    });
}
const familyOf = (d) => (FAMILIES.includes(d.prop) ? d.prop : "roofline");
/** The version a listed controller would be offered, or "" for nothing. */
function offeredVersion(state, d, live) {
    if (d.locked || !d.fw)
        return "";
    const family = familyOf(d);
    const img = imageFor(choiceFor(state, d, family), family, live);
    return img && isNewer(img.version, d.fw) ? img.version : "";
}
/** What changing [group] to [choice] does to the controllers we know. */
function impactOf(devices, state, group, choice, live) {
    const next = { ...state, groups: { ...((state && state.groups) || {}), [group]: choice } };
    const out = { inGroup: 0, eligible: 0, newlyEligible: 0, pinned: 0, locked: 0, alreadyRunning: 0 };
    const img = imageFor(choice, "roofline", live);
    for (const d of devices) {
        if (img && d.fw === img.version)
            out.alreadyRunning++;
        if (groupOf(d) !== group)
            continue;
        out.inGroup++;
        if (d.fwPin)
            out.pinned++;
        if (d.locked)
            out.locked++;
        const after = offeredVersion(next, d, live);
        if (!after)
            continue;
        out.eligible++;
        if (after !== offeredVersion(state, d, live))
            out.newlyEligible++;
    }
    return out;
}
function auditRow(request, uid, action, target, collection, reason, extra) {
    return {
        actor: uid, actorEmail: request.auth.token.email || null, action, target,
        targetCollection: collection, reason, extra, createdAt: FieldValue.serverTimestamp(),
    };
}
const choiceLabel = (c) => (c === "live" ? "public list" : c === "none" ? "nothing" : c);
/** Everything the rollout panel shows. */
exports.firmwareRolloutGet = onCall(ds.callOpts, async (request) => {
    await ds.requireAdmin(request);
    const [st, devices, live] = await Promise.all([
        stateRef().get(), allDevices(), liveManifest().catch(() => null),
    ]);
    const state = st.exists ? st.data() : null;
    const liveImg = manifestImage(live, "roofline");
    const groups = {};
    for (const g of GROUPS)
        groups[g] = { choice: choiceOf(state, g), controllers: 0, pinned: 0, waiting: 0, running: {} };
    for (const d of devices) {
        const g = groups[groupOf(d)];
        g.controllers++;
        if (d.fwPin)
            g.pinned++;
        if (offeredVersion(state, d, live))
            g.waiting++;
        const fw = /^[\w.+-]{1,24}$/.test(d.fw) ? d.fw : "unknown";
        g.running[fw] = (g.running[fw] || 0) + 1;
    }
    return {
        rev: (state && state.rev) || 0,
        updatedBy: (state && state.updatedBy) || "",
        updatedAtMs: (state && state.updatedAtMs) || 0,
        live: liveImg ? { version: liveImg.version, minAppBuild: liveImg.minAppBuild } : null,
        versions: CATALOG.map((v) => ({ version: v.version, minAppBuild: v.minAppBuild, withdrawn: v.withdrawn })),
        groups,
    };
});
/**
 * Give one group a version: { group, choice, rev, dryRun }. dryRun only counts.
 * A choice made on an out-of-date page (rev) is refused.
 */
exports.firmwareRolloutSet = onCall(ds.callOpts, async (request) => {
    const uid = await ds.requireAdmin(request);
    const data = request.data || {};
    const group = String(data.group || ""), choice = String(data.choice || "");
    if (!RELEASE_GROUPS.includes(group))
        throw new HttpsError("invalid-argument", "Unknown group.");
    if (choice !== "live" && choice !== "none" && !releasable(choice)) {
        throw new HttpsError("invalid-argument", "That version can't be released.");
    }
    // Pausing must work even when GitHub does not answer; anything else is
    // counted against the public list first.
    const [devices, live] = await Promise.all([allDevices(), liveManifest().catch(() => null)]);
    if (!live && choice !== "none") {
        throw new HttpsError("unavailable", "The public firmware list can't be read right now. Try again.");
    }
    return db().runTransaction(async (tx) => {
        const st = await tx.get(stateRef());
        const state = st.exists ? st.data() : { rev: 0, groups: {} };
        if (Number(data.rev) !== (state.rev || 0)) {
            throw new HttpsError("aborted", "The rollout was changed since this page loaded. Refresh and try again.");
        }
        const impact = impactOf(devices, state, group, choice, live);
        if (data.dryRun === true)
            return { ok: true, dryRun: true, impact };
        const before = choiceOf(state, group);
        const rev = (state.rev || 0) + 1;
        tx.set(stateRef(), {
            rev, groups: { ...(state.groups || {}), [group]: choice },
            updatedBy: request.auth.token.email || uid, updatedAtMs: Date.now(),
        });
        tx.set(db().collection("admin_audit").doc(), auditRow(request, uid, "firmware_rollout", group, "firmwareRollout", `${choiceLabel(before)} -> ${choiceLabel(choice)}, ${impact.newlyEligible} became eligible`, { before, after: choice, rev, impact }));
        return { ok: true, rev, impact };
    });
});
/** Put one controller in a group, with an optional pin: { deviceId, group, pin }. */
exports.firmwareSetController = onCall(ds.callOpts, async (request) => {
    const uid = await ds.requireAdmin(request);
    const data = request.data || {};
    const id = String(data.deviceId || "").toLowerCase();
    const group = String(data.group || ""), pin = String(data.pin || "");
    if (!/^[0-9a-f]{12}$/.test(id))
        throw new HttpsError("invalid-argument", "deviceId");
    if (!GROUPS.includes(group))
        throw new HttpsError("invalid-argument", "Unknown group.");
    const ref = db().collection("supportDevices").doc(id);
    return db().runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists)
            throw new HttpsError("not-found", "Unknown controller.");
        const d = snap.data();
        const before = { group: groupOf(d), pin: d.fwPin || "" };
        // A pin already there may have been withdrawn since: keeping it offers
        // nothing, and must not stop the controller being put on hold.
        if (pin && pin !== before.pin && !releasable(pin)) {
            throw new HttpsError("invalid-argument", "That version can't be released.");
        }
        tx.update(ref, { fwGroup: group, fwPin: pin || FieldValue.delete(), fwShort: id.slice(-6) });
        const say = (x) => x.group + (x.pin ? ` (only ${x.pin})` : "");
        tx.set(db().collection("admin_audit").doc(), auditRow(request, uid, "firmware_group", id, "supportDevices", `${say(before)} -> ${say({ group, pin })}`, { before, after: { group, pin } }));
        return { ok: true };
    });
});
// Exposed for tests only.
exports._test = {
    CATALOG, isNewer, manifestImage, choiceFor, imageFor, offerFor, strictest, parseAsk, impactOf,
    offeredVersion, resetMemo: () => { manifestMemo = null; },
};
//# sourceMappingURL=firmwareRollout.js.map