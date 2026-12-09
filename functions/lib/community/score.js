"use strict";
/**
 * Community ranking math. Pure functions, unit tested.
 *
 *   bayesAvg   — star average pulled toward a prior so one 5-star review
 *                doesn't outrank fifty 4.6-star ones.
 *   score      — what "Top" sorts by: the Bayesian rating, blended with how
 *                many people reviewed and used it, a gentle recency bonus and
 *                the nightly AI quality adjustment (aiRank, -1..1).
 *   trending   — what "Trending" sorts by: engagement divided by age, so new
 *                looks that people are using rise and older ones sink.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.PRIOR_WEIGHT = exports.PRIOR_MEAN = void 0;
exports.bayesAvg = bayesAvg;
exports.computeScore = computeScore;
exports.computeTrending = computeTrending;
exports.ratingAvg = ratingAvg;
exports.PRIOR_MEAN = 3.5; // stars a look is assumed to have before reviews
exports.PRIOR_WEIGHT = 5; // how many "virtual" reviews the prior is worth
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const num = (x) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
function bayesAvg(ratingSum, ratingCount, priorMean = exports.PRIOR_MEAN, priorWeight = exports.PRIOR_WEIGHT) {
    const n = Math.max(0, num(ratingCount));
    const s = Math.max(0, num(ratingSum));
    return (priorWeight * priorMean + s) / (priorWeight + n);
}
/** 0..100. Weights sum to 1 before scaling. */
function computeScore(it, now = Date.now()) {
    const bayes = bayesAvg(it.ratingSum, it.ratingCount);
    const rating = clamp((bayes - 1) / 4, 0, 1);
    const uses = clamp(Math.log10(1 + Math.max(0, num(it.applyCount))) / 3, 0, 1); // 1000 uses = full
    const talk = clamp(Math.log10(1 + Math.max(0, num(it.reviewCount))) / 2, 0, 1); // 100 reviews = full
    const ageDays = Math.max(0, (now - num(it.createdAt)) / 86400000);
    const fresh = Math.exp(-ageDays / 45);
    const ai = (clamp(num(it.aiRank), -1, 1) + 1) / 2;
    const s = 0.55 * rating + 0.15 * uses + 0.10 * talk + 0.10 * fresh + 0.10 * ai;
    return Math.round(s * 100000) / 1000;
}
/** Higher = hotter right now. Unbounded, only compared to other items. */
function computeTrending(it, now = Date.now()) {
    const bayes = bayesAvg(it.ratingSum, it.ratingCount);
    const quality = clamp((bayes - 1) / 4, 0.05, 1);
    const engagement = 1 + Math.max(0, num(it.applyCount)) + 3 * Math.max(0, num(it.ratingCount));
    const ageHours = Math.max(0, (now - num(it.createdAt)) / 3600000);
    return (engagement * quality) / Math.pow(ageHours + 2, 1.5);
}
function ratingAvg(ratingSum, ratingCount) {
    if (!ratingCount)
        return 0;
    return Math.round((ratingSum / ratingCount) * 100) / 100;
}
//# sourceMappingURL=score.js.map