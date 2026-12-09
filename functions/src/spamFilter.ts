/**
 * Server keyword filter for website quote requests (contact_submissions).
 *
 * The lead forms get bot / cold-outreach messages ("my partners and I would
 * like to discuss capital for your business..."). Those are still saved, but
 * marked spam: true, and get no lead email, no text and no Porchlight forward.
 *
 * Rule of thumb: real customers ask about lights, houses, prices and dates.
 * When a phrase could plausibly come from a homeowner, it is NOT listed here.
 * Missing one spam message costs one email; marking a real customer costs a job.
 */

/** Investor / acquisition outreach. Word-ish matches, case-insensitive. */
const INVESTOR: Array<[string, RegExp]> = [
  ["capital", /\bcapital\b/i],
  ["investor", /\binvestors?\b/i],
  // "backing" alone is too risky (adhesive backing, backing out of a driveway),
  // so only the money sense of it.
  ["backing", /\b(?:financial|capital|growth|strategic|equity|investor|investment)\s+backing\b|\bbacking\s+(?:for|of|to)\s+(?:your|the)\s+(?:business|company|growth|expansion)\b/i],
  ["acquire", /\bacquire\b/i],
  ["acquisition", /\bacquisitions?\b/i],
  ["partners and I", /\bpartners\s+and\s+i\b/i],
  ["private equity", /\bprivate[\s-]+equity\b/i],
];

/** SEO / marketing / funding pitches. Phrases only, never single common words. */
const PITCH: Array<[string, RegExp]> = [
  ["seo", /\bsearch\s+engine\s+optimi[sz]ation\b|\bseo\s+(?:services?|agency|expert|specialist|audit|package|team)\b/i],
  ["seo", /\bfirst\s+page\s+(?:of|on)\s+google\b|\brank(?:ing)?\s+(?:higher\s+)?(?:on|in)\s+google\b|\bgoogle\s+rankings?\b/i],
  ["seo", /\bbacklinks?\b|\bguest\s+posts?\b|\bdomain\s+authority\b/i],
  ["marketing pitch", /\b(?:web\s*design|website\s+design|lead\s+generation|digital\s+marketing)\s+(?:services?|agency|company|package)\b/i],
  ["marketing pitch", /\b(?:increase|boost|grow|double)\s+your\s+(?:sales|revenue|traffic|leads|online\s+presence)\b/i],
  ["funding pitch", /\bmerchant\s+cash\s+advance\b|\bbusiness\s+(?:funding|loans?|line\s+of\s+credit)\b/i],
];

const LINK = /https?:\/\/|\bwww\./gi;
const MAX_LINKS = 2;

export interface SpamVerdict {
  spam: boolean;
  /** Short labels of what matched, saved on the document for review. */
  reasons: string[];
}

/** Checks the free-text parts of a lead (name and message). */
export function checkLeadSpam(d: { name?: unknown; message?: unknown }): SpamVerdict {
  const name = String(d.name ?? "");
  const message = String(d.message ?? "");
  const text = `${name}\n${message}`;
  const reasons: string[] = [];
  for (const [label, re] of [...INVESTOR, ...PITCH]) {
    if (re.test(text) && !reasons.includes(label)) reasons.push(label);
  }
  const links = (message.match(LINK) || []).length;
  if (links > MAX_LINKS) reasons.push(`${links} links`);
  return { spam: reasons.length > 0, reasons };
}
