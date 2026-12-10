/**
 * Owner check for the house-feature endpoints (game day, weather), using
 * cloud control's own pairing (cloudCommands.ts: parseOwnerHeader,
 * verifyOwners -> matchOwner):
 *
 *   supportDevices/{deviceId}.owners       {phoneId: sha256 hex of its pairing key},
 *                                          reported by the controller at check-in
 *   supportDevices/{deviceId}.cloudControl true while the owner has it switched on
 *   supportDevices/{deviceId}.cloudFw      the firmware runs typed commands
 *
 * Header: X-AG-Owner: <deviceId>.<key>[,<deviceId>.<key>...], exactly as the
 * app's cloud control sends it. The controller is named by deviceId in the
 * body or query; with a single pair in the header that pair's controller is used.
 */
import * as admin from "firebase-admin";

import { OwnerPair, parseOwnerHeader, verifyOwners } from "./cloudCommands";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planAllows } = require("./cloudPlanCheck");

export const DEVICE_ID = /^[0-9a-f]{12}$/;

export interface OwnerCheck {
  deviceId: string;
  /** The paired phone's id (16 hex). Never a name. */
  phone: string;
  device: admin.firestore.DocumentData;
}

/** Minimal request shape, so tests can pass a plain object. */
export interface OwnerRequest {
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, unknown>;
}

/**
 * True when cloud control is on for this controller and its firmware runs
 * typed commands, so game day and weather may queue looks for it. Remote
 * support being off does not matter: typed lighting commands do not need it.
 */
export function cloudControlEnabled(device: admin.firestore.DocumentData | undefined | null): boolean {
  if (!device) return false;
  if (device.blocked === true || device.optedOut === true) return false;
  // At least one phone still paired (as smartHome/core.verifyAccess requires):
  // after "Remove all phones" the old settings must not keep driving the lights.
  const owners = device.owners;
  if (!owners || typeof owners !== "object" || !Object.keys(owners).length) return false;
  // Control from anywhere plan: game day and weather are cloud features
  // (inert until CLOUD_PLAN_ENFORCED=true; see cloudPlanCheck.js).
  return device.cloudControl === true && device.cloudFw === true && planAllows(device);
}

/** The deviceId (12 lowercase hex, the MAC without colons) the request names. */
export function requestedDeviceId(req: OwnerRequest): string | null {
  const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const raw = String(b.deviceId ?? req.query?.deviceId ?? req.headers["x-ag-mac"] ?? "")
    .replace(/:/g, "").toLowerCase();
  return DEVICE_ID.test(raw) ? raw : null;
}

/** Pure: the header pair the request is about, or null. */
export function pickPair(req: OwnerRequest): OwnerPair | null {
  const pairs = parseOwnerHeader(req.headers["x-ag-owner"]);
  const want = requestedDeviceId(req);
  if (want) return pairs.find((p) => p.id === want) || null;
  return pairs.length === 1 ? pairs[0] : null;
}

/**
 * Null unless the X-AG-Owner header holds a key currently paired with the
 * named controller AND cloud control is on for it (with typed-command firmware).
 */
export async function verifyOwner(req: OwnerRequest): Promise<OwnerCheck | null> {
  const pair = pickPair(req);
  if (!pair) return null;
  const [v] = await verifyOwners([pair]);
  if (!v || !cloudControlEnabled(v.d)) return null;
  return { deviceId: v.id, phone: v.phone, device: v.d };
}
