// Pure checks for the firmware rollout (src/firmwareRollout.js): what each
// group is offered, and that the public answer gives nothing away.
const test = require("node:test");
const assert = require("node:assert");
const { _test: fr } = require("../lib/firmwareRollout.js");

const live183 = fr.CATALOG.find((v) => v.version === "1.8.3");
const LIVE = {
  version: "1.0.15",
  images: {
    roofline: { version: "1.8.3", asset: "afterglo2_roofline.bin", url: live183.url, sha256: live183.sha256, size: live183.size, minAppBuild: 84 },
    arch: { url: "https://github.com/gamesum/firmware-update/releases/download/fw2-1.0.15/afterglo2_arch.bin", sha256: "b".repeat(64), size: 900000 },
  },
};
const ask = (o = {}) => ({ fw: "1.8.2", legacy: false, app: 116, ...o });
const answer = (state, d, o = {}, family = "roofline") =>
  fr.offerFor(fr.imageFor(fr.choiceFor(state, d, family), family, LIVE), ask(o));

test("nothing saved: every group but hold gets exactly the public manifest entry", () => {
  for (const d of [null, {}, { fwGroup: "normal" }, { fwGroup: "test" }, { fwGroup: "last" }, { fwGroup: "bogus" }]) {
    assert.deepStrictEqual(answer(null, d), { ...LIVE.images.roofline });
  }
  assert.strictEqual(answer(null, { fwGroup: "hold" }), null);
  // No minAppBuild in the manifest: none invented.
  assert.ok(!("minAppBuild" in answer(null, null, { fw: "1.0.14" }, "arch")));
});

test("a group's version reaches that group only; paused and pinned", () => {
  const st = { groups: { test: "1.8.2", last: "none" } };
  assert.strictEqual(answer(st, { fwGroup: "test" }, { fw: "1.8.0" }).version, "1.8.2");
  assert.strictEqual(answer(st, {}, { fw: "1.8.0" }).version, "1.8.3");
  assert.strictEqual(answer(st, { fwGroup: "last" }, { fw: "1.8.0" }), null);
  assert.strictEqual(answer(st, { fwPin: "1.8.2" }, { fw: "1.8.0" }).version, "1.8.2");
  assert.strictEqual(answer(st, { fwGroup: "last", fwPin: "1.8.2" }, { fw: "1.8.0" }).version, "1.8.2");
  assert.strictEqual(answer(st, { fwGroup: "hold", fwPin: "1.8.2" }, { fw: "1.8.0" }), null);
});

test("withdrawn and unknown versions are offered to nobody", () => {
  for (const v of ["1.8.7", "1.8.6", "9.9.9", "constructor"]) {
    assert.strictEqual(answer({ groups: { normal: v } }, {}), null, v);
    assert.strictEqual(answer(null, { fwPin: v }), null, v);
  }
});

test("a version added from the admin page: offered like a built-in one, re-checked on every read", () => {
  const good = { url: live183.url.replace("1.8.3", "1.9.8"), sha256: "c".repeat(64), size: 1400000, minAppBuild: 120, withdrawn: "" };
  const offer = (added, d = { fwGroup: "test" }, o = {}) =>
    fr.offerFor(fr.imageFor(fr.choiceFor({ groups: { test: "1.9.8" } }, d, "roofline"), "roofline", LIVE, added), ask({ app: 120, ...o }));
  assert.strictEqual(offer({ "1.9.8": good }).sha256, good.sha256);
  assert.strictEqual(offer({ "1.9.8": good }, {}).version, "1.8.3", "only the group it was given to");
  assert.deepStrictEqual(offer({ "1.9.8": good }, { fwGroup: "test" }, { app: 116 }), { version: "1.9.8", minAppBuild: 120 });
  assert.strictEqual(offer(null), null);
  for (const o of [{ withdrawn: "bad" }, { url: "https://evil.example/a.bin" }, { sha256: "x" }, { size: 1572865 }, { minAppBuild: undefined }]) {
    assert.strictEqual(offer({ "1.9.8": { ...good, ...o } }), null, JSON.stringify(o));
  }
  // A stored entry can never replace or revive a built-in version.
  assert.strictEqual(fr.releasable("1.8.7", { "1.8.7": good }), null);
  assert.strictEqual(fr.releasable("1.8.3", { "1.8.3": good }).sha256, live183.sha256);
  assert.deepStrictEqual(fr.catalogOf({ "1.9.8": good, "1.10.0": good, junk: good }).map((v) => v.version).slice(0, 3), ["1.10.0", "1.9.8", "1.8.7"]);
});

test("versions here are roofline only: other families follow the public list or nothing", () => {
  const st = { groups: { normal: "1.8.2" } };
  assert.strictEqual(answer(st, { fwPin: "1.8.2" }, { fw: "1.0.1" }, "arch").version, "1.0.15");
  assert.strictEqual(answer({ groups: { normal: "none" } }, {}, { fw: "1.0.1" }, "arch"), null);
  assert.strictEqual(answer(st, { fwGroup: "hold" }, { fw: "1.0.1" }, "arch"), null);
  assert.strictEqual(answer(st, {}, { fw: "1.0.1" }, "tree"), null, "nothing published");
});

test("current or newer: nothing; an old-generation controller is always behind", () => {
  assert.strictEqual(answer(null, {}, { fw: "1.8.3" }), null);
  assert.strictEqual(answer(null, {}, { fw: "1.9.8" }), null);
  assert.strictEqual(answer(null, {}, { fw: "3.28.8", legacy: true }).version, "1.8.3");
  assert.strictEqual(answer(null, { fwGroup: "hold" }, { fw: "3.28.8", legacy: true }), null);
  assert.strictEqual(fr.isNewer("1.0.11", "1.0.9"), true);
  assert.strictEqual(fr.isNewer("1.8.3", "v1.8.3"), false);
});

test("minAppBuild: an app too old hears the version only, never where the image is", () => {
  assert.deepStrictEqual(answer(null, {}, { app: 83 }), { version: "1.8.3", minAppBuild: 84 });
  assert.ok(answer(null, {}, { app: 84 }).url);
  // Every catalog entry is gated.
  for (const v of fr.CATALOG) assert.ok(Number.isInteger(v.minAppBuild) && v.minAppBuild >= 84, v.version);
});

test("a manifest entry we can't trust is not offered", () => {
  const good = LIVE.images.roofline;
  const m = (o) => fr.manifestImage({ images: { roofline: { ...good, ...o } } }, "roofline");
  assert.ok(m({}));
  for (const o of [{ url: "https://evil.example/a.bin" }, { url: undefined }, { sha256: "xyz" }, { size: 0 }, { size: 1572865 }, { version: "" }]) {
    assert.strictEqual(m(o), null, JSON.stringify(o));
  }
});

test("request checks and shared short ids", () => {
  const ok = { id: "AG-3FA2B1", prop: "roofline", fw: "1.8.2", app: 116 };
  assert.deepStrictEqual(fr.parseAsk(ok), { id: "3fa2b1", family: "roofline", fw: "1.8.2", legacy: false, app: 116 });
  assert.strictEqual(fr.parseAsk({ ...ok, id: "aabbccddeeff" }).id, "aabbccddeeff");
  assert.strictEqual(fr.parseAsk({ ...ok, id: "", legacy: true }).id, "", "first generation without an id");
  for (const bad of [{ id: "" }, { id: "legacy-10.0.0.4" }, { id: "../x" }, { prop: "wled" }, { app: "116" }, { app: -1 }, { fw: "1".repeat(40) }]) {
    assert.strictEqual(fr.parseAsk({ ...ok, ...bad }), null, JSON.stringify(bad));
  }
  assert.strictEqual(fr.strictest([{ fwGroup: "test" }, { fwGroup: "hold" }, {}]).fwGroup, "hold");
  assert.strictEqual(fr.strictest([]), null);
});

test("the confirm step counts who becomes eligible", () => {
  const devices = [
    { fw: "1.8.2" }, { fw: "1.8.3" }, { fw: "1.8.0", fwPin: "1.8.2" }, { fw: "1.8.0", locked: true },
    { fw: "1.8.2", fwGroup: "last" }, { fw: "1.8.2", fwGroup: "hold" }, { fw: "1.0.2", prop: "arch" },
  ];
  const paused = { groups: { normal: "none" } };
  assert.deepStrictEqual(fr.impactOf(devices, paused, "normal", "1.8.3", LIVE),
    { inGroup: 5, eligible: 3, newlyEligible: 2, pinned: 1, locked: 1, alreadyRunning: 1 });
  // Already offered the same thing: nobody is new.
  assert.strictEqual(fr.impactOf(devices, null, "normal", "1.8.3", LIVE).newlyEligible, 0);
  assert.strictEqual(fr.impactOf(devices, null, "normal", "none", LIVE).eligible, 1, "only the pinned one");
});
