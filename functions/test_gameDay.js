// npm run build && node functions/test_gameDay.js — game day + look planner,
// offline: recorded ESPN scoreboards in test/fixtures, no network.
const assert = require("assert");
const path = require("path");
const fx = (f) => require(path.join(__dirname, "test", "fixtures", f));
const clone = (j) => JSON.parse(JSON.stringify(j));

const gd = require("./lib/gameDay.js");
const hf = require("./lib/houseFeatures.js");
const { FEEDS, parseScoreboard, diffGames, gameStatusFor, flashFor, nextCheckAt } = gd;

const nhl = FEEDS.nhl[0];
const ncaam = FEEDS.college[2];
const cfb = FEEDS.college[0];
const MIN = 60 * 1000;

// ── Parsing (recorded 2026-12-08) ────────────────────────────────────────────
const nhlGames = parseScoreboard(nhl, fx("espn_nhl_scoreboard.json"));
assert.strictEqual(nhlGames.length, 3);
const live = nhlGames.find((g) => g.state === "in");
assert.strictEqual(live.key, "nhl_401892890");
assert.deepStrictEqual(live.scores, { 18: 1, 124292: 3 });
assert.strictEqual(nhlGames.filter((g) => g.state === "post").length, 2);
assert.deepStrictEqual(parseScoreboard(nhl, { nope: 1 }), []);
assert.deepStrictEqual(parseScoreboard(nhl, null), []);
const nba = parseScoreboard(FEEDS.nba[0], fx("espn_nba_scoreboard.json"));
assert.strictEqual(nba.find((g) => g.key === "nba_401937080").state, "in", "halftime counts as under way");

// ── Score-change detection ───────────────────────────────────────────────────
const stored = (games) => Object.fromEntries(games.map((g) => [g.key, { state: g.state, scores: { ...g.scores }, startMs: g.startMs }]));
{
  const prev = stored(nhlGames);
  prev.nhl_401892890.scores["124292"] = 2;   // Seattle had 2 at the last check
  const t = diffGames(prev, nhlGames);
  assert.deepStrictEqual(t, [{ type: "score", eventKey: "nhl_401892890", teamId: "124292", from: 2, to: 3 }]);
  // Nothing changed: nothing happens.
  assert.deepStrictEqual(diffGames(stored(nhlGames), nhlGames), []);
  // A score going DOWN (ESPN correcting itself) is not a score.
  const prev2 = stored(nhlGames);
  prev2.nhl_401892890.scores["124292"] = 4;
  assert.deepStrictEqual(diffGames(prev2, nhlGames), []);
}

// ── Game state transitions ───────────────────────────────────────────────────
{
  // First sighting of a game already under way: started, but no score flash.
  const t = diffGames({}, nhlGames);
  assert.deepStrictEqual(t, [{ type: "start", eventKey: "nhl_401892890" }]);

  // pre -> in -> post, from the recorded college football game.
  const pre = fx("espn_cfb_scoreboard.json");
  const g0 = parseScoreboard(cfb, pre);
  assert.strictEqual(g0[0].state, "pre");
  assert.deepStrictEqual(diffGames({}, g0), [], "a scheduled game does nothing");
  const inGame = clone(pre);
  inGame.events[0].status.type.state = "in";
  const g1 = parseScoreboard(cfb, inGame);
  assert.deepStrictEqual(diffGames(stored(g0), g1), [{ type: "start", eventKey: "cfb_401862844" }]);
  const scored = clone(inGame);
  scored.events[0].competitions[0].competitors[1].score = "7";
  const g2 = parseScoreboard(cfb, scored);
  const t2 = diffGames(stored(g1), g2);
  assert.strictEqual(t2.length, 1);
  assert.strictEqual(t2[0].type, "score");
  assert.strictEqual(t2[0].teamId, scored.events[0].competitions[0].competitors[1].team.id);
  const fin = clone(scored);
  fin.events[0].status.type.state = "post";
  fin.events[0].competitions[0].competitors[0].score = "3";   // last-second field goal
  const t3 = diffGames(stored(g2), parseScoreboard(cfb, fin));
  assert.deepStrictEqual(t3.map((x) => x.type), ["score", "end"]);
  // A live game that drops off the scoreboard has ended.
  assert.deepStrictEqual(diffGames(stored(g2), []), [{ type: "end", eventKey: "cfb_401862844" }]);
  // post -> post: nothing.
  const gf = parseScoreboard(cfb, fin);
  assert.deepStrictEqual(diffGames(stored(gf), gf), []);
}

// ── Which game a house shows, and the score flash ────────────────────────────
const seattle = { sport: "nhl", espnId: "124292", name: "Seattle Ice", colors: ["#000096", "#19c8d8"] };
const boston = { sport: "nhl", espnId: "1", name: "Boston Gold", colors: ["#ffa400", "#ffffff"] };
const duke = { sport: "college", espnId: "150", name: "Durham Royal", colors: ["#0028ff", "#ffffff"] };
{
  assert.strictEqual(gameStatusFor([boston], nhlGames), null, "final game: nothing to show");
  const s = gameStatusFor([boston, seattle], nhlGames);
  assert.strictEqual(s.key, "game:nhl_401892890:124292");
  assert.strictEqual(s.espnId, "124292");
  const prev = stored(nhlGames);
  prev.nhl_401892890.scores["124292"] = 2;
  const t = diffGames(prev, nhlGames);
  assert.deepStrictEqual(flashFor(s, t, nhlGames), { type: "flash", body: { color: "#000096", seconds: 15 } });
  // The other team scoring is no flash.
  const prevOther = stored(nhlGames);
  prevOther.nhl_401892890.scores["18"] = 0;
  assert.strictEqual(flashFor(s, diffGames(prevOther, nhlGames), nhlGames), null);
  // Basketball: shown, but never flashes.
  const cbb = parseScoreboard(ncaam, fx("espn_ncaam_scoreboard.json"));
  const ds = gameStatusFor([duke], cbb);
  assert.ok(ds && ds.eventKey === "ncaam_401906786");
  const p2 = stored(cbb);
  p2.ncaam_401906786.scores["150"] = 68;
  assert.strictEqual(diffGames(p2, cbb)[0].type, "score");
  assert.strictEqual(flashFor(ds, diffGames(p2, cbb), cbb), null);
  // A black-and-silver team flashes white, not black.
  const silver = { ...s, colors: ["#000000", "#ffffff"] };
  assert.strictEqual(flashFor(silver, t, nhlGames).body.color, "#ffffff");
}

// ── When to check next ───────────────────────────────────────────────────────
{
  const now = Date.parse("2026-12-09T03:30:00Z");
  assert.ok(nextCheckAt(nhlGames, now) - now <= MIN, "live game: every minute");
  const later = [{ key: "nfl_1", state: "pre", startMs: now + 3 * 60 * MIN, scores: {}, flash: true }];
  assert.strictEqual(nextCheckAt(later, now), now + gd.IDLE_CHECK_MS, "far off: idle");
  const soonish = [{ key: "nfl_1", state: "pre", startMs: now + 25 * MIN, scores: {}, flash: true }];
  assert.strictEqual(nextCheckAt(soonish, now), now + 10 * MIN, "15 min before kickoff");
  const kickoff = [{ key: "nfl_1", state: "pre", startMs: now + 5 * MIN, scores: {}, flash: true }];
  assert.ok(nextCheckAt(kickoff, now) - now <= MIN);
  assert.strictEqual(nextCheckAt([], now), now + gd.IDLE_CHECK_MS);
}

// ── Look planner ─────────────────────────────────────────────────────────────
const { planLook, deviceView, inQuietHours, snapToPalette, normalizeSettings, restoreBody, wantFor } = hf;
const T0 = Date.parse("2026-12-09T02:00:00Z");
const devOn = { lightsOn: true, activeKind: "preset", activeId: "warm-white", inline: null, lastSeenMs: T0, fw: "1.8.6", localMinute: 18 * 60 };
const status = gameStatusFor([seattle], nhlGames);
const want = wantFor({ gameDay: { enabled: true, status } }, devOn);
assert.strictEqual(want.by, "game");
assert.strictEqual(want.pattern.effect, 1);
assert.deepStrictEqual(want.pattern.colors, seattle.colors);
{
  // Game starts, lights on: team look, old look saved.
  const p1 = planLook({ override: null, want, dev: devOn, nowMs: T0, quiet: false, allowTurnOn: false });
  assert.strictEqual(p1.commands.length, 1);
  assert.strictEqual(p1.commands[0].type, "preset");
  assert.strictEqual(p1.commands[0].body.id, "gameday-nhl-124292");
  assert.deepStrictEqual(p1.override.saved, { power: true, activeKind: "preset", activeId: "warm-white", inline: null });
  // Next minute, same game: nothing new.
  const showing = { ...devOn, activeKind: "inline", activeId: "gameday-nhl-124292", lastSeenMs: T0 + 10 * MIN };
  const p2 = planLook({ override: p1.override, want, dev: showing, nowMs: T0 + 10 * MIN, quiet: false, allowTurnOn: false });
  assert.deepStrictEqual(p2.commands, []);
  // Game ends: the saved look comes back.
  const p3 = planLook({ override: p1.override, want: null, dev: showing, nowMs: T0 + 90 * MIN, quiet: true, allowTurnOn: false });
  assert.deepStrictEqual(p3.commands, [{ type: "preset", body: { id: "warm-white" } }], "restore even in quiet hours");
  assert.strictEqual(p3.override, null);
  // The customer picked another look mid-game: left alone at the end.
  const changed = { ...devOn, activeKind: "preset", activeId: "candy-cane", lastSeenMs: T0 + 30 * MIN };
  const p4 = planLook({ override: p1.override, want: null, dev: changed, nowMs: T0 + 90 * MIN, quiet: false, allowTurnOn: false });
  assert.deepStrictEqual(p4.commands, []);
  assert.strictEqual(p4.override, null);
  // ...but not just because the controller had not reported the new look yet.
  const stale = { ...devOn, lastSeenMs: T0 + 1 * MIN };
  const p5 = planLook({ override: p1.override, want: null, dev: stale, nowMs: T0 + 2 * MIN, quiet: false, allowTurnOn: false });
  assert.strictEqual(p5.commands.length, 1);
}
{
  // Lights off, default "only when on": wait, send nothing.
  const off = { ...devOn, lightsOn: false };
  const p = planLook({ override: null, want, dev: off, nowMs: T0, quiet: false, allowTurnOn: false });
  assert.deepStrictEqual(p, { commands: [], override: null });
  // Quiet hours: wait too.
  const q = planLook({ override: null, want, dev: devOn, nowMs: T0, quiet: true, allowTurnOn: false });
  assert.deepStrictEqual(q.commands, []);
  // Allowed to turn on: look now; at the end restore THEN power off, queued
  // together in that order (typed commands go out oldest createdAtMs first).
  const p1 = planLook({ override: null, want, dev: off, nowMs: T0, quiet: false, allowTurnOn: true });
  assert.strictEqual(p1.override.turnedOn, true);
  const onNow = { ...devOn, activeKind: "inline", activeId: "gameday-nhl-124292", lastSeenMs: T0 + 60 * MIN };
  const p2 = planLook({ override: p1.override, want: null, dev: onNow, nowMs: T0 + 90 * MIN, quiet: false, allowTurnOn: true });
  assert.deepStrictEqual(p2.commands, [{ type: "preset", body: { id: "warm-white" } }, { type: "state", body: { power: false } }]);
  assert.strictEqual(p2.override, null);
  // The look change seen on the fast channel (stateAtMs) counts, not just check-ins.
  const fast = { ...devOn, activeKind: "preset", activeId: "candy-cane", lastSeenMs: T0, stateAtMs: T0 + 20 * MIN };
  const p3 = planLook({ override: p1.override, want: null, dev: fast, nowMs: T0 + 30 * MIN, quiet: false, allowTurnOn: true });
  assert.deepStrictEqual(p3.commands, [], "customer changed it: left alone");
}
{
  // Snow showing, then the game starts: game look, the ORIGINAL look still saved.
  const snowWant = wantFor({ weather: { enabled: true, status: { warning: null, snow: true } } }, devOn);
  assert.strictEqual(snowWant.key, "snow");
  assert.strictEqual(snowWant.pattern.effect, 2, "fw 1.8.6 has no Snow effect: twinkle");
  assert.strictEqual(wantFor({ weather: { enabled: true, status: { warning: null, snow: true } } }, { ...devOn, fw: "1.9.0" }).pattern.effect, 18);
  const s1 = planLook({ override: null, want: snowWant, dev: devOn, nowMs: T0, quiet: false, allowTurnOn: false });
  const s2 = planLook({ override: s1.override, want, dev: devOn, nowMs: T0 + MIN, quiet: false, allowTurnOn: false });
  assert.strictEqual(s2.override.by, "game");
  assert.strictEqual(s2.override.saved.activeId, "warm-white");
  // Warning beats the game.
  const both = wantFor({ gameDay: { enabled: true, status }, weather: { enabled: true, status: { warning: { kind: "tornado", key: "warn:tornado", ends: null }, snow: true } } }, devOn);
  assert.strictEqual(both.by, "warning");
  assert.strictEqual(both.pattern.effect, 4);
  // ...unless that warning kind is switched off.
  const offKind = wantFor({ gameDay: { enabled: true, status }, weather: { enabled: true, alerts: { tornado: false }, status: { warning: { kind: "tornado", key: "warn:tornado", ends: null }, snow: false } } }, devOn);
  assert.strictEqual(offKind.by, "game");
}
// Restore bodies.
assert.deepStrictEqual(restoreBody({ power: true, activeKind: "pattern", activeId: "u-mine", inline: null }), { id: "u-mine" });
assert.deepStrictEqual(restoreBody({ power: true, activeKind: "inline", activeId: "christmas-chase", inline: { name: "C", effect: 1, colors: ["#ff0000"] } }),
  { name: "C", effect: 1, colors: ["#ff0000"], id: "christmas-chase" });
assert.deepStrictEqual(restoreBody({ power: true, activeKind: "inline", activeId: "christmas-chase", inline: null }), { id: "warm-white" });
assert.deepStrictEqual(restoreBody({ power: true, activeKind: "inline", activeId: "weather-snow", inline: null }), { id: "warm-white" });
// Keys a typed preset command does not carry are dropped; an invalid spec falls back.
assert.deepStrictEqual(restoreBody({ power: true, activeKind: "inline", activeId: "x1", inline: { name: "C", effect: 1, colors: ["#ff0000"], brightness: 80 } }),
  { name: "C", effect: 1, colors: ["#ff0000"], id: "x1" });
assert.deepStrictEqual(restoreBody({ power: true, activeKind: "inline", activeId: "x1", inline: { name: "C", effect: 1, colors: ["red"] } }), { id: "warm-white" });
assert.deepStrictEqual(restoreBody({ power: true, activeKind: "preset", activeId: "../bad", inline: null }), { id: "warm-white" });
// Every look the planner can send passes the server's typed-command check.
{
  const { _test: dsT } = require("./src/deviceSupport.js");
  for (const p of [want.pattern, hf.warningPattern(), hf.snowPattern("1.9.0"), hf.snowPattern("1.8.6"),
    hf.gamePattern({ ...status, colors: ["#000000", "#ffffff"] })]) assert.ok(dsT.typedBody("preset", p), p.id);
  assert.ok(dsT.typedBody("flash", { color: "#000096", seconds: 15 }), "score flash body");
  assert.ok(dsT.typedBody("state", { power: false }));
}

// ── Owner check (cloud control's pairing) ────────────────────────────────────
{
  const auth = require("./lib/houseAuth.js");
  const key = "c".repeat(64), id = "aabbccddeeff";
  const hdr = (v, extra = {}) => ({ headers: { "x-ag-owner": v }, ...extra });
  assert.strictEqual(auth.pickPair(hdr(`${id}.${key}`)).id, id, "one pair: that controller");
  const two = `${id}.${key},112233445566.${"d".repeat(64)}`;
  assert.strictEqual(auth.pickPair(hdr(two)), null, "two pairs: the request must name one");
  assert.strictEqual(auth.pickPair(hdr(two, { query: { deviceId: "112233445566" } })).id, "112233445566");
  assert.strictEqual(auth.pickPair(hdr(two, { body: { deviceId: "AA:BB:CC:DD:EE:FF" } })).id, id);
  assert.strictEqual(auth.pickPair(hdr(`${id}.${key}`, { query: { deviceId: "112233445566" } })), null, "named controller not in the header");
  assert.strictEqual(auth.pickPair(hdr("Bearer x")), null);
  assert.strictEqual(auth.pickPair(hdr(`${id}.short`)), null);
  const on = { cloudControl: true, cloudFw: true, owners: { "0123456789abcdef": "ab".repeat(32) } };
  assert.ok(auth.cloudControlEnabled(on));
  assert.ok(auth.cloudControlEnabled({ ...on, supportOff: true }), "remote support off does not matter");
  assert.ok(!auth.cloudControlEnabled({ ...on, cloudFw: false }), "firmware without typed commands");
  assert.ok(!auth.cloudControlEnabled({ cloudControl: true }));
  assert.ok(!auth.cloudControlEnabled({ ...on, owners: {} }), "every phone removed");
  assert.ok(!auth.cloudControlEnabled({ ...on, owners: undefined }));
  assert.ok(!auth.cloudControlEnabled({ ...on, cloudControl: false }));
  assert.ok(!auth.cloudControlEnabled({ ...on, blocked: true }));
  assert.ok(!auth.cloudControlEnabled(null));
}

// ── Quiet hours, house clock, palette, settings ──────────────────────────────
const Q = { start: 22 * 60, end: 7 * 60 };
assert.ok(inQuietHours(23 * 60, Q));
assert.ok(inQuietHours(3 * 60, Q));
assert.ok(!inQuietHours(7 * 60, Q));
assert.ok(!inQuietHours(19 * 60, Q));
assert.ok(inQuietHours(null, Q), "unknown time counts as quiet");
assert.ok(!inQuietHours(null, { start: 0, end: 0 }), "start = end: no quiet hours");
assert.ok(inQuietHours(13 * 60, { start: 12 * 60, end: 14 * 60 }));
{
  const d = deviceView({
    lastSeen: T0, fw: "1.9.0",
    snapshot: { state: JSON.stringify({ power: true, activeKind: "inline", activeId: "x" }),
      schedule: JSON.stringify({ clockSynced: true, time: "23:58" }) },
  }, T0 + 5 * MIN);
  assert.strictEqual(d.lightsOn, true);
  assert.strictEqual(d.localMinute, 3, "clock carried forward past midnight");
  assert.strictEqual(deviceView(null, T0).lightsOn, null);
}
assert.strictEqual(snapToPalette("#ff4000"), "#ff4000");
assert.strictEqual(snapToPalette("#0a1e8c"), "#000096", "a dark blue snaps to navy, not deep green");
assert.strictEqual(snapToPalette("#ff4500"), "#ff4000");
assert.strictEqual(snapToPalette("#808080"), "#606060");
assert.strictEqual(snapToPalette("#000000"), "#000000", "unlit gap is kept");
assert.strictEqual(snapToPalette("red"), null);
{
  const s = normalizeSettings({ gameDay: { enabled: true, teams: [{ ...seattle, colors: ["#0a1e8c", "#19c8d8"] }] } }, {});
  assert.deepStrictEqual(s.gameDay.teams[0].colors, ["#000096", "#19c8d8"]);
  assert.strictEqual(s.gameDay.onlyWhenOn, true, "default: never turn lights on");
  assert.strictEqual(s.gameDay.scoreFlash, true);
  assert.throws(() => normalizeSettings({ gameDay: { teams: [{ sport: "xfl", espnId: "1", colors: ["#ffffff"] }] } }, {}));
  assert.throws(() => normalizeSettings({ gameDay: { teams: [seattle, seattle] } }, {}));
  assert.throws(() => normalizeSettings({ gameDay: { teams: [seattle, boston, duke, { ...boston, espnId: "2" }] } }, {}));
  assert.throws(() => normalizeSettings({ gameDay: { teams: [{ ...seattle, colors: ["#000000"] }] } }, {}));
  const w = normalizeSettings({ weather: { enabled: true, lat: 40.23456, lon: -111.65789 } }, {});
  assert.strictEqual(w.weather.lat, 40.23);
  assert.strictEqual(w.weather.lon, -111.66);
  assert.strictEqual(w.weather.place, null);
  assert.throws(() => normalizeSettings({ weather: { enabled: true } }, {}), /location/);
  assert.throws(() => normalizeSettings({ weather: { enabled: true, lat: 51.5, lon: -0.1 } }, {}), /us-only/);
  const q = normalizeSettings({ quiet: { start: "21:30", end: "06:00" } }, {});
  assert.deepStrictEqual(q.quiet, { start: 21 * 60 + 30, end: 6 * 60 });
  const pv = hf.publicView({ ...w, gameDay: s.gameDay });
  assert.strictEqual(pv.weather.hasLocation, true);
  assert.ok(!JSON.stringify(pv).includes("40.23"), "the app view never carries the location");
}
console.log("gameDay: all checks passed");
