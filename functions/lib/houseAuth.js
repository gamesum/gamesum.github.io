"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEVICE_ID = void 0;
exports.cloudControlEnabled = cloudControlEnabled;
exports.requestedDeviceId = requestedDeviceId;
exports.pickPair = pickPair;
exports.verifyOwner = verifyOwner;
const cloudCommands_1 = require("./cloudCommands");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planAllows } = require("./cloudPlanCheck");
exports.DEVICE_ID = /^[0-9a-f]{12}$/;
/**
 * True when cloud control is on for this controller and its firmware runs
 * typed commands, so game day and weather may queue looks for it. Remote
 * support being off does not matter: typed lighting commands do not need it.
 */
function cloudControlEnabled(device) {
    if (!device)
        return false;
    if (device.blocked === true || device.optedOut === true)
        return false;
    // At least one phone still paired (as smartHome/core.verifyAccess requires):
    // after "Remove all phones" the old settings must not keep driving the lights.
    const owners = device.owners;
    if (!owners || typeof owners !== "object" || !Object.keys(owners).length)
        return false;
    // Control from anywhere plan: game day and weather are cloud features
    // (inert until CLOUD_PLAN_ENFORCED=true; see cloudPlanCheck.js).
    return device.cloudControl === true && device.cloudFw === true && planAllows(device);
}
/** The deviceId (12 lowercase hex, the MAC without colons) the request names. */
function requestedDeviceId(req) {
    const b = (req.body && typeof req.body === "object" ? req.body : {});
    const raw = String(b.deviceId ?? req.query?.deviceId ?? req.headers["x-ag-mac"] ?? "")
        .replace(/:/g, "").toLowerCase();
    return exports.DEVICE_ID.test(raw) ? raw : null;
}
/** Pure: the header pair the request is about, or null. */
function pickPair(req) {
    const pairs = (0, cloudCommands_1.parseOwnerHeader)(req.headers["x-ag-owner"]);
    const want = requestedDeviceId(req);
    if (want)
        return pairs.find((p) => p.id === want) || null;
    return pairs.length === 1 ? pairs[0] : null;
}
/**
 * Null unless the X-AG-Owner header holds a key currently paired with the
 * named controller AND cloud control is on for it (with typed-command firmware).
 */
async function verifyOwner(req) {
    const pair = pickPair(req);
    if (!pair)
        return null;
    const [v] = await (0, cloudCommands_1.verifyOwners)([pair]);
    if (!v || !cloudControlEnabled(v.d))
        return null;
    return { deviceId: v.id, phone: v.phone, device: v.d };
}
//# sourceMappingURL=houseAuth.js.map