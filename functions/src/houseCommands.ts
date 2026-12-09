/**
 * Commands that game day and weather queue for a controller, on the remote
 * support path (supportDevices/{deviceId}/commands, collected at check-in).
 *
 * TODO(cloud-control merge): cloud-control writes functions/src/cloudCommands.ts
 * with queueDeviceCommand(mac, cmd). The Firestore shapes below are the shared
 * ones, so switching over is a matter of calling that instead of tx.set here.
 *
 * Two envelopes are used, both already in the shared contract:
 *  - A LOOK (team colours, snow, warning, putting the old look back) uses the
 *    remote-support envelope {method:"POST", path:"/api/v1/presets/apply",
 *    body:"<json>"}. The local /api/v1/state body has no field for a look
 *    (power, brightness, speed, reverse, paused only), and presets/apply is
 *    already on the firmware's allowlist since 1.4.0, so this works on every
 *    controller that checks in today.
 *  - POWER OFF is {type:"state", body:{power:false}} and the score flash is
 *    {type:"flash", body:{color, seconds}}, exactly as in BRIEF_COMMON. Older
 *    firmware / check-in code does not know them and lets them expire.
 *
 * The look and power commands carry different createdAt types, so a power off
 * is only ever queued after the look before it has been handed out (see the
 * "restoring" phase in houseFeatures.ts): their order never depends on sorting.
 */
import * as admin from "firebase-admin";

export type Source = "gameday" | "weather";

export interface LookCommand {
  kind: "look";
  /** The inline pattern (or {id}) body for POST /api/v1/presets/apply. */
  body: Record<string, unknown>;
}
export interface StateCommand { kind: "state"; body: { power?: boolean; brightness?: number } }
export interface FlashCommand { kind: "flash"; body: { color: string; seconds: number } }
export type HouseCommand = LookCommand | StateCommand | FlashCommand;

/** The Firestore document for one command. Pure, for tests. */
export function commandDoc(cmd: HouseCommand, source: Source, nowMs: number): Record<string, unknown> {
  if (cmd.kind === "look") {
    return {
      method: "POST",
      path: "/api/v1/presets/apply",
      body: JSON.stringify(cmd.body),
      status: "queued",
      source,
      note: source === "gameday" ? "Game day" : "Weather",
      createdAt: admin.firestore.Timestamp.fromMillis(nowMs),
      createdBy: `system:${source}`,
    };
  }
  return { type: cmd.kind, body: cmd.body, source, createdAt: nowMs, status: "queued" };
}

/** Queues [cmds] inside [tx]; returns the new command ids in order. */
export function queueInTx(
  tx: admin.firestore.Transaction, deviceId: string, cmds: HouseCommand[], source: Source, nowMs: number,
): string[] {
  const col = admin.firestore().collection("supportDevices").doc(deviceId).collection("commands");
  const ids: string[] = [];
  cmds.forEach((c, i) => {
    const ref = col.doc();
    // +i keeps several commands from one tick in order.
    tx.set(ref, commandDoc(c, source, nowMs + i));
    ids.push(ref.id);
  });
  return ids;
}
