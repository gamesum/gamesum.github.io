"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.commandDoc = commandDoc;
exports.queueInTx = queueInTx;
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
const admin = __importStar(require("firebase-admin"));
/** The Firestore document for one command. Pure, for tests. */
function commandDoc(cmd, source, nowMs) {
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
function queueInTx(tx, deviceId, cmds, source, nowMs) {
    const col = admin.firestore().collection("supportDevices").doc(deviceId).collection("commands");
    const ids = [];
    cmds.forEach((c, i) => {
        const ref = col.doc();
        // +i keeps several commands from one tick in order.
        tx.set(ref, commandDoc(c, source, nowMs + i));
        ids.push(ref.id);
    });
    return ids;
}
//# sourceMappingURL=houseCommands.js.map