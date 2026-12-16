// node functions/test_reportHours.js — pure checks for the warranty hours record.
const assert = require("assert");
const { mergeReport, mergeCheckin, mergeAppReport } = require("./lib/reportHours.js")._test;

const H = 3600, T0 = 1_800_000_000_000;
const rep = (p, l, source = "controller") => ({ mac: "AA:BB:CC:DD:EE:FF", poweredSeconds: p, litSeconds: l, fw: "1.6.0", name: "x", source });

// First report creates; never lowers afterwards.
let r = mergeCheckin(null, rep(100 * H, 40 * H), false, T0);
assert.strictEqual(r.outcome, "created");
assert.strictEqual(r.meter, null);
let doc = r.doc;
assert.strictEqual(doc.lastSource, "controller");

// Normal growth an hour later.
r = mergeCheckin(doc, rep(101 * H, 41 * H), false, T0 + H * 1000);
assert.strictEqual(r.outcome, "updated");
doc = r.doc;
assert.strictEqual(doc.poweredSeconds, 101 * H);

// Flash erased: controller reports 5 min and asks for a restore.
const t2 = T0 + 2 * H * 1000;
r = mergeCheckin(doc, rep(300, 200), true, t2);
assert.strictEqual(r.outcome, "low");
assert.deepStrictEqual(r.meter, { poweredSeconds: 101 * H, litSeconds: 41 * H });
doc = r.doc;
assert.strictEqual(doc.poweredSeconds, 101 * H, "never lowered");
assert.strictEqual(doc.lowReports, 1);
assert.strictEqual(doc.restores, 1);
assert.strictEqual(doc.restoreCreditS, 300);

// The controller now reports prior + what it counted since: accepted.
r = mergeCheckin(doc, rep(101 * H + 300 + 900, 41 * H + 200 + 900), false, t2 + 15 * 60 * 1000);
assert.strictEqual(r.outcome, "updated");
assert.strictEqual(r.doc.poweredSeconds, 101 * H + 1200);
assert.strictEqual(r.doc.restoreCreditS, undefined, "credit used once");

// A low report WITHOUT the restore flag (old firmware): history kept, nothing sent.
r = mergeCheckin(doc, rep(300, 200), false, t2 + 60 * 60 * 1000);
assert.strictEqual(r.meter, null);
assert.strictEqual(r.doc.poweredSeconds, 101 * H);

// A restore request when the server holds no more than the controller: nothing sent.
r = mergeCheckin({ ...doc, poweredSeconds: 400, litSeconds: 100, updatedAtMs: T0 }, rep(350, 100), true, T0 + 3600 * 1000);
assert.strictEqual(r.meter, null);
r = mergeCheckin(null, rep(300, 200), true, T0);
assert.strictEqual(r.meter, null);

// Impossible growth is still rejected.
r = mergeReport({ ...doc, restoreCreditS: undefined, updatedAtMs: T0 }, rep(500 * H, 1), T0 + 20 * 60 * 1000);
assert.strictEqual(r.outcome, "rejected");

// App reports can't touch a controller-verified record.
const T1 = Date.parse("2027-01-01T00:00:00Z");
let v = mergeCheckin(null, rep(10 * H, 5 * H), false, T1).doc;
assert.ok(v.verifiedAtMs);
r = mergeAppReport(v, rep(10 * H + 600, 5 * H, "app"), T1 + 3 * H * 1000);
assert.strictEqual(r.outcome, "noted");
assert.strictEqual(r.doc.poweredSeconds, 10 * H, "app report not merged");
assert.strictEqual(r.doc.lastAppReport.poweredSeconds, 10 * H + 600);

// A fake app-created record is replaced by the controller's first check-in,
// and its numbers are never sent back as a restore.
let fake = mergeAppReport(null, rep(5000 * H, 5000 * H, "app"), T1).doc;
r = mergeCheckin(fake, rep(300, 200), true, T1 + H * 1000);
assert.strictEqual(r.meter, null, "no restore from app numbers");
assert.strictEqual(r.doc.poweredSeconds, 300);
assert.strictEqual(r.doc.appOnlyBefore.poweredSeconds, 5000 * H);

// A pre-cutoff record keeps its history on its next check-in.
let legacy = { ...doc, verifiedAtMs: undefined, firstSeenMs: Date.parse("2026-06-01"), updatedAtMs: T0 };
r = mergeCheckin(legacy, rep(300, 200), true, T0 + 5 * H * 1000);
assert.ok(r.meter, "legacy restore still works");

console.log("reportHours: all checks passed");
