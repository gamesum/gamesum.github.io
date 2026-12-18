// Shared set-up for the emulator tests (test/emu/*.test.js).
//
// Run from the repo root, with the emulators started by the CLI (they set the
// *_EMULATOR_HOST variables). Use a demo- project so nothing can reach the
// live project:
//
//   firebase emulators:exec --project demo-agtest --only firestore,database,auth \
//     "npm --prefix functions run test:emu"
//
// The functions are mounted on a local express server exactly as Cloud
// Functions calls them (req.path, req.rawBody, parsed JSON / form bodies),
// against the Firestore, Realtime Database and Auth emulators. Outside APIs
// (ESPN, weather.gov, Porchlight) are faked per test; nothing leaves this PC.
const crypto = require("crypto");

for (const k of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_DATABASE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST"]) {
  if (!process.env[k]) throw new Error(`${k} is not set: run under "firebase emulators:exec --project demo-..."`);
}
const PROJECT = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || "";
if (!/^demo-/.test(PROJECT)) throw new Error(`refusing to run against project "${PROJECT}": use a demo- project`);
process.env.GCLOUD_PROJECT = PROJECT;

const FS = process.env.FIRESTORE_EMULATOR_HOST;
const RTDB = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const NS = `${PROJECT}-default-rtdb`;

const admin = require("firebase-admin");
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT, databaseURL: `http://${RTDB}?ns=${NS}` });

// The real fetch, kept before any test fakes the global one.
const realFetch = globalThis.fetch.bind(globalThis);

// The fast channel writes over REST to the production URL: point it at the
// emulator, as the database's admin ("owner" is the emulator's admin token).
const rtdb = require("../../lib/rtdbChannel.js");
rtdb._test.hooks.fetch = (url, init) =>
  realFetch(String(url).replace(rtdb.RTDB_URL, `http://${RTDB}`) + `&ns=${NS}`, init);
rtdb._test.hooks.token = async () => ({ value: "owner", ttlS: 3600 });

// ── Outside APIs: one fake for every global fetch that is not local ──────────
const fakes = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u)) return realFetch(url, init);
  for (const f of fakes) {
    if (f.match(u)) {
      f.calls.push({ url: u, init });
      const r = await f.reply(u, init);
      if (r instanceof Error) throw r;
      return new Response(typeof r.body === "string" || r.body instanceof Uint8Array ? r.body : JSON.stringify(r.body ?? {}),
        { status: r.status || 200, headers: { "content-type": "application/json" } });
    }
  }
  throw new Error(`test: unexpected outside request ${u}`);
};
function fake(match, reply) {
  const f = { match: typeof match === "function" ? match : (u) => u.startsWith(match), reply, calls: [] };
  fakes.unshift(f);
  return f;
}
function clearFakes() { fakes.length = 0; }

// ── The local functions server ──────────────────────────────────────────────
const express = require("express");
const keepRaw = (req, _res, buf) => { req.rawBody = buf; };
let server = null;
let base = "";
const mounted = {};

async function serve(fns) {
  Object.assign(mounted, fns);
  if (server) return base;
  const app = express();
  app.set("trust proxy", false);
  app.use(express.json({ limit: "2mb", verify: keepRaw }));
  app.use(express.urlencoded({ extended: false, verify: keepRaw }));
  app.use("/:fn", (req, res) => {
    const fn = mounted[req.params.fn];
    if (!fn) { res.status(404).json({ error: "no such function" }); return; }
    if (!req.rawBody) req.rawBody = Buffer.alloc(0);
    Promise.resolve(fn(req, res)).catch((e) => {
      if (!res.headersSent) res.status(500).json({ error: String(e && e.message) });
    });
  });
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  return base;
}
async function stop() {
  if (server) await new Promise((r) => server.close(r));
  server = null;
  // Firestore listeners and the admin app keep the process alive otherwise.
  await Promise.all(admin.apps.map((a) => a.delete())).catch(() => undefined);
}

/** One HTTP call to a mounted function. body: object (JSON), string (sent as is). */
async function call(fn, path = "", { method = "POST", headers = {}, body, form, ip } = {}) {
  const h = { ...headers };
  if (ip) h["x-forwarded-for"] = ip;
  let payload;
  if (form) {
    h["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(form).toString();
  } else if (typeof body === "string") {
    h["content-type"] = h["content-type"] || "application/json";
    payload = body;
  } else if (body !== undefined) {
    h["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const r = await realFetch(`${base}/${fn}${path}`, { method, headers: h, body: method === "GET" ? undefined : payload });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: r.status, json, text, headers: r.headers };
}

// ── Emulator data ────────────────────────────────────────────────────────────
async function resetData() {
  await realFetch(`http://${FS}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
  await realFetch(`http://${RTDB}/.json?ns=${NS}`, { method: "DELETE", headers: { Authorization: "Bearer owner" } });
  rtdb._test.reset();
}

/** Read an RTDB path as a client would (no credentials, or a user token). */
async function rtdbGet(path, token) {
  // A user's ID token goes in ?auth= (an Authorization: Bearer header is an
  // OAuth admin credential to the database, and the emulator treats it so).
  const r = await realFetch(`http://${RTDB}${path}.json?ns=${NS}${token ? `&auth=${token}` : ""}`);
  return { status: r.status, json: await r.json().catch(() => null) };
}
async function rtdbPut(path, value, token) {
  const r = await realFetch(`http://${RTDB}${path}.json?ns=${NS}${token ? `&auth=${token}` : ""}`, {
    method: "PUT", body: JSON.stringify(value),
  });
  return { status: r.status };
}

/** An unsigned ID token the emulators accept, for a made-up user. */
function userToken(uid, claims = {}) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, auth_time: now, iat: now, exp: now + 3600,
    sub: uid, user_id: uid, firebase: { sign_in_provider: "password", identities: {} }, ...claims,
  })}.`;
}

// ── A simulated controller ───────────────────────────────────────────────────
const hex = (n) => crypto.randomBytes(n).toString("hex");
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

function newController() {
  const id = hex(6);
  const mac = id.toUpperCase().match(/../g).join(":");
  return { id, mac, secret: hex(32), epoch: 1, phones: [], cloud: true, support: true, live: true, power: true, brightness: 60 };
}
function newPhone() {
  const key = hex(32);
  return { pid: hex(8), key, h: sha(key) };
}
function ownerHeader(...pairs) {
  return pairs.map(([c, p]) => `${c.id}.${p.key}`).join(",");
}
function devHeaders(c) {
  return { "x-ag-mac": c.mac, "x-ag-secret": c.secret };
}
function stateOf(c) {
  return { power: c.power, brightness: c.brightness, activeKind: "preset", activeId: "classic" };
}

/** The check-in as firmware 1.9.1+ sends it. Pass cloud:null for older firmware. */
async function checkin(c, extra = {}) {
  const body = {
    device: { name: "Roofline", fw: "1.9.1", prop: "roofline" },
    state: stateOf(c),
    schedule: { time: "12:00", clockSynced: true },
    ...extra,
  };
  if (c.cloud !== null && !("cloud" in extra)) {
    body.cloud = {
      enabled: c.cloud, support: c.support, epoch: c.epoch, live: c.live,
      ...(c.poll ? { poll: true } : {}),
      phones: c.phones.map((p) => ({ id: p.pid, h: p.h })),
    };
  }
  return call("deviceCheckin", "", { headers: devHeaders(c), body });
}

async function take(c, body = {}) {
  return call("cloudControl", "/device/take", { headers: devHeaders(c), body });
}

/**
 * Keep "taking" like the controller does after a poke, answer every typed
 * command (200 + new state, as the local API would) until stop() is called.
 * opts.answer(cmd) -> {status, body} to answer differently.
 */
function runController(c, opts = {}) {
  let on = true;
  const seen = [];
  const loop = (async () => {
    let results = [];
    while (on) {
      const r = await take(c, { results });
      results = [];
      for (const cmd of (r.json && r.json.commands) || []) {
        seen.push(cmd);
        const b = JSON.parse(cmd.body || "{}");
        if (cmd.type === "state") {
          if (typeof b.power === "boolean") c.power = b.power;
          if (typeof b.brightness === "number") c.brightness = b.brightness;
        }
        const a = opts.answer ? opts.answer(cmd) : null;
        results.push(a ? { id: cmd.id, ...a } : { id: cmd.id, status: 200, body: JSON.stringify(stateOf(c)) });
      }
      if (!results.length) await new Promise((res) => setTimeout(res, 150));
    }
  })();
  return { seen, async stop() { on = false; await loop; } };
}

/** Pair [phones] with controller [c] and check in so the server knows. */
async function pair(c, ...phones) {
  c.phones.push(...phones);
  const r = await checkin(c);
  if (r.status !== 200) throw new Error(`check-in failed ${r.status} ${r.text}`);
  return r;
}

const db = () => admin.firestore();
const devDoc = async (c) => (await db().collection("supportDevices").doc(c.id).get()).data();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The rate-limit counter id cloudCommands.rateHit uses, to preset a counter. */
function rateDocId(key, windowMs, now = Date.now()) {
  return `${sha("ag-rate:" + key).slice(0, 32)}_${Math.floor(now / windowMs)}`;
}

module.exports = {
  admin, db, PROJECT, NS, FS, RTDB, AUTH, realFetch, fake, clearFakes, serve, stop, call, resetData,
  rtdbGet, rtdbPut, userToken, hex, sha, newController, newPhone, ownerHeader, devHeaders, checkin, take,
  runController, pair, devDoc, sleep, rateDocId, stateOf,
};
