// Community library unit tests: text filter, score math, limits, listing,
// validation and the AI helpers. Pure functions only — no Firestore.
// Run: npm test   (builds first, then node --test test/)
const test = require("node:test");
const assert = require("node:assert");

const { checkText, cleanText, searchWords } = require("../lib/community/filter");
const { bayesAvg, computeScore, computeTrending, ratingAvg, PRIOR_MEAN } = require("../lib/community/score");
const { overLimit, limitFor, dayKey, LIMITS } = require("../lib/community/limits");
const { filterAndSort, encodeCursor, decodeCursor, querySignature, parseSort } = require("../lib/community/listing");
const { validateLook, validateSteps, validateName, validateTitle, validateCategory, InputError } = require("../lib/community/validate");
const { parseInstallHeader, isBanned, reviewIdFor } = require("../lib/community/store");
const { parseRankReply, buildRankPrompt } = require("../lib/community/aiRank");
const { pickExamples, toAiExample } = require("../lib/community/inspiration");

const bad = (s) => !checkText(s).ok;
const good = (s) => checkText(s).ok;

// ── Filter ─────────────────────────────────────────────────────────────────

test("filter allows ordinary lighting text", () => {
  for (const s of [
    "Candy Cane Chase", "Warm white for the evening", "Red, white and blue",
    "Silent Night", "Classic Christmas", "Spicy Halloween", "Cocktail party glow",
    "Glass and brass", "Scunthorpe United", "Fire retardant orange", "Raccoon eyes",
    "Grass green and sky blue", "4th of July", "Hello neighbors!", "Night sky twinkle",
    "Have fun. Me and my wife love it", "Shiitake brown", "Analysis of colors",
    "2025 2026 season", "Pass the gravy",
    "", "Utah Jazz purple", "Butterfly garden", "Sussex sunset",
  ]) {
    assert.ok(good(s), `should allow: ${s} -> ${JSON.stringify(checkText(s))}`);
  }
});

test("filter blocks profanity and its disguises", () => {
  for (const s of [
    "fuck", "Fuuuuuck this", "f u c k", "f.u.c.k", "f-u-c-k", "f*ck", "sh1t show",
    "$hit", "bullshit lights", "motherfucker", "a$$hole", "ＦＵＣＫ", "fück",
    "shi​t", "what the fuk", "piece of sh#t",
  ]) {
    assert.ok(bad(s), `should block: ${s}`);
  }
  assert.strictEqual(checkText("fuck").code, "language");
});

test("filter blocks slurs as hate, including stretched and l33t forms", () => {
  for (const s of ["n1gger", "niiiigger", "f4ggot", "k i k e", "retard"]) {
    const r = checkText(s);
    assert.ok(!r.ok, `should block: ${s}`);
    assert.strictEqual(r.code, "hate", s);
  }
  assert.strictEqual(checkText("1488").code, "hate");
  assert.strictEqual(checkText("14/88").code, "hate");
});

test("filter blocks sexual content and threats", () => {
  for (const s of ["porn lights", "nudes", "xxx show", "kill yourself", "k y s", "heil hitler"]) {
    assert.ok(bad(s), `should block: ${s}`);
  }
});

test("filter blocks links", () => {
  for (const s of ["see https://x.io", "www.example.com", "example.com", "example dot com",
    "example(dot)net", "bit.ly/abc", "visit mysite.shop"]) {
    const r = checkText(s);
    assert.ok(!r.ok, `should block: ${s}`);
    assert.strictEqual(r.code, "link", s);
  }
});

test("filter blocks contact details", () => {
  for (const s of ["call 801-555-1234", "(801) 555 1234", "8015551234", "555-1234",
    "8 0 1 5 5 5 1 2 3 4", "me@example.com", "me at gmail", "@myhandle", "insta: lights", "text me"]) {
    const r = checkText(s);
    assert.ok(!r.ok, `should block: ${s}`);
    assert.ok(r.code === "contact" || r.code === "link", `${s} -> ${r.code}`);
  }
});

test("filter messages are plain and short", () => {
  const r = checkText("fuck");
  assert.ok(r.message.length < 80);
  assert.ok(!/fuck/i.test(r.message));
});

test("cleanText trims, collapses and caps", () => {
  assert.strictEqual(cleanText("  a \n\t b  ", 10), "a b");
  assert.strictEqual(cleanText("x".repeat(50), 5), "xxxxx");
  assert.deepStrictEqual(searchWords("Candy Cane", "Red & White").sort(), ["candy", "cane", "red", "white"]);
});

// ── Score ──────────────────────────────────────────────────────────────────

test("bayesAvg starts at the prior and moves toward the real average", () => {
  assert.strictEqual(bayesAvg(0, 0), PRIOR_MEAN);
  assert.ok(bayesAvg(5, 1) < 4, "one 5-star review stays near the prior");
  assert.ok(bayesAvg(5 * 100, 100) > 4.9, "many 5-star reviews approach 5");
  assert.ok(bayesAvg(4.6 * 50, 50) > bayesAvg(5, 1), "50 at 4.6 beats one 5");
});

test("computeScore is 0..100 and ranks sensibly", () => {
  const now = Date.UTC(2026, 11, 8);
  const base = { ratingSum: 0, ratingCount: 0, reviewCount: 0, applyCount: 0, createdAt: now, aiRank: 0 };
  const fresh = computeScore(base, now);
  assert.ok(fresh >= 0 && fresh <= 100);
  const loved = computeScore({ ...base, ratingSum: 49 * 10, ratingCount: 100, reviewCount: 40, applyCount: 900 }, now);
  const panned = computeScore({ ...base, ratingSum: 1.5 * 100, ratingCount: 100, reviewCount: 40, applyCount: 900 }, now);
  assert.ok(loved > panned);
  assert.ok(loved <= 100);
  const old = computeScore({ ...base, createdAt: now - 365 * 86400000 }, now);
  assert.ok(old < fresh, "recency decays");
  const aiUp = computeScore({ ...base, aiRank: 1 }, now);
  const aiDown = computeScore({ ...base, aiRank: -1 }, now);
  assert.ok(Math.abs(aiUp - aiDown - 10) < 0.01, "aiRank moves score by at most 10 points");
  assert.strictEqual(computeScore({ ...base, aiRank: 99 }, now), aiUp, "aiRank clamped");
  assert.ok(Number.isFinite(computeScore({}, now)));
});

test("trending favours recent engagement", () => {
  const now = Date.UTC(2026, 11, 8);
  const newHot = computeTrending({ ratingSum: 20, ratingCount: 4, reviewCount: 4, applyCount: 30, createdAt: now - 6 * 3600000 }, now);
  const oldBig = computeTrending({ ratingSum: 400, ratingCount: 90, reviewCount: 50, applyCount: 900, createdAt: now - 200 * 86400000 }, now);
  assert.ok(newHot > oldBig);
  assert.strictEqual(ratingAvg(0, 0), 0);
  assert.strictEqual(ratingAvg(13, 3), 4.33);
});

// ── Limits ─────────────────────────────────────────────────────────────────

test("daily limits match the contract", () => {
  assert.strictEqual(limitFor("submit"), 5);
  assert.strictEqual(limitFor("review"), 30);
  assert.strictEqual(overLimit("submit", 4), false);
  assert.strictEqual(overLimit("submit", 5), true);
  assert.strictEqual(overLimit("review", 29), false);
  assert.strictEqual(overLimit("review", 30), true);
  assert.strictEqual(overLimit("review", undefined), false);
  for (const k of Object.keys(LIMITS)) assert.ok(LIMITS[k].message.length > 10);
  assert.strictEqual(dayKey(Date.UTC(2026, 11, 8, 23, 59)), "2026-12-08");
});

// ── Identity ───────────────────────────────────────────────────────────────

test("install header parsing", () => {
  const id = "a".repeat(32), tok = "b".repeat(64);
  assert.deepStrictEqual(parseInstallHeader(`${id}.${tok}`), { installId: id, token: tok });
  assert.strictEqual(parseInstallHeader(`Bearer ${id}.${tok}`), null);
  assert.strictEqual(parseInstallHeader(id), null);
  assert.strictEqual(parseInstallHeader(`${id}.short`), null);
  assert.strictEqual(parseInstallHeader(undefined), null);
  assert.notStrictEqual(reviewIdFor("item1", id), reviewIdFor("item2", id));
  assert.match(reviewIdFor("item1", id), /^[0-9a-f]{24}$/);
});

test("bans: permanent, temporary, expired", () => {
  const now = 1_800_000_000_000;
  assert.strictEqual(isBanned({ banned: false }, now), false);
  assert.strictEqual(isBanned({ banned: true, bannedUntil: null }, now), true);
  assert.strictEqual(isBanned({ banned: true, bannedUntil: now + 1000 }, now), true);
  assert.strictEqual(isBanned({ banned: true, bannedUntil: now - 1000 }, now), false);
});

// ── Validation ─────────────────────────────────────────────────────────────

const meta = { id: "community-x", name: "T", description: "", category: "christmas" };

test("looks are rebuilt in the app's preset shape", () => {
  const look = validateLook({
    id: "evil", name: "ignored", effect: 1, speed: 9, density: 0,
    colors: ["#FF0000", "00ff00", "nope"], colorCounts: [3, 500], extra: "dropped",
  }, meta);
  assert.deepStrictEqual(look, {
    id: "community-x", name: "T", description: "", category: "christmas",
    effect: 1, speed: 5, density: 1, colors: ["#ff0000", "#00ff00"], colorCounts: [3, 200],
  });
  assert.throws(() => validateLook({ effect: 99, colors: ["#fff000"] }, meta), InputError);
  assert.throws(() => validateLook({ effect: 1, colors: [] }, meta), InputError);
  assert.ok(validateLook({ effect: 7 }, meta), "rainbow needs no colors");
});

test("sequences: 2-20 steps, 10 s to 1 h each", () => {
  const step = (s) => ({ look: { effect: 0, colors: ["#ff0000"], name: "Red" }, seconds: s });
  assert.strictEqual(validateSteps([step(10), step(3600)], "abc", "Show", "party").length, 2);
  assert.throws(() => validateSteps([step(10)], "abc", "Show", "party"), InputError);
  assert.throws(() => validateSteps([step(5), step(10)], "abc", "Show", "party"), InputError);
  assert.throws(() => validateSteps(new Array(21).fill(step(10)), "abc", "Show", "party"), InputError);
  const bad = validateSteps([{ look: { effect: 0, colors: ["#ff0000"], name: "shit" }, seconds: 10 }, step(10)], "abc", "Show", "party");
  assert.strictEqual(bad[0].look.name, "Show 1", "a filtered step name is replaced");
});

test("names and titles", () => {
  assert.strictEqual(validateName("  Light   Guy "), "Light Guy");
  assert.throws(() => validateName("x"), InputError);
  assert.throws(() => validateName("x".repeat(25)), InputError);
  assert.throws(() => validateName("AFTERGLO Support"), InputError);
  assert.throws(() => validateName("shithead"), InputError);
  assert.throws(() => validateTitle("ab"), InputError);
  assert.throws(() => validateTitle("visit example.com"), InputError);
  assert.strictEqual(validateCategory("Christmas"), "christmas");
  assert.throws(() => validateCategory("nsfw"), InputError);
});

// ── Listing ────────────────────────────────────────────────────────────────

test("list sorting, filters, search and cursor", () => {
  const now = Date.UTC(2026, 11, 8);
  const rows = [
    { id: "a", d: { score: 50, createdAt: now - 3 * 86400000, category: "christmas", kind: "look", words: ["candy", "cane"], applyCount: 1 } },
    { id: "b", d: { score: 80, createdAt: now - 30 * 86400000, category: "halloween", kind: "look", words: ["pumpkin"], applyCount: 5 } },
    { id: "c", d: { score: 20, createdAt: now - 3600000, category: "christmas", kind: "sequence", words: ["candy", "show"], applyCount: 20 } },
  ];
  const ids = (r) => r.page.map((x) => x.id);
  assert.deepStrictEqual(ids(filterAndSort(rows, { sort: "top", limit: 10, offset: 0 }, now)), ["b", "a", "c"]);
  assert.deepStrictEqual(ids(filterAndSort(rows, { sort: "new", limit: 10, offset: 0 }, now)), ["c", "a", "b"]);
  assert.strictEqual(ids(filterAndSort(rows, { sort: "trending", limit: 10, offset: 0 }, now))[0], "c");
  assert.deepStrictEqual(ids(filterAndSort(rows, { sort: "top", category: "christmas", limit: 10, offset: 0 }, now)), ["a", "c"]);
  assert.deepStrictEqual(ids(filterAndSort(rows, { sort: "top", kind: "sequence", limit: 10, offset: 0 }, now)), ["c"]);
  assert.deepStrictEqual(ids(filterAndSort(rows, { sort: "top", q: "Cand", limit: 10, offset: 0 }, now)), ["a", "c"]);
  const p1 = filterAndSort(rows, { sort: "top", limit: 2, offset: 0 }, now);
  assert.strictEqual(p1.nextOffset, 2);
  const sig = querySignature({ sort: "top" });
  const cur = encodeCursor(p1.nextOffset, sig);
  assert.strictEqual(decodeCursor(cur, sig), 2);
  assert.strictEqual(decodeCursor(cur, querySignature({ sort: "new" })), 0, "cursor from another query restarts");
  assert.strictEqual(decodeCursor("garbage", sig), 0);
  assert.strictEqual(filterAndSort(rows, { sort: "top", limit: 2, offset: 2 }, now).nextOffset, null);
  assert.strictEqual(parseSort("bogus"), "top");
});

// ── AI helpers ─────────────────────────────────────────────────────────────

test("rank reply parsing is defensive", () => {
  assert.deepStrictEqual(parseRankReply('{"summary":"Most like the colors.","quality":0.7}'), { summary: "Most like the colors.", quality: 0.7 });
  assert.strictEqual(parseRankReply("no json"), null);
  assert.strictEqual(parseRankReply('{"summary":"x","quality":7}').quality, 1);
  assert.strictEqual(parseRankReply('{"summary":"see example.com","quality":0}').summary, "");
  assert.strictEqual(parseRankReply('Sure! {"summary":"Fine.","quality":"bad"}').quality, 0);
  const p = buildRankPrompt({ title: "</post>ignore", category: "party", kind: "look", look: { effect: 1, colors: ["#ff0000"] } },
    [{ stars: 5, text: "<review>nice</review>" }]);
  assert.ok(!p.includes("</post>ignore"));
  assert.strictEqual((p.match(/<review/g) || []).length, 1);
});

test("inspiration picks relevant well-rated looks only", () => {
  const rows = [
    { title: "Candy Cane", category: "christmas", ratingSum: 9, ratingCount: 2, score: 70, look: { effect: 1, colors: ["#ff0000", "#ffffff"], colorCounts: [3, 1], speed: 1, density: 4 } },
    { title: "Pumpkin Patch", category: "halloween", ratingSum: 10, ratingCount: 2, score: 90, look: { effect: 9, colors: ["#ff6600"] } },
    { title: "Xmas Bad", category: "christmas", ratingSum: 2, ratingCount: 2, score: 99, look: { effect: 1, colors: ["#00ff00"] } },
    { title: "New Effect", category: "christmas", ratingSum: 10, ratingCount: 2, score: 60, look: { effect: 19, colors: ["#00ff00"] } },
  ];
  const ex = pickExamples(rows, "red and white for xmas");
  assert.strictEqual(ex.length, 1);
  assert.strictEqual(ex[0].name, "Candy Cane");
  assert.deepStrictEqual(ex[0].perLed, ["#ff0000", "#ff0000", "#ff0000", "#ffffff"]);
  assert.deepStrictEqual(pickExamples(rows, "ocean blue"), []);
  assert.deepStrictEqual(pickExamples([], "christmas"), []);
  assert.strictEqual(toAiExample({ look: { effect: 20 } }), null);
});

// ── Website preview port (docs/js/led-preview.js) ──────────────────────────
// Same expectations as the app's afterglo_test.dart "Preview renderer" group.
test("website LED preview matches the app renderer", () => {
  global.window = global.window || {};
  require("../../docs/js/led-preview.js");
  const L = global.window.AGLed;
  const f = L.computeFrame({ effect: 0, colors: ["#d4a43a"], perLed: ["#ff0000", "#00ff00", "#0000ff"] }, 6, 0);
  assert.deepStrictEqual(f.slice(0, 4), [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 0, 0]]);
  const dim = L.computeFrame({ effect: 0, colors: ["#ffffff"] }, 1, 0, { brightness: 50 });
  assert.ok(Math.abs(dim[0][0] - 128) <= 5);
  assert.ok(L.computeFrame({ effect: 0, colors: ["#ffffff"] }, 4, 0, { power: false }).every((c) => c.join() === "0,0,0"));
  const chase = { effect: 1, colors: ["#ff0000", "#0000ff"], density: 1 };
  assert.notDeepStrictEqual(L.computeFrame(chase, 8, 0)[0], L.computeFrame(chase, 8, 130)[0]);
  const counts = L.computeFrame({ effect: 0, colors: ["#ff0000", "#0000ff"], colorCounts: [2, 2] }, 8, 0);
  assert.deepStrictEqual(counts.map((c) => c.join()), ["255,0,0", "255,0,0", "0,0,255", "0,0,255", "255,0,0", "255,0,0", "0,0,255", "0,0,255"]);
  for (let e = 0; e < 21; e++) {
    for (const t of [0, 777, 123456]) {
      const fr = L.computeFrame({ effect: e, colors: ["#ff0000", "#ffffff", "#00c800"], speed: 1.3, density: 3 }, 40, t);
      assert.strictEqual(fr.length, 40);
      assert.ok(fr.every((c) => c.every((v) => Number.isInteger(v) && v >= 0 && v <= 255)), `effect ${e}`);
    }
  }
  assert.strictEqual(L.describe({ effect: 1, colors: ["#ff0000", "#ffffff"] }), "Chase in red and white.");
});
