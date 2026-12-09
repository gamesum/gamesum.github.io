// node functions/test_rtdbChannel.js — the fast channel's Realtime Database
// pokes (src/rtdbChannel.js), with a fake fetch: no network, no Firestore.
const assert = require("assert");
const rc = require("./src/rtdbChannel.js");
const { hooks, reset } = rc._test;

const DEL = () => "<delete>";
const NOW = 1_800_000_000_000;
const owners = { "0123456789abcdef": "a".repeat(64) };
const on = { enabled: true, epoch: 4, owners };

let calls = [];
let answer = 204;
hooks.now = () => NOW;
hooks.token = async () => ({ value: "tok", ttlS: 3600 });
hooks.fetch = async (url, init) => {
  calls.push({ url, method: init.method, body: init.body, auth: init.headers.Authorization });
  if (answer === "throw") throw new Error("network");
  return { ok: answer >= 200 && answer < 300, status: answer };
};
function fresh(status = 204) { reset(); calls = []; answer = status; }

(async () => {
  // ── plan ──
  const ch = "b".repeat(32);
  assert.strictEqual(rc.planChannel({}, null, NOW), "none");
  assert.strictEqual(rc.planChannel({}, { ...on, enabled: false }, NOW), "none");
  assert.strictEqual(rc.planChannel({}, { ...on, owners: {} }, NOW), "none");
  assert.strictEqual(rc.planChannel({ rtdbCh: ch }, { ...on, owners: {} }, NOW), "drop");
  assert.strictEqual(rc.planChannel({ rtdbCh: ch }, { ...on, enabled: false }, NOW), "drop");
  assert.strictEqual(rc.planChannel({}, on, NOW), "rotate");
  assert.strictEqual(rc.planChannel({ rtdbCh: ch, rtdbChEpoch: 4, rtdbChAtMs: NOW - 1000 }, on, NOW), "keep");
  assert.strictEqual(rc.planChannel({ rtdbCh: ch, rtdbChEpoch: 3, rtdbChAtMs: NOW - 1000 }, on, NOW), "rotate");
  assert.strictEqual(rc.planChannel({ rtdbCh: ch, rtdbChEpoch: 4, rtdbChAtMs: NOW - rc.ROTATE_MS - 1 }, on, NOW), "rotate");
  assert.strictEqual(rc.planChannel({ rtdbCh: "../x", rtdbChEpoch: 4, rtdbChAtMs: NOW }, on, NOW), "rotate");

  // ── issue a channel ──
  fresh();
  let r = await rc.channelForCheckin({}, on, NOW, DEL);
  assert.ok(rc.CHANNEL.test(r.ch));
  assert.deepStrictEqual(r.upd, { rtdbCh: r.ch, rtdbChAtMs: NOW, rtdbChEpoch: 4 });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].method, "PUT");
  assert.strictEqual(calls[0].url, `${rc.RTDB_URL}/cc/${r.ch}.json?print=silent`);
  assert.strictEqual(calls[0].auth, "Bearer tok");
  // Only a timestamp: no command, state, MAC or name ever goes to the database.
  assert.deepStrictEqual(JSON.parse(calls[0].body), { at: NOW });

  // Two channels are never the same.
  const ids = new Set();
  for (let i = 0; i < 200; i++) ids.add(rc._test.newChannelId());
  assert.strictEqual(ids.size, 200);

  // ── keep: no database call ──
  fresh();
  r = await rc.channelForCheckin({ rtdbCh: ch, rtdbChEpoch: 4, rtdbChAtMs: NOW - 5000 }, on, NOW, DEL);
  assert.strictEqual(r.ch, ch);
  assert.deepStrictEqual(r.upd, {});
  assert.strictEqual(calls.length, 0);

  // ── rotate on a new pairing epoch: new one written, old one deleted ──
  fresh();
  r = await rc.channelForCheckin({ rtdbCh: ch, rtdbChEpoch: 3, rtdbChAtMs: NOW - 5000 }, on, NOW, DEL);
  assert.notStrictEqual(r.ch, ch);
  assert.deepStrictEqual(calls.map((c) => c.method), ["PUT", "DELETE"]);
  assert.ok(calls[1].url.includes(`/cc/${ch}.json`));

  // ── switched off: dropped ──
  fresh();
  r = await rc.channelForCheckin({ rtdbCh: ch }, { ...on, enabled: false }, NOW, DEL);
  assert.strictEqual(r.ch, null);
  assert.deepStrictEqual(r.upd, { rtdbCh: "<delete>", rtdbChAtMs: "<delete>", rtdbChEpoch: "<delete>" });
  assert.deepStrictEqual(calls.map((c) => c.method), ["DELETE"]);

  // ── no database yet (404): inert, and not retried for a while ──
  fresh(404);
  r = await rc.channelForCheckin({}, on, NOW, DEL);
  assert.strictEqual(r.ch, null);
  assert.deepStrictEqual(r.upd, {});
  assert.strictEqual(calls.length, 1);
  r = await rc.channelForCheckin({}, on, NOW, DEL);
  assert.strictEqual(calls.length, 1, "a refused database is not asked again at once");
  // An old channel whose rotation failed is cleared, not handed out.
  fresh(500);
  r = await rc.channelForCheckin({ rtdbCh: ch, rtdbChEpoch: 3, rtdbChAtMs: NOW }, on, NOW, DEL);
  assert.strictEqual(r.ch, null);
  assert.strictEqual(r.upd.rtdbCh, "<delete>");
  // Network errors never throw.
  fresh("throw");
  r = await rc.channelForCheckin({}, on, NOW, DEL);
  assert.strictEqual(r.ch, null);

  // ── pokes ──
  fresh();
  assert.strictEqual(await rc.pokeDevice("aabbccddeeff", { rtdbCh: ch }), true);
  assert.strictEqual(calls[0].method, "PUT");
  assert.ok(calls[0].url.endsWith(`/cc/${ch}.json?print=silent`));
  assert.deepStrictEqual(JSON.parse(calls[0].body), { at: NOW });
  fresh();
  assert.strictEqual(await rc.pokeDevice("aabbccddeeff", { cloudControl: true }), false);
  assert.strictEqual(await rc.pokeDevice("aabbccddeeff", { rtdbCh: "x/../y" }), false);
  assert.strictEqual(calls.length, 0);
  fresh("throw");
  assert.strictEqual(await rc.pokeDevice("aabbccddeeff", { rtdbCh: ch }), false);

  // The token is cached until a minute before it expires.
  fresh();
  let tokens = 0;
  hooks.token = async () => { tokens++; return { value: "t" + tokens, ttlS: 3600 }; };
  await rc.pokeDevice("x", { rtdbCh: ch });
  await rc.pokeDevice("x", { rtdbCh: ch });
  assert.strictEqual(tokens, 1);

  // ── the rules file: one exact channel readable, nothing listable or writable ──
  const rules = require("../database.rules.json").rules;
  assert.strictEqual(rules[".read"], false);
  assert.strictEqual(rules[".write"], false);
  assert.strictEqual(rules.cc[".read"], undefined);
  assert.strictEqual(rules.cc[".write"], undefined);
  assert.strictEqual(rules.cc.$ch[".write"], false);
  assert.ok(rules.cc.$ch[".read"].includes("[0-9a-f]{32}"));

  console.log("rtdbChannel: all checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
