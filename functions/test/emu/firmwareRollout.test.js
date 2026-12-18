// Firmware rollout end to end on the emulators: the app's question, the admin
// callables, check-ins leaving a group alone, the audit trail, refusals.
const test = require("node:test");
const assert = require("node:assert");
const h = require("./harness");

const ds = require("../../lib/deviceSupport.js");
const fr = require("../../lib/firmwareRollout.js");
const { CATALOG, resetMemo } = fr._test;

const MANIFEST = "https://raw.githubusercontent.com/gamesum/firmware-update/main/afterglo2_manifest_v2.json";
const v183 = CATALOG.find((v) => v.version === "1.8.3");
const LIVE = { version: "1.0.15", images: { roofline: { version: "1.8.3", asset: v183.asset, url: v183.url,
  sha256: v183.sha256, size: v183.size, minAppBuild: 84 } } };
let feed = { body: LIVE };

const adminReq = (data, token = { admin: true, email: "admin@example.com" }) =>
  ({ data, auth: { uid: "admin1", token }, rawRequest: { headers: {} } });
const ask = (id, o = {}, ip = "203.0.113.20") => h.call("firmwareOffer", "", { ip,
  headers: { "x-ag-client": "afterglo-app/5" }, body: { id, prop: "roofline", fw: "1.8.2", app: 116, ...o } });
const audits = async () => (await h.db().collection("admin_audit").get()).docs.map((d) => d.data());

test.before(async () => { await h.serve({ deviceCheckin: ds.deviceCheckin, firmwareOffer: fr.firmwareOffer }); });
test.beforeEach(async () => {
  await h.resetData();
  resetMemo();
  feed = { body: LIVE };
  h.clearFakes();
  h.fake(MANIFEST, () => feed);
});
test.after(async () => { await h.stop(); });

async function controller(fw = "1.8.2") {
  const c = h.newController();
  const r = await h.checkin(c, { device: { name: "Smith house", fw, prop: "roofline" } });
  assert.strictEqual(r.status, 200);
  return c;
}

test("as deployed, nothing set: everyone gets the public entry, known or not", async () => {
  const c = await controller();
  const known = await ask(c.id);
  assert.strictEqual(known.status, 200);
  assert.deepStrictEqual(known.json, { offer: LIVE.images.roofline });
  assert.strictEqual((await ask("001122334455")).text, known.text, "unknown id answered the same");
  assert.strictEqual((await ask(c.id.slice(-6))).text, known.text, "short id answered the same");
  assert.strictEqual((await ask("", { legacy: true, fw: "2.0.0" })).text, known.text, "old unit that can't name itself");
  assert.strictEqual((await ask("")).status, 400);
  assert.strictEqual((await ask(c.id, { app: 83 })).text, '{"offer":{"version":"1.8.3","minAppBuild":84}}');
  assert.strictEqual((await h.db().collection("firmwareRollout").get()).size, 0);
});

test("hold: nothing, by full or short id, and it survives a check-in; looks like 'current'", async () => {
  const c = await controller();
  await fr.firmwareSetController.run(adminReq({ deviceId: c.id, group: "hold" }));
  await h.checkin(c, { device: { name: "Smith house", fw: "1.8.2", prop: "roofline" } });
  const held = await ask(c.id);
  assert.strictEqual(held.text, '{"offer":null}');
  assert.strictEqual((await ask("ag-" + c.id.slice(-6))).text, held.text);
  assert.strictEqual((await ask(c.id.slice(-6), { legacy: true, fw: "3.28.8" })).text, held.text);
  assert.strictEqual((await ask("001122334455", { fw: "1.8.3" })).text, held.text, "same words as up to date");
  const a = (await audits()).find((x) => x.action === "firmware_group");
  assert.strictEqual(a.target, c.id);
  assert.strictEqual(a.actorEmail, "admin@example.com");
  assert.deepStrictEqual(a.extra, { before: { group: "normal", pin: "" }, after: { group: "hold", pin: "" } });
  await fr.firmwareSetController.run(adminReq({ deviceId: c.id, group: "normal" }));
  assert.strictEqual((await ask(c.id)).json.offer.version, "1.8.3");
});

test("another family's image is never handed out for a known controller", async () => {
  const c = await controller();
  feed = { body: { ...LIVE, images: { ...LIVE.images, arch: { ...LIVE.images.roofline, version: "1.9.0" } } } };
  assert.strictEqual((await ask(c.id, { prop: "arch" })).text, '{"offer":null}');
});

test("release to one group: dry run counts and writes nothing, then only that group gets it", async () => {
  const far = await controller("1.8.1"), near = await controller("1.8.1"), done = await controller("1.8.3");
  await fr.firmwareSetController.run(adminReq({ deviceId: far.id, group: "last" }));
  const set = (data) => fr.firmwareRolloutSet.run(adminReq(data));
  // Today's state: the far-away controller is offered 1.8.3 like everyone.
  assert.strictEqual((await ask(far.id, { fw: "1.8.1" })).json.offer.version, "1.8.3");
  const dry = await set({ group: "last", choice: "1.8.2", rev: 0, dryRun: true });
  assert.deepStrictEqual(dry.impact, { inGroup: 1, eligible: 1, newlyEligible: 1, pinned: 0, locked: 0, alreadyRunning: 0 });
  assert.strictEqual((await h.db().collection("firmwareRollout").get()).size, 0);
  await set({ group: "last", choice: "1.8.2", rev: 0 });
  assert.strictEqual((await ask(far.id, { fw: "1.8.1" })).json.offer.version, "1.8.2");
  assert.strictEqual((await ask(near.id, { fw: "1.8.1" })).json.offer.version, "1.8.3");
  await assert.rejects(set({ group: "test", choice: "none", rev: 0 }), /changed since/);
  await set({ group: "normal", choice: "none", rev: 1 });
  assert.strictEqual((await ask(near.id, { fw: "1.8.1" })).json.offer, null);
  const g = await fr.firmwareRolloutGet.run(adminReq({}));
  assert.strictEqual(g.rev, 2);
  assert.strictEqual(g.live.version, "1.8.3");
  assert.deepStrictEqual(g.groups.last, { choice: "1.8.2", controllers: 1, pinned: 0, waiting: 1, running: { "1.8.1": 1 } });
  assert.deepStrictEqual(g.groups.normal.running, { "1.8.1": 1, "1.8.3": 1 });
  assert.strictEqual(g.groups.test.choice, "live");
  assert.ok(done);
  const a = (await audits()).filter((x) => x.action === "firmware_rollout");
  assert.strictEqual(a.length, 2, "dry runs and refusals are not logged as changes");
  assert.ok(a.some((x) => x.reason === "public list -> 1.8.2, 1 became eligible"));
});

test("pin, withdrawn versions, bad input", async () => {
  const c = await controller("1.8.1");
  await fr.firmwareSetController.run(adminReq({ deviceId: c.id, group: "normal", pin: "1.8.2" }));
  assert.strictEqual((await ask(c.id, { fw: "1.8.1" })).json.offer.version, "1.8.2");
  await fr.firmwareSetController.run(adminReq({ deviceId: c.id, group: "normal", pin: "" }));
  assert.ok(!("fwPin" in (await h.devDoc(c))));
  const bad = (fn, data, re) => assert.rejects(fr[fn].run(adminReq(data)), re);
  await bad("firmwareSetController", { deviceId: c.id, group: "normal", pin: "1.8.7" }, /can't be released/);
  await bad("firmwareSetController", { deviceId: c.id, group: "vip" }, /group/);
  await bad("firmwareSetController", { deviceId: "0000000000ab", group: "hold" }, /Unknown controller/);
  await bad("firmwareRolloutSet", { group: "normal", choice: "1.8.7", rev: 0 }, /can't be released/);
  await bad("firmwareRolloutSet", { group: "normal", choice: "https://evil.example/a.bin", rev: 0 }, /can't be released/);
  await bad("firmwareRolloutSet", { group: "hold", choice: "1.8.3", rev: 0 }, /group/);
});

test("add a version: the server reads the file itself; test group only; withdraw", async () => {
  const far = await controller("1.8.3"), tester = await controller("1.8.3");
  await fr.firmwareSetController.run(adminReq({ deviceId: tester.id, group: "test" }));
  const image = Buffer.concat([Buffer.from([0xe9]), Buffer.alloc(2000, 7)]);
  const sha = require("crypto").createHash("sha256").update(image).digest("hex");
  const url = fr._test.RELEASES + "fw2-1.9.8/afterglo2_roofline.bin";
  let compat = { roofline: { "1.8.3": 84 } }, file = { status: 404, body: "" };
  h.fake(fr._test.COMPAT_URL, () => ({ body: compat }));
  h.fake(url, () => file);
  const add = (version) => fr.firmwareCatalogAdd.run(adminReq({ version }));
  await assert.rejects(add("1.9.8"), /app_compat\.json first/);
  compat = { roofline: { "1.9.8": 120 } };
  await assert.rejects(add("1.9.8"), /No published file/);
  file = { body: Buffer.from("<html>not found</html>") };
  await assert.rejects(add("1.9.8"), /not a firmware image/);
  await assert.rejects(add("1.8.3"), /already in the list/);
  await assert.rejects(add("../1.9.8"), /Version looks like/);
  await assert.rejects(fr.firmwareRolloutSet.run(adminReq({ group: "test", choice: "1.9.8", rev: 0 })), /can't be released/);
  file = { body: image };
  assert.deepStrictEqual(await add("v1.9.8"), { ok: true, version: "1.9.8", sha256: sha, size: 2001, minAppBuild: 120 });
  // Listed, and offered to nobody until a group is given it.
  assert.strictEqual((await ask(tester.id, { fw: "1.8.3", app: 120 })).json.offer, null);
  const dry = await fr.firmwareRolloutSet.run(adminReq({ group: "test", choice: "1.9.8", rev: 0, dryRun: true }));
  assert.strictEqual(dry.impact.newlyEligible, 1);
  await fr.firmwareRolloutSet.run(adminReq({ group: "test", choice: "1.9.8", rev: 0 }));
  assert.deepStrictEqual((await ask(tester.id, { fw: "1.8.3", app: 120 })).json.offer,
    { version: "1.9.8", asset: "afterglo2_roofline.bin", url, sha256: sha, size: 2001, minAppBuild: 120 });
  assert.deepStrictEqual((await ask(tester.id, { fw: "1.8.3", app: 116 })).json.offer, { version: "1.9.8", minAppBuild: 120 });
  assert.strictEqual((await ask(far.id, { fw: "1.8.3", app: 120 })).json.offer, null, "everyone else stays on the public list");
  const g = await fr.firmwareRolloutGet.run(adminReq({}));
  assert.deepStrictEqual(g.versions[0], { version: "1.9.8", minAppBuild: 120, withdrawn: "", added: true });
  assert.strictEqual(g.groups.test.waiting, 1);
  await fr.firmwareCatalogWithdraw.run(adminReq({ version: "1.9.8", reason: "flicker" }));
  assert.strictEqual((await ask(tester.id, { fw: "1.8.3", app: 120 })).json.offer, null);
  await assert.rejects(fr.firmwareCatalogWithdraw.run(adminReq({ version: "1.8.3", reason: "x" })), /can't be changed/);
  await fr.firmwareCatalogWithdraw.run(adminReq({ version: "1.9.8", reason: "" }));
  assert.strictEqual((await ask(tester.id, { fw: "1.8.3", app: 120 })).json.offer.version, "1.9.8");
  const a = (await audits()).filter((x) => x.action === "firmware_catalog").map((x) => x.reason).sort();
  assert.deepStrictEqual(a, ["added, needs app build 120", "allowed again", "withdrawn: flicker"]);
});

test("admin only", async () => {
  const c = await controller();
  for (const [fn, data] of [["firmwareRolloutGet", {}], ["firmwareRolloutSet", { group: "test", choice: "1.8.3", rev: 0 }],
    ["firmwareSetController", { deviceId: c.id, group: "test" }], ["firmwareCatalogAdd", { version: "1.9.8" }],
    ["firmwareCatalogWithdraw", { version: "1.9.8", reason: "x" }]]) {
    await assert.rejects(fr[fn].run({ data, rawRequest: { headers: {} } }), /Sign-in/);
    await assert.rejects(fr[fn].run(adminReq(data, { email: "x@example.com", email_verified: true })), /Admin/);
  }
  assert.ok(!("fwGroup" in (await h.devDoc(c))));
  assert.strictEqual((await audits()).length, 0);
});

test("refusals: method, client, body, rate; GitHub down is 503, never 'nothing'", async () => {
  assert.strictEqual((await h.call("firmwareOffer", "", { method: "GET", headers: { "x-ag-client": "afterglo-app/5" } })).status, 405);
  assert.strictEqual((await h.call("firmwareOffer", "", { body: { id: "001122334455" } })).status, 403);
  assert.strictEqual((await ask("nope")).status, 400);
  feed = { status: 500, body: "" };
  assert.strictEqual((await ask("001122334455")).status, 503);
  // A pause goes through even then, and is answered without GitHub.
  await assert.rejects(fr.firmwareRolloutSet.run(adminReq({ group: "normal", choice: "1.8.3", rev: 0 })), /can't be read/);
  await fr.firmwareRolloutSet.run(adminReq({ group: "normal", choice: "none", rev: 0 }));
  assert.strictEqual((await ask("001122334455")).text, '{"offer":null}');
  const ip = "203.0.113.77";
  await h.db().collection("cloudRate").doc(h.rateDocId("fwoffer:" + ip, 3600_000)).set({ n: 600 });
  assert.strictEqual((await ask("001122334455", {}, ip)).status, 429);
});
