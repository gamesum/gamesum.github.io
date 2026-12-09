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
exports.DEVICE_ID = void 0;
exports.cloudControlEnabled = cloudControlEnabled;
exports.requestedDeviceId = requestedDeviceId;
exports.verifyOwner = verifyOwner;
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
const admin = __importStar(require("firebase-admin"));
const crypto = __importStar(require("crypto"));
exports.DEVICE_ID = /^[0-9a-f]{12}$/;
const OWNER_KEY = /^[A-Za-z0-9_-]{16,128}$/;
function sha256Hex(s) {
    return crypto.createHash("sha256").update(s).digest("hex");
}
function sameHex(a, b) {
    if (typeof a !== "string" || a.length !== b.length || !/^[0-9a-f]+$/.test(a))
        return false;
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
/** True when the owner has cloud control switched on for this controller,
 *  and remote check-ins are not switched off or blocked. */
function cloudControlEnabled(device) {
    if (!device)
        return false;
    if (device.optedOut === true || device.blocked === true)
        return false;
    return device.cloudControl === true;
}
/** The deviceId (12 lowercase hex, the MAC without colons) the request names. */
function requestedDeviceId(req) {
    const b = (req.body && typeof req.body === "object" ? req.body : {});
    const raw = String(b.deviceId ?? req.query?.deviceId ?? req.headers["x-ag-mac"] ?? "")
        .replace(/:/g, "").toLowerCase();
    return exports.DEVICE_ID.test(raw) ? raw : null;
}
/**
 * Null unless the X-AG-Owner header holds the pairing key for the named
 * controller AND cloud control is on for it.
 */
async function verifyOwner(req) {
    const key = String(req.headers["x-ag-owner"] || "");
    const deviceId = requestedDeviceId(req);
    if (!deviceId || !OWNER_KEY.test(key))
        return null;
    const snap = await admin.firestore().collection("supportDevices").doc(deviceId).get();
    const d = snap.exists ? snap.data() : undefined;
    if (!d || !sameHex(d.ownerKeyHash, sha256Hex(key)))
        return null;
    if (!cloudControlEnabled(d))
        return null;
    return { deviceId, device: d };
}
//# sourceMappingURL=houseAuth.js.map