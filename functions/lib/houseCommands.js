"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ttlFor = ttlFor;
exports.queueInTx = queueInTx;
const cloudCommands_1 = require("./cloudCommands");
/** How long each command may wait for the controller before it is dropped. */
function ttlFor(cmd) {
    // A score flash is pointless minutes later; looks and power off may wait
    // out a short outage (the server's maximum is an hour).
    return cmd.type === "flash" ? 2 * 60 * 1000 : 60 * 60 * 1000;
}
/** Queues [cmds] inside [tx] (all reads done), in order; returns their ids. */
async function queueInTx(tx, deviceId, cmds, source, nowMs) {
    const ids = [];
    for (let i = 0; i < cmds.length; i++) {
        const c = cmds[i];
        ids.push(await (0, cloudCommands_1.queueDeviceCommand)(deviceId, { type: c.type, body: c.body, source, ttlMs: ttlFor(c) }, { tx, nowMs: nowMs + i }));
    }
    return ids;
}
//# sourceMappingURL=houseCommands.js.map