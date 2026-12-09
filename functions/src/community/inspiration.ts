/**
 * Top-scored community looks as few-shot inspiration for the AI pattern
 * generator (aiPattern.js). Only looks whose words overlap the request are
 * used, at most three, and only well-rated ones. Returns "" when there is
 * nothing relevant — including when the collection is empty or Firestore is
 * slow — so aiPattern behaves exactly as before.
 */
import { ITEMS, db } from "./store";
import { fold } from "./filter";

const CACHE_MS = 10 * 60 * 1000;
const POOL = 200;
const MIN_RATINGS = 2;
const MIN_AVG = 3.8;
const MAX_EXAMPLES = 3;
const AI_EFFECTS = 17;   // aiPattern's EFFECT_NAMES (0..16)

let pool: { at: number; rows: any[] } = { at: 0, rows: [] };

const SYNONYMS: Record<string, string[]> = {
  christmas: ["xmas", "holiday", "santa", "noel", "yule", "candy", "cane", "winter"],
  halloween: ["spooky", "pumpkin", "haunted", "witch", "ghost", "scary", "october"],
  patriotic: ["july", "4th", "fourth", "flag", "usa", "america", "memorial", "veterans", "independence"],
  holidays: ["easter", "valentine", "valentines", "thanksgiving", "hanukkah", "st", "patrick", "patricks", "new", "year", "diwali"],
  sports: ["team", "game", "football", "basketball", "hockey", "baseball", "soccer"],
  party: ["dance", "rave", "disco", "birthday", "celebration"],
  everyday: ["warm", "white", "accent", "evening", "calm", "cozy"],
};

const STOP = new Set(["the", "and", "with", "for", "lights", "light", "look", "looks", "colors", "colours", "color", "colour", "my", "a", "an", "of", "on", "in", "to", "some", "make", "like"]);

export function wordsOf(s: string): string[] {
  return fold(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !STOP.has(w));
}

/** Map a stored look (LightPattern JSON) onto aiPattern's reply schema. */
export function toAiExample(it: any): any | null {
  const look = it.look || {};
  const effect = Number(look.effect);
  if (!Number.isInteger(effect) || effect < 0 || effect >= AI_EFFECTS) return null;
  const colors = (Array.isArray(look.colors) ? look.colors : []).slice(0, 8);
  let perLed: string[] = Array.isArray(look.perLed) ? look.perLed : [];
  if (!perLed.length && Array.isArray(look.colorCounts) && look.colorCounts.length) {
    perLed = [];
    colors.forEach((c: string, i: number) => {
      for (let k = 0; k < (Number(look.colorCounts[i]) || 1) && perLed.length < 60; k++) perLed.push(c);
    });
  }
  const out: any = {
    name: String(it.title || look.name || "").slice(0, 20),
    description: String(it.description || "").slice(0, 40),
    effect,
    colors,
    speed: Number(look.speed) || 1,
    density: Number(look.density) || 4,
  };
  if (perLed.length && perLed.length <= 60) out.perLed = perLed;
  return out;
}

/** Pick relevant examples from a pool. Pure; unit tested. */
export function pickExamples(rows: any[], prompt: string): any[] {
  const want = new Set(wordsOf(prompt));
  if (!want.size) return [];
  for (const [cat, syn] of Object.entries(SYNONYMS)) {
    if (want.has(cat) || syn.some((s) => want.has(s))) { want.add(cat); syn.forEach((s) => want.add(s)); }
  }
  const scored: { row: any; hits: number }[] = [];
  for (const r of rows) {
    if ((Number(r.ratingCount) || 0) < MIN_RATINGS) continue;
    if ((Number(r.ratingSum) || 0) / (Number(r.ratingCount) || 1) < MIN_AVG) continue;
    const words = new Set([...wordsOf(r.title || ""), ...wordsOf(r.description || ""), r.category]);
    let hits = 0;
    for (const w of words) if (want.has(w)) hits++;
    if (hits) scored.push({ row: r, hits });
  }
  scored.sort((a, b) => b.hits - a.hits || (Number(b.row.score) || 0) - (Number(a.row.score) || 0));
  const out: any[] = [];
  for (const s of scored) {
    const ex = toAiExample(s.row);
    if (ex) out.push(ex);
    if (out.length >= MAX_EXAMPLES) break;
  }
  return out;
}

async function loadPool(): Promise<any[]> {
  if (Date.now() - pool.at < CACHE_MS) return pool.rows;
  const snap = await db().collection(ITEMS).where("status", "==", "live")
    .orderBy("score", "desc").limit(POOL).get();
  pool = { at: Date.now(), rows: snap.docs.map((s) => s.data()).filter((d) => d.kind !== "sequence") };
  return pool.rows;
}

/**
 * System-prompt addition for aiPattern, or "" when there is nothing useful.
 * Never throws and never waits more than ~1.5 s.
 */
export async function inspirationFor(prompt: string): Promise<string> {
  try {
    const rows = await Promise.race([
      loadPool(),
      new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 1500)),
    ]);
    const ex = pickExamples(rows, prompt);
    if (!ex.length) return "";
    return "\n\nHighly rated looks from the AFTERGLO community for similar requests. Use them only as inspiration for palette, effect and speed; make your own design and name:\n"
      + ex.map((e) => JSON.stringify(e)).join("\n");
  } catch (_) {
    return "";
  }
}
