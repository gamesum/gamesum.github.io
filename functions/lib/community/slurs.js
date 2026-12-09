"use strict";
/**
 * Slurs and hate terms (data only). Kept apart from the general word list so
 * it can be reviewed on its own. Matching rules are the same as wordlist.ts:
 * SLUR_STEMS match inside any word, SLUR_WORDS only as whole words because
 * they also occur inside ordinary words or names.
 *
 * Content warning: this file lists offensive terms so that they can be
 * blocked. Nothing here is ever shown to users.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SLUR_WORDS = exports.SLUR_STEMS = void 0;
exports.SLUR_STEMS = [
    "nigger", "nigga", "niggaz", "nigg", "faggot", "fagot", "kike", "chink",
    "wetback", "beaner", "raghead", "towelhead", "sandnigger", "gook", "tranny",
    "retard", "spastic", "kyke", "zipperhead", "shemale", "cameljockey",
    "porchmonkey", "junglebunny", "coonass", "golliwog", "pickaninny",
];
exports.SLUR_WORDS = [
    "coon", "coons", "spic", "spics", "dyke", "dykes", "wop", "wops", "jap", "japs",
    "paki", "pakis", "gyp", "gypo", "gyppo", "chinaman", "redskin", "redskins",
    "squaw", "negro", "negroes", "homo", "homos", "lesbo", "fags", "tard",
    "kraut", "dago", "hymie", "yid", "abo", "abbo", "gringo",
    "honky", "honkey", "nazi", "nazis", "hitler", "kkk",
];
//# sourceMappingURL=slurs.js.map