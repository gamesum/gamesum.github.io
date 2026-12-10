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
import * as crypto from "crypto";
import * as functionsV1 from "firebase-functions/v1";
import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { rateHit } from "../cloudCommands";
import { consumeLinkCode, normalizeLinkCode } from "./links";
import { CLIENTS, exchangeAuthCode, grantIdOf, issueAuthCode, redirectAllowed, refreshAccess, revokeGrant, verifyAccess } from "./core";
import { handleGoogle } from "./google";
import { handleAlexa } from "./alexa";

const AG_ALEXA_CLIENT_SECRET = defineSecret("AG_ALEXA_CLIENT_SECRET");
const AG_GOOGLE_CLIENT_SECRET = defineSecret("AG_GOOGLE_CLIENT_SECRET");
const AG_ALEXA_LAMBDA_SECRET = defineSecret("AG_ALEXA_LAMBDA_SECRET");

const SITE_ORIGIN = "https://afterglolighting.org";

function ipOf(req: { headers: Record<string, unknown>; ip?: string }): string {
  return String(req.headers["x-forwarded-for"] || req.ip || "").split(",")[0].trim();
}

function sameSecret(given: string, want: string): boolean {
  if (!given || !want) return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(want).digest();
  return crypto.timingSafeEqual(a, b);
}

// ── Authorize (the link page) ────────────────────────────────────────────────
export const smartHomeAuthorize = onRequest(
  { region: "us-central1", memory: "256MiB", maxInstances: 5, timeoutSeconds: 20, cors: [SITE_ORIGIN, "https://www.afterglolighting.org"] },
  async (req, res) => {
    try {
      if (req.method !== "POST") { res.status(405).json({ error: "method" }); return; }
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const clientId = String(b.client_id || "");
      const platform = CLIENTS[clientId];
      const redirectUri = String(b.redirect_uri || "");
      const state = String(b.state || "").slice(0, 512);
      if (!platform || b.response_type !== "code" || !redirectAllowed(platform, redirectUri)) {
        res.status(400).json({ error: "This link did not come from Alexa or Google Home. Start again from their app." });
        return;
      }
      const code = normalizeLinkCode(b.code);
      // Guessing is bounded per address and overall: 31^6 codes, 10 minutes each.
      if (!(await rateHit("authorize:" + ipOf(req), 20, 3600_000)) || !(await rateHit("authorize-all", 3000, 3600_000))) {
        res.status(429).json({ error: "Too many tries. Wait an hour and try again." });
        return;
      }
      const devices = code ? await consumeLinkCode(code) : null;
      if (!devices || !devices.length) {
        res.status(400).json({ error: "That code did not work. Get a new code in the AFTERGLO app and try again." });
        return;
      }
      const authCode = await issueAuthCode(devices, clientId, redirectUri);
      const u = new URL(redirectUri);
      u.searchParams.set("code", authCode);
      if (state) u.searchParams.set("state", state);
      res.status(200).json({ redirect: u.toString() });
    } catch (e) {
      console.error("smartHomeAuthorize failed", String((e as Error)?.message).slice(0, 200));
      res.status(500).json({ error: "Something went wrong. Try again." });
    }
  });

// ── Token endpoint ───────────────────────────────────────────────────────────
export const smartHomeToken = functionsV1
  .runWith({ secrets: [AG_ALEXA_CLIENT_SECRET, AG_GOOGLE_CLIENT_SECRET], memory: "256MB", maxInstances: 5 })
  .https.onRequest(async (req, res) => {
    try {
      res.set("Cache-Control", "no-store");
      if (req.method !== "POST") { res.status(405).json({ error: "invalid_request" }); return; }
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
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
      const platform = CLIENTS[clientId];
      const want = platform === "alexa" ? AG_ALEXA_CLIENT_SECRET.value()
        : platform === "google" ? AG_GOOGLE_CLIENT_SECRET.value() : "";
      if (!platform || !sameSecret(clientSecret, want)) {
        if (!(await rateHit("token-fail:" + ipOf(req), 30, 3600_000))) { res.status(429).json({ error: "slow_down" }); return; }
        res.status(401).json({ error: "invalid_client" });
        return;
      }
      const grantType = String(b.grant_type || "");
      let out = null;
      if (grantType === "authorization_code") {
        out = await exchangeAuthCode(String(b.code || ""), clientId, String(b.redirect_uri || ""));
      } else if (grantType === "refresh_token") {
        out = await refreshAccess(String(b.refresh_token || ""), clientId);
      } else {
        res.status(400).json({ error: "unsupported_grant_type" });
        return;
      }
      if (!out) { res.status(400).json({ error: "invalid_grant" }); return; }
      res.status(200).json(out);
    } catch (e) {
      console.error("smartHomeToken failed", String((e as Error)?.message).slice(0, 200));
      res.status(500).json({ error: "server_error" });
    }
  });

// ── Google Home fulfillment ──────────────────────────────────────────────────
export const smartHomeGoogle = functionsV1
  .runWith({ memory: "256MB", maxInstances: 10, timeoutSeconds: 20 })
  .https.onRequest(async (req, res) => {
    try {
      if (req.method !== "POST") { res.status(405).json({ error: "method" }); return; }
      const auth = String(req.headers.authorization || "");
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const grant = await verifyAccess(token);
      // The person unlinked in Google Home: honour it even with an expired
      // access token ("expired" means the token itself matched its grant).
      const body = (req.body || {}) as Record<string, unknown>;
      const intent = Array.isArray(body.inputs) ? String((body.inputs[0] || {}).intent || "") : "";
      if (grant === "expired" && intent === "action.devices.DISCONNECT") {
        const gid = grantIdOf(token);
        if (gid) await revokeGrant(gid, "google");
        res.status(200).json({});
        return;
      }
      // 401 makes Google refresh the token (expired) or ask to relink.
      if (!grant || grant === "expired") { res.status(401).json({ error: "invalid_token" }); return; }
      res.status(200).json(await handleGoogle((req.body || {}) as Record<string, unknown>, grant));
    } catch (e) {
      console.error("smartHomeGoogle failed", String((e as Error)?.message).slice(0, 200));
      res.status(500).json({ error: "server" });
    }
  });

// ── Alexa (through the skill's Lambda) ───────────────────────────────────────
export const smartHomeAlexa = onRequest(
  { region: "us-central1", memory: "256MiB", maxInstances: 10, timeoutSeconds: 20, cors: false,
    secrets: [AG_ALEXA_LAMBDA_SECRET] },
  async (req, res) => {
    try {
      if (req.method !== "POST") { res.status(405).json({ error: "method" }); return; }
      if (!sameSecret(String(req.headers["x-ag-lambda-secret"] || ""), AG_ALEXA_LAMBDA_SECRET.value())) {
        if (!(await rateHit("lambda-fail:" + ipOf(req), 30, 3600_000))) { res.status(429).json({ error: "slow down" }); return; }
        res.status(401).json({ error: "refused" });
        return;
      }
      res.status(200).json(await handleAlexa((req.body || {}) as Record<string, unknown>));
    } catch (e) {
      console.error("smartHomeAlexa failed", String((e as Error)?.message).slice(0, 200));
      res.status(500).json({ error: "server" });
    }
  });
