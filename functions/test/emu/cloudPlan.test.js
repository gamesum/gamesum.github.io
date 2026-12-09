// Control from anywhere plan end to end on the emulators: Porchlight's sync
// (x-ag-link-key), the admin comp, the app and page routes (Porchlight
// faked), and what CLOUD_PLAN_ENFORCED does and does not switch off.
process.env.AG_SUPPORT_LINK_KEY = "test-link-key-0123456789abcdef0123456789";
process.env.AG_ALEXA_CLIENT_SECRET = "test-alexa-client-secret-0123456789";
process.env.AG_GOOGLE_CLIENT_SECRET = "test-google-client-secret-0123456789";
process.env.AG_ALEXA_LAMBDA_SECRET = "test-lambda-secret-0123456789abcdef";

const test = require("node:test");
const assert = require("node:assert");
const h = require("./harness");

const ds = require("../../lib/deviceSupport.js");
const cc = require("../../lib/cloudCommands.js");
const cp = require("../../lib/cloudPlan.js");
const sh = require("../../lib/smartHome/index.js");

const KEY = process.env.AG_SUPPORT_LINK_KEY;
const DAY = 24 * 3600 * 1000;
const PORCHLIGHT = "https://us-central1-porchlight-f1d62.cloudfunctions.net/cloudPlanLink";

test.before(async () => {
  await h.serve({ deviceCheckin: ds.deviceCheckin, cloudControl: cc.cloudControl, cloudPlan: cp.cloudPlan,
    smartHomeAuthorize: sh.smartHomeAuthorize, smartHomeToken: sh.smartHomeToken, smartHomeGoogle: sh.smartHomeGoogle });
  await h.resetData();
});
test.after(async () => { delete process.env.CLOUD_PLAN_ENFORCED; delete process.env.AG_SMART_HOME; await h.stop(); });
test.afterEach(() => { delete process.env.CLOUD_PLAN_ENFORCED; h.clearFakes(); });

const sync = (body, key = KEY) => h.call("cloudPlan", "/sync", { headers: { "x-ag-link-key": key }, body });
const planApp = (sub, owner, body = {}) => h.call("cloudPlan", "/app/" + sub, { headers: { "x-ag-owner": owner }, body });
const ccApp = (sub, owner, body = {}) => h.call("cloudControl", "/app/" + sub, { headers: { "x-ag-owner": owner }, body });
const setPlan = (c, cloudPlan) => h.db().collection("supportDevices").doc(c.id).update({ cloudPlan });
const adminReq = (data, token = { admin: true, email: "admin@example.com" }) =>
  ({ auth: { uid: "admin1", token }, data, rawRequest: { headers: {} } });

async function paired(serial) {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  if (serial) await h.checkin(c, { device: { name: "Roofline", fw: "1.9.1", serial } });
  return { c, p, own: h.ownerHeader([c, p]) };
}

test("sync: only with the link key; by MAC and by serial; comp never overwritten", async () => {
  const { c } = await paired();
  const plan = { status: "trial", until: Date.now() + 300 * DAY, source: "quote", renews: true };
  assert.strictEqual((await sync({ macs: [c.id], plan }, "wrong")).status, 403);
  assert.strictEqual((await sync({ macs: [c.id], plan }, "")).status, 403);
  assert.strictEqual((await sync({ macs: [c.id], plan: { status: "free" } })).status, 400);
  const r = await sync({ macs: [c.id], plan });
  assert.deepStrictEqual(r.json, { updated: 1 });
  const d = await h.devDoc(c);
  assert.strictEqual(d.cloudPlan.status, "trial");
  assert.strictEqual(d.cloudPlan.renews, true);
  // Porchlight cannot grant a comp.
  await sync({ macs: [c.id], plan: { ...plan, source: "comp", status: "active" } });
  assert.strictEqual((await h.devDoc(c)).cloudPlan.source, "quote");
  // A comp set by admin is never overwritten by a sync.
  await cp.supportSetCloudPlan.run(adminReq({ deviceId: c.id, comp: true }));
  assert.deepStrictEqual((await sync({ macs: [c.id], plan: { status: "canceled", until: 0 } })).json, { updated: 0 });
  assert.strictEqual((await h.devDoc(c)).cloudPlan.source, "comp");
  // Unknown MAC: nothing created.
  assert.deepStrictEqual((await sync({ macs: ["0000000000aa"], plan })).json, { updated: 0 });
  assert.strictEqual((await h.db().collection("supportDevices").doc("0000000000aa").get()).exists, false);
});

test("sync by serial: matched now, or later by the daily match", async () => {
  const serial = "AG-2026-" + String(1000 + Math.floor(Math.random() * 8999));
  const plan = { status: "active", until: Date.now() + 365 * DAY, source: "web", renews: true };
  assert.deepStrictEqual((await sync({ serials: [serial], plan })).json, { updated: 0 });
  const pend = (await h.db().collection("cloudPlanSerials").doc(serial).get()).data();
  assert.strictEqual(pend.matched, false);
  // The controller reports its label serial later.
  const { c } = await paired(serial);
  await cp.cloudPlanMatch.run({});
  assert.strictEqual((await h.devDoc(c)).cloudPlan.status, "active");
  // Admin-assigned serial works too.
  const s2 = serial.replace(/\d+$/, (x) => String(Number(x) + 1));
  const { c: c2 } = await paired();
  await h.db().collection("supportDevices").doc(c2.id).update({ assignedSerial: s2 });
  assert.deepStrictEqual((await sync({ serials: [s2], plan })).json, { updated: 1 });
});

test("supportSetCloudPlan: admin only; comp and back to the serial's plan", async () => {
  const serial = "AG-2026-" + String(10000 + Math.floor(Math.random() * 80000));
  const { c } = await paired(serial);
  const plan = { status: "trial", until: Date.now() + 100 * DAY, source: "quote", renews: false };
  await sync({ serials: [serial], plan });
  await assert.rejects(cp.supportSetCloudPlan.run({ data: { deviceId: c.id, comp: true }, rawRequest: { headers: {} } }), /Sign-in/);
  await assert.rejects(cp.supportSetCloudPlan.run(adminReq({ deviceId: c.id, comp: true }, { email: "x@example.com" })), /Admin/);
  // Owner e-mail must be verified to count as admin.
  await assert.rejects(cp.supportSetCloudPlan.run(adminReq({ deviceId: c.id, comp: true }, { email: "shaneward852@gmail.com", email_verified: false })), /Admin/);
  await assert.rejects(cp.supportSetCloudPlan.run(adminReq({ deviceId: "nope", comp: true })), /deviceId/);
  await assert.rejects(cp.supportSetCloudPlan.run(adminReq({ deviceId: "0000000000ab", comp: true })), /Unknown/);
  const on = await cp.supportSetCloudPlan.run(adminReq({ deviceId: c.id, comp: true }));
  assert.strictEqual(on.plan.comp, true);
  assert.strictEqual(on.plan.active, true);
  const off = await cp.supportSetCloudPlan.run(adminReq({ deviceId: c.id, comp: false }));
  assert.strictEqual(off.plan.status, "trial", "back to what Porchlight sent");
  const audit = await h.db().collection("admin_audit").where("target", "==", c.id).get();
  assert.deepStrictEqual(audit.docs.map((x) => x.data().action).sort(), ["cloud_plan_comp", "cloud_plan_uncomp"]);
  // No serial plan: uncomp removes the plan.
  const { c: c2 } = await paired();
  await cp.supportSetCloudPlan.run(adminReq({ deviceId: c2.id, comp: true }));
  await cp.supportSetCloudPlan.run(adminReq({ deviceId: c2.id, comp: false }));
  assert.strictEqual((await h.devDoc(c2)).cloudPlan, undefined);
});

test("app status/link and the page: info, checkout, cancel (Porchlight faked)", async () => {
  const { c, own } = await paired();
  await setPlan(c, { status: "trial", until: Date.now() + 200 * DAY, source: "quote", renews: true });
  const st = await planApp("status", own);
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.json.enforced, false);
  assert.strictEqual(st.json.devices[0].plan.status, "trial");
  assert.strictEqual(st.json.devices[0].plan.renews, true);
  assert.strictEqual((await planApp("status", `${c.id}.${h.hex(32)}`)).status, 403);
  const ln = await planApp("link", own);
  assert.strictEqual(ln.status, 200);
  assert.ok(ln.json.url.startsWith("https://afterglolighting.org/cloud.html#t="));
  const t = ln.json.url.split("#t=")[1];
  const info = await h.call("cloudPlan", "/page/info", { body: { t } });
  assert.strictEqual(info.status, 200);
  assert.deepStrictEqual(info.json.devices.map((x) => x.id), [c.id]);
  assert.strictEqual(info.headers.get("cache-control"), "no-store");
  assert.strictEqual((await h.call("cloudPlan", "/page/info", { body: { t: t + "x" } })).status, 401);
  // Checkout: only a Stripe Checkout URL is passed on.
  const pl = h.fake(PORCHLIGHT, (_u, init) => {
    const b = JSON.parse(init.body);
    if (b.op === "checkout") return { body: { url: "https://checkout.stripe.com/c/pay/cs_test_1" } };
    return { body: { canceled: 1, until: 123 } };
  });
  const co = await h.call("cloudPlan", "/page/checkout", { body: { t } });
  assert.strictEqual(co.status, 200, co.text);
  assert.strictEqual(co.json.url, "https://checkout.stripe.com/c/pay/cs_test_1");
  assert.strictEqual(pl.calls[0].init.headers["x-ag-link-key"], KEY);
  assert.ok(!pl.calls[0].init.body.includes(own.split(".")[1]), "no pairing key to Porchlight");
  const cn = await h.call("cloudPlan", "/page/cancel", { body: { t } });
  assert.deepStrictEqual(cn.json, { canceled: 1, until: 123 });
  h.clearFakes();
  h.fake(PORCHLIGHT, () => ({ body: { url: "https://evil.example/pay" } }));
  assert.strictEqual((await h.call("cloudPlan", "/page/checkout", { body: { t } })).status, 502);
  h.clearFakes();
  h.fake(PORCHLIGHT, () => ({ status: 500, body: {} }));
  assert.strictEqual((await h.call("cloudPlan", "/page/checkout", { body: { t } })).status, 502);
  h.clearFakes();
  h.fake(PORCHLIGHT, () => ({ body: { already: true, until: 99 } }));
  assert.deepStrictEqual((await h.call("cloudPlan", "/page/checkout", { body: { t } })).json, { already: true, until: 99 });
  // A blocked controller drops off the page.
  await h.db().collection("supportDevices").doc(c.id).update({ blocked: true });
  assert.strictEqual((await h.call("cloudPlan", "/page/info", { body: { t } })).status, 404);
  // CORS: site origins only.
  const base = await h.serve({});
  const pre = await h.realFetch(`${base}/cloudPlan/page/info`, { method: "OPTIONS",
    headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
  assert.strictEqual(pre.headers.get("access-control-allow-origin"), null);
});

test("renews vs canceled vs ran out, as the app sees it", async () => {
  const { c, own } = await paired();
  const view = async () => (await planApp("status", own)).json.devices[0].plan;
  await setPlan(c, { status: "active", until: Date.now() + 100 * DAY, source: "web", renews: true });
  assert.deepStrictEqual([(await view()).status, (await view()).renews], ["active", true]);
  await setPlan(c, { status: "canceled", until: Date.now() + 100 * DAY, source: "web", renews: false });
  const v = await view();
  assert.deepStrictEqual([v.status, v.active, v.renews], ["canceled", false, false]);
  await setPlan(c, { status: "active", until: Date.now() - 10 * DAY, source: "web", renews: true });
  const v2 = await view();
  assert.deepStrictEqual([v2.status, v2.active, v2.renews], ["canceled", false, false], "ran out");
});

test("not enforced: nobody loses anything, with or without a plan", async () => {
  delete process.env.CLOUD_PLAN_ENFORCED;
  const { c, own } = await paired();
  await setPlan(c, { status: "canceled", until: 0, source: "web" });
  assert.strictEqual((await ccApp("state", own, { device: c.id })).status, 200);
  process.env.AG_SMART_HOME = "1";
  try { assert.strictEqual((await ccApp("smart-home/code", own, {})).status, 200); } finally { delete process.env.AG_SMART_HOME; }
});

test("enforced: only unpaid, non-comped controllers lose away-from-home control", async () => {
  const cases = [
    ["no plan", null, false],
    ["trial", { status: "trial", until: Date.now() + 10 * DAY, source: "quote" }, true],
    ["active", { status: "active", until: Date.now() + 10 * DAY, source: "web" }, true],
    ["past_due", { status: "past_due", until: Date.now() + 10 * DAY, source: "web" }, true],
    ["late renewal, in grace", { status: "active", until: Date.now() - DAY, source: "web" }, true],
    ["ran out", { status: "active", until: Date.now() - 5 * DAY, source: "web" }, false],
    ["canceled", { status: "canceled", until: Date.now() + 10 * DAY, source: "web" }, false],
    ["comp", { status: "active", until: 0, source: "comp" }, true],
  ];
  for (const [name, plan, allowed] of cases) {
    const { c, p, own } = await paired();
    if (plan) await setPlan(c, plan);
    process.env.CLOUD_PLAN_ENFORCED = "true";
    const st = await ccApp("state", own, { device: c.id });
    assert.strictEqual(st.status, allowed ? 200 : 402, `${name}: state`);
    const cmd = await ccApp("command", own, { device: c.id, type: "state", body: { power: true } });
    if (allowed) assert.notStrictEqual(cmd.status, 402, `${name}: command`);
    else assert.strictEqual(cmd.status, 402, `${name}: command`);
    // Status always answers (the app shows the plan card).
    const s = await ccApp("status", own, { device: c.id });
    assert.strictEqual(s.status, 200);
    assert.strictEqual(s.json.planEnforced, true);
    // Home-network side is never touched: check-in, remote support.
    assert.strictEqual((await h.checkin(c)).status, 200, `${name}: check-in`);
    const q = await ds.supportQueueCommand.run(adminReq({ deviceId: c.id, method: "POST", path: "/api/v1/state", body: '{"power":true}' }));
    const t = await h.take(c);
    assert.deepStrictEqual(t.json.commands.map((x) => x.id), [q.commandId], `${name}: support still delivered`);
    delete process.env.CLOUD_PLAN_ENFORCED;
    void p;
  }
});

test("enforced: Alexa / Google drop an unpaid controller, keep a paid one", async () => {
  process.env.AG_SMART_HOME = "1";
  try {
    const paid = await paired();
    const unpaid = await paired();
    await setPlan(paid.c, { status: "active", until: Date.now() + 30 * DAY, source: "web" });
    const both = h.ownerHeader([paid.c, paid.p], [unpaid.c, unpaid.p]);
    const code = (await ccApp("smart-home/code", both, {})).json.code;
    const au = await h.call("smartHomeAuthorize", "", { body: { client_id: "afterglo-google",
      redirect_uri: "https://oauth-redirect.googleusercontent.com/r/afterglo-home", response_type: "code", code } });
    const authCode = new URL(au.json.redirect).searchParams.get("code");
    const tok = await h.call("smartHomeToken", "", { form: { grant_type: "authorization_code", code: authCode,
      redirect_uri: "https://oauth-redirect.googleusercontent.com/r/afterglo-home", client_id: "afterglo-google",
      client_secret: process.env.AG_GOOGLE_CLIENT_SECRET } });
    const syncIds = async () => (await h.call("smartHomeGoogle", "", { headers: { authorization: `Bearer ${tok.json.access_token}` },
      body: { requestId: "x", inputs: [{ intent: "action.devices.SYNC" }] } })).json.payload.devices.map((d) => d.id).sort();
    assert.deepStrictEqual(await syncIds(), [paid.c.id, unpaid.c.id].sort());
    process.env.CLOUD_PLAN_ENFORCED = "true";
    assert.deepStrictEqual(await syncIds(), [paid.c.id]);
    // A new link code needs every controller in the header paid.
    assert.strictEqual((await ccApp("smart-home/code", both, {})).status, 402);
    assert.strictEqual((await ccApp("smart-home/code", h.ownerHeader([paid.c, paid.p]), {})).status, 200);
  } finally { delete process.env.AG_SMART_HOME; }
});
