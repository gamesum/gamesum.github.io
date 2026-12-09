/**
 * Smart home core: OAuth codes and tokens for Alexa / Google account linking,
 * and the light model both platforms share. No secrets in this file: client
 * secrets are checked in ./index.ts, which passes the verified client id here.
 *
 * TOKENS. Every token is "<grantId>.<random 32 bytes, base64url>". Only the
 * SHA-256 of the random part is stored, in smartHomeGrants/{grantId}, so a
 * copy of the database does not give working tokens. Access tokens last one
 * hour; refresh tokens until the link is removed. A grant covers a list of
 * controllers at the pairing epoch they had when it was made: a controller
 * whose epoch has moved on ("Remove all phones", cloud control off) silently
 * drops out of every grant.
 */
import * as admin from "firebase-admin";
import * as crypto from "crypto";
import { DeviceEpoch, sha256 } from "./links";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planAllows } = require("../cloudPlanCheck");

const db = () => admin.firestore();

export const ACCESS_TTL_S = 3600;
export const AUTH_CODE_TTL_MS = 5 * 60 * 1000;
export type Platform = "alexa" | "google";

// Our own OAuth client ids (not secret). Shane enters these, and the matching
// secrets, in the Alexa and Google consoles (tools/smart-home/SETUP.md).
export const CLIENTS: Record<string, Platform> = {
  "afterglo-alexa": "alexa",
  "afterglo-google": "google",
};

/** Redirect URIs the codes may go to: Amazon's and Google's only. */
export function redirectAllowed(platform: Platform, uri: string): boolean {
  if (platform === "alexa") {
    return /^https:\/\/(pitangui\.amazon\.com|layla\.amazon\.com|alexa\.amazon\.co\.jp)\/api\/skill\/link\/[A-Z0-9]{6,32}$/.test(uri);
  }
  return /^https:\/\/oauth-redirect(-sandbox)?\.googleusercontent\.com\/r\/[a-z0-9-]{4,40}$/.test(uri);
}

function rand(): string {
  return crypto.randomBytes(32).toString("base64url");
}

function sameHex(a: unknown, b: string): boolean {
  if (typeof a !== "string" || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

// ── OAuth ─────────────────────────────────────────────────────────────────────
export async function issueAuthCode(devices: DeviceEpoch[], clientId: string, redirectUri: string): Promise<string> {
  const code = rand();
  const now = Date.now();
  await db().collection("smartHomeAuthCodes").doc(sha256("ag-auth:" + code)).set({
    devices, clientId, redirectUri, used: false,
    expiresAtMs: now + AUTH_CODE_TTL_MS,
    expireAt: admin.firestore.Timestamp.fromMillis(now + 24 * 3600 * 1000),
  });
  return code;
}

export type TokenReply = { token_type: "Bearer"; access_token: string; refresh_token?: string; expires_in: number };

/** authorization_code grant. Null = invalid_grant. */
export async function exchangeAuthCode(code: string, clientId: string, redirectUri: string): Promise<TokenReply | null> {
  if (!code || code.length > 64) return null;
  const ref = db().collection("smartHomeAuthCodes").doc(sha256("ag-auth:" + code));
  const devices = await db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : null;
    if (!d || d.used === true || Date.now() > d.expiresAtMs) return null;
    if (d.clientId !== clientId || d.redirectUri !== redirectUri) return null;
    tx.update(ref, { used: true });
    return d.devices as DeviceEpoch[];
  });
  if (!devices || !devices.length) return null;
  const grantId = crypto.randomBytes(16).toString("hex");
  const access = rand();
  const refresh = rand();
  const now = Date.now();
  await db().collection("smartHomeGrants").doc(grantId).set({
    platform: CLIENTS[clientId],
    clientId,
    deviceIds: devices.map((x) => x.id),
    epochs: Object.fromEntries(devices.map((x) => [x.id, x.epoch])),
    accessHash: sha256(access),
    accessExpMs: now + ACCESS_TTL_S * 1000,
    refreshHash: sha256(refresh),
    createdAtMs: now,
    lastUsedMs: now,
    revoked: false,
  });
  return {
    token_type: "Bearer",
    access_token: `${grantId}.${access}`,
    refresh_token: `${grantId}.${refresh}`,
    expires_in: ACCESS_TTL_S,
  };
}

function splitToken(t: unknown): { grantId: string; secret: string } | null {
  const m = /^([0-9a-f]{32})\.([A-Za-z0-9_-]{43})$/.exec(String(t || ""));
  return m ? { grantId: m[1], secret: m[2] } : null;
}

/** refresh_token grant. The refresh token itself stays the same. */
export async function refreshAccess(refreshToken: string, clientId: string): Promise<TokenReply | null> {
  const p = splitToken(refreshToken);
  if (!p) return null;
  const ref = db().collection("smartHomeGrants").doc(p.grantId);
  const snap = await ref.get();
  const g = snap.exists ? snap.data() : null;
  if (!g || g.revoked === true || g.clientId !== clientId || !sameHex(g.refreshHash, sha256(p.secret))) return null;
  const access = rand();
  await ref.update({ accessHash: sha256(access), accessExpMs: Date.now() + ACCESS_TTL_S * 1000 });
  return { token_type: "Bearer", access_token: `${p.grantId}.${access}`, expires_in: ACCESS_TTL_S };
}

export type LinkedDevice = { id: string; d: FirebaseFirestore.DocumentData };
export type Grant = { grantId: string; platform: Platform; devices: LinkedDevice[] };

/** The grant behind an access token, with the controllers still covered.
 *  "expired" lets the platform refresh; null = not valid at all. */
export async function verifyAccess(token: unknown): Promise<Grant | "expired" | null> {
  const p = splitToken(token);
  if (!p) return null;
  const ref = db().collection("smartHomeGrants").doc(p.grantId);
  const snap = await ref.get();
  const g = snap.exists ? snap.data() : null;
  if (!g || g.revoked === true || !sameHex(g.accessHash, sha256(p.secret))) return null;
  if (Date.now() > g.accessExpMs) return "expired";
  const devices: LinkedDevice[] = [];
  for (const id of (g.deviceIds || []) as string[]) {
    const ds = await db().collection("supportDevices").doc(id).get();
    const d = ds.exists ? ds.data() : null;
    if (!d || d.blocked === true || d.cloudControl !== true) continue;
    if (!d.owners || !Object.keys(d.owners).length) continue;
    // Control from anywhere plan (inert until CLOUD_PLAN_ENFORCED=true).
    if (!planAllows(d)) continue;
    if ((Number(d.pairEpoch) || 0) !== Number(g.epochs?.[id] ?? -1)) continue;
    devices.push({ id, d });
  }
  if (Date.now() - (g.lastUsedMs || 0) > 3600_000) await ref.update({ lastUsedMs: Date.now() });
  return { grantId: p.grantId, platform: g.platform === "google" ? "google" : "alexa", devices };
}

export async function revokeGrant(grantId: string, by: string): Promise<void> {
  if (!/^[0-9a-f]{32}$/.test(grantId)) return;
  await db().collection("smartHomeGrants").doc(grantId).set(
    { revoked: true, revokedAtMs: Date.now(), revokedBy: by }, { merge: true });
}

export function grantIdOf(token: unknown): string | null {
  const p = splitToken(token);
  return p ? p.grantId : null;
}

// ── The light model ───────────────────────────────────────────────────────────
// Approved colours (the app's kLedPalette): [screen] is what a person means by
// the colour, [led] is what the lights are sent. Dim white and the darkest
// tones are left out: a voice request for a colour wants it at full strength.
export const PALETTE: { name: string; led: string; screen: string }[] = [
  { name: "Red", led: "#ff0000", screen: "#ff0000" },
  { name: "Orange-red", led: "#ff2200", screen: "#ff4500" },
  { name: "Orange", led: "#ff4000", screen: "#ff8000" },
  { name: "Gold", led: "#ffa400", screen: "#ffd700" },
  { name: "Yellow", led: "#ffc800", screen: "#ffe100" },
  { name: "Lime", led: "#64ff00", screen: "#64ff00" },
  { name: "Green", led: "#00c800", screen: "#00c800" },
  { name: "Mint", led: "#00ff1c", screen: "#3cffa0" },
  { name: "Teal", led: "#00b4a0", screen: "#00b4a0" },
  { name: "Cyan", led: "#19c8d8", screen: "#19c8d8" },
  { name: "Sky blue", led: "#0080ff", screen: "#0080ff" },
  { name: "Blue", led: "#0028ff", screen: "#0028ff" },
  { name: "Purple", led: "#8000ff", screen: "#8000ff" },
  { name: "Violet", led: "#4b0082", screen: "#4b0082" },
  { name: "Magenta", led: "#ff00ff", screen: "#ff00ff" },
  { name: "Pink", led: "#ff1478", screen: "#ff1478" },
  { name: "Hot pink", led: "#ff0050", screen: "#ff0050" },
  { name: "Bright white", led: "#ffffff", screen: "#ffffff" },
  { name: "Warm white", led: "#ffdca3", screen: "#ffdca3" },
];

function hexToRgb(h: string): [number, number, number] {
  const v = parseInt(h.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255;
  const d = mx - mn;
  let h = 0;
  if (d > 0) {
    const R = r / 255, G = g / 255, B = b / 255;
    if (mx === R) h = 60 * (((G - B) / d) % 6);
    else if (mx === G) h = 60 * ((B - R) / d + 2);
    else h = 60 * ((R - G) / d + 4);
  }
  if (h < 0) h += 360;
  return [h, mx === 0 ? 0 : d / mx, mx];
}

export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** The approved colour nearest what was asked for (by hue for colours, warm or
 *  bright white for pale requests). */
export function snapToPalette(r: number, g: number, b: number): { name: string; led: string; screen: string } {
  const [h, s] = rgbToHsv(r, g, b);
  const warm = PALETTE.find((p) => p.name === "Warm white")!;
  const white = PALETTE.find((p) => p.name === "Bright white")!;
  if (s < 0.25) return s > 0.08 && h >= 15 && h <= 60 ? warm : white;
  let best = PALETTE[0];
  let bestD = Infinity;
  for (const p of PALETTE) {
    const [ph, ps] = rgbToHsv(...hexToRgb(p.screen));
    if (ps < 0.25) continue;
    let dh = Math.abs(ph - h);
    if (dh > 180) dh = 360 - dh;
    const d = dh + Math.abs(ps - s) * 30;
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

/** A solid look in one approved colour, as the controller's preset body. */
export function colorLook(p: { name: string; led: string }): Record<string, unknown> {
  return {
    id: "color-" + p.name.toLowerCase().replace(/[^a-z]+/g, "-"),
    name: p.name, category: "custom", effect: 0, speed: 1, density: 4, colors: [p.led],
  };
}

/** Voice looks: built-in firmware presets (lib/agcore/agcore.cpp buildCurated),
 *  applied by id, with the names people say. Keep ids in step with the firmware. */
export const LOOKS: { id: string; names: string[] }[] = [
  { id: "warm-white", names: ["Warm White", "White", "Normal"] },
  { id: "bright-white", names: ["Bright White", "Cool White"] },
  { id: "classic", names: ["Christmas", "Classic Christmas"] },
  { id: "candy-cane", names: ["Candy Cane"] },
  { id: "icicle", names: ["Icicle", "Snow"] },
  { id: "christmas-fade", names: ["Christmas Fade"] },
  { id: "hanukkah", names: ["Hanukkah"] },
  { id: "new-year", names: ["New Year", "New Years"] },
  { id: "valentine", names: ["Valentine", "Valentines"] },
  { id: "st-patrick", names: ["Saint Patrick", "St Patrick", "Saint Patricks"] },
  { id: "easter", names: ["Easter"] },
  { id: "patriot", names: ["Fourth of July", "Patriot", "Independence Day"] },
  { id: "halloween", names: ["Halloween"] },
  { id: "thanksgiving", names: ["Thanksgiving"] },
  { id: "birthday", names: ["Birthday", "Party"] },
  { id: "golden-glow", names: ["Golden Glow", "Gold"] },
  { id: "ocean", names: ["Ocean"] },
  { id: "aurora", names: ["Aurora", "Rainbow"] },
];

export function lookById(id: unknown) {
  return LOOKS.find((l) => l.id === id) || null;
}

/** The controller's last reported state, in the shape both platforms use. */
export function lightState(d: FirebaseFirestore.DocumentData): { on: boolean; brightness: number; lookId: string | null; color: string | null } {
  let st: Record<string, unknown> = {};
  try { st = JSON.parse(String(d.snapshot?.state || "{}")) || {}; } catch (_) { st = {}; }
  const activeId = typeof st.activeId === "string" ? st.activeId : "";
  const pal = activeId.startsWith("color-")
    ? PALETTE.find((p) => "color-" + p.name.toLowerCase().replace(/[^a-z]+/g, "-") === activeId) || null
    : null;
  return {
    on: st.power === true,
    brightness: Number.isFinite(Number(st.brightness)) ? Math.max(0, Math.min(100, Number(st.brightness))) : 100,
    lookId: lookById(activeId) ? activeId : null,
    color: pal ? pal.screen : null,
  };
}
