/**
 * Google Home cloud-to-cloud fulfillment: SYNC, QUERY, EXECUTE, DISCONNECT.
 * Each linked controller is one LIGHT with OnOff, Brightness, ColorSetting
 * (RGB, snapped to the approved palette) and Modes ("look": Christmas,
 * Halloween, ... — "Hey Google, set the roofline look to Christmas").
 *
 * Commands ride the same fast channel as the app (cloudCommands.sendAndWait),
 * so the controller's own allowlist still decides what runs.
 */
import { sendAndWait, fastLive } from "../cloudCommands";
import { Grant, LOOKS, colorLook, lightState, lookById, revokeGrant, snapToPalette } from "./core";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function deviceName(d: Json): string {
  return (typeof d.name === "string" && d.name.trim()) || "Roofline lights";
}

export function syncDevices(grant: Grant): Json[] {
  return grant.devices.map(({ id, d }) => ({
    id,
    type: "action.devices.types.LIGHT",
    traits: [
      "action.devices.traits.OnOff",
      "action.devices.traits.Brightness",
      "action.devices.traits.ColorSetting",
      "action.devices.traits.Modes",
    ],
    name: { defaultNames: ["AFTERGLO lights"], name: deviceName(d), nicknames: [deviceName(d), "roofline"] },
    willReportState: false,
    attributes: {
      colorModel: "rgb",
      availableModes: [{
        name: "look",
        name_values: [{ name_synonym: ["look", "preset", "pattern", "scene", "theme"], lang: "en" }],
        settings: LOOKS.map((l) => ({
          setting_name: l.id,
          setting_values: [{ setting_synonym: l.names, lang: "en" }],
        })),
        ordered: false,
      }],
    },
    deviceInfo: { manufacturer: "AFTERGLO", model: "Lighting controller", swVersion: String(d.fw || "") },
  }));
}

function queryState(d: Json): Json {
  if (!fastLive(d)) return { online: false, status: "OFFLINE" };
  const s = lightState(d);
  const out: Json = { online: true, status: "SUCCESS", on: s.on, brightness: s.brightness };
  if (s.color) out.color = { spectrumRgb: parseInt(s.color.slice(1), 16) };
  if (s.lookId) out.currentModeSettings = { look: s.lookId };
  return out;
}

/** One EXECUTE command -> the typed commands to send, or an error code. */
export function translateExecution(ex: Json): { type: "state" | "preset"; body: Json }[] | string {
  const p = ex.params || {};
  switch (ex.command) {
    case "action.devices.commands.OnOff":
      if (typeof p.on !== "boolean") return "functionNotSupported";
      return [{ type: "state", body: { power: p.on } }];
    case "action.devices.commands.BrightnessAbsolute": {
      const b = Math.round(Number(p.brightness));
      if (!Number.isFinite(b)) return "valueOutOfRange";
      if (b <= 0) return [{ type: "state", body: { power: false } }];
      return [{ type: "state", body: { power: true, brightness: Math.min(100, b) } }];
    }
    case "action.devices.commands.ColorAbsolute": {
      const rgb = Number(p.color?.spectrumRGB ?? p.color?.spectrumRgb);
      if (!Number.isInteger(rgb) || rgb < 0 || rgb > 0xffffff) return "functionNotSupported";
      const pal = snapToPalette((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255);
      return [{ type: "preset", body: colorLook(pal) }];
    }
    case "action.devices.commands.SetModes": {
      const look = lookById(p.updateModeSettings?.look);
      if (!look) return "valueOutOfRange";
      return [{ type: "preset", body: { id: look.id } }];
    }
    default:
      return "functionNotSupported";
  }
}

export async function handleGoogle(body: Json, grant: Grant): Promise<Json> {
  const requestId = String(body.requestId || "");
  const input = Array.isArray(body.inputs) ? body.inputs[0] || {} : {};
  const intent = String(input.intent || "");
  const byId = new Map(grant.devices.map((x) => [x.id, x.d]));

  if (intent === "action.devices.SYNC") {
    return { requestId, payload: { agentUserId: grant.grantId, devices: syncDevices(grant) } };
  }
  if (intent === "action.devices.QUERY") {
    const devices: Json = {};
    for (const dv of (input.payload?.devices || []) as Json[]) {
      const d = byId.get(String(dv.id));
      devices[String(dv.id)] = d ? queryState(d) : { online: false, status: "ERROR", errorCode: "deviceNotFound" };
    }
    return { requestId, payload: { devices } };
  }
  if (intent === "action.devices.EXECUTE") {
    const results: Json[] = [];
    for (const cmd of (input.payload?.commands || []) as Json[]) {
      const ids = ((cmd.devices || []) as Json[]).map((x) => String(x.id)).slice(0, 8);
      for (const ex of ((cmd.execution || []) as Json[]).slice(0, 4)) {
        const plan = translateExecution(ex);
        await Promise.all(ids.map(async (id) => {
          const d = byId.get(id);
          if (!d) { results.push({ ids: [id], status: "ERROR", errorCode: "deviceNotFound" }); return; }
          if (typeof plan === "string") { results.push({ ids: [id], status: "ERROR", errorCode: plan }); return; }
          if (!fastLive(d)) { results.push({ ids: [id], status: "OFFLINE", errorCode: "deviceOffline" }); return; }
          let last: Json | null = null;
          for (const step of plan) {
            const r = await sendAndWait(id, step.type, step.body, "google", grant.grantId, 7000);
            if (r.status !== "done") {
              results.push({ ids: [id], status: "ERROR", errorCode: r.status === "timeout" ? "deviceOffline" : "hardError" });
              return;
            }
            last = (r.state as Json) || last;
          }
          const st = last ? { ...d, snapshot: { state: JSON.stringify(last) } } : d;
          const states = queryState({ ...st, waitAtMs: Date.now() });
          delete states.status;
          results.push({ ids: [id], status: "SUCCESS", states });
        }));
      }
    }
    return { requestId, payload: { commands: results } };
  }
  if (intent === "action.devices.DISCONNECT") {
    await revokeGrant(grant.grantId, "google");
    return {};
  }
  return { requestId, payload: { errorCode: "notSupported" } };
}
