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
exports.errorResponse = errorResponse;
exports.discoveryEndpoints = discoveryEndpoints;
exports.translateDirective = translateDirective;
exports.handleAlexa = handleAlexa;
/**
 * Alexa Smart Home (payload v3) handler. The skill's AWS Lambda
 * (tools/alexa-lambda/index.mjs) forwards every directive here unchanged;
 * all the logic lives on this side.
 *
 * Each linked controller is one endpoint (LIGHT) with PowerController,
 * BrightnessController, ColorController (snapped to the approved palette),
 * ModeController "Look.Preset" for looks ("Alexa, set the roofline look to
 * Christmas") and EndpointHealth. ReportState reads the controller's last
 * reported state. AcceptGrant is acknowledged (no proactive events are sent).
 */
const crypto = __importStar(require("crypto"));
const cloudCommands_1 = require("../cloudCommands");
const core_1 = require("./core");
const MODE = "Look.Preset";
function header(namespace, name, correlationToken) {
    const h = { namespace, name, payloadVersion: "3", messageId: crypto.randomUUID() };
    if (correlationToken)
        h.correlationToken = correlationToken;
    return h;
}
function errorResponse(dir, type, message) {
    return {
        event: {
            header: header("Alexa", "ErrorResponse", dir?.header?.correlationToken),
            endpoint: dir?.endpoint ? { endpointId: dir.endpoint.endpointId } : undefined,
            payload: { type, message },
        },
    };
}
function text(t) {
    return { "@type": "text", value: { text: t, locale: "en-US" } };
}
function discoveryEndpoints(grant) {
    return grant.devices.map(({ id, d }) => ({
        endpointId: id,
        manufacturerName: "AFTERGLO",
        friendlyName: (typeof d.name === "string" && d.name.trim()) || "Roofline lights",
        description: "AFTERGLO permanent lights",
        displayCategories: ["LIGHT"],
        capabilities: [
            { type: "AlexaInterface", interface: "Alexa", version: "3" },
            { type: "AlexaInterface", interface: "Alexa.PowerController", version: "3",
                properties: { supported: [{ name: "powerState" }], proactivelyReported: false, retrievable: true } },
            { type: "AlexaInterface", interface: "Alexa.BrightnessController", version: "3",
                properties: { supported: [{ name: "brightness" }], proactivelyReported: false, retrievable: true } },
            { type: "AlexaInterface", interface: "Alexa.ColorController", version: "3",
                properties: { supported: [{ name: "color" }], proactivelyReported: false, retrievable: true } },
            { type: "AlexaInterface", interface: "Alexa.ModeController", instance: MODE, version: "3",
                properties: { supported: [{ name: "mode" }], proactivelyReported: false, retrievable: true, nonControllable: false },
                capabilityResources: { friendlyNames: [text("Look"), text("Preset"), text("Pattern")] },
                configuration: {
                    ordered: false,
                    supportedModes: core_1.LOOKS.map((l) => ({
                        value: "Look." + l.id,
                        modeResources: { friendlyNames: l.names.map(text) },
                    })),
                } },
            { type: "AlexaInterface", interface: "Alexa.EndpointHealth", version: "3",
                properties: { supported: [{ name: "connectivity" }], proactivelyReported: false, retrievable: true } },
        ],
    }));
}
function properties(d, override) {
    const now = new Date().toISOString();
    const s = (0, core_1.lightState)(override ? { snapshot: { state: JSON.stringify(override) } } : d);
    const p = (namespace, name, value, instance) => ({
        namespace, name, value, timeOfSample: now, uncertaintyInMilliseconds: 1000, ...(instance ? { instance } : {}),
    });
    const out = [
        p("Alexa.PowerController", "powerState", s.on ? "ON" : "OFF"),
        p("Alexa.BrightnessController", "brightness", s.brightness),
        p("Alexa.EndpointHealth", "connectivity", { value: (0, cloudCommands_1.fastLive)(d) || override ? "OK" : "UNREACHABLE" }),
    ];
    if (s.lookId)
        out.push(p("Alexa.ModeController", "mode", "Look." + s.lookId, MODE));
    if (s.color) {
        const v = parseInt(s.color.slice(1), 16);
        const [h, sat, val] = (0, core_1.rgbToHsv)((v >> 16) & 255, (v >> 8) & 255, v & 255);
        out.push(p("Alexa.ColorController", "color", { hue: Math.round(h), saturation: +sat.toFixed(3), brightness: +val.toFixed(3) }));
    }
    return out;
}
/** A control directive -> the typed commands to send, or an Alexa error. */
function translateDirective(ns, name, payload, current) {
    if (ns === "Alexa.PowerController") {
        if (name === "TurnOn")
            return [{ type: "state", body: { power: true } }];
        if (name === "TurnOff")
            return [{ type: "state", body: { power: false } }];
    }
    if (ns === "Alexa.BrightnessController") {
        let b;
        if (name === "SetBrightness")
            b = Number(payload.brightness);
        else if (name === "AdjustBrightness")
            b = current.brightness + Number(payload.brightnessDelta);
        else
            return { error: "INVALID_DIRECTIVE", message: "unsupported" };
        if (!Number.isFinite(b))
            return { error: "INVALID_VALUE", message: "brightness" };
        b = Math.max(0, Math.min(100, Math.round(b)));
        return b === 0 ? [{ type: "state", body: { power: false } }]
            : [{ type: "state", body: { power: true, brightness: b } }];
    }
    if (ns === "Alexa.ColorController" && name === "SetColor") {
        const c = payload.color || {};
        const h = Number(c.hue), s = Number(c.saturation), v = Number(c.brightness);
        if (![h, s, v].every(Number.isFinite))
            return { error: "INVALID_VALUE", message: "color" };
        const [r, g, b] = (0, core_1.hsvToRgb)(((h % 360) + 360) % 360, Math.max(0, Math.min(1, s)), Math.max(0.2, Math.min(1, v)));
        return [{ type: "preset", body: (0, core_1.colorLook)((0, core_1.snapToPalette)(r, g, b)) }];
    }
    if (ns === "Alexa.ModeController" && name === "SetMode") {
        const look = (0, core_1.lookById)(String(payload.mode || "").replace(/^Look\./, ""));
        if (!look)
            return { error: "INVALID_VALUE", message: "unknown look" };
        return [{ type: "preset", body: { id: look.id } }];
    }
    return { error: "INVALID_DIRECTIVE", message: "unsupported" };
}
async function handleAlexa(event) {
    const dir = event?.directive;
    if (!dir || !dir.header)
        return errorResponse({}, "INVALID_DIRECTIVE", "no directive");
    const ns = String(dir.header.namespace || "");
    const name = String(dir.header.name || "");
    if (ns === "Alexa.Authorization" && name === "AcceptGrant") {
        // Proactive state reports are not used, so the grant is not exchanged.
        return { event: { header: header("Alexa.Authorization", "AcceptGrant.Response"), payload: {} } };
    }
    const token = ns === "Alexa.Discovery" ? dir.payload?.scope?.token : dir.endpoint?.scope?.token;
    const grant = await (0, core_1.verifyAccess)(token);
    if (grant === "expired")
        return errorResponse(dir, "EXPIRED_AUTHORIZATION_CREDENTIAL", "token expired");
    if (!grant)
        return errorResponse(dir, "INVALID_AUTHORIZATION_CREDENTIAL", "not linked");
    if (ns === "Alexa.Discovery" && name === "Discover") {
        return { event: { header: header("Alexa.Discovery", "Discover.Response"), payload: { endpoints: discoveryEndpoints(grant) } } };
    }
    const id = String(dir.endpoint?.endpointId || "");
    const dev = grant.devices.find((x) => x.id === id);
    if (!dev)
        return errorResponse(dir, "NO_SUCH_ENDPOINT", "unknown endpoint");
    const corr = dir.header.correlationToken;
    const endpoint = { scope: dir.endpoint.scope, endpointId: id };
    if (ns === "Alexa" && name === "ReportState") {
        if (!(0, cloudCommands_1.fastLive)(dev.d))
            return errorResponse(dir, "ENDPOINT_UNREACHABLE", "The lights are not online.");
        return { event: { header: header("Alexa", "StateReport", corr), endpoint, payload: {} },
            context: { properties: properties(dev.d) } };
    }
    const plan = translateDirective(ns, name, dir.payload || {}, (0, core_1.lightState)(dev.d));
    if (!Array.isArray(plan))
        return errorResponse(dir, plan.error, plan.message);
    if (!(0, cloudCommands_1.fastLive)(dev.d))
        return errorResponse(dir, "ENDPOINT_UNREACHABLE", "The lights are not online.");
    let last = null;
    for (const step of plan) {
        const r = await (0, cloudCommands_1.sendAndWait)(id, step.type, step.body, "alexa", grant.grantId, 5000);
        if (r.status !== "done") {
            return errorResponse(dir, r.status === "timeout" ? "ENDPOINT_UNREACHABLE" : "INTERNAL_ERROR", r.status === "timeout" ? "The lights did not answer." : "The lights refused that.");
        }
        last = r.state || last;
    }
    return { event: { header: header("Alexa", "Response", corr), endpoint, payload: {} },
        context: { properties: properties(dev.d, last) } };
}
//# sourceMappingURL=alexa.js.map