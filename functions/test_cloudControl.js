// npm run build && node functions/test_cloudControl.js — pure checks for cloud
// control and the smart-home translation (no Firestore, no network).
const assert = require("assert");
const { _test: ds } = require("./lib/deviceSupport.js");
const { _test: cc } = require("./lib/cloudCommands.js");
const core = require("./lib/smartHome/core.js");
const links = require("./lib/smartHome/links.js");
const google = require("./lib/smartHome/google.js");
const alexa = require("./lib/smartHome/alexa.js");
const crypto = require("crypto");

const throws = (f, why) => assert.throws(f, undefined, why);

// ── typed command bodies ──────────────────────────────────────────────────────
assert.strictEqual(ds.typedBody("state", { power: true }), '{"power":true}');
assert.strictEqual(ds.typedBody("state", '{"brightness":40}'), '{"brightness":40}');
throws(() => ds.typedBody("state", {}), "empty");
throws(() => ds.typedBody("state", { power: "on" }), "power must be bool");
throws(() => ds.typedBody("state", { brightness: 101 }), "brightness range");
throws(() => ds.typedBody("state", { brightness: 50, wifi: "x" }), "unknown key");
throws(() => ds.typedBody("network", { ssid: "x" }), "unknown type");
throws(() => ds.typedBody("state", [1]), "array");
assert.ok(ds.typedBody("preset", { id: "classic" }));
assert.ok(ds.typedBody("preset", { id: "color-red", name: "Red", effect: 0, colors: ["#ff0000"], speed: 1, density: 4, category: "custom" }));
throws(() => ds.typedBody("preset", { name: "x" }), "no id or spec");
throws(() => ds.typedBody("preset", { effect: 0, colors: ["#ff0000"] }), "spec without name");
throws(() => ds.typedBody("preset", { id: "../ota" }), "bad id");
throws(() => ds.typedBody("preset", { id: "a", colors: ["red"] }), "bad colour");
throws(() => ds.typedBody("preset", { id: "a", perLed: Array(301).fill("#ffffff") }), "too many perLed");
assert.ok(ds.typedBody("flash", { color: "#ffffff", seconds: 10, pattern: "pulse" }));
throws(() => ds.typedBody("flash", { seconds: 601 }), "flash too long");
throws(() => ds.typedBody("flash", { pattern: "rave" }), "flash pattern");

// ── the controller's cloud block ─────────────────────────────────────────────
const h = "ab".repeat(32);
const blk = ds.parseCloudBlock({ enabled: true, support: false, epoch: 3,
  phones: [{ id: "0123456789abcdef", h }, { id: "short", h }, { id: "fedcba9876543210", h: "zz" }] });
assert.deepStrictEqual(blk, { enabled: true, support: false, epoch: 3, owners: { "0123456789abcdef": h }, live: false, poll: false });
assert.strictEqual(ds.parseCloudBlock({ enabled: true, live: true }).live, true);
assert.strictEqual(ds.parseCloudBlock({ enabled: true, live: "yes" }).live, false);
assert.strictEqual(ds.parseCloudBlock(null), null);
assert.strictEqual(ds.parseCloudBlock({}).support, true);

// ── owner header + key matching ──────────────────────────────────────────────
const key = "c".repeat(64);
const pairs = cc.parseOwnerHeader(`aabbccddeeff.${key}, 112233445566.${"d".repeat(64)},bad.${key},aabbccddeeff.${key}`);
assert.deepStrictEqual(pairs.map((p) => p.id), ["aabbccddeeff", "112233445566"]);
assert.deepStrictEqual(cc.parseOwnerHeader("Bearer x"), []);
const kh = crypto.createHash("sha256").update(key).digest("hex");
assert.strictEqual(cc.matchOwner({ "0123456789abcdef": kh }, key), "0123456789abcdef");
assert.strictEqual(cc.matchOwner({ "0123456789abcdef": kh }, "e".repeat(64)), null);
assert.strictEqual(cc.matchOwner(null, key), null);
assert.ok(cc.fastLive({ waitAtMs: Date.now() - 1000 }));
assert.ok(!cc.fastLive({ waitAtMs: Date.now() - 120000 }));
assert.ok(!cc.fastLive({}));
// The stream (fw 1.9.1+): reported at check-in / proved by a take.
assert.ok(cc.fastLive({ streamAtMs: Date.now() - 200000 }));
assert.ok(!cc.fastLive({ streamAtMs: Date.now() - cc.STREAM_LIVE_MS - 1000 }));
assert.ok(cc.fastLive({ streamAtMs: Date.now() - 900000, waitAtMs: Date.now() - 1000 }));
const pub = cc.publicState({ name: "Home", snapshot: { state: '{"power":true}', diag: '{"rssi":-50}' } });
assert.deepStrictEqual(pub.state, { power: true });
assert.ok(!("diag" in pub), "health readings never go to the app");

// ── link codes and redirects ─────────────────────────────────────────────────
for (let i = 0; i < 200; i++) assert.ok(links.LINK_CODE.test(links.newLinkCode()));
assert.strictEqual(links.normalizeLinkCode(" ab3-k9q "), "AB3K9Q");
assert.strictEqual(links.normalizeLinkCode("AB0K9Q"), "", "0 is not in the alphabet");
assert.ok(core.redirectAllowed("alexa", "https://pitangui.amazon.com/api/skill/link/M2AB12CD34EF"));
assert.ok(core.redirectAllowed("google", "https://oauth-redirect.googleusercontent.com/r/afterglo-home"));
assert.ok(!core.redirectAllowed("alexa", "https://evil.example/api/skill/link/M2AB12CD34EF"));
assert.ok(!core.redirectAllowed("google", "https://oauth-redirect.googleusercontent.com.evil.example/r/x1234"));
assert.ok(!core.redirectAllowed("alexa", "https://oauth-redirect.googleusercontent.com/r/afterglo-home"));

// ── colours snap to the approved palette ─────────────────────────────────────
const snap = (r, g, b) => core.snapToPalette(r, g, b).name;
assert.strictEqual(snap(255, 0, 0), "Red");
assert.strictEqual(snap(0, 0, 255), "Blue");
assert.strictEqual(snap(0, 255, 0), "Green");
assert.strictEqual(snap(255, 165, 0), "Orange");   // Alexa "orange" (hue 39)
assert.strictEqual(snap(255, 255, 255), "Bright white");
assert.strictEqual(snap(255, 230, 200), "Warm white");
assert.strictEqual(snap(128, 0, 255), "Purple");
assert.strictEqual(snap(128, 0, 128), "Magenta");  // by hue: CSS "purple" is hue 300
const look = core.colorLook(core.snapToPalette(255, 0, 0));
assert.ok(ds.typedBody("preset", look), "a colour look passes the server check");
for (const l of core.LOOKS) assert.ok(ds.typedBody("preset", { id: l.id }));

// ── Google EXECUTE translation ───────────────────────────────────────────────
assert.deepStrictEqual(google.translateExecution({ command: "action.devices.commands.OnOff", params: { on: true } }),
  [{ type: "state", body: { power: true } }]);
assert.deepStrictEqual(google.translateExecution({ command: "action.devices.commands.BrightnessAbsolute", params: { brightness: 40 } }),
  [{ type: "state", body: { power: true, brightness: 40 } }]);
assert.deepStrictEqual(google.translateExecution({ command: "action.devices.commands.SetModes", params: { updateModeSettings: { look: "classic" } } }),
  [{ type: "preset", body: { id: "classic" } }]);
assert.strictEqual(google.translateExecution({ command: "action.devices.commands.SetModes", params: { updateModeSettings: { look: "ota" } } }), "valueOutOfRange");
assert.strictEqual(google.translateExecution({ command: "action.devices.commands.ColorAbsolute", params: { color: { spectrumRGB: 0x0000ff } } })[0].body.colors[0], "#0028ff");
assert.strictEqual(google.translateExecution({ command: "action.devices.commands.Reboot" }), "functionNotSupported");
const sync = google.syncDevices({ grantId: "g", devices: [{ id: "aabbccddeeff", d: { name: "Roofline", fw: "1.9.0" } }] });
assert.strictEqual(sync[0].type, "action.devices.types.LIGHT");
assert.ok(sync[0].attributes.availableModes[0].settings.some((s) => s.setting_name === "classic"));

// ── Alexa directive translation ──────────────────────────────────────────────
assert.deepStrictEqual(alexa.translateDirective("Alexa.PowerController", "TurnOff", {}, { brightness: 50 }),
  [{ type: "state", body: { power: false } }]);
assert.deepStrictEqual(alexa.translateDirective("Alexa.BrightnessController", "AdjustBrightness", { brightnessDelta: -25 }, { brightness: 50 }),
  [{ type: "state", body: { power: true, brightness: 25 } }]);
assert.deepStrictEqual(alexa.translateDirective("Alexa.ModeController", "SetMode", { mode: "Look.halloween" }, { brightness: 50 }),
  [{ type: "preset", body: { id: "halloween" } }]);
assert.strictEqual(alexa.translateDirective("Alexa.ColorController", "SetColor", { color: { hue: 0, saturation: 1, brightness: 1 } }, { brightness: 50 })[0].body.colors[0], "#ff0000");
assert.ok(!Array.isArray(alexa.translateDirective("Alexa.ModeController", "SetMode", { mode: "Look.nope" }, { brightness: 50 })));
assert.ok(!Array.isArray(alexa.translateDirective("Alexa.LockController", "Lock", {}, { brightness: 50 })));
const eps = alexa.discoveryEndpoints({ grantId: "g", devices: [{ id: "aabbccddeeff", d: { name: "Roofline" } }] });
assert.strictEqual(eps[0].endpointId, "aabbccddeeff");
assert.ok(eps[0].capabilities.some((c) => c.interface === "Alexa.ModeController"));
assert.strictEqual(alexa.errorResponse({ header: { correlationToken: "t" } }, "ENDPOINT_UNREACHABLE", "x").event.payload.type, "ENDPOINT_UNREACHABLE");

console.log("cloudControl: all checks passed");
