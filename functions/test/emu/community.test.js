// Community library end to end on the emulators: identity (X-AG-Install),
// posting, browsing and paging, reviews, reports, uses, deletes, the text
// filter on every field, daily limits, bans and the admin callables.
const test = require("node:test");
const assert = require("node:assert");
const h = require("./harness");

const api = require("../../lib/community/api.js");
const adm = require("../../lib/community/admin.js");

test.before(async () => {
  await h.serve({ ...api });
  await h.resetData();
});
test.after(async () => { await h.stop(); });

let ipN = 0;
// Public addresses: clientIp.ts skips private and internal ranges (100.64/10 too).
const freshIp = () => `203.0.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;
// Sharing and reviews need a controller the server knows (store.ts,
// requireController): each test identity gets its own checked-in controller.
const meHeaders = (me) => (me ? { "x-ag-install": `${me.installId}.${me.token}`, "x-ag-controller": me.installId.slice(0, 12) } : {});
const post = (fn, me, body, ip) => h.call(fn, "", { headers: meHeaders(me), body, ip });
const get = (fn, query, me) => h.call(fn, "?" + new URLSearchParams(query).toString(), { method: "GET",
  headers: me ? { "x-ag-install": `${me.installId}.${me.token}` } : {} });
const LOOK = { effect: 1, speed: 1, density: 4, colors: ["#ff0000", "#00c800"] };
const ADMIN = (data) => ({ auth: { uid: "a1", token: { admin: true, email: "admin@example.com" } }, data, rawRequest: { headers: {} } });

async function register(name = "Lights" + Math.floor(Math.random() * 1e6)) {
  const r = await post("communityRegister", null, { name }, freshIp());
  assert.strictEqual(r.status, 200, r.text);
  await h.db().collection("supportDevices").doc(r.json.installId.slice(0, 12)).set({ name: "Test house" });
  return r.json;
}
async function submit(me, extra = {}) {
  return post("communitySubmit", me, { title: "Candy Cane Chase", description: "Red and green", category: "christmas", kind: "look", look: LOOK, ...extra });
}

test("register, rename and identity checks", async () => {
  const me = await register("Porch Lights");
  assert.ok(/^[0-9a-f]{32}$/.test(me.installId) && /^[0-9a-f]{64}$/.test(me.token));
  const inst = (await h.db().collection("communityInstalls").doc(me.installId).get()).data();
  assert.ok(!JSON.stringify(inst).includes(me.token), "token stored as a hash only");
  assert.strictEqual((await post("communityRegister", null, { name: "fuck" }, freshIp())).status, 400);
  assert.strictEqual((await post("communityRegister", null, { name: "x" }, freshIp())).status, 400);
  assert.strictEqual((await post("communityRegister", null, { name: "AFTERGLO Support" }, freshIp())).status, 400, "impersonation");
  // Wrong token, malformed header.
  assert.strictEqual((await post("communityRename", { installId: me.installId, token: h.hex(32) }, { name: "New Name" })).status, 401);
  assert.strictEqual((await h.call("communityRename", "", { headers: { "x-ag-install": "nope" }, body: { name: "New Name" } })).status, 401);
  assert.strictEqual((await post("communityRename", me, { name: "sh1t show" })).status, 400);
  const id = (await submit(me)).json.id;
  const rn = await post("communityRename", me, { name: "Ward House" });
  assert.strictEqual(rn.status, 200);
  assert.strictEqual((await get("communityGet", { id })).json.item.authorName, "Ward House", "carried onto posts");
  // Register limit: 10 per network per day.
  const ip = freshIp();
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await post("communityRegister", null, { name: "Name " + i }, ip)).status);
  assert.deepStrictEqual(codes.slice(0, 10), Array(10).fill(200));
  assert.strictEqual(codes[10], 429);
});

test("submit: validation and the text filter on every field", async () => {
  const me = await register();
  assert.strictEqual((await submit(null)).status, 401);
  assert.strictEqual((await submit(me, { title: "fuck lights" })).status, 400);
  assert.strictEqual((await submit(me, { description: "see example.com" })).status, 400);
  assert.strictEqual((await submit(me, { description: "call 801-555-1234" })).status, 400);
  assert.strictEqual((await submit(me, { title: "ab" })).status, 400);
  assert.strictEqual((await submit(me, { category: "nsfw" })).status, 400);
  assert.strictEqual((await submit(me, { look: { effect: 99, colors: ["#ffffff"] } })).status, 400);
  assert.strictEqual((await submit(me, { look: { effect: 1, colors: [] } })).status, 400);
  assert.strictEqual((await submit(me, { look: null })).status, 400);
  assert.strictEqual((await submit(me, { kind: "sequence", steps: [{ look: LOOK, seconds: 30 }] })).status, 400, "one step");
  const seq = await submit(me, { kind: "sequence", steps: [{ look: LOOK, seconds: 30 }, { look: { ...LOOK, effect: 2 }, seconds: 60 }] });
  assert.strictEqual(seq.status, 200, seq.text);
  const g = await get("communityGet", { id: seq.json.id });
  assert.strictEqual(g.json.item.kind, "sequence");
  assert.strictEqual(g.json.item.steps.length, 2);
  // Stored look is rebuilt, not copied: unknown keys are dropped.
  const odd = await submit(me, { look: { ...LOOK, ota: "http://x", __proto__x: 1 } });
  const stored = (await h.db().collection("communityItems").doc(odd.json.id).get()).data().look;
  assert.ok(!("ota" in stored));
  // Method, shape, size.
  assert.strictEqual((await h.call("communitySubmit", "", { method: "GET" })).status, 405);
  assert.strictEqual((await h.call("communitySubmit", "", { headers: { "x-ag-install": `${me.installId}.${me.token}` }, body: "[1,2]" })).status, 400);
  assert.strictEqual((await submit(me, { description: "x".repeat(70 * 1024) })).status, 413);
});

test("daily post limit: 5", async () => {
  const me = await register();
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await submit(me, { title: `Look number ${i}` })).status);
  assert.deepStrictEqual(codes, [200, 200, 200, 200, 200, 429]);
});

test("browse: list, filters, search, paging, get", async () => {
  const me = await register("Browse Test");
  const ids = [];
  for (const [t, cat] of [["Spooky Orange", "halloween"], ["Pumpkin Patch", "halloween"], ["Snowy Blue", "christmas"]]) {
    ids.push((await submit(me, { title: t, category: cat })).json.id);
  }
  const all = await get("communityList", { sort: "new", limit: "2" });
  assert.strictEqual(all.status, 200);
  assert.strictEqual(all.json.items.length, 2);
  assert.ok(all.json.next, "a next cursor");
  assert.strictEqual(all.headers.get("cache-control"), "public, max-age=30, s-maxage=30");
  const page2 = await get("communityList", { sort: "new", limit: "2", cursor: all.json.next });
  assert.ok(page2.json.items.every((x) => !all.json.items.some((y) => y.id === x.id)), "no repeats across pages");
  // A cursor from another query does not skip items.
  const hal = await get("communityList", { sort: "new", category: "halloween", cursor: all.json.next });
  assert.ok(hal.json.items.length >= 2 && hal.json.items.every((x) => x.category === "halloween"));
  const q = await get("communityList", { q: "pumpkin" });
  assert.deepStrictEqual(q.json.items.map((x) => x.id), [ids[1]]);
  assert.strictEqual((await get("communityList", { limit: "9999" })).json.items.length <= 50, true);
  // Item fields: never the author's install id or token.
  const one = await get("communityGet", { id: ids[0] });
  assert.ok(!JSON.stringify(one.json).includes(me.installId));
  assert.strictEqual(one.json.item.mine, undefined);
  const mine = await get("communityGet", { id: ids[0] }, me);
  assert.strictEqual(mine.json.item.mine, true);
  assert.strictEqual(mine.headers.get("cache-control"), "private, no-store");
  assert.strictEqual((await get("communityGet", { id: "../../x" })).status, 400);
  assert.strictEqual((await get("communityGet", { id: "abcdefghijklmnop" })).status, 404);
});

test("reviews: one per person, own post refused, filter, averages", async () => {
  const author = await register();
  const a = await register();
  const b = await register();
  const id = (await submit(author)).json.id;
  const rev = (me, stars, text = "") => post("communityReview", me, { id, stars, text });
  assert.strictEqual((await rev(author, 5)).status, 403, "own post");
  assert.strictEqual((await rev(a, 0)).status, 400);
  assert.strictEqual((await rev(a, 6)).status, 400);
  assert.strictEqual((await rev(a, 2.5)).status, 400);
  assert.strictEqual((await rev(a, 5, "this is shit")).status, 400);
  assert.strictEqual((await rev(a, 5, "x".repeat(600))).status, 400);
  assert.strictEqual((await rev(a, 5, "Lovely and calm")).status, 200);
  assert.strictEqual((await rev(a, 3, "Changed my mind")).status, 200, "edit, not a second review");
  assert.strictEqual((await rev(b, 5)).status, 200);
  const d = (await h.db().collection("communityItems").doc(id).get()).data();
  assert.deepStrictEqual([d.ratingSum, d.ratingCount, d.reviewCount], [8, 2, 1]);
  const g = await get("communityGet", { id }, a);
  assert.strictEqual(g.json.reviews.length, 2);
  assert.strictEqual(g.json.myReview.stars, 3);
  assert.ok(!JSON.stringify(g.json.reviews).includes(a.installId));
});

test("reports: three people hide a post; one person counts once; the website reports by address", async () => {
  const author = await register();
  const id = (await submit(author)).json.id;
  const r1 = await register();
  assert.strictEqual((await post("communityReport", r1, { id, reason: "spam" })).status, 200);
  assert.strictEqual((await post("communityReport", r1, { id, reason: "spam" })).status, 200);
  assert.strictEqual((await h.db().collection("communityItems").doc(id).get()).data().reportCount, 1, "once per reporter");
  const ip = freshIp();
  assert.strictEqual((await post("communityReport", null, { id, reason: "hate" }, ip)).status, 200, "from the website");
  assert.strictEqual((await post("communityReport", null, { id, reason: "hate" }, ip)).status, 200);
  const r3 = await register();
  await post("communityReport", r3, { id, reason: "other" });
  // Website reports reach moderators but do not count toward auto-hide.
  let d = (await h.db().collection("communityItems").doc(id).get()).data();
  assert.strictEqual(d.status, "live", "two app votes plus a web report does not hide");
  assert.strictEqual(d.hideVotes, 2);
  // A second install on the same controller is the same household: no extra vote.
  const twin = (await post("communityRegister", null, { name: "Same House" }, freshIp())).json;
  assert.strictEqual((await h.call("communityReport", "", { headers: {
    "x-ag-install": `${twin.installId}.${twin.token}`, "x-ag-controller": r3.installId.slice(0, 12) },
    body: { id, reason: "spam" } })).status, 200);
  assert.strictEqual((await h.db().collection("communityItems").doc(id).get()).data().hideVotes, 2);
  const r4 = await register();
  await post("communityReport", r4, { id, reason: "other" });
  d = (await h.db().collection("communityItems").doc(id).get()).data();
  assert.strictEqual(d.status, "hidden");
  assert.strictEqual((await get("communityGet", { id })).status, 404, "hidden from others");
  assert.strictEqual((await get("communityGet", { id }, author)).status, 200, "the author still sees it");
  assert.ok(!(await get("communityList", { sort: "new", limit: "50" })).json.items.some((x) => x.id === id));
  assert.strictEqual((await post("communityReport", r1, { id, reviewId: "zz" })).status, 400);
  assert.strictEqual((await post("communityReport", r1, { id: "abcdefghijklmnop" })).status, 404);
  // Web report limit: 10 per address per day.
  const ip2 = freshIp();
  const id2 = (await submit(author, { title: "Another one" })).json.id;
  const codes = [];
  for (let i = 0; i < 11; i++) codes.push((await post("communityReport", null, { id: id2, reason: "spam" }, ip2)).status);
  assert.strictEqual(codes[10], 429);
});

test("uses: counted once per person per day, never the author's own", async () => {
  const author = await register();
  const id = (await submit(author)).json.id;
  const u = await register();
  assert.strictEqual((await post("communityApplied", null, { id })).status, 401);
  await post("communityApplied", u, { id });
  await post("communityApplied", u, { id });
  await post("communityApplied", author, { id });
  assert.strictEqual((await h.db().collection("communityItems").doc(id).get()).data().applyCount, 1);
});

test("delete: author only", async () => {
  const author = await register();
  const other = await register();
  const id = (await submit(author)).json.id;
  assert.strictEqual((await post("communityDelete", other, { id })).status, 404);
  assert.strictEqual((await post("communityDelete", author, { id })).status, 200);
  assert.strictEqual((await get("communityGet", { id }, author)).status, 404);
  assert.strictEqual((await post("communityReview", other, { id, stars: 5 })).status, 404, "no reviews on removed posts");
});

test("bans and the admin callables", async () => {
  const bad = await register();
  const good = await register();
  const id = (await submit(bad)).json.id;
  await post("communityReview", bad, { id: (await submit(good)).json.id, stars: 1 });
  // Admin only.
  await assert.rejects(adm.adminCommunityBan.run({ data: { installId: bad.installId }, rawRequest: { headers: {} } }), /Sign-in/);
  await assert.rejects(adm.adminCommunityBan.run({ auth: { uid: "u", token: { email: "x@example.com" } }, data: { installId: bad.installId }, rawRequest: { headers: {} } }), /Admin/);
  for (const fn of ["adminCommunityList", "adminCommunitySetStatus", "adminCommunityUnban", "adminCommunityStats"]) {
    await assert.rejects(adm[fn].run({ auth: { uid: "u", token: {} }, data: {}, rawRequest: { headers: {} } }), /Admin/, fn);
  }
  await assert.rejects(adm.adminCommunityBan.run(ADMIN({ installId: "../x" })), /Bad install/);
  const ban = await adm.adminCommunityBan.run(ADMIN({ installId: bad.installId, reason: "spam", days: 7, hideContent: true }));
  assert.strictEqual(ban.hidden, 2);
  assert.ok(ban.bannedUntil > Date.now());
  const sub = await submit(bad, { title: "After the ban" });
  assert.strictEqual(sub.status, 403);
  assert.ok(/paused until/.test(sub.json.error));
  assert.strictEqual((await post("communityReview", bad, { id, stars: 5 })).status, 403);
  assert.strictEqual((await post("communityRename", bad, { name: "Fresh Start" })).status, 403);
  assert.strictEqual((await get("communityGet", { id })).status, 404, "their posts are hidden");
  // Admin views never include the token hash.
  const list = await adm.adminCommunityList.run(ADMIN({ type: "installs", installId: bad.installId }));
  assert.strictEqual(list.rows[0].tokenHash, undefined);
  assert.strictEqual(list.rows[0].banned, true);
  await adm.adminCommunityUnban.run(ADMIN({ installId: bad.installId }));
  assert.strictEqual((await submit(bad, { title: "Back again" })).status, 200);
  // Set status: put the hidden post back; it closes its open reports.
  await adm.adminCommunitySetStatus.run(ADMIN({ type: "item", id, status: "live", note: "ok" }));
  assert.strictEqual((await get("communityGet", { id })).status, 200);
  await assert.rejects(adm.adminCommunitySetStatus.run(ADMIN({ type: "item", id, status: "gone" })), /Status/);
  const stats = await adm.adminCommunityStats.run(ADMIN({}));
  assert.ok(stats.items.live >= 1 && stats.installs >= 2);
  const items = await adm.adminCommunityList.run(ADMIN({ type: "items", status: "live" }));
  assert.ok(items.rows.length >= 1 && items.rows.every((r) => r.words === undefined));
  const reps = await adm.adminCommunityList.run(ADMIN({ type: "reports" }));
  assert.ok(Array.isArray(reps.rows));
  const audit = await h.db().collection("admin_audit").where("action", "==", "community_ban").get();
  assert.strictEqual(audit.size, 1);
});

test("13+ agreement: the server does not require or record it (the app shows the checkbox)", async () => {
  // Documented gap, not a failure: communityRegister / communitySubmit accept
  // posts without any age confirmation field.
  const r = await post("communityRegister", null, { name: "No Age Given" }, freshIp());
  assert.strictEqual(r.status, 200);
});
