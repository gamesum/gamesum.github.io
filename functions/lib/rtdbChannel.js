"use strict";
/**
 * Cloud control's fast channel: Realtime Database "pokes".
 *
 * A controller with cloud control on holds a Realtime Database REST stream
 * (Server-Sent Events) open on ONE path, /cc/{channel}, between check-ins
 * (firmware lib/agcore/agstream.h). When a command is queued for it, the
 * server writes a poke there ({at: <ms>}); the controller then fetches the
 * command from cloudControl/device/take, which is authenticated with its own
 * secret exactly like the check-in. The database never holds a command, a
 * state, a name or a MAC: only a timestamp under a random id.
 *
 * The channel id (128 random bits) is handed out in the check-in reply,
 * after the controller's secret is checked, and stored on its
 * supportDevices document (admin read only). It is rotated every day and on
 * every pairing-epoch change, and dropped when cloud control goes off or the
 * last phone is removed. database.rules.json lets anyone read one exact
 * /cc/{32 hex} path, nobody list /cc, and nobody but this server's Admin
 * credentials write anywhere. See firmware/CLOUD_CONTROL.md for why this was
 * chosen over Firebase Auth custom tokens.
 *
 * Writes go over the REST API with the function's own service-account token,
 * not the Admin SDK's websocket: a missing database answers 404 at once
 * (the feature is then inert, and commands still arrive with the next
 * check-in) instead of a websocket retrying forever inside the function.
 */
const admin = require("firebase-admin");
const crypto = require("crypto");
const RTDB_URL = "https://afterglo-website-fbb89-default-rtdb.firebaseio.com";
const CHANNEL = /^[0-9a-f]{32}$/;
const ROTATE_MS = 24 * 3600 * 1000;
const TIMEOUT_MS = 3000;
// After a refusal (no database yet, rules not deployed) stop trying for a
// while, so a missing database never slows every check-in.
const DOWN_MS = 10 * 60 * 1000;
let downUntil = 0;
let token = { value: "", expiresAt: 0 };
// Test hooks (test_cloudControl.js).
const hooks = {
    fetch: (url, init) => fetch(url, init),
    token: async () => {
        const cred = admin.app().options.credential || admin.credential.applicationDefault();
        const t = await cred.getAccessToken();
        return { value: t.access_token, ttlS: Number(t.expires_in) || 300 };
    },
    now: () => Date.now(),
};
async function accessToken() {
    const now = hooks.now();
    if (token.value && now < token.expiresAt)
        return token.value;
    const t = await hooks.token();
    token = { value: t.value, expiresAt: now + Math.max(0, t.ttlS - 60) * 1000 };
    return token.value;
}
/** One REST write. True on success; false (never throws) otherwise. */
async function rtdbWrite(method, path, value) {
    if (hooks.now() < downUntil)
        return false;
    try {
        const r = await hooks.fetch(`${RTDB_URL}${path}.json?print=silent`, {
            method,
            headers: { "Authorization": `Bearer ${await accessToken()}`, "Content-Type": "application/json" },
            body: value === undefined ? undefined : JSON.stringify(value),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (r.ok)
            return true;
        if ([401, 403, 404, 423].includes(r.status))
            downUntil = hooks.now() + DOWN_MS;
        console.warn(`rtdb ${method} refused: ${r.status}`);
        return false;
    }
    catch (e) {
        downUntil = hooks.now() + 60 * 1000;
        console.warn("rtdb write failed", String(e && e.message).slice(0, 120));
        return false;
    }
}
function newChannelId() {
    return crypto.randomBytes(16).toString("hex");
}
function currentChannel(d) {
    return d && typeof d.rtdbCh === "string" && CHANNEL.test(d.rtdbCh) ? d.rtdbCh : null;
}
/**
 * What the check-in should do with the channel. Pure, for tests.
 *   d: the device document before this check-in; cloud: parseCloudBlock().
 * Returns "none" (nothing to do), "keep", "drop" (switched off / no phones)
 * or "rotate" (new, a day old, or the pairing epoch moved).
 */
function planChannel(d, cloud, now) {
    const cur = currentChannel(d);
    const want = !!(cloud && cloud.enabled && cloud.owners && Object.keys(cloud.owners).length > 0);
    if (!want)
        return cur ? "drop" : "none";
    if (cur && d.rtdbChEpoch === cloud.epoch && now - (Number(d.rtdbChAtMs) || 0) < ROTATE_MS)
        return "keep";
    return "rotate";
}
/**
 * The channel for a check-in reply (or null), plus the fields to write on the
 * device document. del: FieldValue.delete (passed in, so this file needs no
 * Firestore).
 */
async function channelForCheckin(d, cloud, now, del) {
    const cur = currentChannel(d);
    const clear = { rtdbCh: del(), rtdbChAtMs: del(), rtdbChEpoch: del() };
    switch (planChannel(d, cloud, now)) {
        case "none": return { ch: null, upd: {} };
        case "keep": return { ch: cur, upd: {} };
        case "drop":
            await rtdbWrite("DELETE", `/cc/${cur}`);
            return { ch: null, upd: clear };
        default: {
            const next = newChannelId();
            if (!(await rtdbWrite("PUT", `/cc/${next}`, { at: now }))) {
                // Database unavailable: no fast channel (commands ride the check-in).
                return { ch: null, upd: cur ? clear : {} };
            }
            if (cur)
                await rtdbWrite("DELETE", `/cc/${cur}`);
            return { ch: next, upd: { rtdbCh: next, rtdbChAtMs: now, rtdbChEpoch: cloud.epoch } };
        }
    }
}
/** Forget a device's channel (both switches off). */
async function dropChannel(d) {
    const cur = currentChannel(d);
    if (cur)
        await rtdbWrite("DELETE", `/cc/${cur}`);
}
/**
 * Tell a controller on the fast channel that a command is waiting. [d] is its
 * supportDevices document (read here if not given). Safe to call for any
 * controller: no channel, no write. Never throws.
 */
async function pokeDevice(id, d) {
    try {
        let doc = d;
        if (!doc) {
            const snap = await admin.firestore().collection("supportDevices").doc(String(id)).get();
            doc = snap.exists ? snap.data() : null;
        }
        const ch = currentChannel(doc);
        if (!ch)
            return false;
        return await rtdbWrite("PUT", `/cc/${ch}`, { at: hooks.now() });
    }
    catch (e) {
        console.warn("poke failed", String(e && e.message).slice(0, 120));
        return false;
    }
}
module.exports = {
    RTDB_URL, CHANNEL, ROTATE_MS, channelForCheckin, dropChannel, pokeDevice, planChannel,
    _test: {
        hooks,
        reset() { downUntil = 0; token = { value: "", expiresAt: 0 }; },
        rtdbWrite, newChannelId,
    },
};
//# sourceMappingURL=rtdbChannel.js.map