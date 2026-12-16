// Cloud control end to end on the emulators: pairing via check-in, the
// X-AG-Owner header, typed commands, the Realtime Database poke and channel
// rotation, the controller's take, refusals and rate limits.
const test = require("node:test");
const assert = require("node:assert");
const h = require("./harness");

const ds = require("../../lib/deviceSupport.js");
const cc = require("../../lib/cloudCommands.js");

test.before(async () => {
  await h.serve({ deviceCheckin: ds.deviceCheckin, cloudControl: cc.cloudControl });
  await h.resetData();
});
test.after(async () => { await h.stop(); });

const app = (sub, owner, body, ip = "10.0.0." + Math.floor(Math.random() * 250)) =>
  h.call("cloudControl", "/app/" + sub, { headers: owner ? { "x-ag-owner": owner } : {}, body, ip });

test("check-in pairs phones: owners, pairEpoch, cloudControl, channel", async () => {
  const c = h.newController();
  const p = h.newPhone();
  const r = await h.pair(c, p);
  assert.strictEqual(r.json.ch && /^[0-9a-f]{32}$/.test(r.json.ch), true, "fw 1.9.1 gets a channel");
  const d = await h.devDoc(c);
  assert.deepStrictEqual(d.owners, { [p.pid]: p.h });
  assert.strictEqual(d.pairEpoch, 1);
  assert.strictEqual(d.cloudControl, true);
  assert.strictEqual(d.cloudFw, true);
  assert.strictEqual(d.rtdbCh, r.json.ch);
  assert.ok(typeof d.streamAtMs === "number");
  // The channel exists and anyone holding its exact id can read it...
  const read = await h.rtdbGet(`/cc/${r.json.ch}`);
  assert.strictEqual(read.status, 200);
  assert.ok(read.json && typeof read.json.at === "number");
  // ...nothing else: no listing, no writes, no other paths.
  assert.notStrictEqual((await h.rtdbGet("/cc")).status, 200);
  assert.notStrictEqual((await h.rtdbGet("/")).status, 200);
  assert.notStrictEqual((await h.rtdbPut(`/cc/${r.json.ch}`, { at: 1 })).status, 200);
  assert.notStrictEqual((await h.rtdbPut(`/cc/${h.hex(16)}`, { at: 1 }, h.userToken("u1"))).status, 200);
  assert.notStrictEqual((await h.rtdbGet(`/cc/${r.json.ch}x`)).status, 200);
});

test("old firmware (no cloud block) gets no channel and keeps working", async () => {
  const c = h.newController();
  c.cloud = null;
  const r = await h.checkin(c);
  assert.strictEqual(r.status, 200);
  assert.ok(!("ch" in r.json));
  const d = await h.devDoc(c);
  // A check-in without a cloud block turns cloud control off explicitly.
  assert.strictEqual(d.cloudControl, false);
  assert.strictEqual(d.cloudFw, false);
});

test("channel: kept, rotated daily and on epoch change, dropped when off", async () => {
  const c = h.newController();
  const ch1 = (await h.pair(c, h.newPhone())).json.ch;
  assert.strictEqual((await h.checkin(c)).json.ch, ch1, "kept between check-ins");
  // Epoch change ("Remove all phones" and pair again).
  c.epoch = 2;
  const ch2 = (await h.checkin(c)).json.ch;
  assert.ok(ch2 && ch2 !== ch1, "rotated on epoch change");
  assert.strictEqual((await h.rtdbGet(`/cc/${ch1}`)).json, null, "old channel deleted");
  // A day later.
  await h.db().collection("supportDevices").doc(c.id).update({ rtdbChAtMs: Date.now() - 25 * 3600 * 1000 });
  const ch3 = (await h.checkin(c)).json.ch;
  assert.ok(ch3 && ch3 !== ch2, "rotated after a day");
  assert.strictEqual((await h.rtdbGet(`/cc/${ch2}`)).json, null);
  // Last phone removed: dropped.
  c.phones = [];
  const r = await h.checkin(c);
  assert.ok(!("ch" in r.json));
  assert.strictEqual((await h.rtdbGet(`/cc/${ch3}`)).json, null);
  const d = await h.devDoc(c);
  assert.strictEqual(d.rtdbCh, undefined);
  assert.deepStrictEqual(d.owners, {});
  // Cloud control switched off with phones still listed: dropped, owners cleared.
  c.phones = [h.newPhone()];
  const ch4 = (await h.checkin(c)).json.ch;
  c.cloud = false;
  await h.checkin(c);
  assert.strictEqual((await h.rtdbGet(`/cc/${ch4}`)).json, null);
  const d2 = await h.devDoc(c);
  assert.strictEqual(d2.cloudControl, false);
  assert.deepStrictEqual(d2.owners, {});
});

test("opt-out check-in (support and cloud both off) clears pairing and channel", async () => {
  const c = h.newController();
  const ch = (await h.pair(c, h.newPhone())).json.ch;
  const r = await h.checkin(c, { optOut: true });
  assert.strictEqual(r.status, 200);
  const d = await h.devDoc(c);
  assert.strictEqual(d.cloudControl, false);
  assert.strictEqual(d.owners, undefined);
  assert.strictEqual(d.rtdbCh, undefined);
  assert.strictEqual((await h.rtdbGet(`/cc/${ch}`)).json, null);
});

test("check-in refuses a wrong secret and malformed requests", async () => {
  const c = h.newController();
  await h.pair(c, h.newPhone());
  const bad = await h.call("deviceCheckin", "", { headers: { "x-ag-mac": c.mac, "x-ag-secret": h.hex(32) }, body: {} });
  assert.strictEqual(bad.status, 401);
  assert.strictEqual((await h.devDoc(c)).authFailures, 1);
  assert.strictEqual((await h.call("deviceCheckin", "", { headers: { "x-ag-mac": "nope", "x-ag-secret": c.secret }, body: {} })).status, 400);
  assert.strictEqual((await h.call("deviceCheckin", "", { method: "GET" })).status, 405);
  // The right secret still works after failures.
  assert.strictEqual((await h.checkin(c)).status, 200);
});

test("app: status with one and with several pairs in X-AG-Owner", async () => {
  const a = h.newController();
  const b = h.newController();
  const pa = h.newPhone();
  const pb = h.newPhone();
  await h.pair(a, pa);
  await h.pair(b, pb);
  const both = h.ownerHeader([a, pa], [b, pb]);
  for (const c of [a, b]) {
    const r = await app("status", both, { device: c.id });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.paired, true);
    assert.strictEqual(r.json.online, true);
    assert.strictEqual(r.json.planEnforced, false);
  }
  // A key that belongs to another controller does not open this one.
  const crossed = `${a.id}.${pb.key}`;
  assert.strictEqual((await app("status", crossed, { device: a.id })).status, 403);
  // Device not in the header.
  assert.strictEqual((await app("status", h.ownerHeader([a, pa]), { device: b.id })).status, 403);
  // State: what the app may see, never diagnostics.
  const st = await app("state", both, { device: a.id });
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.json.state.power, true);
  assert.ok(!("diag" in st.json) && !("owners" in st.json) && !("rtdbCh" in st.json));
});

test("app: wrong key, stale key, unpaired and blocked controllers are refused", async () => {
  const c = h.newController();
  const p1 = h.newPhone();
  const p2 = h.newPhone();
  await h.pair(c, p1, p2);
  assert.strictEqual((await app("status", `${c.id}.${h.hex(32)}`, { device: c.id })).status, 403, "wrong key");
  // Phone 1 removed on the controller: its key is stale at the next check-in.
  c.phones = [p2];
  await h.checkin(c);
  assert.strictEqual((await app("status", h.ownerHeader([c, p1]), { device: c.id })).status, 403, "stale key");
  assert.strictEqual((await app("status", h.ownerHeader([c, p2]), { device: c.id })).status, 200);
  // Cloud control switched off on the controller.
  c.cloud = false;
  await h.checkin(c);
  assert.strictEqual((await app("status", h.ownerHeader([c, p2]), { device: c.id })).status, 403, "switched off");
  // Never-paired controller.
  const u = h.newController();
  u.cloud = null;
  await h.checkin(u);
  assert.strictEqual((await app("status", `${u.id}.${h.hex(32)}`, { device: u.id })).status, 403, "unpaired");
  // Blocked by admin.
  const bl = h.newController();
  const pb = h.newPhone();
  await h.pair(bl, pb);
  await h.db().collection("supportDevices").doc(bl.id).update({ blocked: true });
  assert.strictEqual((await app("status", h.ownerHeader([bl, pb]), { device: bl.id })).status, 403, "blocked");
});

test("app: malformed requests", async () => {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  const own = h.ownerHeader([c, p]);
  assert.strictEqual((await app("status", "", { device: c.id })).status, 400, "no header");
  assert.strictEqual((await app("status", "Bearer abc", { device: c.id })).status, 400, "junk header");
  assert.strictEqual((await app("status", `${c.id}.${p.key.toUpperCase()}`, { device: c.id })).status, 400, "upper-case key");
  const get = await h.call("cloudControl", "/app/status", { method: "GET", headers: { "x-ag-owner": own } });
  assert.strictEqual(get.status, 405);
  assert.strictEqual((await app("nothing", own, { device: c.id })).status, 404);
  assert.strictEqual((await app("command", own, { device: c.id, type: "network", body: { ssid: "x" } })).status, 400);
  assert.strictEqual((await app("command", own, { device: c.id, type: "flash", body: { seconds: 5 } })).status, 400, "the app cannot flash");
  assert.strictEqual((await app("command", own, { device: c.id, type: "state", body: { power: "on" } })).status, 400);
  assert.strictEqual((await app("command", own, { device: c.id, type: "state", body: [1] })).status, 400);
  assert.strictEqual((await app("command", own, { device: c.id, type: "state", body: "{not json" })).status, 400);
  assert.strictEqual((await app("command", own, { device: c.id, type: "preset", body: { id: "../ota" } })).status, 400);
  const big = await app("command", own, { device: c.id, type: "preset", body: { id: "a", pad: "x".repeat(20000) } });
  assert.strictEqual(big.status, 413);
  const notJson = await h.call("cloudControl", "/app/status", { headers: { "x-ag-owner": own, "content-type": "application/json" }, body: "{" });
  assert.ok(notJson.status >= 400 && notJson.status < 500, "broken JSON is a 4xx");
  // Nine pairs: the header is too long and refused whole; eight is the most.
  const nine = Array.from({ length: 8 }, () => `${h.hex(6)}.${h.hex(32)}`).concat([`${c.id}.${p.key}`]).join(",");
  assert.strictEqual((await app("status", nine, { device: c.id })).status, 400);
  const eight = Array.from({ length: 7 }, () => `${h.hex(6)}.${h.hex(32)}`).concat([`${c.id}.${p.key}`]).join(",");
  assert.strictEqual((await app("status", eight, { device: c.id })).status, 200);
});

test("app command: state and preset reach the controller over the fast channel", async () => {
  const c = h.newController();
  const p = h.newPhone();
  const ch = (await h.pair(c, p)).json.ch;
  const own = h.ownerHeader([c, p]);
  const before = (await h.rtdbGet(`/cc/${ch}`)).json.at;
  const ctl = h.runController(c);
  try {
    const r = await app("command", own, { device: c.id, type: "state", body: { power: false, brightness: 30 } });
    assert.strictEqual(r.status, 200, r.text);
    assert.strictEqual(r.json.status, "done");
    assert.strictEqual(r.json.httpStatus, 200);
    assert.deepStrictEqual({ power: r.json.state.power, brightness: r.json.state.brightness }, { power: false, brightness: 30 });
    const pr = await app("command", own, { device: c.id, type: "preset", body: { id: "candy-cane" } });
    assert.strictEqual(pr.json.status, "done");
  } finally { await ctl.stop(); }
  assert.ok((await h.rtdbGet(`/cc/${ch}`)).json.at > before, "poked");
  const types = ctl.seen.map((x) => x.type);
  assert.deepStrictEqual(types, ["state", "preset"]);
  assert.strictEqual(ctl.seen[0].body, '{"power":false,"brightness":30}');
  // Command records: who and where from, never a name.
  const cmds = await h.db().collection("supportDevices").doc(c.id).collection("commands").orderBy("createdAtMs").get();
  const first = cmds.docs[0].data();
  assert.strictEqual(first.source, "app");
  assert.strictEqual(first.by, p.pid);
  assert.strictEqual(first.status, "done");
  // The new state is stored for the app away from home.
  const st = await app("state", own, { device: c.id });
  assert.strictEqual(st.json.state.power, false);
});

test("controller refuses / fails a command: app sees failed", async () => {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  const ctl = h.runController(c, { answer: () => ({ status: 403, body: "refused" }) });
  try {
    const r = await app("command", h.ownerHeader([c, p]), { device: c.id, type: "state", body: { power: true } });
    assert.strictEqual(r.json.status, "failed");
    assert.strictEqual(r.json.httpStatus, 403);
  } finally { await ctl.stop(); }
});

test("app command when offline: 409; never fetched: timeout and shown offline", async () => {
  const c = h.newController();
  const p = h.newPhone();
  c.live = false;
  await h.pair(c, p);
  const own = h.ownerHeader([c, p]);
  const r = await app("command", own, { device: c.id, type: "state", body: { power: true } });
  assert.strictEqual(r.status, 409);
  // Live per the check-in, but nobody takes: the app gets a timeout (9 s).
  c.live = true;
  await h.checkin(c);
  const t = await app("command", own, { device: c.id, type: "state", body: { power: true } });
  assert.strictEqual(t.status, 200);
  assert.strictEqual(t.json.status, "timeout");
  assert.strictEqual((await h.devDoc(c)).streamAtMs, undefined, "marked offline");
  assert.strictEqual((await app("status", own, { device: c.id })).json.online, false);
});

test("queueDeviceCommand: typed flash for a server feature, delivered on take and at check-in", async () => {
  const c = h.newController();
  const ch = (await h.pair(c, h.newPhone())).json.ch;
  const before = (await h.rtdbGet(`/cc/${ch}`)).json.at;
  await h.sleep(5);
  const id = await cc.queueDeviceCommand(c.mac, { type: "flash", body: { color: "#ffffff", seconds: 10 }, source: "gameday" });
  assert.ok((await h.rtdbGet(`/cc/${ch}`)).json.at > before, "poked");
  const t = await h.take(c);
  assert.strictEqual(t.status, 200);
  assert.deepStrictEqual(t.json.commands, [{ id, type: "flash", body: '{"color":"#ffffff","seconds":10}' }]);
  // Taken once only.
  assert.deepStrictEqual((await h.take(c)).json.commands, []);
  // The check-in hands out typed commands too (stream down).
  const id2 = await cc.queueDeviceCommand(c.id, { type: "state", body: { power: false }, source: "weather" });
  const ci = await h.checkin(c);
  assert.deepStrictEqual(ci.json.commands.map((x) => x.id), [id2]);
  await assert.rejects(cc.queueDeviceCommand(c.id, { type: "network", body: {} }));
  await assert.rejects(cc.queueDeviceCommand("zz", { type: "state", body: { power: true } }));
  await assert.rejects(cc.queueDeviceCommand(c.id, { type: "flash", body: { seconds: 9999 } }));
});

test("typed commands: too late, and firmware without typed support", async () => {
  const c = h.newController();
  await h.pair(c, h.newPhone());
  const old = await cc.queueDeviceCommand(c.id, { type: "state", body: { power: true }, ttlMs: 10000 },
    { nowMs: Date.now() - 60000 });
  assert.deepStrictEqual((await h.take(c)).json.commands, []);
  const od = (await h.db().collection("supportDevices").doc(c.id).collection("commands").doc(old).get()).data();
  assert.strictEqual(od.status, "expired");
  assert.strictEqual(od.result.body, "too late");
  // A controller that never sent the cloud block (old firmware): refused at check-in.
  const o = h.newController();
  o.cloud = null;
  await h.checkin(o);
  const x = await cc.queueDeviceCommand(o.id, { type: "state", body: { power: true } });
  assert.deepStrictEqual((await h.checkin(o)).json.commands, []);
  const xd = (await h.db().collection("supportDevices").doc(o.id).collection("commands").doc(x).get()).data();
  assert.strictEqual(xd.result.body, "firmware too old");
});

test("device take: refusals", async () => {
  const c = h.newController();
  await h.pair(c, h.newPhone());
  assert.strictEqual((await h.call("cloudControl", "/device/wait", { headers: h.devHeaders(c), body: {} })).status, 410);
  assert.strictEqual((await h.call("cloudControl", "/device/take", { method: "GET", headers: h.devHeaders(c) })).status, 405);
  assert.strictEqual((await h.call("cloudControl", "/device/take", { headers: { "x-ag-mac": c.mac }, body: {} })).status, 400);
  assert.strictEqual((await h.call("cloudControl", "/device/take", { headers: { ...h.devHeaders(c), "x-ag-secret": h.hex(32) }, body: {} })).status, 401);
  const stranger = h.newController();
  assert.strictEqual((await h.take(stranger)).status, 401, "no enrollment through take");
  assert.strictEqual(await h.devDoc(stranger), undefined);
  const big = await h.take(c, { pad: "x".repeat(17 * 1024) });
  assert.strictEqual(big.status, 413);
  assert.strictEqual((await h.call("cloudControl", "/elsewhere", { body: {} })).status, 404);
  // Switched off: no commands, come back later.
  c.cloud = false;
  await h.checkin(c);
  const off = await h.take(c);
  assert.deepStrictEqual(off.json, { commands: [], retry: 60 });
  // Blocked.
  await h.db().collection("supportDevices").doc(c.id).update({ blocked: true });
  assert.strictEqual((await h.take(c)).status, 410);
});

test("device take: results only close commands that were sent to this controller", async () => {
  const a = h.newController();
  const b = h.newController();
  await h.pair(a, h.newPhone());
  await h.pair(b, h.newPhone());
  const ida = await cc.queueDeviceCommand(a.id, { type: "state", body: { power: true } });
  // b reports a result for a's command id: ignored (different document path).
  await h.take(b, { results: [{ id: ida, status: 200, body: '{"power":false}' }] });
  const da = (await h.db().collection("supportDevices").doc(a.id).collection("commands").doc(ida).get()).data();
  assert.strictEqual(da.status, "queued");
  // A result for a still-queued command (never sent) is ignored too.
  await h.take(a, { results: [{ id: ida, status: 200, body: "{}" }] });
  // (the same take hands it out: it is now "sent", not "done")
  const da2 = (await h.db().collection("supportDevices").doc(a.id).collection("commands").doc(ida).get()).data();
  assert.strictEqual(da2.status, "sent");
  // Junk results are ignored without error.
  assert.strictEqual((await h.take(a, { results: [{ id: "../x" }, null, 5, { id: ida, status: "200" }] })).status, 200);
});

test("rate limits: state per phone, commands per controller, failed keys per IP", async () => {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  const own = h.ownerHeader([c, p]);
  // State reads: 40 per minute per phone (fixed one-minute windows, so the
  // counter is preset for this window and the next to keep the test steady).
  assert.strictEqual((await app("state", own, { device: c.id })).status, 200);
  for (const t of [Date.now(), Date.now() + 60_000]) {
    await h.db().collection("cloudRate").doc(h.rateDocId("state:" + c.id + ":" + p.pid, 60_000, t)).set({ n: 40 });
  }
  assert.strictEqual((await app("state", own, { device: c.id })).status, 429);
  // Commands: preset the per-minute counter at its limit.
  await h.db().collection("cloudRate").doc(h.rateDocId("cmd:" + c.id, 60_000)).set({ n: 60 });
  await h.db().collection("cloudRate").doc(h.rateDocId("cmd:" + c.id, 60_000, Date.now() + 1000)).set({ n: 60 });
  assert.strictEqual((await app("command", own, { device: c.id, type: "state", body: { power: true } })).status, 429);
  // Failed keys: 300 per IP per hour, then 429 even for guesses.
  const ip = "203.0.113.9";
  await h.db().collection("cloudRate").doc(h.rateDocId("owner-fail:" + ip, 3600_000)).set({ n: 300 });
  assert.strictEqual((await app("status", `${c.id}.${h.hex(32)}`, { device: c.id }, ip)).status, 429);
  // ...but a right key from that address still works.
  assert.strictEqual((await app("status", own, { device: c.id }, ip)).status, 200);
  // Wrong controller secrets on take: 30 per IP per hour.
  const ip2 = "203.0.113.10";
  await h.db().collection("cloudRate").doc(h.rateDocId("wait-fail:" + ip2, 3600_000)).set({ n: 30 });
  const t = await h.call("cloudControl", "/device/take", { headers: { ...h.devHeaders(c), "x-ag-secret": h.hex(32) }, body: {}, ip: ip2 });
  assert.strictEqual(t.status, 429);
});

test("Firestore never holds a pairing key, only hashes", async () => {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  const raw = JSON.stringify(await h.devDoc(c));
  assert.ok(!raw.includes(p.key));
  assert.ok(!raw.includes(c.secret));
});

test("cloud control switched off: queued typed commands are not handed out at check-in", async () => {
  const c = h.newController();
  await h.pair(c, h.newPhone());
  // A look queued (say by game day, which may wait an hour) just before the
  // customer switches cloud control off, remote support still on.
  const id = await cc.queueDeviceCommand(c.id, { type: "preset", body: { id: "classic" }, source: "gameday", ttlMs: 3600_000 });
  c.cloud = false;
  const r = await h.checkin(c);
  assert.deepStrictEqual(r.json.commands, [], "nothing runs after the switch is off");
  const d = (await h.db().collection("supportDevices").doc(c.id).collection("commands").doc(id).get()).data();
  assert.notStrictEqual(d.status, "sent");
  assert.notStrictEqual(d.status, "queued");
});

test("wait: true queues while offline, a newer tap replaces it, /app/result follows it", async () => {
  const c = h.newController();
  const p = h.newPhone();
  c.live = false;
  await h.pair(c, p);
  const own = h.ownerHeader([c, p]);
  // Offline: an old app still gets 409; wait: true queues and times out with an id.
  assert.strictEqual((await app("command", own, { device: c.id, type: "preset", body: { id: "a" } })).status, 409);
  const a = await app("command", own, { device: c.id, type: "preset", body: { id: "candy-cane" }, wait: true });
  assert.strictEqual(a.json.status, "timeout");
  assert.ok(/^[A-Za-z0-9]+$/.test(a.json.id), "id to keep watching");
  // A newer preset replaces it; the controller comes back and runs only that one.
  const bP = app("command", own, { device: c.id, type: "preset", body: { id: "peppermint" }, wait: true });
  await h.sleep(1500);
  const ctl = h.runController(c);
  let b;
  try { b = await bP; } finally { await ctl.stop(); }
  assert.strictEqual(b.json.status, "done", b.text);
  assert.deepStrictEqual(ctl.seen.map((x) => JSON.parse(x.body).id), ["peppermint"]);
  const ar = await app("result", own, { device: c.id, id: a.json.id });
  assert.strictEqual(ar.json.status, "replaced");
  const br = await app("result", own, { device: c.id, id: b.json.id });
  assert.strictEqual(br.json.status, "done");
  // Someone else's phone, or junk ids, get nothing.
  const q = h.newPhone();
  await h.pair(c, q);
  assert.strictEqual((await app("result", h.ownerHeader([c, q]), { device: c.id, id: a.json.id })).status, 404);
  assert.strictEqual((await app("result", own, { device: c.id, id: "../x" })).status, 400);
});

// Firmware 1.9.7+: no stream. Commands ride the check-in, which the server
// paces: 45 s idle, 15 s while a phone is using the lights away from home.
test("poll mode: online by check-in, command delivered and answered at check-ins, session pacing", async () => {
  const c = h.newController();
  const p = h.newPhone();
  c.live = false;
  c.poll = true;
  const first = await h.pair(c, p);
  assert.strictEqual(first.json.poll, 45, "idle pace for a cloud-control controller");
  const own = h.ownerHeader([c, p]);
  const d0 = await h.devDoc(c);
  assert.strictEqual(d0.pollMode, true);
  assert.strictEqual(d0.streamAtMs, undefined);
  assert.strictEqual((await app("status", own, { device: c.id })).json.online, true);
  assert.strictEqual((await app("state", own, { device: c.id })).json.online, true);
  assert.ok((await h.devDoc(c)).appUntilMs > Date.now(), "the app opened a session");
  assert.strictEqual((await h.checkin(c)).json.poll, 15, "session pace while the app is in use");

  // Nothing fetched within the 9 s wait: a timeout with an id to keep watching.
  const t = await app("command", own, { device: c.id, type: "state", body: { power: false }, wait: true });
  assert.strictEqual(t.status, 200);
  assert.strictEqual(t.json.status, "timeout");
  assert.strictEqual((await app("status", own, { device: c.id })).json.online, true, "a wait is not offline");

  // The next check-in carries it; the one after carries the answer.
  const got = await h.checkin(c);
  assert.strictEqual(got.json.commands.length, 1);
  assert.strictEqual(got.json.commands[0].type, "state");
  assert.strictEqual(got.json.poll, 15);
  c.power = false;
  await h.checkin(c, { results: [{ id: got.json.commands[0].id, status: 200,
    body: JSON.stringify({ power: false, brightness: 60 }) }] });
  const r = await app("result", own, { device: c.id, id: t.json.id });
  assert.strictEqual(r.json.status, "done");
  assert.strictEqual(r.json.state.power, false);

  // No app for a while: back to the idle pace. No check-ins: offline, old apps get 409.
  await h.db().collection("supportDevices").doc(c.id).update({ appUntilMs: Date.now() - 1000 });
  assert.strictEqual((await h.checkin(c)).json.poll, 45);
  await h.db().collection("supportDevices").doc(c.id).update({ checkinAtMs: Date.now() - 200000, appUntilMs: 0 });
  assert.strictEqual((await app("status", own, { device: c.id })).json.online, false);
  assert.strictEqual((await app("command", own, { device: c.id, type: "state", body: { power: true } })).status, 409);

  // Switched off on the controller: poll mode ends with it.
  c.cloud = false;
  const off = await h.checkin(c);
  assert.strictEqual(off.json.poll, 120);
  assert.strictEqual((await h.devDoc(c)).pollMode, undefined);
});

test("poll mode: an older app (no wait) is served while check-ins are fresh", async () => {
  const c = h.newController();
  const p = h.newPhone();
  c.live = false;
  c.poll = true;
  await h.pair(c, p);
  const own = h.ownerHeader([c, p]);
  const sent = app("command", own, { device: c.id, type: "state", body: { brightness: 40 } });
  await new Promise((res) => setTimeout(res, 1500));
  const got = await h.checkin(c);
  assert.strictEqual(got.json.commands.length, 1);
  await h.checkin(c, { results: [{ id: got.json.commands[0].id, status: 200,
    body: JSON.stringify({ power: true, brightness: 40 }) }] });
  const r = await sent;
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.status, "done");
  assert.strictEqual(r.json.state.brightness, 40);
});
