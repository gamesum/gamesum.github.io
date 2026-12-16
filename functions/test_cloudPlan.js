// npm run build && node functions/test_cloudPlan.js — pure checks for the
// Control from anywhere plan: the entitlement check, the server flag, page
// tokens and the endpoint's refusals (no Firestore, no network).
const assert = require("assert");
const check = require("./lib/cloudPlanCheck.js");
const { _test: cp } = require("./lib/cloudPlan.js");
const houseAuth = require("./lib/houseAuth.js");

const DAY = 24 * 3600 * 1000;
const now = Date.UTC(2026, 11, 9);
const dev = (cloudPlan) => ({ cloudControl: true, cloudFw: true, owners: { "0123456789abcdef": "ab".repeat(32) }, ...(cloudPlan ? { cloudPlan } : {}) });

// ── the flag: off by default, nothing changes for anyone ───────────────────────
delete process.env.CLOUD_PLAN_ENFORCED;
assert.strictEqual(check.planEnforced(), false);
assert.strictEqual(check.planAllows(dev(null), now), true, "not enforced: no plan still works");
assert.strictEqual(houseAuth.cloudControlEnabled(dev(null)), true, "game day / weather unchanged while off");

// ── enforced ───────────────────────────────────────────────────────────────────
assert.strictEqual(check.planAllows(dev(null), now, true), false);
assert.strictEqual(check.planAllows(dev({ status: "trial", until: now + 300 * DAY, source: "quote" }), now, true), true);
assert.strictEqual(check.planAllows(dev({ status: "active", until: now - DAY, source: "web" }), now, true), true, "late renewal grace");
assert.strictEqual(check.planAllows(dev({ status: "active", until: now - 4 * DAY, source: "web" }), now, true), false);
assert.strictEqual(check.planAllows(dev({ status: "past_due", until: now + 5 * DAY, source: "quote" }), now, true), true);
assert.strictEqual(check.planAllows(dev({ status: "canceled", until: now + 5 * DAY, source: "quote" }), now, true), false);
assert.strictEqual(check.planAllows(dev({ status: "active", until: 0, source: "comp" }), now, true), true, "comp is forever");
assert.strictEqual(check.planAllows(dev({ status: "weird", until: now + DAY }), now, true), false);
assert.deepStrictEqual(check.planView(dev({ status: "trial", until: now - 10 * DAY, source: "quote" }), now).status, "canceled", "ran out");
assert.deepStrictEqual(check.planView(dev(null), now), { status: "none", until: 0, source: "", comp: false, active: false, renews: false });
assert.strictEqual(check.planView(dev({ status: "trial", until: now + DAY, source: "quote", renews: true }), now).renews, true);
assert.strictEqual(check.cleanPlan({ status: "trial", until: 5, renews: true }).renews, true);
process.env.CLOUD_PLAN_ENFORCED = "true";
assert.strictEqual(check.planEnforced(), true);
assert.strictEqual(houseAuth.cloudControlEnabled(dev(null)), false, "enforced: game day / weather need the plan");
assert.strictEqual(houseAuth.cloudControlEnabled(dev({ status: "active", until: 0, source: "comp" })), true);
delete process.env.CLOUD_PLAN_ENFORCED;

// cleanPlan: Porchlight cannot send a comp, nor a far-future until.
assert.strictEqual(check.cleanPlan({ status: "free" }), null);
assert.strictEqual(check.cleanPlan({ status: "active", until: 1, source: "comp" }).source, "quote");
assert.ok(check.cleanPlan({ status: "active", until: Date.now() + 99 * 365 * DAY }).until < Date.now() + 4 * 366 * DAY);

// ── page tokens ────────────────────────────────────────────────────────────────
const KEY = "k".repeat(40);
const t = cp.signToken(["aabbccddeeff", "001122334455"], KEY, now);
assert.deepStrictEqual(cp.verifyToken(t, KEY, now + 60_000), ["aabbccddeeff", "001122334455"]);
assert.strictEqual(cp.verifyToken(t, KEY, now + cp.TOKEN_TTL_MS + 1), null, "expired");
assert.strictEqual(cp.verifyToken(t, "j".repeat(40), now), null, "other key");
assert.strictEqual(cp.verifyToken(t.slice(0, -2) + "AA", KEY, now), null, "tampered sig");
const [body, sig] = t.split(".");
const forged = Buffer.from(JSON.stringify({ v: 1, ids: ["ffffffffffff"], exp: now + 1e9 })).toString("base64url");
assert.strictEqual(cp.verifyToken(`${forged}.${sig}`, KEY, now), null, "forged body");
assert.strictEqual(cp.verifyToken(`${body}.${sig}`, "short", now), null, "no key set");
assert.strictEqual(cp.verifyToken("", KEY, now), null);
// A link is tied to the pairing it was made under.
const te = cp.signToken(["aabbccddeeff"], KEY, now, { aabbccddeeff: 3 });
assert.deepStrictEqual(cp.tokenEpochs(te), { aabbccddeeff: 3 });
const paired = { cloudControl: true, owners: { a: 1 }, pairEpoch: 3 };
assert.ok(cp.stillPaired(paired, 3));
assert.ok(!cp.stillPaired({ ...paired, pairEpoch: 4 }, 3), "phones removed: new epoch");
assert.ok(!cp.stillPaired({ ...paired, owners: {} }, 3), "no phones");
assert.ok(!cp.stillPaired({ ...paired, cloudControl: false }, 3), "cloud off");
assert.ok(!cp.stillPaired(paired, undefined), "old token without epochs");
assert.ok(cp.sameKey(KEY, KEY) && !cp.sameKey("x", KEY) && !cp.sameKey(KEY, "short"));

// ── endpoint refusals (answer before any Firestore read) ──────────────────────
function call(path, { method = "POST", headers = {}, body = {} } = {}, key = KEY) {
  return new Promise((resolve) => {
    let status = 200;
    const res = { headersSent: false, status(s) { status = s; return res; }, json: (j) => resolve({ status, j }), set() { return res; } };
    cp.route(path, { method, headers, body, rawBody: Buffer.from(JSON.stringify(body)) }, res, key, now);
  });
}
(async () => {
  assert.strictEqual((await call("/sync", { headers: { "x-ag-link-key": "nope" }, body: { plan: { status: "trial" } } })).status, 403);
  assert.strictEqual((await call("/sync", { headers: {} }, "")).status, 403, "no key set: refused");
  assert.strictEqual((await call("/page/info", { body: { t: "bad" } })).status, 401);
  assert.strictEqual((await call("/page/checkout", { body: { t: cp.signToken(["aabbccddeeff"], KEY, now - cp.TOKEN_TTL_MS - 1) } })).status, 401);
  assert.strictEqual((await call("/sync", { method: "GET" })).status, 405);
  assert.strictEqual((await call("/nothing")).status, 404);
  console.log("test_cloudPlan: ok");
})().catch((e) => { console.error(e); process.exit(1); });
