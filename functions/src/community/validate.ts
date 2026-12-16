/**
 * Shape checks for community posts. A look is stored in exactly the JSON the
 * app's presets use (LightPattern.toJson in app/lib/models/models.dart):
 *   { id, name, description, category, subcategory?, effect, speed, density,
 *     colors, colorCounts?, perLed? }
 * Everything is rebuilt field by field; unknown keys are dropped.
 */
import { checkText, cleanText } from "./filter";

export const CATEGORIES = ["christmas", "halloween", "holidays", "patriotic", "sports", "everyday", "party", "other"] as const;
export const KINDS = ["look", "sequence"] as const;
export type Category = typeof CATEGORIES[number];
export type Kind = typeof KINDS[number];

export const EFFECT_COUNT = 21;  // Effects.names in models.dart: 0 Solid .. 20 Comets
export const MAX_COLORS = 16;
export const MAX_PER_LED = 512;
export const MAX_RUN = 200;
export const TITLE_MIN = 3, TITLE_MAX = 40, DESC_MAX = 200, REVIEW_MAX = 500;
export const NAME_MIN = 2, NAME_MAX = 24;
export const STEPS_MIN = 2, STEPS_MAX = 20, STEP_SECONDS_MIN = 10, STEP_SECONDS_MAX = 3600;

export class InputError extends Error {
  status = 400;
  constructor(message: string) { super(message); }
}

const HEX = /^#?([0-9a-fA-F]{6})$/;
function hex(c: unknown): string | null {
  if (typeof c !== "string") return null;
  const m = HEX.exec(c.trim());
  return m ? "#" + m[1].toLowerCase() : null;
}

export interface Look {
  id: string; name: string; description: string; category: string; subcategory?: string;
  effect: number; speed: number; density: number; colors: string[];
  colorCounts?: number[]; perLed?: string[];
}

/** Rebuild a preset JSON or throw InputError. */
export function validateLook(raw: any, meta: { id: string; name: string; description: string; category: string }): Look {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InputError("The look is missing.");
  const effect = Number(raw.effect);
  if (!Number.isInteger(effect) || effect < 0 || effect >= EFFECT_COUNT) throw new InputError("That effect isn't supported.");
  const colors = (Array.isArray(raw.colors) ? raw.colors : []).map(hex).filter(Boolean).slice(0, MAX_COLORS) as string[];
  const perLed = (Array.isArray(raw.perLed) ? raw.perLed : []).map(hex).filter(Boolean).slice(0, MAX_PER_LED) as string[];
  if (colors.length === 0 && perLed.length === 0 && effect !== 7) throw new InputError("The look needs at least one color.");
  let speed = Number(raw.speed);
  if (!Number.isFinite(speed)) speed = 1;
  speed = Math.round(Math.min(5, Math.max(0.1, speed)) * 100) / 100;
  let density = Number(raw.density);
  if (!Number.isInteger(density)) density = 4;
  density = Math.min(64, Math.max(1, density));
  const out: Look = {
    id: meta.id, name: meta.name, description: meta.description, category: meta.category,
    effect, speed, density, colors,
  };
  if (Array.isArray(raw.colorCounts) && raw.colorCounts.length && colors.length) {
    const counts = raw.colorCounts.slice(0, colors.length).map((n: unknown) => {
      const v = Number(n);
      return Number.isInteger(v) ? Math.min(MAX_RUN, Math.max(1, v)) : 1;
    });
    while (counts.length < colors.length) counts.push(1);
    out.colorCounts = counts;
  }
  if (perLed.length) out.perLed = perLed;
  const sub = cleanText(raw.subcategory, 24);
  if (sub && /^[a-z0-9 _-]+$/i.test(sub) && checkText(sub).ok) out.subcategory = sub;
  return out;
}

export interface Step { look: Look; seconds: number; }

export function validateSteps(raw: any, itemId: string, title: string, category: string): Step[] {
  if (!Array.isArray(raw)) throw new InputError("A sequence needs a list of looks.");
  if (raw.length < STEPS_MIN || raw.length > STEPS_MAX) {
    throw new InputError(`A sequence needs ${STEPS_MIN} to ${STEPS_MAX} looks.`);
  }
  return raw.map((s: any, i: number) => {
    const seconds = Number(s && s.seconds);
    if (!Number.isFinite(seconds) || seconds < STEP_SECONDS_MIN || seconds > STEP_SECONDS_MAX) {
      throw new InputError(`Each look plays for ${STEP_SECONDS_MIN} seconds to 1 hour.`);
    }
    const stepName = cleanText(s && s.look && s.look.name, TITLE_MAX);
    const name = stepName && checkText(stepName).ok ? stepName : `${title} ${i + 1}`;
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
export function looksLikeStaff(name: string): boolean {
  const map: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i", "|": "l" };
  const folded = name.normalize("NFKD").toLowerCase()
    .replace(/[013457@$!|]/g, (c) => map[c] || c)
    .replace(/[^a-z]/g, "");
  if (folded.includes("afterglo") || folded.includes("aftergl0")) return true;
  return /^(?:admin|moderator|mod|support|staff|official)/.test(folded) &&
    !/^(?:modern|mode[ls]?|support(?:er|ive))/.test(folded);
}

/** Display name: 2-24 chars, filtered. Returns the cleaned name or throws. */
export function validateName(raw: unknown): string {
  const name = cleanText(raw, 40);
  if (name.length < NAME_MIN || name.length > NAME_MAX) throw new InputError(`Names are ${NAME_MIN} to ${NAME_MAX} characters.`);
  if (!/[\p{L}\p{N}]/u.test(name)) throw new InputError("Names need at least one letter or number.");
  if (looksLikeStaff(name)) {
    throw new InputError("Please pick a different name.");
  }
  const f = checkText(name);
  if (!f.ok) throw new InputError(f.message);
  return name;
}

export function validateCategory(raw: unknown): Category {
  const c = String(raw || "").toLowerCase().trim();
  if (!(CATEGORIES as readonly string[]).includes(c)) throw new InputError("Pick a category.");
  return c as Category;
}

export function validateKind(raw: unknown): Kind {
  const k = String(raw || "look").toLowerCase().trim();
  if (!(KINDS as readonly string[]).includes(k)) throw new InputError("Pick look or sequence.");
  return k as Kind;
}

export function validateTitle(raw: unknown): string {
  const t = cleanText(raw, 60);
  if (t.length < TITLE_MIN || t.length > TITLE_MAX) throw new InputError(`Titles are ${TITLE_MIN} to ${TITLE_MAX} characters.`);
  const f = checkText(t);
  if (!f.ok) throw new InputError(f.message);
  return t;
}

export function validateDescription(raw: unknown): string {
  const d = cleanText(raw, 400);
  if (d.length > DESC_MAX) throw new InputError(`Descriptions are up to ${DESC_MAX} characters.`);
  const f = checkText(d);
  if (!f.ok) throw new InputError(f.message);
  return d;
}
