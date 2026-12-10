// Game day and weather end to end on the emulators, with ESPN and
// api.weather.gov faked from the recorded fixtures: the settings endpoint is
// owner-checked, and the ticks command only controllers that are paired, have
// cloud control on, run typed-command firmware and (when enforced) have the plan.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const h = require("./harness");

const ds = require("../../lib/deviceSupport.js");
const hf = require("../../lib/houseFeatures.js");
const gd = require("../../lib/gameDay.js");
const wx = require("../../lib/weather.js");

const fx = (f) => JSON.parse(JSON.stringify(require(path.join(__dirname, "..", "fixtures", f))));
const SEATTLE = { sport: "nhl", espnId: "124292", name: "Seattle Ice", colors: ["#000096", "#19c8d8"] };
const NOW_W = Date.parse("2026-12-08T20:30:00-08:00");   // when the weather samples were recorded
const NO_QUIET = { start: 0, end: 0 };

test.before(async () => {
  await h.serve({ deviceCheckin: ds.deviceCheckin, houseFeatures: hf.houseFeatures });
  await h.resetData();
});
test.after(async () => { delete process.env.CLOUD_PLAN_ENFORCED; await h.stop(); });
test.afterEach(() => { delete process.env.CLOUD_PLAN_ENFORCED; h.clearFakes(); });

const settings = (owner, body, method = "POST") =>
  h.call("houseFeatures", method === "GET" ? `?deviceId=${body.deviceId}` : "", { method, headers: { "x-ag-owner": owner }, body: method === "GET" ? undefined : body });

async function house(opts = {}) {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  const own = h.ownerHeader([c, p]);
  const r = await settings(own, { deviceId: c.id, quiet: NO_QUIET, ...opts });
  assert.strictEqual(r.status, 200, r.text);
  return { c, p, own };
}
async function commands(c, source) {
  const s = await h.db().collection("supportDevices").doc(c.id).collection("commands").get();
  return s.docs.map((d) => d.data()).filter((d) => !source || d.source === source)
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
}
function fakeEspn(nhl) {
  return h.fake((u) => u.includes("espn.com"), (u) => ({ body: u.includes("/hockey/nhl/") ? nhl : { events: [] } }));
}
async function resetGameDay() {
  await h.db().collection("gameDayMeta").doc("state").set({ nextCheckAt: 0 });
}

test("settings endpoint: owner-checked, validated, location kept coarse and never shown", async () => {
  const { c, p, own } = await house();
  const g = await settings(own, { deviceId: c.id }, "GET");
  assert.strictEqual(g.status, 200);
  assert.strictEqual(g.json.gameDay.enabled, false);
  assert.strictEqual((await settings(`${c.id}.${h.hex(32)}`, { deviceId: c.id })).status, 403, "wrong key");
  assert.strictEqual((await settings("", { deviceId: c.id })).status, 403, "no key");
  assert.strictEqual((await settings(own, { deviceId: c.id, gameDay: { enabled: true, teams: [{ sport: "xfl", espnId: "1", colors: ["#ffffff"] }] } })).status, 400);
  assert.strictEqual((await settings(own, { deviceId: c.id, weather: { enabled: true, lat: 51.5, lon: -0.12 } })).json.error, "Weather works for US addresses only.");
  const w = await settings(own, { deviceId: c.id, weather: { enabled: true, lat: 47.65873, lon: -117.42601 } });
  assert.strictEqual(w.status, 200);
  assert.strictEqual(w.json.weather.hasLocation, true);
  assert.ok(!JSON.stringify(w.json).includes("47.6"), "no coordinates back");
  const doc = (await h.db().collection("houseFeatures").doc(c.id).get()).data();
  assert.strictEqual(doc.weather.lat, 47.66);
  assert.strictEqual(doc.weather.lon, -117.43);
  assert.strictEqual((await h.call("houseFeatures", "", { method: "PUT", headers: { "x-ag-owner": own }, body: {} })).status, 405);
  assert.strictEqual((await settings(own, { deviceId: c.id, pad: "x".repeat(9000) })).status, 413);
  // Another controller named in the body while holding this one's key.
  const o = h.newController();
  await h.pair(o, h.newPhone());
  assert.strictEqual((await settings(own, { deviceId: o.id })).status, 403);
  // Cloud control off: refused.
  c.cloud = false;
  await h.checkin(c);
  assert.strictEqual((await settings(own, { deviceId: c.id }, "GET")).status, 403);
  void p;
});

test("game day: a live game sends the team look to paired, switched-on controllers only", async () => {
  const gdOn = { gameDay: { enabled: true, teams: [SEATTLE], scoreFlash: true } };
  const good = await house(gdOn);
  const off = await house(gdOn);
  off.c.cloud = false;
  await h.checkin(off.c);
  const oldFw = await house(gdOn);
  await h.db().collection("supportDevices").doc(oldFw.c.id).update({ cloudFw: false });
  const blocked = await house(gdOn);
  await h.db().collection("supportDevices").doc(blocked.c.id).update({ blocked: true });
  const lightsOff = await house(gdOn);
  lightsOff.c.power = false;
  await h.checkin(lightsOff.c);

  await resetGameDay();
  const espn = fakeEspn(fx("espn_nhl_scoreboard.json"));
  await gd.runGameDay(Date.now());
  assert.ok(espn.calls.length >= 1);
  assert.ok(espn.calls.every((x) => /AFTERGLO-Lighting/.test(x.init.headers["User-Agent"])), "generic user agent");

  const sent = await commands(good.c, "gameday");
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].type, "preset");
  assert.strictEqual(sent[0].body.id, "gameday-nhl-124292");
  assert.deepStrictEqual(sent[0].body.colors, ["#000096", "#19c8d8"]);
  for (const [name, x] of [["cloud off", off], ["old firmware", oldFw], ["blocked", blocked], ["lights off", lightsOff]]) {
    assert.strictEqual((await commands(x.c)).length, 0, name);
  }
  // The look is delivered at the next check-in (no fast channel needed).
  const ci = await h.checkin(good.c);
  assert.strictEqual(ci.json.commands.length, 1);

  // Game over: the saved look goes back.
  const ended = fx("espn_nhl_scoreboard.json");
  for (const e of ended.events) e.status.type.state = "post";
  h.clearFakes();
  fakeEspn(ended);
  await resetGameDay();
  // Make the override look applied a while ago and confirmed shown.
  await gd.runGameDay(Date.now());
  const after = await commands(good.c, "gameday");
  assert.strictEqual(after.length, 2);
  assert.deepStrictEqual(after[1].body, { id: "classic" }, "the customer's look is put back");
});

test("game day: only paired controllers — removing every phone stops it", async () => {
  const gdOn = { gameDay: { enabled: true, teams: [SEATTLE] } };
  const x = await house(gdOn);
  // The owner taps "Remove all phones": the controller reports no phones and
  // a new pairing epoch, with cloud control still switched on.
  x.c.phones = [];
  x.c.epoch += 1;
  await h.checkin(x.c);
  await resetGameDay();
  fakeEspn(fx("espn_nhl_scoreboard.json"));
  await gd.runGameDay(Date.now());
  assert.strictEqual((await commands(x.c, "gameday")).length, 0, "no phone paired: the old settings must not drive the lights");
});

test("game day: plan enforcement", async () => {
  const gdOn = { gameDay: { enabled: true, teams: [SEATTLE] } };
  const unpaid = await house(gdOn);
  const comp = await house(gdOn);
  await h.db().collection("supportDevices").doc(comp.c.id).update({ cloudPlan: { status: "active", until: 0, source: "comp" } });
  process.env.CLOUD_PLAN_ENFORCED = "true";
  // The settings endpoint is a cloud feature too.
  assert.strictEqual((await settings(unpaid.own, { deviceId: unpaid.c.id }, "GET")).status, 403);
  assert.strictEqual((await settings(comp.own, { deviceId: comp.c.id }, "GET")).status, 200);
  await resetGameDay();
  fakeEspn(fx("espn_nhl_scoreboard.json"));
  await gd.runGameDay(Date.now());
  assert.strictEqual((await commands(unpaid.c, "gameday")).length, 0);
  assert.strictEqual((await commands(comp.c, "gameday")).length, 1);
});

test("game day: a failed scoreboard fetch changes nothing", async () => {
  const x = await house({ gameDay: { enabled: true, teams: [SEATTLE] } });
  await resetGameDay();
  h.fake((u) => u.includes("espn.com"), () => new Error("network down"));
  await gd.runGameDay(Date.now());
  assert.strictEqual((await commands(x.c, "gameday")).length, 0);
});

function weatherFakes(alerts) {
  h.fake("https://api.weather.gov/alerts/active", () => ({ body: alerts }));
  h.fake("https://api.weather.gov/points/", () => ({ body: fx("nws_points.json") }));
  h.fake("https://api.weather.gov/gridpoints/", () => ({ body: fx("nws_hourly_snow.json") }));
}

test("weather: a warning for the house's zone sends the warning look; others untouched", async () => {
  const wOn = { weather: { enabled: true, lat: 47.66, lon: -117.43 } };
  const good = await house(wOn);
  const off = await house(wOn);
  off.c.cloud = false;
  await h.checkin(off.c);
  const unpaired = await house(wOn);
  unpaired.c.phones = [];
  unpaired.c.epoch += 1;
  await h.checkin(unpaired.c);
  const alerts = fx("nws_alerts_active.json");
  alerts.features[2].properties.event = "Winter Storm Warning";
  weatherFakes(alerts);
  await wx.runWeather(NOW_W);
  const sent = await commands(good.c, "weather");
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].body.id, "weather-warning");
  assert.strictEqual((await commands(off.c)).length, 0, "cloud off");
  assert.strictEqual((await commands(unpaired.c)).length, 0, "no phone paired");
  const place = (await h.db().collection("houseFeatures").doc(good.c.id).get()).data().weather.place;
  assert.strictEqual(place.gridKey, "OTX_25_115");
});

test("weather: snow look when it snows and no warning", async () => {
  const x = await house({ weather: { enabled: true, lat: 47.66, lon: -117.43 } });
  weatherFakes(fx("nws_alerts_active.json"));
  // Fresh snow cache for this test's grid square.
  await h.db().collection("nwsCache").doc("OTX_25_115").delete();
  await wx.runWeather(NOW_W);
  const sent = await commands(x.c, "weather");
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].body.id, "weather-snow");
  assert.strictEqual(sent[0].body.effect, 18, "fw 1.9.1 draws snow");
});

test("handoff: Remove all phones deletes the house settings; nothing runs until the new owner saves", async () => {
  const x = await house({ gameDay: { enabled: true, teams: [SEATTLE] }, weather: { enabled: true, lat: 47.66, lon: -117.43 } });
  const ref = h.db().collection("houseFeatures").doc(x.c.id);
  assert.ok((await ref.get()).exists);
  // Remove all phones (cloud control stays on), then the new owner pairs.
  x.c.phones = [];
  x.c.epoch += 1;
  await h.checkin(x.c);
  assert.strictEqual((await ref.get()).exists, false, "settings deleted at the handoff");
  const np = h.newPhone();
  await h.pair(x.c, np);
  const newOwn = h.ownerHeader([x.c, np]);
  await resetGameDay();
  fakeEspn(fx("espn_nhl_scoreboard.json"));
  await gd.runGameDay(Date.now());
  const alerts = fx("nws_alerts_active.json");
  alerts.features[2].properties.event = "Winter Storm Warning";
  weatherFakes(alerts);
  await wx.runWeather(NOW_W);
  assert.strictEqual((await commands(x.c)).length, 0, "nothing from the old owner's settings");
  const v = await settings(newOwn, { deviceId: x.c.id }, "GET");
  assert.strictEqual(v.json.gameDay.enabled, false);
  assert.strictEqual(v.json.weather.enabled, false);
  assert.strictEqual(v.json.weather.hasLocation, false);
  // The new owner turns game day on: it works for them.
  assert.strictEqual((await settings(newOwn, { deviceId: x.c.id, quiet: NO_QUIET, gameDay: { enabled: true, teams: [SEATTLE] } })).status, 200);
  h.clearFakes();
  fakeEspn(fx("espn_nhl_scoreboard.json"));
  await resetGameDay();
  await gd.runGameDay(Date.now());
  assert.strictEqual((await commands(x.c, "gameday")).length, 1);
});

test("cloud control off and on again keeps the house settings", async () => {
  const x = await house({ gameDay: { enabled: true, teams: [SEATTLE] } });
  const ref = h.db().collection("houseFeatures").doc(x.c.id);
  x.c.cloud = false;
  x.c.epoch += 1;
  await h.checkin(x.c);
  assert.ok((await ref.get()).exists, "kept while off");
  x.c.cloud = true;
  x.c.epoch += 1;
  await h.checkin(x.c);
  assert.ok((await ref.get()).exists, "kept after on again");
  assert.strictEqual((await settings(x.own, { deviceId: x.c.id }, "GET")).json.gameDay.enabled, true);
});
