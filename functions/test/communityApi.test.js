// Community HTTP handlers against an in-memory Firestore: the controller
// gate, duplicate uploads (client id and same content), delete ownership,
// the author seeing their own change at once, and "mine".
// Run: npm test
const test = require("node:test");
const assert = require("node:assert");

const { FakeFirestore } = require("./fakeFirestore");
const store = require("../lib/community/store");
const { _test } = require("../lib/community/api");
const { runEndpoint, handlers } = _test;

const KNOWN = "aabbccddeeff";        // checked in (supportDevices)
const HOURS_ONLY = "112233445566";   // only run hours reported (controllerHours, MAC upper)
const LOOK = { effect: 1, colors: ["#ff0000", "#ffffff"], speed: 1, density: 3 };

function fresh() {
  const db = new FakeFirestore();
  store._setDbForTests(db);
  store.invalidateCache();
  db.collection("supportDevices").doc(KNOWN).set({ name: "House" });
  db.collection("controllerHours").doc(HOURS_ONLY.toUpperCase()).set({ litSeconds: 1 });
  return db;
}

async function call(handler, method, { headers = {}, body, query = {} } = {}) {
  const res = {
    code: 200, body: null, headers: {},
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
    set(k, v) { this.headers[k] = v; return this; },
  };
  await runEndpoint(method, handler, { method, headers, body, query, ip: "10.0.0.1" }, res);
  return res;
}

async function register(name = "June") {
  const r = await call(handlers.register, "POST", { body: { name } });
  assert.strictEqual(r.code, 200, JSON.stringify(r.body));
  return `${r.body.installId}.${r.body.token}`;
}

const auth = (h, controller = KNOWN) =>
  controller == null ? { "x-ag-install": h } : { "x-ag-install": h, "x-ag-controller": controller };

const post = (extra = {}) => ({ title: "Candy Chase", description: "", category: "christmas", kind: "look", look: LOOK, ...extra });

const items = (db) => Object.entries(db.dump("communityItems"));

test("upload gate: an older app without the controller header is told to update", async () => {
  const db = fresh();
  const h = await register();
  const r = await call(handlers.submit, "POST", { headers: auth(h, null), body: post() });
  assert.strictEqual(r.code, 403);
  assert.strictEqual(r.body.error, store.MSG_UPDATE_APP);
  assert.strictEqual(items(db).length, 0);
});

test("upload gate: no known controller is refused with a plain message", async () => {
  const db = fresh();
  const h = await register();
  for (const c of ["none", "", "0123456789ab", "not-a-mac"]) {
    const r = await call(handlers.submit, "POST", { headers: auth(h, c), body: post() });
    assert.strictEqual(r.code, 403, c);
    assert.strictEqual(r.body.error, store.MSG_NEED_CONTROLLER);
  }
  assert.strictEqual(items(db).length, 0);
});

test("upload gate: a checked-in or run-hours controller may post; it is recorded", async () => {
  const db = fresh();
  const h = await register();
  const a = await call(handlers.submit, "POST", { headers: auth(h, `${KNOWN}`), body: post() });
  assert.strictEqual(a.code, 200, JSON.stringify(a.body));
  const b = await call(handlers.submit, "POST", {
    headers: auth(h, "11:22:33:44:55:66"), body: post({ title: "Other one" }),
  });
  assert.strictEqual(b.code, 200, JSON.stringify(b.body));
  const docs = db.dump("communityItems");
  assert.strictEqual(docs[a.body.id].controllerId, KNOWN);
  assert.strictEqual(docs[b.body.id].controllerId, HOURS_ONLY);
  const inst = db.dump("communityInstalls")[h.split(".")[0]];
  assert.deepStrictEqual(inst.controllers.sort(), [HOURS_ONLY, KNOWN].sort());
});

test("upload gate: a blocked controller does not count", async () => {
  const db = fresh();
  await db.collection("supportDevices").doc(KNOWN).set({ blocked: true });
  const h = await register();
  const r = await call(handlers.submit, "POST", { headers: auth(h), body: post() });
  assert.strictEqual(r.code, 403);
});

test("reviews need a controller too", async () => {
  const db = fresh();
  const author = await register("Ann");
  const p = await call(handlers.submit, "POST", { headers: auth(author), body: post() });
  const h = await register("Bob");
  const no = await call(handlers.review, "POST", { headers: auth(h, null), body: { id: p.body.id, stars: 5, text: "" } });
  assert.strictEqual(no.code, 403);
  const yes = await call(handlers.review, "POST", { headers: auth(h, HOURS_ONLY), body: { id: p.body.id, stars: 5, text: "Nice" } });
  assert.strictEqual(yes.code, 200, JSON.stringify(yes.body));
  assert.strictEqual(db.dump("communityItems")[p.body.id].ratingCount, 1);
});

test("a retry with the same clientId returns the first post and uses no quota", async () => {
  const db = fresh();
  const h = await register();
  const body = post({ clientId: "upload-0001-abcdefgh" });
  const a = await call(handlers.submit, "POST", { headers: auth(h), body });
  const b = await call(handlers.submit, "POST", { headers: auth(h), body });
  assert.strictEqual(a.code, 200);
  assert.strictEqual(b.code, 200);
  assert.strictEqual(b.body.id, a.body.id);
  assert.strictEqual(b.body.duplicate, true);
  assert.strictEqual(a.body.duplicate, undefined);
  assert.strictEqual(items(db).length, 1);
  const limits = Object.entries(db.dump("communityLimits")).filter(([k]) => k.startsWith("submit_"));
  assert.strictEqual(limits[0][1].count, 1);
});

test("two uploads at the same moment with one clientId make one post", async () => {
  const db = fresh();
  const h = await register();
  const body = post({ clientId: "upload-0002-abcdefgh" });
  const rs = await Promise.all([1, 2, 3].map(() => call(handlers.submit, "POST", { headers: auth(h), body })));
  assert.ok(rs.every((r) => r.code === 200));
  assert.strictEqual(new Set(rs.map((r) => r.body.id)).size, 1);
  assert.strictEqual(items(db).length, 1);
});

test("the same post again without a clientId (older app) returns the first one", async () => {
  const db = fresh();
  const h = await register();
  const a = await call(handlers.submit, "POST", { headers: auth(h), body: post() });
  const b = await call(handlers.submit, "POST", { headers: auth(h), body: post({ title: "candy chase " }) });
  assert.strictEqual(b.body.id, a.body.id);
  assert.strictEqual(b.body.duplicate, true);
  // A different look is a new post.
  const c = await call(handlers.submit, "POST", { headers: auth(h), body: post({ look: { ...LOOK, effect: 2 } }) });
  assert.notStrictEqual(c.body.id, a.body.id);
  assert.strictEqual(items(db).length, 2);
});

test("another person posting the same look is not a duplicate", async () => {
  const db = fresh();
  const a = await call(handlers.submit, "POST", { headers: auth(await register("Ann")), body: post() });
  const b = await call(handlers.submit, "POST", { headers: auth(await register("Bob")), body: post() });
  assert.notStrictEqual(a.body.id, b.body.id);
  assert.strictEqual(items(db).length, 2);
});

test("delete: only the author, and the author's list drops it at once", async () => {
  const db = fresh();
  const h = await register("Ann");
  const other = await register("Bob");
  const p = await call(handlers.submit, "POST", { headers: auth(h), body: post() });
  const id = p.body.id;

  // Warm the shared list cache with the post in it (as another instance would be).
  const before = await call(handlers.list, "GET", { query: {} });
  assert.ok(before.body.items.some((i) => i.id === id));

  const no = await call(handlers.delete, "POST", { headers: auth(other), body: { id } });
  assert.strictEqual(no.code, 404);
  assert.strictEqual(db.dump("communityItems")[id].status, "live");

  const noAuth = await call(handlers.delete, "POST", { body: { id } });
  assert.strictEqual(noAuth.code, 401);

  // Delete works without the controller header (older apps, lights away).
  const yes = await call(handlers.delete, "POST", { headers: { "x-ag-install": h }, body: { id } });
  assert.strictEqual(yes.code, 200);
  assert.strictEqual(db.dump("communityItems")[id].status, "removed");
  const again = await call(handlers.delete, "POST", { headers: { "x-ag-install": h }, body: { id } });
  assert.strictEqual(again.code, 200, "deleting twice is fine");

  // Simulate the list running on another instance whose cache still has it.
  store._setDbForTests(db);
  const mineView = await call(handlers.list, "GET", { headers: { "x-ag-install": h }, query: {} });
  assert.ok(!mineView.body.items.some((i) => i.id === id), "author no longer sees it");

  // Posting the same thing after deleting it is a new post, not the removed one.
  const re = await call(handlers.submit, "POST", { headers: auth(h), body: post() });
  assert.notStrictEqual(re.body.id, id);
  assert.strictEqual(re.body.duplicate, undefined);
});

test("a new post shows in the author's list at once, even with a warm cache", async () => {
  fresh();
  const h = await register();
  await call(handlers.list, "GET", { query: { sort: "new" } });   // cache warm, empty
  const p = await call(handlers.submit, "POST", { headers: auth(h), body: post() });
  const l = await call(handlers.list, "GET", { headers: { "x-ag-install": h }, query: { sort: "new" } });
  assert.strictEqual(l.body.items[0].id, p.body.id);
  assert.strictEqual(l.body.items[0].mine, true);
});

test("the author's list overrides a stale cache (functions run on separate instances)", async () => {
  const db = fresh();
  const h = await register("Ann");
  const p = await call(handlers.submit, "POST", { headers: auth(h), body: post() });
  await call(handlers.list, "GET", { query: {} });   // cache now holds the post
  // Changes made through other functions' instances never reach this cache:
  await db.collection("communityItems").doc(p.body.id).update({ status: "removed" });
  await db.collection("communityItems").doc("newonefromelsewhere").set({
    ...db.dump("communityItems")[p.body.id], status: "live", title: "Fresh", createdAt: Date.now() + 1,
  });
  const anon = await call(handlers.list, "GET", { query: {} });
  assert.ok(anon.body.items.some((i) => i.id === p.body.id), "others: stale for up to a minute");
  const mine = await call(handlers.list, "GET", { headers: { "x-ag-install": h }, query: {} });
  const ids = mine.body.items.map((i) => i.id);
  assert.ok(!ids.includes(p.body.id), "author: removed post gone at once");
  assert.ok(ids.includes("newonefromelsewhere"), "author: new post there at once");
});

test("mine=1 lists only the caller's posts, hidden ones included, removed ones not", async () => {
  const db = fresh();
  const h = await register("Ann");
  const other = await register("Bob");
  const a = await call(handlers.submit, "POST", { headers: auth(h), body: post({ title: "First one" }) });
  const b = await call(handlers.submit, "POST", { headers: auth(h), body: post({ title: "Second one" }) });
  const c = await call(handlers.submit, "POST", { headers: auth(h), body: post({ title: "Third one" }) });
  await call(handlers.submit, "POST", { headers: auth(other), body: post({ title: "Not mine" }) });
  await db.collection("communityItems").doc(b.body.id).update({ status: "hidden" });
  await call(handlers.delete, "POST", { headers: { "x-ag-install": h }, body: { id: c.body.id } });

  const l = await call(handlers.list, "GET", { headers: { "x-ag-install": h }, query: { mine: "1", sort: "new" } });
  const ids = l.body.items.map((i) => i.id).sort();
  assert.deepStrictEqual(ids, [a.body.id, b.body.id].sort());
  assert.ok(l.body.items.every((i) => i.mine === true));
  assert.strictEqual(l.body.items.find((i) => i.id === b.body.id).status, "hidden");

  const anon = await call(handlers.list, "GET", { query: { mine: "1" } });
  assert.deepStrictEqual(anon.body.items, []);
});

test("a controller ban follows the lights to a new install", async () => {
  const db = fresh();
  await db.collection("communityControllerBans").doc(KNOWN).set({ installId: "x", until: null });
  const h = await register();
  const r = await call(handlers.submit, "POST", { headers: auth(h), body: post() });
  assert.strictEqual(r.code, 403);
  assert.match(r.body.error, /paused/);
  // An expired ban does not count.
  await db.collection("communityControllerBans").doc(KNOWN).set({ installId: "x", until: Date.now() - 1000 });
  const ok = await call(handlers.submit, "POST", { headers: auth(h), body: post() });
  assert.strictEqual(ok.code, 200);
});

test("per-controller daily post limit spans installs", async () => {
  fresh();
  let last;
  for (let i = 0; i < 3; i++) {
    const h = await register(`Person ${i}`);
    for (let j = 0; j < 4; j++) {
      last = await call(handlers.submit, "POST", { headers: auth(h), body: post({ title: `Look ${i} ${j}` }) });
      if (i * 4 + j < 10) assert.strictEqual(last.code, 200, `${i} ${j} ${JSON.stringify(last.body)}`);
    }
  }
  assert.strictEqual(last.code, 429);
});

test("controller header parsing", () => {
  assert.strictEqual(store.parseControllerHeader(undefined), null);
  assert.deepStrictEqual(store.parseControllerHeader("none"), []);
  assert.deepStrictEqual(store.parseControllerHeader("AA:BB:CC:DD:EE:FF, aabbccddeeff,112233445566"),
    ["aabbccddeeff", "112233445566"]);
  assert.strictEqual(store.parseClientId("short"), null);
  assert.strictEqual(store.parseClientId("a".repeat(16)), "a".repeat(16));
  assert.strictEqual(store.parseClientId("bad id with spaces!!"), null);
});
