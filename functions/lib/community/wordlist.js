"use strict";
/**
 * Community text filter word lists (data only, no logic — see filter.ts).
 *
 * How entries are matched (after normalisation: lower case, accents and
 * look-alike letters folded, l33t digits mapped back to letters, repeated
 * letters collapsed):
 *   *_WORDS  — whole words only, plus common endings (s, es, ed, er, ers,
 *              ing, y). Use for anything that is also part of innocent
 *              words ("ass" in "class", "cock" in "cocktail").
 *   *_STEMS  — matched anywhere inside a word. Only for strings that never
 *              appear inside ordinary English words.
 *   PHRASES  — multi-word sequences, matched on word boundaries.
 *   ALLOW    — words that contain a stem but are fine.
 *
 * The slur list lives in its own file (slurs.ts) so it can be reviewed and
 * extended separately.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.ALLOW = exports.PHRASES = exports.PROFANITY_STEMS = exports.PROFANITY_WORDS = void 0;
exports.PROFANITY_WORDS = [
    "ass", "arse", "asshat", "bastard", "bitch", "bitches", "bollocks", "boner",
    "bugger", "butthole", "cock", "cocks", "cunt", "dick", "dicks", "dildo",
    "douche", "fag", "feck", "jizz", "piss", "prick", "pussy", "shit", "slut",
    "tit", "tits", "titty", "turd", "twat", "wank", "wanker", "whore", "wtf",
    "stfu", "gtfo",
    // sexual content
    "sex", "sexy", "porn", "porno", "nude", "nudes", "xxx", "horny",
    "boob", "boobs", "penis", "vagina", "cum", "anal", "orgasm", "milf",
    "hentai", "onlyfans", "nsfw", "erotic", "fetish", "bdsm", "stripper",
    "hooker", "thot", "clit", "nipple", "nipples",
    // violence / self-harm
    "kys", "rape", "raped", "rapist", "suicide",
    // drugs
    "cocaine", "heroin",
];
exports.PROFANITY_STEMS = [
    "fuck", "fuk", "fck", "motherf", "shit", "bullshit", "asshole", "dumbass",
    "jackass", "fatass", "bitch", "cunt", "dickhead",
    "cocksuck", "blowjob", "handjob", "rimjob", "jerkoff", "pornhub", "xvideos",
    "dipshit", "horseshit", "goddamn", "wanker", "whore", "slutty", "pussies",
    "titties", "masturbat", "ejaculat", "deepthroat", "gangbang", "creampie",
];
exports.PHRASES = [
    "kill yourself", "kill your self", "go die", "hope you die", "neck yourself",
    "white power", "heil hitler", "sieg heil", "gas the", "race war",
    "son of a bitch", "suck my", "eat my", "blow me", "go to hell",
];
/** Contains a stem, but innocent. Compared against the normalised word. */
exports.ALLOW = [
    "shiitake", "shitake", "scunthorpe", "cockpit", "cocktail", "cocktails",
    "peacock", "hancock", "hitchcock", "shuttlecock", "dickens", "dickinson",
    "assassin", "assassins", "class", "classic", "classy", "glass", "grass",
    "brass", "bass", "mass", "pass", "passion", "compass", "embassy", "assist",
    "assorted", "hello", "shell", "shells", "hellenic", "therapist", "grape",
    "drape", "scrape", "skyscraper", "analysis", "analog", "analyst",
    "cumulative", "cucumber", "document", "titan", "titanic", "title", "titles",
    "constitution", "petite", "sextet", "sussex", "essex", "middlesex",
    "snigger", "sniggering", "niger", "nigeria", "spice", "spicy", "spick",
    "raccoon", "cocoon", "tycoon", "kunt", "fuchsia", "fucsia", "pissarro",
    "bitcoin", "prickly", "button", "buttons", "butter", "buttercup",
    "butterfly", "scrap", "scrapbook", "fuku", "fukushima", "retardant",
    "retardants", "vandyke",
];
//# sourceMappingURL=wordlist.js.map