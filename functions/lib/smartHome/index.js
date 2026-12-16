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
exports.smartHomeAlexa = exports.smartHomeGoogle = exports.smartHomeToken = exports.smartHomeAuthorize = void 0;
/**
 * Alexa and Google Home — the HTTPS functions.
 *
 * NOT EXPORTED FROM index.ts YET. These declare secrets that do not exist
 * yet, and a declared-but-unset secret fails the whole deploy. To switch the
 * feature on, follow tools/smart-home/SETUP.md: set the three secrets, add
 * AG_SMART_HOME=1 to functions/.env, then add to functions/src/index.ts:
 *
 *   export { smartHomeAuthorize, smartHomeToken, smartHomeGoogle, smartHomeAlexa } from "./smartHome";
 *
 *   smartHomeAuthorize  POST from afterglolighting.org/link.html: link code -> OAuth code
 *   smartHomeToken      OAuth token endpoint (Alexa and Google both call it)
 *   smartHomeGoogle     Google Home fulfillment (SYNC / QUERY / EXECUTE / DISCONNECT)
 *   smartHomeAlexa      Alexa directives, forwarded by the skill's AWS Lambda
 *
 * smartHomeToken and smartHomeGoogle are 1st-gen functions on purpose: they
 * receive Authorization headers (Basic client credentials, Google's Bearer
 * access token), and the 2nd-gen front end refuses Bearer values that are not
 * Google identity tokens before the code runs (see deviceSupport.js).
 */
const crypto = __importStar(require("crypto"));
const functionsV1 = __importStar(require("firebase-functions/v1"));
const https_1 = require("firebase-functions/v2/https");
const clientIp_1 = require("../clientIp");
const params_1 = require("firebase-functions/params");
const cloudCommands_1 = require("../cloudCommands");
const links_1 = require("./links");
const core_1 = require("./core");
const google_1 = require("./google");
const alexa_1 = require("./alexa");
const AG_ALEXA_CLIENT_SECRET = (0, params_1.defineSecret)("AG_ALEXA_CLIENT_SECRET");
const AG_GOOGLE_CLIENT_SECRET = (0, params_1.defineSecret)("AG_GOOGLE_CLIENT_SECRET");
const AG_ALEXA_LAMBDA_SECRET = (0, params_1.defineSecret)("AG_ALEXA_LAMBDA_SECRET");
const SITE_ORIGIN = "https://afterglolighting.org";
function ipOf(req) {
    return (0, clientIp_1.trustedClientIp)(req);
}
function sameSecret(given, want) {
    if (!given || !want)
        return false;
    const a = crypto.createHash("sha256").update(given).digest();
    const b = crypto.createHash("sha256").update(want).digest();
    return crypto.timingSafeEqual(a, b);
}
// ── Authorize (the link page) ────────────────────────────────────────────────
exports.smartHomeAuthorize = (0, https_1.onRequest)({ region: "us-central1", memory: "256MiB", maxInstances: 5, timeoutSeconds: 20, cors: [SITE_ORIGIN, "https://www.afterglolighting.org"] }, async (req, res) => {
    try {
        if (req.method !== "POST") {
            res.status(405).json({ error: "method" });
            return;
        }
        const b = (req.body && typeof req.body === "object" ? req.body : {});
        const clientId = String(b.client_id || "");
        const platform = core_1.CLIENTS[clientId];
        const redirectUri = String(b.redirect_uri || "");
        const state = String(b.state || "").slice(0, 512);
        if (!platform || b.response_type !== "code" || !(0, core_1.redirectAllowed)(platform, redirectUri)) {
            res.status(400).json({ error: "This link did not come from Alexa or Google Home. Start again from their app." });
            return;
        }
        const code = (0, links_1.normalizeLinkCode)(b.code);
        // Guessing is bounded per address and overall: 31^6 codes, 10 minutes each.
        if (!(await (0, cloudCommands_1.rateHit)("authorize:" + ipOf(req), 20, 3600000)) || !(await (0, cloudCommands_1.rateHit)("authorize-all", 3000, 3600000))) {
            res.status(429).json({ error: "Too many tries. Wait an hour and try again." });
            return;
        }
        const devices = code ? await (0, links_1.consumeLinkCode)(code) : null;
        if (!devices || !devices.length) {
            res.status(400).json({ error: "That code did not work. Get a new code in the AFTERGLO app and try again." });
            return;
        }
        const authCode = await (0, core_1.issueAuthCode)(devices, clientId, redirectUri);
        const u = new URL(redirectUri);
        u.searchParams.set("code", authCode);
        if (state)
            u.searchParams.set("state", state);
        res.status(200).json({ redirect: u.toString() });
    }
    catch (e) {
        console.error("smartHomeAuthorize failed", String(e?.message).slice(0, 200));
        res.status(500).json({ error: "Something went wrong. Try again." });
    }
});
// ── Token endpoint ───────────────────────────────────────────────────────────
exports.smartHomeToken = functionsV1
    .runWith({ secrets: [AG_ALEXA_CLIENT_SECRET, AG_GOOGLE_CLIENT_SECRET], memory: "256MB", maxInstances: 5 })
    .https.onRequest(async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");
        if (req.method !== "POST") {
            res.status(405).json({ error: "invalid_request" });
            return;
        }
        const b = (req.body && typeof req.body === "object" ? req.body : {});
        let clientId = String(b.client_id || "");
        let clientSecret = String(b.client_secret || "");
        const auth = String(req.headers.authorization || "");
        if (auth.startsWith("Basic ")) {
            const dec = Buffer.from(auth.slice(6), "base64").toString("utf8");
            const i = dec.indexOf(":");
            if (i > 0) {
                clientId = decodeURIComponent(dec.slice(0, i));
                clientSecret = decodeURIComponent(dec.slice(i + 1));
            }
        }
        const platform = core_1.CLIENTS[clientId];
        const want = platform === "alexa" ? AG_ALEXA_CLIENT_SECRET.value()
            : platform === "google" ? AG_GOOGLE_CLIENT_SECRET.value() : "";
        if (!platform || !sameSecret(clientSecret, want)) {
            if (!(await (0, cloudCommands_1.rateHit)("token-fail:" + ipOf(req), 30, 3600000))) {
                res.status(429).json({ error: "slow_down" });
                return;
            }
            res.status(401).json({ error: "invalid_client" });
            return;
        }
        const grantType = String(b.grant_type || "");
        let out = null;
        if (grantType === "authorization_code") {
            out = await (0, core_1.exchangeAuthCode)(String(b.code || ""), clientId, String(b.redirect_uri || ""));
        }
        else if (grantType === "refresh_token") {
            out = await (0, core_1.refreshAccess)(String(b.refresh_token || ""), clientId);
        }
        else {
            res.status(400).json({ error: "unsupported_grant_type" });
            return;
        }
        if (!out) {
            res.status(400).json({ error: "invalid_grant" });
            return;
        }
        res.status(200).json(out);
    }
    catch (e) {
        console.error("smartHomeToken failed", String(e?.message).slice(0, 200));
        res.status(500).json({ error: "server_error" });
    }
});
// ── Google Home fulfillment ──────────────────────────────────────────────────
exports.smartHomeGoogle = functionsV1
    .runWith({ memory: "256MB", maxInstances: 10, timeoutSeconds: 20 })
    .https.onRequest(async (req, res) => {
    try {
        if (req.method !== "POST") {
            res.status(405).json({ error: "method" });
            return;
        }
        const auth = String(req.headers.authorization || "");
        const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
        const grant = await (0, core_1.verifyAccess)(token);
        // The person unlinked in Google Home: honour it even with an expired
        // access token ("expired" means the token itself matched its grant).
        const body = (req.body || {});
        const intent = Array.isArray(body.inputs) ? String((body.inputs[0] || {}).intent || "") : "";
        if (grant === "expired" && intent === "action.devices.DISCONNECT") {
            const gid = (0, core_1.grantIdOf)(token);
            if (gid)
                await (0, core_1.revokeGrant)(gid, "google");
            res.status(200).json({});
            return;
        }
        // 401 makes Google refresh the token (expired) or ask to relink.
        if (!grant || grant === "expired") {
            res.status(401).json({ error: "invalid_token" });
            return;
        }
        res.status(200).json(await (0, google_1.handleGoogle)((req.body || {}), grant));
    }
    catch (e) {
        console.error("smartHomeGoogle failed", String(e?.message).slice(0, 200));
        res.status(500).json({ error: "server" });
    }
});
// ── Alexa (through the skill's Lambda) ───────────────────────────────────────
exports.smartHomeAlexa = (0, https_1.onRequest)({ region: "us-central1", memory: "256MiB", maxInstances: 10, timeoutSeconds: 20, cors: false,
    secrets: [AG_ALEXA_LAMBDA_SECRET] }, async (req, res) => {
    try {
        if (req.method !== "POST") {
            res.status(405).json({ error: "method" });
            return;
        }
        if (!sameSecret(String(req.headers["x-ag-lambda-secret"] || ""), AG_ALEXA_LAMBDA_SECRET.value())) {
            if (!(await (0, cloudCommands_1.rateHit)("lambda-fail:" + ipOf(req), 30, 3600000))) {
                res.status(429).json({ error: "slow down" });
                return;
            }
            res.status(401).json({ error: "refused" });
            return;
        }
        res.status(200).json(await (0, alexa_1.handleAlexa)((req.body || {})));
    }
    catch (e) {
        console.error("smartHomeAlexa failed", String(e?.message).slice(0, 200));
        res.status(500).json({ error: "server" });
    }
});
//# sourceMappingURL=index.js.map