"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.InputError = exports.STEP_SECONDS_MAX = exports.STEP_SECONDS_MIN = exports.STEPS_MAX = exports.STEPS_MIN = exports.NAME_MAX = exports.NAME_MIN = exports.REVIEW_MAX = exports.DESC_MAX = exports.TITLE_MAX = exports.TITLE_MIN = exports.MAX_RUN = exports.MAX_PER_LED = exports.MAX_COLORS = exports.EFFECT_COUNT = exports.KINDS = exports.CATEGORIES = void 0;
exports.validateLook = validateLook;
exports.validateSteps = validateSteps;
exports.looksLikeStaff = looksLikeStaff;
exports.validateName = validateName;
exports.validateCategory = validateCategory;
exports.validateKind = validateKind;
exports.validateTitle = validateTitle;
exports.validateDescription = validateDescription;
/**
 * Shape checks for community posts. A look is stored in exactly the JSON the
 * app's presets use (LightPattern.toJson in app/lib/models/models.dart):
 *   { id, name, description, category, subcategory?, effect, speed, density,
 *     colors, colorCounts?, perLed? }
 * Everything is rebuilt field by field; unknown keys are dropped.
 */
const filter_1 = require("./filter");
exports.CATEGORIES = ["christmas", "halloween", "holidays", "patriotic", "sports", "everyday", "party", "other"];
exports.KINDS = ["look", "sequence"];
exports.EFFECT_COUNT = 21; // Effects.names in models.dart: 0 Solid .. 20 Comets
exports.MAX_COLORS = 16;
exports.MAX_PER_LED = 512;
exports.MAX_RUN = 200;
exports.TITLE_MIN = 3, exports.TITLE_MAX = 40, exports.DESC_MAX = 200, exports.REVIEW_MAX = 500;
exports.NAME_MIN = 2, exports.NAME_MAX = 24;
exports.STEPS_MIN = 2, exports.STEPS_MAX = 20, exports.STEP_SECONDS_MIN = 10, exports.STEP_SECONDS_MAX = 3600;
class InputError extends Error {
    constructor(message) {
        super(message);
        this.status = 400;
    }
}
exports.InputError = InputError;
const HEX = /^#?([0-9a-fA-F]{6})$/;
function hex(c) {
    if (typeof c !== "string")
        return null;
    const m = HEX.exec(c.trim());
    return m ? "#" + m[1].toLowerCase() : null;
}
/** Rebuild a preset JSON or throw InputError. */
function validateLook(raw, meta) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        throw new InputError("The look is missing.");
    const effect = Number(raw.effect);
    if (!Number.isInteger(effect) || effect < 0 || effect >= exports.EFFECT_COUNT)
        throw new InputError("That effect isn't supported.");
    const colors = (Array.isArray(raw.colors) ? raw.colors : []).map(hex).filter(Boolean).slice(0, exports.MAX_COLORS);
    const perLed = (Array.isArray(raw.perLed) ? raw.perLed : []).map(hex).filter(Boolean).slice(0, exports.MAX_PER_LED);
    if (colors.length === 0 && perLed.length === 0 && effect !== 7)
        throw new InputError("The look needs at least one color.");
    let speed = Number(raw.speed);
    if (!Number.isFinite(speed))
        speed = 1;
    speed = Math.round(Math.min(5, Math.max(0.1, speed)) * 100) / 100;
    let density = Number(raw.density);
    if (!Number.isInteger(density))
        density = 4;
    density = Math.min(64, Math.max(1, density));
    const out = {
        id: meta.id, name: meta.name, description: meta.description, category: meta.category,
        effect, speed, density, colors,
    };
    if (Array.isArray(raw.colorCounts) && raw.colorCounts.length && colors.length) {
        const counts = raw.colorCounts.slice(0, colors.length).map((n) => {
            const v = Number(n);
            return Number.isInteger(v) ? Math.min(exports.MAX_RUN, Math.max(1, v)) : 1;
        });
        while (counts.length < colors.length)
            counts.push(1);
        out.colorCounts = counts;
    }
    if (perLed.length)
        out.perLed = perLed;
    const sub = (0, filter_1.cleanText)(raw.subcategory, 24);
    if (sub && /^[a-z0-9 _-]+$/i.test(sub) && (0, filter_1.checkText)(sub).ok)
        out.subcategory = sub;
    return out;
}
function validateSteps(raw, itemId, title, category) {
    if (!Array.isArray(raw))
        throw new InputError("A sequence needs a list of looks.");
    if (raw.length < exports.STEPS_MIN || raw.length > exports.STEPS_MAX) {
        throw new InputError(`A sequence needs ${exports.STEPS_MIN} to ${exports.STEPS_MAX} looks.`);
    }
    return raw.map((s, i) => {
        const seconds = Number(s && s.seconds);
        if (!Number.isFinite(seconds) || seconds < exports.STEP_SECONDS_MIN || seconds > exports.STEP_SECONDS_MAX) {
            throw new InputError(`Each look plays for ${exports.STEP_SECONDS_MIN} seconds to 1 hour.`);
        }
        const stepName = (0, filter_1.cleanText)(s && s.look && s.look.name, exports.TITLE_MAX);
        const name = stepName && (0, filter_1.checkText)(stepName).ok ? stepName : `${title} ${i + 1}`;
        const look = validateLook(s && s.look, { id: `community-${itemId}-${i + 1}`, name, description: "", category });
        return { look, seconds: Math.round(seconds) };
    });
}
/**
 * Names that pass for the company or its staff: fold look-alike digits and
 * symbols, drop every separator, then match the reserved word at the start
 * (so "A.d.m.i.n", "Admin_Team" and "4dm1n" are all caught), and "afterglo"
 * anywhere.
 */
function looksLikeStaff(name) {
    const map = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i", "|": "l" };
    const folded = name.normalize("NFKD").toLowerCase()
        .replace(/[013457@$!|]/g, (c) => map[c] || c)
        .replace(/[^a-z]/g, "");
    if (folded.includes("afterglo") || folded.includes("aftergl0"))
        return true;
    return /^(?:admin|moderator|mod|support|staff|official)/.test(folded) &&
        !/^(?:modern|mode[ls]?|support(?:er|ive))/.test(folded);
}
/** Display name: 2-24 chars, filtered. Returns the cleaned name or throws. */
function validateName(raw) {
    const name = (0, filter_1.cleanText)(raw, 40);
    if (name.length < exports.NAME_MIN || name.length > exports.NAME_MAX)
        throw new InputError(`Names are ${exports.NAME_MIN} to ${exports.NAME_MAX} characters.`);
    if (!/[\p{L}\p{N}]/u.test(name))
        throw new InputError("Names need at least one letter or number.");
    if (looksLikeStaff(name)) {
        throw new InputError("Please pick a different name.");
    }
    const f = (0, filter_1.checkText)(name);
    if (!f.ok)
        throw new InputError(f.message);
    return name;
}
function validateCategory(raw) {
    const c = String(raw || "").toLowerCase().trim();
    if (!exports.CATEGORIES.includes(c))
        throw new InputError("Pick a category.");
    return c;
}
function validateKind(raw) {
    const k = String(raw || "look").toLowerCase().trim();
    if (!exports.KINDS.includes(k))
        throw new InputError("Pick look or sequence.");
    return k;
}
function validateTitle(raw) {
    const t = (0, filter_1.cleanText)(raw, 60);
    if (t.length < exports.TITLE_MIN || t.length > exports.TITLE_MAX)
        throw new InputError(`Titles are ${exports.TITLE_MIN} to ${exports.TITLE_MAX} characters.`);
    const f = (0, filter_1.checkText)(t);
    if (!f.ok)
        throw new InputError(f.message);
    return t;
}
function validateDescription(raw) {
    const d = (0, filter_1.cleanText)(raw, 400);
    if (d.length > exports.DESC_MAX)
        throw new InputError(`Descriptions are up to ${exports.DESC_MAX} characters.`);
    const f = (0, filter_1.checkText)(d);
    if (!f.ok)
        throw new InputError(f.message);
    return d;
}
//# sourceMappingURL=validate.js.map