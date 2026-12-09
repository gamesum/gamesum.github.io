"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseSort = parseSort;
exports.encodeCursor = encodeCursor;
exports.decodeCursor = decodeCursor;
exports.querySignature = querySignature;
exports.mergeOwn = mergeOwn;
exports.filterAndSort = filterAndSort;
/**
 * Sorting, filtering, search and paging for communityList. Pure, so the
 * ordering rules are unit tested without Firestore.
 */
const score_1 = require("./score");
const filter_1 = require("./filter");
function parseSort(s) {
    return s === "new" || s === "trending" ? s : "top";
}
function encodeCursor(offset, sig) {
    return Buffer.from(JSON.stringify({ o: offset, s: sig })).toString("base64url");
}
/** Offset from a cursor made for the same query, else 0. */
function decodeCursor(cursor, sig) {
    if (typeof cursor !== "string" || !cursor || cursor.length > 200)
        return 0;
    try {
        const j = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
        if (j && j.s === sig && Number.isInteger(j.o) && j.o >= 0 && j.o < 100000)
            return j.o;
    }
    catch (_) { /* bad cursor: start over */ }
    return 0;
}
function querySignature(o) {
    const sig = [o.sort, o.category || "", o.kind || "", (o.q || "").toLowerCase()].join("|").slice(0, 120);
    return o.mine ? `${sig}|mine` : sig;
}
/**
 * The cached live list with the viewer's own posts read fresh: each Cloud
 * Function runs on its own instances, so the list cache does not hear about
 * a post or delete made through communitySubmit / communityDelete for up to
 * a minute. The author must see their change at once.
 */
function mergeOwn(cached, own) {
    const ownIds = new Set(own.map((r) => r.id));
    return [
        ...cached.filter((r) => !ownIds.has(r.id)),
        ...own.filter((r) => r.d && r.d.status === "live"),
    ];
}
function searchTerms(q) {
    return (0, filter_1.fold)(q || "").split(/[^a-z0-9]+/).filter((w) => w.length >= 2).slice(0, 6);
}
function matches(d, terms) {
    if (!terms.length)
        return true;
    const words = Array.isArray(d.words) ? d.words : [];
    return terms.every((t) => words.some((w) => w.startsWith(t)));
}
function filterAndSort(rows, o, now = Date.now()) {
    const terms = searchTerms(o.q);
    let list = rows.filter((r) => (!o.category || r.d.category === o.category) &&
        (!o.kind || (r.d.kind || "look") === o.kind) &&
        matches(r.d, terms));
    if (o.sort === "new") {
        list = list.slice().sort((a, b) => (Number(b.d.createdAt) || 0) - (Number(a.d.createdAt) || 0));
    }
    else if (o.sort === "trending") {
        const t = new Map(list.map((r) => [r.id, (0, score_1.computeTrending)({
                ratingSum: Number(r.d.ratingSum) || 0, ratingCount: Number(r.d.ratingCount) || 0,
                reviewCount: Number(r.d.reviewCount) || 0, applyCount: Number(r.d.applyCount) || 0,
                createdAt: Number(r.d.createdAt) || now,
            }, now)]));
        list = list.slice().sort((a, b) => (t.get(b.id) || 0) - (t.get(a.id) || 0));
    }
    else {
        list = list.slice().sort((a, b) => (Number(b.d.score) || 0) - (Number(a.d.score) || 0)
            || (Number(b.d.createdAt) || 0) - (Number(a.d.createdAt) || 0));
    }
    const page = list.slice(o.offset, o.offset + o.limit);
    const nextOffset = o.offset + o.limit < list.length ? o.offset + o.limit : null;
    return { page, nextOffset };
}
//# sourceMappingURL=listing.js.map