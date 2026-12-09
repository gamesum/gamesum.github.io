/**
 * Thin owner check for the house-feature endpoints (game day, weather).
 *
 * TODO(cloud-control merge): replace the body of verifyOwner() and
 * cloudControlEnabled() with the cloud-control branch's own verification of
 * the X-AG-Owner pairing key. Until that branch is merged nothing here can
 * succeed in production, because no controller record carries
 * `cloudControl: true` or an `ownerKeyHash` yet: every endpoint and both
 * scheduled ticks stay inert.
 *
 * Assumed shape (to be confirmed against cloud-control on merge):
 *   supportDevices/{deviceId}.ownerKeyHash  sha256 hex of the pairing key
 *   supportDevices/{deviceId}.cloudControl  true once the owner switched it on
 */
import * as admin from "firebase-admin";
import * as crypto from "crypto";

export const DEVICE_ID = /^[0-9a-f]{12}$/;
const OWNER_KEY = /^[A-Za-z0-9_-]{16,128}$/;

export interface OwnerCheck {
  deviceId: string;
  device: admin.firestore.DocumentData;
}

/** Minimal request shape, so tests can pass a plain object. */
export interface OwnerRequest {
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, unknown>;
}

function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function sameHex(a: unknown, b: string): boolean {
  if (typeof a !== "string" || a.length !== b.length || !/^[0-9a-f]+$/.test(a)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** True when the owner has cloud control switched on for this controller,
 *  and remote check-ins are not switched off or blocked. */
export function cloudControlEnabled(device: admin.firestore.DocumentData | undefined | null): boolean {
  if (!device) return false;
  if (device.optedOut === true || device.blocked === true) return false;
  return device.cloudControl === true;
}

/** The deviceId (12 lowercase hex, the MAC without colons) the request names. */
export function requestedDeviceId(req: OwnerRequest): string | null {
  const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const raw = String(b.deviceId ?? req.query?.deviceId ?? req.headers["x-ag-mac"] ?? "")
    .replace(/:/g, "").toLowerCase();
  return DEVICE_ID.test(raw) ? raw : null;
}

/**
 * Null unless the X-AG-Owner header holds the pairing key for the named
 * controller AND cloud control is on for it.
 */
export async function verifyOwner(req: OwnerRequest): Promise<OwnerCheck | null> {
  const key = String(req.headers["x-ag-owner"] || "");
  const deviceId = requestedDeviceId(req);
  if (!deviceId || !OWNER_KEY.test(key)) return null;
  const snap = await admin.firestore().collection("supportDevices").doc(deviceId).get();
  const d = snap.exists ? snap.data() : undefined;
  if (!d || !sameHex(d.ownerKeyHash, sha256Hex(key))) return null;
  if (!cloudControlEnabled(d)) return null;
  return { deviceId, device: d };
}
