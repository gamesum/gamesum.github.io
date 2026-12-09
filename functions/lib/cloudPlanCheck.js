"use strict";
/**
 * Control from anywhere — the entitlement check (no Firestore, no network).
 *
 * The plan is optional: first year free, then $19/year, only to cover cloud
 * costs (Porchlight sells it and keeps the Stripe subscription; see
 * cloudPlan.js). The website stores what it may do per controller:
 *
 *   supportDevices/{mac}.cloudPlan = {
 *     status: "trial" | "active" | "past_due" | "canceled" | "none",
 *     until:  ms the cloud features run to (0 with source "comp" = forever),
 *     source: "quote" | "web" | "comp",
 *     renews: true while the next yearly charge is coming (false once canceled),
 *     updatedAtMs
 *   }
 *
 * ENFORCEMENT IS OFF until Shane launches it: the server flag
 * CLOUD_PLAN_ENFORCED (functions/.env, CLOUD_PLAN_ENFORCED=true) must be set.
 * Until then planAllows() is always true and nothing changes for anyone.
 *
 * What it gates (when enforced): the app's cloud routes (cloudCommands.ts
 * state/command and smart-home linking), Alexa / Google Home (smartHome
 * core.verifyAccess), game day and weather (houseAuth.cloudControlEnabled).
 * Never anything on the home network, timers, or remote support.
 */
const DAY = 24 * 3600 * 1000;
// Slack for a renewal webhook that lands a little late.
const GRACE_MS = 3 * DAY;
const LIVE = ["trial", "active", "past_due"];
const STATUSES = ["trial", "active", "past_due", "canceled", "none"];
const SOURCES = ["quote", "web", "comp"];
/** The server flag. Default false: nothing enforced. */
function planEnforced() {
    return String(process.env.CLOUD_PLAN_ENFORCED || "").trim().toLowerCase() === "true";
}
/**
 * What the app and the page may show about a controller's plan.
 * @param {Record<string, any> | null | undefined} d supportDevices doc
 * @param {number} [now]
 * @returns {{status: string, until: number, source: string, comp: boolean, active: boolean, renews: boolean}}
 */
function planView(d, now = Date.now()) {
    const p = d && d.cloudPlan && typeof d.cloudPlan === "object" ? d.cloudPlan : null;
    if (!p)
        return { status: "none", until: 0, source: "", comp: false, active: false, renews: false };
    const status = STATUSES.includes(p.status) ? p.status : "none";
    const source = SOURCES.includes(p.source) ? p.source : "";
    const until = Number(p.until) || 0;
    const comp = source === "comp" && status === "active";
    const active = comp || (LIVE.includes(status) && until + GRACE_MS > now);
    // A plan whose time ran out reads as ended, whatever Stripe last said.
    const shown = active || status === "none" ? status : "canceled";
    const renews = active && !comp && p.renews === true;
    return { status: shown, until, source, comp, active, renews };
}
/**
 * True when the controller may use the cloud features. Always true while
 * CLOUD_PLAN_ENFORCED is off.
 * @param {Record<string, any> | null | undefined} d
 * @param {number} [now]
 * @param {boolean} [enforced]
 * @returns {boolean}
 */
function planAllows(d, now = Date.now(), enforced = planEnforced()) {
    if (!enforced)
        return true;
    return planView(d, now).active;
}
/**
 * A plan sent by Porchlight, cleaned. Null when it is not one.
 * @param {any} p
 * @returns {{status: string, until: number, source: string, renews: boolean} | null}
 */
function cleanPlan(p) {
    if (!p || typeof p !== "object")
        return null;
    if (!STATUSES.includes(p.status))
        return null;
    const source = SOURCES.includes(p.source) && p.source !== "comp" ? p.source : "quote";
    const until = Math.max(0, Math.min(Number(p.until) || 0, Date.now() + 3 * 366 * DAY));
    return { status: p.status, until, source, renews: p.renews === true };
}
module.exports = { planEnforced, planView, planAllows, cleanPlan, GRACE_MS };
//# sourceMappingURL=cloudPlanCheck.js.map