/**
 * Commands that game day and weather queue for a controller. They are cloud
 * control's typed lighting commands, queued with its queueDeviceCommand
 * (cloudCommands.ts / deviceSupport.js), so they ride the fast channel when
 * the controller is on it and the check-in otherwise:
 *
 *  - a LOOK (team colours, snow, warning, putting the old look back):
 *    {type:"preset", body:<presets/apply body: {id} or a full spec>}
 *  - POWER OFF: {type:"state", body:{power:false}}
 *  - the score FLASH: {type:"flash", body:{color, seconds}}
 *
 * Typed commands run when cloud control is on even if remote support is off,
 * and only on firmware that reports cloudFw; the planner sends nothing to a
 * controller without both (houseAuth.cloudControlEnabled).
 *
 * Order: every typed command carries createdAtMs and is handed out oldest
 * first, and the controller runs one reply's commands in order. Commands
 * queued together get nowMs, nowMs+1, ... so "put the old look back, then
 * power off" arrives in that order.
 */
import * as admin from "firebase-admin";

import { queueDeviceCommand } from "./cloudCommands";

export type Source = "gameday" | "weather";

export interface PresetCommand { type: "preset"; body: Record<string, unknown> }
export interface StateCommand { type: "state"; body: { power?: boolean; brightness?: number } }
export interface FlashCommand { type: "flash"; body: { color: string; seconds: number } }
export type HouseCommand = PresetCommand | StateCommand | FlashCommand;

/** How long each command may wait for the controller before it is dropped. */
export function ttlFor(cmd: HouseCommand): number {
  // A score flash is pointless minutes later; looks and power off may wait
  // out a short outage (the server's maximum is an hour).
  return cmd.type === "flash" ? 2 * 60 * 1000 : 60 * 60 * 1000;
}

/** Queues [cmds] inside [tx] (all reads done), in order; returns their ids. */
export async function queueInTx(
  tx: admin.firestore.Transaction, deviceId: string, cmds: HouseCommand[], source: Source, nowMs: number,
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < cmds.length; i++) {
    const c = cmds[i];
    ids.push(await queueDeviceCommand(deviceId,
      { type: c.type, body: c.body, source, ttlMs: ttlFor(c) }, { tx, nowMs: nowMs + i }));
  }
  return ids;
}
