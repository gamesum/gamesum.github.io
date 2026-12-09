/**
 * Alexa / Google Home account linking: the parts with NO secrets, used by the
 * app endpoints in cloudCommands.ts (link code, list, remove) and by the
 * authorize step in ./index.ts.
 *
 * There are no customer accounts. Linking works like this:
 *   1. In the app (paired with the controller, see cloudCommands.ts), the
 *      customer taps "Get link code". The server makes a 6-character code,
 *      valid 10 minutes, single use, for every controller that phone holds a
 *      valid pairing key for. Only the code's SHA-256 is stored.
 *   2. Alexa / Google opens afterglolighting.org/link.html; the customer types
 *      the code; the server swaps it for an OAuth authorization code bound to
 *      that client and redirect URI (./core.ts), then for tokens.
 *   3. A link (an OAuth "grant") covers those controllers at their current
 *      pairing epoch. "Remove all phones" or turning cloud control off on the
 *      controller changes the epoch, which ends every link for it. The app can
 *      also remove one link (Remove), as can the customer in Alexa / Google.
 *
 * Enabled only when the functions environment has AG_SMART_HOME=1 (see
 * tools/smart-home/SETUP.md); until then the app does not show the card.
 */
import * as admin from "firebase-admin";
import * as crypto from "crypto";

const db = () => admin.firestore();

export const LINK_CODE_TTL_MS = 10 * 60 * 1000;
// No 0/O, 1/I/L: read aloud and typed by people of every age.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const LINK_CODE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;

export type DeviceEpoch = { id: string; epoch: number };

export function smartHomeEnabled(): boolean {
  return process.env.AG_SMART_HOME === "1";
}

export function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

export function newLinkCode(): string {
  let out = "";
  while (out.length < 6) {
    const b = crypto.randomBytes(1)[0];
    // Rejection sampling: no modulo bias.
    if (b < 256 - (256 % ALPHABET.length)) out += ALPHABET[b % ALPHABET.length];
  }
  return out;
}

/** "ab3-k9q" / "AB3K9Q " -> "AB3K9Q", or "" if it cannot be a code. */
export function normalizeLinkCode(s: unknown): string {
  const c = String(s || "").toUpperCase().replace(/[\s-]/g, "");
  return LINK_CODE.test(c) ? c : "";
}

export async function createLinkCode(devices: DeviceEpoch[]): Promise<{ code: string; expiresInS: number }> {
  const code = newLinkCode();
  const now = Date.now();
  await db().collection("smartHomeLinkCodes").doc(sha256("ag-link:" + code)).set({
    devices: devices.slice(0, 8),
    createdAtMs: now,
    expiresAtMs: now + LINK_CODE_TTL_MS,
    used: false,
    // Firestore TTL policy on smartHomeLinkCodes.expireAt deletes it later.
    expireAt: admin.firestore.Timestamp.fromMillis(now + 24 * 3600 * 1000),
  });
  return { code, expiresInS: LINK_CODE_TTL_MS / 1000 };
}

/** Use a link code once. The controllers it covers, or null. */
export async function consumeLinkCode(raw: unknown): Promise<DeviceEpoch[] | null> {
  const code = normalizeLinkCode(raw);
  if (!code) return null;
  const ref = db().collection("smartHomeLinkCodes").doc(sha256("ag-link:" + code));
  return db().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : null;
    if (!d || d.used === true || Date.now() > d.expiresAtMs) return null;
    tx.update(ref, { used: true, usedAtMs: Date.now() });
    return Array.isArray(d.devices) ? (d.devices as DeviceEpoch[]) : [];
  });
}

export async function listLinks(ids: string[]) {
  if (!ids.length) return [];
  const snap = await db().collection("smartHomeGrants")
    .where("deviceIds", "array-contains-any", ids.slice(0, 10)).limit(50).get();
  return snap.docs
    .filter((g) => g.data().revoked !== true)
    .map((g) => ({
      link: g.id,
      platform: g.data().platform === "google" ? "google" : "alexa",
      createdAtMs: g.data().createdAtMs || null,
      lastUsedMs: g.data().lastUsedMs || null,
    }));
}

/** Revoke one link, if it covers one of [ids] (the caller's controllers). */
export async function revokeLink(grantId: string, ids: string[]): Promise<boolean> {
  if (!/^[0-9a-f]{32}$/.test(grantId)) return false;
  const ref = db().collection("smartHomeGrants").doc(grantId);
  const snap = await ref.get();
  const d = snap.exists ? snap.data() : null;
  if (!d || !Array.isArray(d.deviceIds) || !d.deviceIds.some((x: string) => ids.includes(x))) return false;
  await ref.update({ revoked: true, revokedAtMs: Date.now(), revokedBy: "app" });
  return true;
}
