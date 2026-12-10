// Alexa / Google Home end to end on the emulators, with made-up client
// secrets in the environment: link code from the app -> link page authorize
// -> OAuth token -> fulfillment, refresh, expiry, revoked links and epoch.
// smartHome/index.ts is not exported from index.ts yet; it is loaded directly.
process.env.AG_ALEXA_CLIENT_SECRET = "test-alexa-client-secret-0123456789";
process.env.AG_GOOGLE_CLIENT_SECRET = "test-google-client-secret-0123456789";
process.env.AG_ALEXA_LAMBDA_SECRET = "test-lambda-secret-0123456789abcdef";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const h = require("./harness");

const ds = require("../../lib/deviceSupport.js");
const cc = require("../../lib/cloudCommands.js");
const sh = require("../../lib/smartHome/index.js");

const GOOGLE_REDIRECT = "https://oauth-redirect.googleusercontent.com/r/afterglo-home";
const ALEXA_REDIRECT = "https://pitangui.amazon.com/api/skill/link/M2AB12CD34EF";
const LAMBDA = { "x-ag-lambda-secret": process.env.AG_ALEXA_LAMBDA_SECRET };

test.before(async () => {
  await h.serve({
    deviceCheckin: ds.deviceCheckin, cloudControl: cc.cloudControl,
    smartHomeAuthorize: sh.smartHomeAuthorize, smartHomeToken: sh.smartHomeToken,
    smartHomeGoogle: sh.smartHomeGoogle, smartHomeAlexa: sh.smartHomeAlexa,
  });
  await h.resetData();
  process.env.AG_SMART_HOME = "1";
});
test.after(async () => { delete process.env.AG_SMART_HOME; await h.stop(); });

const app = (sub, owner, body) => h.call("cloudControl", "/app/" + sub, { headers: { "x-ag-owner": owner }, body });

async function linkCode(owner) {
  const r = await app("smart-home/code", owner, {});
  assert.strictEqual(r.status, 200, r.text);
  return r.json.code;
}
async function authorize(code, platform = "google", extra = {}) {
  const google = platform === "google";
  return h.call("smartHomeAuthorize", "", { body: {
    client_id: google ? "afterglo-google" : "afterglo-alexa",
    redirect_uri: google ? GOOGLE_REDIRECT : ALEXA_REDIRECT,
    state: "st8", response_type: "code", code, ...extra,
  }, ip: "198.51.100." + Math.floor(Math.random() * 250) });
}
async function tokens(authCode, platform = "google", extra = {}) {
  const google = platform === "google";
  return h.call("smartHomeToken", "", { form: {
    grant_type: "authorization_code", code: authCode,
    redirect_uri: google ? GOOGLE_REDIRECT : ALEXA_REDIRECT,
    client_id: google ? "afterglo-google" : "afterglo-alexa",
    client_secret: google ? process.env.AG_GOOGLE_CLIENT_SECRET : process.env.AG_ALEXA_CLIENT_SECRET,
    ...extra,
  } });
}
/** A paired, online controller linked to [platform]; returns its tokens. */
async function linked(platform = "google") {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  const own = h.ownerHeader([c, p]);
  const a = await authorize(await linkCode(own), platform);
  assert.strictEqual(a.status, 200, a.text);
  const u = new URL(a.json.redirect);
  assert.strictEqual(u.searchParams.get("state"), "st8");
  const t = await tokens(u.searchParams.get("code"), platform);
  assert.strictEqual(t.status, 200, t.text);
  return { c, p, own, tok: t.json, authCode: u.searchParams.get("code") };
}
const google = (access, body) => h.call("smartHomeGoogle", "", { headers: { authorization: `Bearer ${access}` }, body });
const alexa = (event, headers = LAMBDA) => h.call("smartHomeAlexa", "", { headers, body: event });
const directive = (ns, name, token, endpointId, payload = {}) => ({
  directive: {
    header: { namespace: ns, name, payloadVersion: "3", messageId: "m1", correlationToken: "ct1" },
    ...(endpointId ? { endpoint: { scope: { type: "BearerToken", token }, endpointId } } : {}),
    payload: ns === "Alexa.Discovery" ? { scope: { type: "BearerToken", token } } : payload,
  },
});

test("the link page posts what smartHomeAuthorize reads", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "..", "..", "docs", "link.html"), "utf8");
  assert.ok(html.includes("cloudfunctions.net/smartHomeAuthorize"));
  for (const k of ["client_id", "redirect_uri", "state", "response_type", "code"]) assert.ok(html.includes(k), k);
});

test("smart home is off unless AG_SMART_HOME=1", async () => {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  delete process.env.AG_SMART_HOME;
  try {
    assert.strictEqual((await app("smart-home/code", h.ownerHeader([c, p]), {})).status, 404);
    const st = await app("status", h.ownerHeader([c, p]), { device: c.id });
    assert.strictEqual(st.json.smartHome, false);
  } finally { process.env.AG_SMART_HOME = "1"; }
});

test("authorize: refusals", async () => {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  const code = await linkCode(h.ownerHeader([c, p]));
  assert.strictEqual((await authorize(code, "google", { client_id: "someone" })).status, 400);
  assert.strictEqual((await authorize(code, "google", { redirect_uri: "https://evil.example/r/x" })).status, 400);
  assert.strictEqual((await authorize(code, "google", { redirect_uri: ALEXA_REDIRECT })).status, 400, "Alexa URI for Google");
  assert.strictEqual((await authorize(code, "google", { response_type: "token" })).status, 400);
  assert.strictEqual((await authorize("ZZZZZZ")).status, 400, "unknown code");
  assert.strictEqual((await authorize("")).status, 400);
  assert.strictEqual((await h.call("smartHomeAuthorize", "", { method: "GET" })).status, 405);
  // The good code works once, in lower case with a dash too.
  const lc = code.toLowerCase().slice(0, 3) + "-" + code.toLowerCase().slice(3);
  assert.strictEqual((await authorize(lc)).status, 200);
  assert.strictEqual((await authorize(code)).status, 400, "single use");
  // Expired code.
  const code2 = await linkCode(h.ownerHeader([c, p]));
  const snap = await h.db().collection("smartHomeLinkCodes").where("used", "==", false).get();
  for (const d of snap.docs) await d.ref.update({ expiresAtMs: Date.now() - 1 });
  assert.strictEqual((await authorize(code2)).status, 400, "expired");
  // CORS: the site may call it, others get no allow-origin.
  const pre = await h.realFetch(`${await h.serve({})}/smartHomeAuthorize`, { method: "OPTIONS",
    headers: { origin: "https://afterglolighting.org", "access-control-request-method": "POST" } });
  assert.strictEqual(pre.headers.get("access-control-allow-origin"), "https://afterglolighting.org");
  const pre2 = await h.realFetch(`${await h.serve({})}/smartHomeAuthorize`, { method: "OPTIONS",
    headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
  assert.strictEqual(pre2.headers.get("access-control-allow-origin"), null);
});

test("authorize: guessing is rate limited per address", async () => {
  const ip = "192.0.2.77";
  await h.db().collection("cloudRate").doc(h.rateDocId("authorize:" + ip, 3600_000)).set({ n: 20 });
  const r = await h.call("smartHomeAuthorize", "", { body: { client_id: "afterglo-google", redirect_uri: GOOGLE_REDIRECT,
    response_type: "code", code: "ABCDEF" }, ip });
  assert.strictEqual(r.status, 429);
});

test("token endpoint: client auth, code binding, refresh", async () => {
  const c = h.newController();
  const p = h.newPhone();
  await h.pair(c, p);
  const own = h.ownerHeader([c, p]);
  const a = await authorize(await linkCode(own));
  const authCode = new URL(a.json.redirect).searchParams.get("code");
  assert.strictEqual((await tokens(authCode, "google", { client_secret: "wrong" })).status, 401);
  assert.strictEqual((await tokens(authCode, "google", { client_id: "afterglo-alexa" })).status, 401, "alexa id, google secret");
  assert.strictEqual((await tokens(authCode, "google", { redirect_uri: GOOGLE_REDIRECT + "x" })).json.error, "invalid_grant");
  assert.strictEqual((await tokens(authCode, "google", { grant_type: "password" })).json.error, "unsupported_grant_type");
  // Basic client credentials (what Google sends).
  const basic = Buffer.from(`afterglo-google:${process.env.AG_GOOGLE_CLIENT_SECRET}`).toString("base64");
  const t = await h.call("smartHomeToken", "", { headers: { authorization: `Basic ${basic}` },
    form: { grant_type: "authorization_code", code: authCode, redirect_uri: GOOGLE_REDIRECT } });
  assert.strictEqual(t.status, 200, t.text);
  assert.strictEqual(t.json.token_type, "Bearer");
  assert.strictEqual(t.json.expires_in, 3600);
  assert.strictEqual(t.headers.get("cache-control"), "no-store");
  // Codes are single use.
  assert.strictEqual((await tokens(authCode)).json.error, "invalid_grant");
  // The grant stores hashes only.
  const grantId = t.json.access_token.split(".")[0];
  const g = (await h.db().collection("smartHomeGrants").doc(grantId).get()).data();
  assert.ok(!JSON.stringify(g).includes(t.json.access_token.split(".")[1]));
  assert.deepStrictEqual(g.deviceIds, [c.id]);
  // Refresh: new access token; the old one stops working.
  const r = await h.call("smartHomeToken", "", { form: { grant_type: "refresh_token", refresh_token: t.json.refresh_token,
    client_id: "afterglo-google", client_secret: process.env.AG_GOOGLE_CLIENT_SECRET } });
  assert.strictEqual(r.status, 200, r.text);
  assert.notStrictEqual(r.json.access_token, t.json.access_token);
  assert.strictEqual((await google(t.json.access_token, { requestId: "1", inputs: [{ intent: "action.devices.SYNC" }] })).status, 401);
  assert.strictEqual((await google(r.json.access_token, { requestId: "1", inputs: [{ intent: "action.devices.SYNC" }] })).status, 200);
  // A refresh token is bound to its client.
  const wrong = await h.call("smartHomeToken", "", { form: { grant_type: "refresh_token", refresh_token: t.json.refresh_token,
    client_id: "afterglo-alexa", client_secret: process.env.AG_ALEXA_CLIENT_SECRET } });
  assert.strictEqual(wrong.json.error, "invalid_grant");
  // Wrong client secrets are rate limited per address.
  const ip = "192.0.2.78";
  await h.db().collection("cloudRate").doc(h.rateDocId("token-fail:" + ip, 3600_000)).set({ n: 30 });
  const lim = await h.call("smartHomeToken", "", { form: { grant_type: "refresh_token", client_id: "afterglo-google", client_secret: "x" }, ip });
  assert.strictEqual(lim.status, 429);
});

test("Google: SYNC, QUERY, EXECUTE, expiry, DISCONNECT", async () => {
  const { c, tok } = await linked("google");
  const sync = await google(tok.access_token, { requestId: "r1", inputs: [{ intent: "action.devices.SYNC" }] });
  assert.strictEqual(sync.status, 200);
  assert.strictEqual(sync.json.requestId, "r1");
  assert.deepStrictEqual(sync.json.payload.devices.map((d) => d.id), [c.id]);
  const q = await google(tok.access_token, { requestId: "r2", inputs: [{ intent: "action.devices.QUERY",
    payload: { devices: [{ id: c.id }, { id: "ffffffffffff" }] } }] });
  assert.strictEqual(q.json.payload.devices[c.id].online, true);
  assert.strictEqual(q.json.payload.devices[c.id].on, true);
  assert.strictEqual(q.json.payload.devices[c.id].brightness, 60);
  assert.strictEqual(q.json.payload.devices.ffffffffffff.errorCode, "deviceNotFound", "another house's controller");
  const ctl = h.runController(c);
  let ex;
  try {
    ex = await google(tok.access_token, { requestId: "r3", inputs: [{ intent: "action.devices.EXECUTE", payload: { commands: [
      { devices: [{ id: c.id }, { id: "ffffffffffff" }], execution: [{ command: "action.devices.commands.BrightnessAbsolute", params: { brightness: 25 } }] },
      { devices: [{ id: c.id }], execution: [{ command: "action.devices.commands.ColorAbsolute", params: { color: { spectrumRGB: 0xff0000 } } }] },
      { devices: [{ id: c.id }], execution: [{ command: "action.devices.commands.Reboot" }] },
    ] } }] });
  } finally { await ctl.stop(); }
  const res = ex.json.payload.commands;
  const mine = res.filter((x) => x.ids[0] === c.id);
  assert.strictEqual(mine[0].status, "SUCCESS");
  assert.strictEqual(mine[0].states.brightness, 25);
  assert.strictEqual(mine[1].status, "SUCCESS");
  assert.strictEqual(mine[2].errorCode, "functionNotSupported");
  assert.strictEqual(res.find((x) => x.ids[0] === "ffffffffffff").errorCode, "deviceNotFound");
  assert.deepStrictEqual(ctl.seen.map((x) => x.type), ["state", "preset"]);
  assert.strictEqual(JSON.parse(ctl.seen[1].body).colors[0], "#ff0000", "snapped to the approved red");
  const cmds = await h.db().collection("supportDevices").doc(c.id).collection("commands").get();
  assert.ok(cmds.docs.every((d) => d.data().source === "google"));
  // Offline: EXECUTE answers OFFLINE without queueing.
  await h.db().collection("supportDevices").doc(c.id).update({ streamAtMs: Date.now() - 10 * 60 * 1000 });
  const off = await google(tok.access_token, { requestId: "r4", inputs: [{ intent: "action.devices.EXECUTE", payload: { commands: [
    { devices: [{ id: c.id }], execution: [{ command: "action.devices.commands.OnOff", params: { on: true } }] }] } }] });
  assert.strictEqual(off.json.payload.commands[0].status, "OFFLINE");
  // Expired access token: 401 so Google refreshes.
  const grantId = tok.access_token.split(".")[0];
  await h.db().collection("smartHomeGrants").doc(grantId).update({ accessExpMs: Date.now() - 1 });
  assert.strictEqual((await google(tok.access_token, { requestId: "r5", inputs: [{ intent: "action.devices.SYNC" }] })).status, 401);
  await h.db().collection("smartHomeGrants").doc(grantId).update({ accessExpMs: Date.now() + 3600_000 });
  // Junk tokens and methods.
  assert.strictEqual((await google("nope", {})).status, 401);
  assert.strictEqual((await h.call("smartHomeGoogle", "", { method: "GET" })).status, 405);
  assert.strictEqual((await google(tok.access_token, { requestId: "r6", inputs: [{ intent: "action.devices.NOPE" }] })).json.payload.errorCode, "notSupported");
  // DISCONNECT revokes the link: access and refresh stop working.
  const dis = await google(tok.access_token, { requestId: "r7", inputs: [{ intent: "action.devices.DISCONNECT" }] });
  assert.strictEqual(dis.status, 200);
  assert.strictEqual((await google(tok.access_token, { requestId: "r8", inputs: [{ intent: "action.devices.SYNC" }] })).status, 401);
  const rf = await h.call("smartHomeToken", "", { form: { grant_type: "refresh_token", refresh_token: tok.refresh_token,
    client_id: "afterglo-google", client_secret: process.env.AG_GOOGLE_CLIENT_SECRET } });
  assert.strictEqual(rf.json.error, "invalid_grant");
});

test("Alexa: lambda secret, Discover, Power, Brightness, Color, Mode, ReportState, AcceptGrant", async () => {
  const { c, tok } = await linked("alexa");
  const at = tok.access_token;
  assert.strictEqual((await alexa(directive("Alexa.Discovery", "Discover", at), {})).status, 401, "no lambda secret");
  assert.strictEqual((await alexa(directive("Alexa.Discovery", "Discover", at), { "x-ag-lambda-secret": "wrong" })).status, 401);
  const disc = await alexa(directive("Alexa.Discovery", "Discover", at));
  assert.strictEqual(disc.status, 200);
  assert.deepStrictEqual(disc.json.event.payload.endpoints.map((e) => e.endpointId), [c.id]);
  const grant = await alexa(directive("Alexa.Authorization", "AcceptGrant", null, null, { grant: { code: "x" } }));
  assert.strictEqual(grant.json.event.header.name, "AcceptGrant.Response");
  const rs = await alexa(directive("Alexa", "ReportState", at, c.id));
  assert.strictEqual(rs.json.event.header.name, "StateReport");
  assert.strictEqual(rs.json.event.header.correlationToken, "ct1");
  const prop = (j, ns) => j.context.properties.find((x) => x.namespace === ns);
  assert.strictEqual(prop(rs.json, "Alexa.PowerController").value, "ON");
  const ctl = h.runController(c);
  try {
    const off = await alexa(directive("Alexa.PowerController", "TurnOff", at, c.id));
    assert.strictEqual(off.json.event.header.name, "Response", JSON.stringify(off.json));
    assert.strictEqual(prop(off.json, "Alexa.PowerController").value, "OFF");
    const br = await alexa(directive("Alexa.BrightnessController", "SetBrightness", at, c.id, { brightness: 80 }));
    assert.strictEqual(prop(br.json, "Alexa.BrightnessController").value, 80);
    const adj = await alexa(directive("Alexa.BrightnessController", "AdjustBrightness", at, c.id, { brightnessDelta: -30 }));
    assert.strictEqual(adj.json.event.header.name, "Response");
    const col = await alexa(directive("Alexa.ColorController", "SetColor", at, c.id, { color: { hue: 240, saturation: 1, brightness: 1 } }));
    assert.strictEqual(col.json.event.header.name, "Response");
    const mode = await alexa({ directive: { ...directive("Alexa.ModeController", "SetMode", at, c.id, { mode: "Look.halloween" }).directive,
      header: { namespace: "Alexa.ModeController", name: "SetMode", instance: "Look.Preset", payloadVersion: "3", messageId: "m", correlationToken: "c" } } });
    assert.strictEqual(mode.json.event.header.name, "Response");
    const badMode = await alexa(directive("Alexa.ModeController", "SetMode", at, c.id, { mode: "Look.ota" }));
    assert.strictEqual(badMode.json.event.payload.type, "INVALID_VALUE");
    const lock = await alexa(directive("Alexa.LockController", "Lock", at, c.id));
    assert.strictEqual(lock.json.event.payload.type, "INVALID_DIRECTIVE");
  } finally { await ctl.stop(); }
  assert.deepStrictEqual(ctl.seen.map((x) => x.type), ["state", "state", "state", "preset", "preset"]);
  assert.deepStrictEqual(JSON.parse(ctl.seen[2].body), { power: true, brightness: 50 }, "80 - 30");
  assert.strictEqual(JSON.parse(ctl.seen[4].body).id, "halloween");
  // Another house's endpoint id.
  const other = await alexa(directive("Alexa.PowerController", "TurnOn", at, "ffffffffffff"));
  assert.strictEqual(other.json.event.payload.type, "NO_SUCH_ENDPOINT");
  // Not taking: unreachable after the wait (5 s).
  const slow = await alexa(directive("Alexa.PowerController", "TurnOn", at, c.id));
  assert.strictEqual(slow.json.event.payload.type, "ENDPOINT_UNREACHABLE");
  // Expired, junk.
  const grantId = at.split(".")[0];
  await h.db().collection("smartHomeGrants").doc(grantId).update({ accessExpMs: Date.now() - 1 });
  assert.strictEqual((await alexa(directive("Alexa.Discovery", "Discover", at))).json.event.payload.type, "EXPIRED_AUTHORIZATION_CREDENTIAL");
  assert.strictEqual((await alexa(directive("Alexa.Discovery", "Discover", "junk"))).json.event.payload.type, "INVALID_AUTHORIZATION_CREDENTIAL");
  assert.strictEqual((await alexa({})).json.event.payload.type, "INVALID_DIRECTIVE");
});

test("links: listed and revoked from the app; a revoked link stops at once", async () => {
  const { c, own, tok } = await linked("alexa");
  const at = tok.access_token;
  const list = await app("smart-home/links", own, {});
  assert.strictEqual(list.json.links.length, 1);
  assert.strictEqual(list.json.links[0].platform, "alexa");
  const link = list.json.links[0].link;
  // Someone else's phone cannot revoke it.
  const o = h.newController();
  const op = h.newPhone();
  await h.pair(o, op);
  assert.strictEqual((await app("smart-home/revoke", h.ownerHeader([o, op]), { link })).status, 404);
  assert.strictEqual((await app("smart-home/links", h.ownerHeader([o, op]), {})).json.links.length, 0);
  assert.strictEqual((await app("smart-home/revoke", own, { link: "../x" })).status, 404);
  assert.strictEqual((await app("smart-home/revoke", own, { link })).status, 200);
  assert.strictEqual((await alexa(directive("Alexa.Discovery", "Discover", at))).json.event.payload.type, "INVALID_AUTHORIZATION_CREDENTIAL");
  assert.strictEqual((await app("smart-home/links", own, {})).json.links.length, 0);
  void c;
});

test("pairing epoch change or cloud control off drops a controller from every link", async () => {
  const { c, tok } = await linked("google");
  const sync = () => google(tok.access_token, { requestId: "s", inputs: [{ intent: "action.devices.SYNC" }] });
  assert.strictEqual((await sync()).json.payload.devices.length, 1);
  // "Remove all phones" then pair again: new epoch.
  c.epoch += 1;
  await h.checkin(c);
  assert.strictEqual((await sync()).json.payload.devices.length, 0);
  // Cloud control off on another linked controller.
  const l2 = await linked("google");
  l2.c.cloud = false;
  await h.checkin(l2.c);
  const s2 = await google(l2.tok.access_token, { requestId: "s", inputs: [{ intent: "action.devices.SYNC" }] });
  assert.strictEqual(s2.json.payload.devices.length, 0);
  // No phones left (same epoch): dropped too.
  const l3 = await linked("google");
  l3.c.phones = [];
  await h.checkin(l3.c);
  const s3 = await google(l3.tok.access_token, { requestId: "s", inputs: [{ intent: "action.devices.SYNC" }] });
  assert.strictEqual(s3.json.payload.devices.length, 0);
});

test("link code covers every controller the phone holds a key for, and is rate limited", async () => {
  const a = h.newController();
  const b = h.newController();
  const pa = h.newPhone();
  const pb = h.newPhone();
  await h.pair(a, pa);
  await h.pair(b, pb);
  const both = h.ownerHeader([a, pa], [b, pb]);
  const code = await linkCode(both);
  const au = await authorize(code);
  const t = await tokens(new URL(au.json.redirect).searchParams.get("code"));
  const s = await google(t.json.access_token, { requestId: "s", inputs: [{ intent: "action.devices.SYNC" }] });
  assert.deepStrictEqual(s.json.payload.devices.map((d) => d.id).sort(), [a.id, b.id].sort());
  await h.db().collection("cloudRate").doc(h.rateDocId("linkcode:" + a.id, 3600_000)).set({ n: 12 });
  assert.strictEqual((await app("smart-home/code", both, {})).status, 429);
});

test("Google DISCONNECT with an expired access token still revokes the link", async () => {
  const { tok } = await linked("google");
  const grantId = tok.access_token.split(".")[0];
  await h.db().collection("smartHomeGrants").doc(grantId).update({ accessExpMs: Date.now() - 1 });
  // Any other intent with an expired token: 401 (Google refreshes).
  assert.strictEqual((await google(tok.access_token, { requestId: "e", inputs: [{ intent: "action.devices.SYNC" }] })).status, 401);
  const dis = await google(tok.access_token, { requestId: "d", inputs: [{ intent: "action.devices.DISCONNECT" }] });
  assert.strictEqual(dis.status, 200);
  assert.strictEqual((await h.db().collection("smartHomeGrants").doc(grantId).get()).data().revoked, true);
  const rf = await h.call("smartHomeToken", "", { form: { grant_type: "refresh_token", refresh_token: tok.refresh_token,
    client_id: "afterglo-google", client_secret: process.env.AG_GOOGLE_CLIENT_SECRET } });
  assert.strictEqual(rf.json.error, "invalid_grant");
  // A forged token for that grant id (wrong secret) cannot revoke anything.
  const other = await linked("google");
  const oid = other.tok.access_token.split(".")[0];
  await h.db().collection("smartHomeGrants").doc(oid).update({ accessExpMs: Date.now() - 1 });
  const forged = `${oid}.${"A".repeat(43)}`;
  assert.strictEqual((await google(forged, { requestId: "f", inputs: [{ intent: "action.devices.DISCONNECT" }] })).status, 401);
  assert.strictEqual((await h.db().collection("smartHomeGrants").doc(oid).get()).data().revoked, false);
});
