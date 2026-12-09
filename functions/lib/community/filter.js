"use strict";
/**
 * Community text filter: profanity, slurs, sexual content, links, phone
 * numbers and email addresses. Used on every piece of user text (display
 * names, titles, descriptions, reviews) before it is stored.
 *
 * Obfuscation it sees through:
 *   - case, accents and look-alike letters (Cyrillic/Greek homoglyphs,
 *     full-width letters), zero-width characters
 *   - l33t spelling inside words (sh1t, f4g, @ss, $hit)
 *   - stretched letters (fuuuuck, niiiigger) — each letter of a list entry may
 *     repeat, so "night" is never read as a stretched slur
 *   - spaced or dotted letters (f u c k, f.u.c.k, f-u-c-k)
 *   - masked letters (f*ck, sh#t) against the list
 *   - links written out ("example dot com", "www", "bit.ly/...")
 *   - phone numbers with any separators, emails with " at " / " dot "
 *
 * Pure functions only — no Firestore, no network. Unit tested in
 * functions/test/community.test.js.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.fold = fold;
exports.checkText = checkText;
exports.cleanText = cleanText;
exports.cleanMultiline = cleanMultiline;
exports.searchWords = searchWords;
const wordlist_1 = require("./wordlist");
const slurs_1 = require("./slurs");
const MESSAGES = {
    language: "Please keep it friendly. That wording isn't allowed.",
    hate: "That wording isn't allowed here.",
    link: "Links and web addresses aren't allowed.",
    contact: "Phone numbers, emails and social handles aren't allowed.",
    junk: "That text doesn't look right. Please try different words.",
};
const fail = (code) => ({ ok: false, code, message: MESSAGES[code] });
// ── Normalisation ───────────────────────────────────────────────────────────
const HOMOGLYPHS = {
    // Cyrillic
    "а": "a", "в": "b", "е": "e", "ё": "e", "к": "k", "м": "m", "н": "h", "о": "o",
    "р": "p", "с": "c", "т": "t", "у": "y", "х": "x", "і": "i", "ї": "i", "ј": "j",
    "ѕ": "s", "ԁ": "d", "ԛ": "q", "ԝ": "w", "ɡ": "g",
    // Greek
    "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o",
    "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "ω": "w",
    // Misc
    "ß": "ss", "æ": "ae", "œ": "oe", "ø": "o", "ð": "d", "þ": "th", "ł": "l",
    "ı": "i",
};
// Inside words only. "1" and "|" are ambiguous (i or l), so two variants run.
const LEET_I = {
    "0": "o", "1": "i", "2": "z", "3": "e", "4": "a", "5": "s", "6": "g", "7": "t",
    "8": "b", "9": "g", "@": "a", "$": "s", "!": "i", "|": "i", "+": "t", "€": "e",
    "£": "l", "¡": "i",
};
const LEET_L = { ...LEET_I, "1": "l", "|": "l", "!": "l" };
const ZERO_WIDTH = /[​-‏‪-‮⁠-⁤﻿­]/g;
/** Lower-case, strip accents and zero-width, fold homoglyphs. Keeps spacing. */
function fold(text) {
    let s = String(text || "").replace(ZERO_WIDTH, "");
    s = s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
    let out = "";
    for (const ch of s)
        out += HOMOGLYPHS[ch] ?? ch;
    return out;
}
const TOKEN_CHARS = /[a-z0-9@$!|+€£¡*#]+/g;
/** Words after l33t mapping. Pure-digit tokens stay digits. */
function tokensOf(folded, leet) {
    const raw = folded.match(TOKEN_CHARS) || [];
    const out = [];
    for (const t of raw) {
        if (!/[a-z]/.test(t)) {
            out.push(t);
            continue;
        }
        let w = "";
        for (const ch of t)
            w += leet[ch] ?? ch;
        out.push(w);
    }
    return out;
}
// ── Pattern building ────────────────────────────────────────────────────────
/** "nigg" -> "n+i+g{2,}" : every letter may be stretched, never shrunk. */
function stretchy(word) {
    let re = "";
    let i = 0;
    while (i < word.length) {
        let j = i;
        while (j < word.length && word[j] === word[i])
            j++;
        const ch = word[i].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
        const n = j - i;
        re += n === 1 ? `${ch}+` : `${ch}{${n},}`;
        i = j;
    }
    return re;
}
const SUFFIX = "(?:s|es|ed|er|ers|ing|y|z)?";
function wordRegex(list) {
    return new RegExp(`^(?:${list.map(stretchy).join("|")})${SUFFIX}$`);
}
function stemRegex(list) {
    return new RegExp(`(?:${list.map(stretchy).join("|")})`);
}
const PROF_WORD = wordRegex(wordlist_1.PROFANITY_WORDS);
const PROF_STEM = stemRegex(wordlist_1.PROFANITY_STEMS);
const SLUR_WORD = wordRegex(slurs_1.SLUR_WORDS);
const SLUR_STEM = stemRegex(slurs_1.SLUR_STEMS);
const ALLOW_SET = new Set(wordlist_1.ALLOW);
const PHRASE_RES = wordlist_1.PHRASES.map((p) => new RegExp(`(?:^| )${p.split(" ").map(stretchy).join(" +")}(?: |$)`));
const ALL_LIST_WORDS = [...wordlist_1.PROFANITY_WORDS, ...wordlist_1.PROFANITY_STEMS, ...slurs_1.SLUR_WORDS, ...slurs_1.SLUR_STEMS];
/** Which list a single word hits, if any. */
function classifyWord(w) {
    if (!w || ALLOW_SET.has(w))
        return null;
    if (SLUR_WORD.test(w) || SLUR_STEM.test(w))
        return "hate";
    if (PROF_WORD.test(w) || PROF_STEM.test(w))
        return "language";
    return null;
}
/** f*ck, sh#t: masked letters compared against list entries of that shape. */
function maskedHit(token) {
    if (!/[*#]/.test(token) || !/[a-z]/.test(token))
        return null;
    if (token.length < 3 || token.length > 14)
        return null;
    const re = new RegExp("^" + token.replace(/[*#]/g, "[a-z]") + "$");
    for (const w of ALL_LIST_WORDS) {
        if (w.length === token.length && re.test(w)) {
            return slurs_1.SLUR_WORDS.includes(w) || slurs_1.SLUR_STEMS.includes(w) ? "hate" : "language";
        }
    }
    return null;
}
function wordsCheck(folded, leet) {
    const tokens = tokensOf(folded, leet);
    let worst = null;
    const note = (r) => {
        if (r === "hate")
            worst = "hate";
        else if (r === "language" && worst !== "hate")
            worst = "language";
    };
    for (const t of tokens) {
        const clean = t.replace(/[^a-z]/g, "");
        note(classifyWord(clean));
        note(maskedHit(t));
    }
    // Spaced-out letters: join every run of single-letter tokens. "f u c k".
    let run = "";
    const flush = () => { if (run.length >= 3)
        note(classifyWord(run)); run = ""; };
    for (const t of tokens) {
        const clean = t.replace(/[^a-z]/g, "");
        if (clean.length === 1)
            run += clean;
        else
            flush();
    }
    flush();
    // Phrases on the letters-only spaced text.
    const spaced = " " + tokens.map((t) => t.replace(/[^a-z0-9]/g, "")).filter(Boolean).join(" ") + " ";
    if (PHRASE_RES.some((re) => re.test(spaced.trim())))
        note("language");
    return worst;
}
// ── Links and contact details ───────────────────────────────────────────────
const TLDS = "com|net|org|io|co|us|uk|ca|ly|gg|tv|me|app|xyz|info|biz|shop|store|link|site|online|live|club|top|ru|cn|de|fr|au|in|to|be|tk|ml|ga|cf|gq|ai|dev|page|fun|vip|win|bet|cc|ws";
const LINK_RES = [
    /\bhttps?\s*:\s*\/\//i,
    /\bwww\s*\./i,
    /\bh\s*t\s*t\s*p\s*s?\b/i,
    // A literal dot must touch both sides ("fun. Me too" is not a link); a
    // spelled-out dot may be spaced ("example dot com").
    new RegExp(`\\b[a-z0-9][a-z0-9-]{0,62}(?:\\.|\\s*[([]\\s*dot\\s*[)\\]]\\s*|\\s+dot\\s+)(?:${TLDS})\\b`, "i"),
    /\b(?:bit\.ly|tinyurl|t\.me|discord\.gg|linktr\.ee)\b/i,
];
const CONTACT_RES = [
    /[a-z0-9._%+-]+\s*(?:@|\(\s*at\s*\)|\[\s*at\s*\]|\s+at\s+)\s*[a-z0-9-]+\s*(?:\.|\s+dot\s+)\s*[a-z]{2,}/i,
    /\b(?:gmail|yahoo|hotmail|outlook|icloud|aol|protonmail)\b/i,
    /(?:^|\s)@[a-z0-9_.]{3,}/i,
    /\b(?:insta|instagram|snapchat|snap|tiktok|telegram|whatsapp|venmo|cashapp|paypal|discord|kik)\s*[:@-]/i,
    /\b(?:dm|text)\s+me\b/i,
];
/** A phone number: the usual US shapes, or 10+ digits with any separators. */
function hasPhone(text) {
    if (/(?:^|\D)(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?:\D|$)/.test(text))
        return true;
    if (/(?:^|\D)\d{3}[\s.-]\d{4}(?:\D|$)/.test(text))
        return true;
    const joined = text.replace(/(\d)[\s().\-_/+]{1,3}(?=\d)/g, "$1");
    return /\d{10,}/.test(joined);
}
// ── Public API ──────────────────────────────────────────────────────────────
/**
 * Check one piece of user text. Returns {ok:true} or {ok:false, code,
 * message} with a short plain message to show the user.
 */
function checkText(text) {
    const raw = String(text ?? "");
    if (!raw.trim())
        return { ok: true };
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(raw))
        return fail("junk");
    const folded = fold(raw);
    // Hate-symbol numbers, checked before l33t mapping turns them into letters.
    if (/(?:^|\D)14\s*[/\\-]?\s*88(?:\D|$)/.test(folded))
        return fail("hate");
    for (const re of LINK_RES)
        if (re.test(folded))
            return fail("link");
    for (const re of CONTACT_RES)
        if (re.test(folded))
            return fail("contact");
    if (hasPhone(folded))
        return fail("contact");
    const a = wordsCheck(folded, LEET_I);
    const b = a === "hate" ? a : wordsCheck(folded, LEET_L);
    const worst = a === "hate" || b === "hate" ? "hate" : (a || b);
    if (worst)
        return fail(worst);
    // Wall of repeated characters / no letters at all in a long text.
    if (/(.)\1{9,}/.test(folded))
        return fail("junk");
    return { ok: true };
}
/** Collapse whitespace, strip control characters, trim, cap length. */
function cleanText(text, max) {
    return String(text ?? "")
        .replace(ZERO_WIDTH, "")
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
}
/** Like cleanText but keeps single line breaks (review text). */
function cleanMultiline(text, max) {
    return String(text ?? "")
        .replace(ZERO_WIDTH, "")
        .replace(/\r\n?/g, "\n")
        .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, " ")
        .replace(/[ \t]+/g, " ")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, max);
}
/** Lower-case search words for a document (title, description, author). */
function searchWords(...parts) {
    const set = new Set();
    for (const p of parts) {
        for (const w of fold(p).split(/[^a-z0-9]+/)) {
            if (w.length >= 2 && set.size < 60)
                set.add(w);
        }
    }
    return [...set];
}
//# sourceMappingURL=filter.js.map