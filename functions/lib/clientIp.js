"use strict";
// Client IP for rate limits and logs.
//
// X-Forwarded-For is "client-supplied entries..., <address Google's front end
// saw>[, internal hops]". The leftmost entries are whatever the caller typed,
// so keying limits on them lets anyone dodge a limit or burn someone else's.
// Walk from the right instead and take the first public address: that is the
// one Google's front end appended, which the caller cannot choose.
Object.defineProperty(exports, "__esModule", { value: true });
exports.isIp = isIp;
exports.trustedClientIp = trustedClientIp;
exports.hostingClientIp = hostingClientIp;
const PRIVATE_V4 = [
    [0x0a000000, 8], // 10/8
    [0xac100000, 12], // 172.16/12
    [0xc0a80000, 16], // 192.168/16
    [0x7f000000, 8], // 127/8
    [0xa9fe0000, 16], // 169.254/16 link-local
    [0x64400000, 10], // 100.64/10 carrier-grade NAT / internal
    [0x23bf0000, 16], // 35.191/16 Google front end / health checks
    [0x82d30000, 22], // 130.211.0/22 Google front end
    // Google's own service ranges (goog.json minus Cloud customer ranges).
    // Firebase Hosting rewrites reach a function as "<client>, <Google proxy>",
    // e.g. 74.125.212.x or 64.233.172.x (probed 2026-12-16), so the proxy hop
    // must be skipped or every visitor shares one rate-limit bucket.
    [0x40e9a000, 19], // 64.233.160/19
    [0x42660000, 20], // 66.102.0/20
    [0x42f94000, 19], // 66.249.64/19
    [0x480ec000, 18], // 72.14.192/18
    [0x4a7d0000, 16], // 74.125/16
    [0x6cb10000, 17], // 108.177.0/17
    [0x8efa0000, 15], // 142.250/15
    [0xacd90000, 16], // 172.217/16
    [0xacfd0000, 16], // 172.253/16
    [0xadc20000, 16], // 173.194/16
    [0xd1558000, 17], // 209.85.128/17
    [0xd83ac000, 19], // 216.58.192/19
    [0xd8ef2000, 19], // 216.239.32/19
];
function v4ToInt(ip) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
    if (!m)
        return null;
    const p = m.slice(1).map(Number);
    if (p.some((n) => n > 255))
        return null;
    return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}
function isIpV6(ip) {
    return /^[0-9a-fA-F:]{2,39}$/.test(ip) && ip.includes(":");
}
/** True for a syntactically valid IPv4 or IPv6 address. */
function isIp(ip) {
    return v4ToInt(ip) !== null || isIpV6(ip);
}
function isInternal(ip) {
    const n = v4ToInt(ip);
    if (n !== null) {
        return PRIVATE_V4.some(([base, bits]) => {
            const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
            return ((n & mask) >>> 0) === base;
        });
    }
    const l = ip.toLowerCase();
    return l === "::1" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80:");
}
function clean(raw) {
    let s = raw.trim();
    // "[v6]:port" / "v4:port" forms
    const br = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
    if (br)
        s = br[1];
    else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s))
        s = s.replace(/:\d+$/, "");
    if (s.toLowerCase().startsWith("::ffff:") && v4ToInt(s.slice(7)) !== null)
        s = s.slice(7);
    return s;
}
/**
 * The caller's address as seen by Google's front end, or "" when unknown.
 * Never returns a value the caller can pick freely.
 */
function trustedClientIp(req) {
    const xff = String(req?.headers?.["x-forwarded-for"] || "");
    const hops = xff.split(",").map(clean).filter(Boolean);
    for (let i = hops.length - 1; i >= 0; i--) {
        const h = hops[i];
        if (!isIp(h))
            continue;
        if (isInternal(h))
            continue;
        return h;
    }
    const direct = clean(String(req?.ip || req?.socket?.remoteAddress || ""));
    return isIp(direct) ? direct : "";
}
/**
 * Same as trustedClientIp. Firebase Hosting does not send x-fah-client-ip
 * (probed 2026-12-16), so a value there could only come from a direct caller
 * and is ignored. Kept as a name for existing callers.
 */
function hostingClientIp(req) {
    return trustedClientIp(req);
}
//# sourceMappingURL=clientIp.js.map