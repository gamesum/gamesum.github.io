// Security rules on the emulators, called the way a browser or the app would
// (REST with a user's ID token, or none): nobody reads someone else's
// controller, the fast-channel ids, link codes or tokens, and nobody writes an
// entitlement, a pairing or a command.
const test = require("node:test");
const assert = require("node:assert");
const h = require("./harness");

const DOCS = `http://${h.FS}/v1/projects/${h.PROJECT}/databases/(default)/documents`;
const anon = null;
const user = h.userToken("user1", { email: "someone@example.com", email_verified: true });
const adminUser = h.userToken("admin1", { admin: true, email: "admin@example.com", email_verified: true });

async function fsGet(path, token) {
  const r = await h.realFetch(`${DOCS}/${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return r.status;
}
async function fsPatch(path, fields, token) {
  const r = await h.realFetch(`${DOCS}/${path}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ fields }),
  });
  return r.status;
}
async function fsList(collection, token) {
  const r = await h.realFetch(`${DOCS}:runQuery`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }], limit: 5 } }),
  });
  return r.status;
}
const S = (v) => ({ stringValue: v });

const DEV = "aabbccddeeff";
test.before(async () => {
  await h.resetData();
  const db = h.db();
  await db.collection("supportDevices").doc(DEV).set({ owners: { "0123456789abcdef": "ab".repeat(32) }, rtdbCh: "c".repeat(32),
    secretHash: "d".repeat(64), cloudControl: true, cloudPlan: { status: "trial", until: 1, source: "quote" } });
  await db.collection("supportDevices").doc(DEV).collection("commands").doc("c1").set({ type: "state", status: "queued" });
  for (const [col, id] of [["cloudRate", "r1"], ["smartHomeLinkCodes", "l1"], ["smartHomeAuthCodes", "a1"], ["smartHomeGrants", "g1"],
    ["houseFeatures", DEV], ["gameDayMeta", "state"], ["nwsCache", "OTX_1_1"], ["cloudPlanSerials", "AG-2026-0001"],
    ["communityItems", "i1"], ["communityInstalls", "n1"], ["communityReviews", "v1"], ["communityReports", "p1"],
    ["communityLimits", "x1"], ["communityApplies", "y1"], ["supportCheckinIp", "z1"], ["admin_audit", "au1"],
    ["controllerHours", DEV], ["firmwareRollout", "state"]]) {
    await db.collection(col).doc(id).set({ v: 1 });
  }
  await db.collection("users").doc("user1").set({ role: "user", photoURL: "" });
});
test.after(async () => { await h.stop(); });

test("supportDevices: admin read only; nobody writes (pairing, plan, channel)", async () => {
  assert.strictEqual(await fsGet(`supportDevices/${DEV}`, anon), 403);
  assert.strictEqual(await fsGet(`supportDevices/${DEV}`, user), 403);
  assert.strictEqual(await fsGet(`supportDevices/${DEV}`, adminUser), 200);
  assert.strictEqual(await fsList("supportDevices", user), 403);
  assert.strictEqual(await fsGet(`supportDevices/${DEV}/commands/c1`, user), 403);
  for (const t of [anon, user, adminUser]) {
    assert.strictEqual(await fsPatch(`supportDevices/${DEV}?updateMask.fieldPaths=cloudPlan`,
      { cloudPlan: { mapValue: { fields: { status: S("active"), source: S("comp") } } } }, t), 403, "entitlement");
    assert.strictEqual(await fsPatch(`supportDevices/${DEV}?updateMask.fieldPaths=owners`,
      { owners: { mapValue: { fields: { ffffffffffffffff: S("e".repeat(64)) } } } }, t), 403, "pairing");
    assert.strictEqual(await fsPatch(`supportDevices/${DEV}?updateMask.fieldPaths=fwGroup`, { fwGroup: S("test") }, t), 403, "firmware group");
    assert.strictEqual(await fsPatch(`supportDevices/${DEV}/commands/new1`, { type: S("state"), status: S("queued") }, t), 403, "command");
    assert.strictEqual(await fsPatch("supportDevices/112233445566", { cloudControl: { booleanValue: true } }, t), 403, "new device");
  }
});

test("server-only collections: no client access at all, admin included", async () => {
  for (const col of ["cloudRate/r1", "smartHomeLinkCodes/l1", "smartHomeAuthCodes/a1", "smartHomeGrants/g1",
    `houseFeatures/${DEV}`, "gameDayMeta/state", "nwsCache/OTX_1_1", "cloudPlanSerials/AG-2026-0001",
    "communityItems/i1", "communityInstalls/n1", "communityReviews/v1", "communityReports/p1",
    "communityLimits/x1", "communityApplies/y1", "supportCheckinIp/z1", `controllerHours/${DEV}`,
    "firmwareRollout/state", "firmwareRollout/catalog"]) {
    for (const t of [anon, user, adminUser]) {
      assert.strictEqual(await fsGet(col, t), 403, `read ${col}`);
      assert.strictEqual(await fsPatch(col, { v: { integerValue: "2" } }, t), 403, `write ${col}`);
    }
  }
  assert.strictEqual(await fsList("smartHomeGrants", adminUser), 403);
  assert.strictEqual(await fsList("houseFeatures", user), 403);
  assert.strictEqual(await fsGet("admin_audit/au1", user), 403);
  assert.strictEqual(await fsPatch("admin_audit/au2", { v: S("x") }, adminUser), 403);
});

test("users: a user cannot give themselves admin", async () => {
  assert.strictEqual(await fsGet("users/user1", user), 200);
  assert.strictEqual(await fsPatch("users/user1?updateMask.fieldPaths=role", { role: S("admin") }, user), 403);
  // No self-writes at all since 2026-12-16 (photoURL went into the admin page).
  assert.strictEqual(await fsPatch("users/user1?updateMask.fieldPaths=photoURL",
    { photoURL: S("https://lh3.googleusercontent.com/a/x") }, user), 403);
  assert.strictEqual(await fsGet("users/admin1", user), 403);
});

test("Realtime Database: only one exact channel id is readable; nothing is writable", async () => {
  await h.realFetch(`http://${h.RTDB}/cc/${"c".repeat(32)}.json?ns=${h.NS}`, { method: "PUT", body: '{"at":1}',
    headers: { Authorization: "Bearer owner" } });
  assert.strictEqual((await h.rtdbGet(`/cc/${"c".repeat(32)}`)).status, 200);
  assert.deepStrictEqual((await h.rtdbGet(`/cc/${"c".repeat(32)}`)).json, { at: 1 });
  for (const t of [null, user, adminUser]) {
    assert.notStrictEqual((await h.rtdbGet("/cc", t)).status, 200, "list channels");
    assert.notStrictEqual((await h.rtdbGet("/", t)).status, 200, "root");
    assert.notStrictEqual((await h.rtdbGet(`/cc/${"C".repeat(32)}`, t)).status, 200, "not a channel id");
    assert.notStrictEqual((await h.rtdbPut(`/cc/${"c".repeat(32)}`, { at: 2 }, t)).status, 200, "write a poke");
    assert.notStrictEqual((await h.rtdbPut(`/cc/${"c".repeat(32)}/at`, 2, t)).status, 200, "write under a poke");
    assert.notStrictEqual((await h.rtdbPut("/other", { x: 1 }, t)).status, 200, "write elsewhere");
  }
  assert.deepStrictEqual((await h.rtdbGet(`/cc/${"c".repeat(32)}`)).json, { at: 1 }, "unchanged");
});
