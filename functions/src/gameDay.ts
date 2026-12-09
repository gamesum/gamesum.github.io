/**
 * GAME DAY. Houses that follow a team show its colours while it plays, flash
 * when it scores, and go back to their own look when the game ends.
 *
 * Source: ESPN's free public scoreboard JSON (no key), one fetch per league
 * per check, shared by every house. The scheduled tick runs every minute but
 * returns after ONE document read unless a check is due: every minute while
 * a followed team is playing or about to, otherwise at most every 30 minutes
 * (or 15 minutes before the next followed game starts).
 *
 * Score flash: football, baseball, hockey and soccer. Not basketball: a
 * basket a minute would keep the house flashing all game.
 *
 * Firestore:
 *   gameDayMeta/state  {nextCheckAt, games{eventKey: {state, scores, startMs}}}
 *   houseFeatures/{id}.gameDay.status  the game the house is showing (houseFeatures.ts)
 */
import * as admin from "firebase-admin";
import { onSchedule } from "firebase-functions/v2/scheduler";

import {
  GameStatus, HouseDoc, Sport, TeamPick, UNLIT, housesFor, settleHouse, wantFor, deviceView,
} from "./houseFeatures";
import { HouseCommand } from "./houseCommands";

export const USER_AGENT = "AFTERGLO-Lighting/1.0 (afterglolighting.org)";

export interface Feed { slug: string; path: string; query?: string; flash: boolean }

export const FEEDS: Record<Sport, Feed[]> = {
  nfl: [{ slug: "nfl", path: "football/nfl", flash: true }],
  nba: [{ slug: "nba", path: "basketball/nba", flash: false }],
  mlb: [{ slug: "mlb", path: "baseball/mlb", flash: true }],
  nhl: [{ slug: "nhl", path: "hockey/nhl", flash: true }],
  mls: [{ slug: "mls", path: "soccer/usa.1", flash: true }],
  nwsl: [{ slug: "nwsl", path: "soccer/usa.nwsl", flash: true }],
  // College covers football (FBS and FCS: the Utah schools are in both) and
  // men's basketball. ESPN team ids are the same in both sports.
  college: [
    { slug: "cfb", path: "football/college-football", query: "groups=80", flash: true },
    { slug: "cfb", path: "football/college-football", query: "groups=81", flash: true },
    { slug: "ncaam", path: "basketball/mens-college-basketball", query: "groups=50&limit=400", flash: false },
  ],
};

export function feedUrl(f: Feed): string {
  return `https://site.api.espn.com/apis/site/v2/sports/${f.path}/scoreboard${f.query ? `?${f.query}` : ""}`;
}

export type GameState = "pre" | "in" | "post";

export interface GameEvent {
  key: string;            // <feed slug>_<ESPN event id>
  state: GameState;
  startMs: number;
  scores: Record<string, number>;   // ESPN team id -> score
  flash: boolean;
}

/** Pure: the games in one scoreboard response. Anything malformed is skipped. */
export function parseScoreboard(feed: Feed, json: unknown): GameEvent[] {
  const events = (json as { events?: unknown[] })?.events;
  if (!Array.isArray(events)) return [];
  const out: GameEvent[] = [];
  for (const e of events as Array<Record<string, any>>) {
    const id = String(e?.id || "");
    if (!/^\d{1,20}$/.test(id)) continue;
    const st = e?.status?.type?.state;
    if (st !== "pre" && st !== "in" && st !== "post") continue;
    const comp = Array.isArray(e?.competitions) ? e.competitions[0] : null;
    const scores: Record<string, number> = {};
    for (const c of (Array.isArray(comp?.competitors) ? comp.competitors : [])) {
      const tid = String(c?.team?.id ?? c?.id ?? "");
      if (!/^\d{1,7}$/.test(tid)) continue;
      const n = Number.parseInt(String(c?.score ?? "0"), 10);
      scores[tid] = Number.isFinite(n) && n >= 0 ? n : 0;
    }
    if (Object.keys(scores).length < 2) continue;
    const startMs = Date.parse(String(e?.date || ""));
    out.push({
      key: `${feed.slug}_${id}`, state: st, startMs: Number.isFinite(startMs) ? startMs : 0,
      scores, flash: feed.flash,
    });
  }
  return out;
}

export interface StoredGame { state: GameState; scores: Record<string, number>; startMs: number }

export type Transition =
  | { type: "start"; eventKey: string }
  | { type: "end"; eventKey: string }
  | { type: "score"; eventKey: string; teamId: string; from: number; to: number };

/**
 * Pure: what happened between two checks. A game first seen already under
 * way counts as started but scores nothing (there is no earlier score to
 * compare). A game that was under way and has dropped off the scoreboard has
 * ended.
 */
export function diffGames(prev: Record<string, StoredGame>, next: GameEvent[]): Transition[] {
  const out: Transition[] = [];
  const seen = new Set<string>();
  for (const g of next) {
    seen.add(g.key);
    const p = prev[g.key];
    if (g.state === "pre") continue;
    if (!p || p.state === "pre") {
      if (g.state === "in") out.push({ type: "start", eventKey: g.key });
      continue;
    }
    if (p.state === "post") continue;
    // p.state === "in"
    for (const [tid, to] of Object.entries(g.scores)) {
      const from = p.scores[tid];
      if (typeof from === "number" && to > from) out.push({ type: "score", eventKey: g.key, teamId: tid, from, to });
    }
    if (g.state === "post") out.push({ type: "end", eventKey: g.key });
  }
  for (const [k, p] of Object.entries(prev)) {
    if (!seen.has(k) && p.state === "in") out.push({ type: "end", eventKey: k });
  }
  return out;
}

/** Pure: the game [team] is playing right now, if any. */
export function liveGameFor(team: TeamPick, games: GameEvent[]): GameEvent | null {
  const slugs = new Set(FEEDS[team.sport].map((f) => f.slug));
  return games.find((g) => g.state === "in" && slugs.has(g.key.split("_")[0]) && team.espnId in g.scores) || null;
}

/** Pure: the status for a house: its first team (in its own order) that is playing. */
export function gameStatusFor(teams: TeamPick[], games: GameEvent[]): GameStatus | null {
  for (const t of teams) {
    const g = liveGameFor(t, games);
    if (g) {
      return {
        key: `game:${g.key}:${t.espnId}`, eventKey: g.key, sport: t.sport, espnId: t.espnId,
        name: t.name, colors: t.colors,
      };
    }
  }
  return null;
}

const MINUTE = 60 * 1000;
export const IDLE_CHECK_MS = 30 * MINUTE;
const SOON_MS = 20 * MINUTE;
const LATE_START_MS = 4 * 60 * MINUTE;

/** Pure: when the next scoreboard check is due, from the followed teams' games. */
export function nextCheckAt(games: GameEvent[], nowMs: number): number {
  const fast = nowMs + 50 * 1000;   // the tick runs every minute
  let next = nowMs + IDLE_CHECK_MS;
  for (const g of games) {
    if (g.state === "in") return fast;
    if (g.state === "pre" && g.startMs) {
      // Inside the start window (or late: delays keep "pre" past the hour).
      if (g.startMs - nowMs <= SOON_MS && nowMs - g.startMs < LATE_START_MS) return fast;
      if (g.startMs > nowMs) next = Math.min(next, g.startMs - 15 * MINUTE);
    }
  }
  return Math.max(fast, next);
}

/** Pure: the score flash for one house this check, if any. */
export function flashFor(
  status: GameStatus | null | undefined, transitions: Transition[], games: GameEvent[],
): HouseCommand | null {
  if (!status) return null;
  const game = games.find((g) => g.key === status.eventKey);
  if (!game || !game.flash) return null;
  const scored = transitions.some((t) =>
    t.type === "score" && t.eventKey === status.eventKey && t.teamId === status.espnId);
  if (!scored) return null;
  const color = status.colors.find((c) => c !== UNLIT) || "#ffffff";
  return { kind: "flash", body: { color, seconds: 15 } };
}

const FLASH_GAP_MS = 90 * 1000;
const MAX_GAME_MS = 8 * 60 * MINUTE;

async function fetchJson(url: string): Promise<unknown | null> {
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { console.warn(`gameDay: ${r.status} from ${url}`); return null; }
    return await r.json();
  } catch (e) {
    console.warn("gameDay: fetch failed", url, String((e as Error)?.message).slice(0, 120));
    return null;
  }
}

/** One check: fetch the scoreboards the followed teams need, update every house. */
export async function runGameDay(nowMs: number): Promise<void> {
  const db = admin.firestore();
  const metaRef = db.collection("gameDayMeta").doc("state");
  const metaSnap = await metaRef.get();
  const meta = (metaSnap.exists ? metaSnap.data() : {}) as { nextCheckAt?: number; games?: Record<string, StoredGame> };
  if ((meta.nextCheckAt || 0) > nowMs) return;

  const houses = await housesFor("gameDay");
  const teams: TeamPick[] = [];
  for (const h of houses.values()) if (h.gameDay?.enabled) teams.push(...(h.gameDay.teams || []));

  // Each feed once, for every house.
  const feeds = new Map<string, Feed>();
  for (const t of teams) for (const f of FEEDS[t.sport]) feeds.set(feedUrl(f), f);
  const fetched = await Promise.all([...feeds.entries()].map(async ([url, f]) => {
    const j = await fetchJson(url);
    return { f, ok: j !== null, games: j === null ? [] : parseScoreboard(f, j) };
  }));
  const results = fetched.map((x) => x.games);
  const followed = new Set(teams.map((t) => t.espnId));
  const byKey = new Map<string, GameEvent>();
  for (const list of results) {
    for (const g of list) if (Object.keys(g.scores).some((id) => followed.has(id))) byKey.set(g.key, g);
  }
  const games = [...byKey.values()];
  // A failed fetch must not read as "every game ended": keep those games as they were.
  const prev = meta.games || {};
  const failedSlugs = new Set(fetched.filter((x) => !x.ok).map((x) => x.f.slug));
  for (const [k, p] of Object.entries(prev)) {
    // ...but never longer than any game lasts.
    if (!byKey.has(k) && failedSlugs.has(k.split("_")[0]) && p.state === "in" &&
        nowMs - p.startMs < MAX_GAME_MS) {
      games.push({ key: k, state: p.state, startMs: p.startMs, scores: p.scores, flash: false });
    }
  }
  const transitions = diffGames(prev, games);

  let busy = false;
  for (const [deviceId, h] of houses) {
    const g = h.gameDay || {};
    const status = g.enabled ? gameStatusFor(g.teams || [], games) : null;
    const flash = g.enabled && g.scoreFlash !== false ? flashFor(status, transitions, games) : null;
    const o = h.override || null;
    const hNext: HouseDoc = { ...h, gameDay: { ...g, status } };
    const want = wantFor(hNext, deviceView(null, nowMs));
    const statusChanged = JSON.stringify(g.status ?? null) !== JSON.stringify(status);
    const needs = statusChanged || !!flash || o?.phase === "restoring" ||
      (want ? !o || o.key !== want.key : !!o);
    if (o?.phase === "restoring") busy = true;
    if (!needs) continue;
    try {
      await settleHouse({
        deviceId, source: "gameday", nowMs,
        patch: (cur) => ({ gameDay: { ...(cur.gameDay || {}), status } }),
        extra: (cur, dev, plan, quiet) => {
          const o2 = plan.override;
          const last = cur.gameDay?.lastFlashAt || 0;
          if (!flash || quiet || dev.lightsOn !== true || plan.commands.length || !o2 ||
              o2.by !== "game" || o2.dismissed || o2.phase || nowMs - last < FLASH_GAP_MS) {
            return { commands: [] };
          }
          return { commands: [flash], patch: { gameDay: { ...(cur.gameDay || {}), lastFlashAt: nowMs } } };
        },
      });
    } catch (e) {
      console.error("gameDay: house failed", deviceId, String((e as Error)?.message).slice(0, 160));
    }
  }

  const stored: Record<string, StoredGame> = {};
  for (const g of games) stored[g.key] = { state: g.state, scores: g.scores, startMs: g.startMs };
  const next = busy ? nowMs + 50 * 1000 : nextCheckAt(games, nowMs);
  await metaRef.set({ nextCheckAt: next, games: stored, checkedAt: nowMs }, { merge: false });
}

export const gameDayTick = onSchedule(
  { schedule: "every 1 minutes", region: "us-central1", memory: "256MiB", timeoutSeconds: 50, maxInstances: 1 },
  async () => { await runGameDay(Date.now()); });
