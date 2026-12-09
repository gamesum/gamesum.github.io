// npm run build && node functions/test_spamFilter.js — the lead spam filter.
// Real customers must always pass; when in doubt the filter does NOT mark.
const assert = require("assert");
const { checkLeadSpam } = require("./lib/spamFilter.js");
const { validateLead, botReason } = require("./lib/submitLead.js");

const spam = (message, name = "Alex") => checkLeadSpam({ name, message });

// ---- Real customer messages: never spam ----
const customers = [
  "",
  "Hi, I'd like a quote for permanent lights on my roofline. Two story house in Lehi, about 140 feet.",
  "How much for the front of the house only? We want them up before Thanksgiving.",
  "Do you service Eagle Mountain? My neighbor has your lights and we love them.",
  "Can the lights do Jazz colors for game days? Also blue and white for Hanukkah.",
  "We just bought the house and acquired a new garage last year, want lights on both.",
  "The adhesive backing on two of my track pieces came loose. Can someone come fix it?",
  "I was backing out of the driveway and noticed a section is dark.",
  "Is there financing available? What does it cost per foot?",
  "Model Home quote request from the Facebook Marketplace landing page.",
  "Free picture offer: text the picture of their house to this number. Show it in: warm white.",
  "[saw HOLIDAY100 offer]\nEmail as typed: bob@gmail",
  "Our HOA in Salt Lake (the capitol area) needs approval first, can you send specs?",
  "My business partner and I own a duplex, want a quote for both sides.",
  "Here is my house: https://maps.google.com/?q=123+Main and a photo https://imgur.com/abc",
  "My wife and I want to invest in lights this year instead of putting up the old ones.",
  "Please call after 5. Our office does SEO for dentists but we just want lights at home.",
];
for (const m of customers) {
  const v = spam(m);
  assert.strictEqual(v.spam, false, `customer message marked spam (${v.reasons}): ${m}`);
}
// A real name that happens to contain "Seo".
assert.strictEqual(spam("Need a quote", "Min-jun Seo").spam, false);

// ---- Investor / acquisition outreach: spam ----
const outreach = [
  ["My partners and I are interested in your business.", "partners and I"],
  ["We provide growth capital to home service companies.", "capital"],
  ["I represent a group of investors looking at lighting installers.", "investor"],
  ["Would you consider an investor for AFTERGLO?", "investor"],
  ["We are a private equity firm focused on the trades.", "private equity"],
  ["We are a private-equity backed platform.", "private equity"],
  ["We'd like to acquire a company like yours.", "acquire"],
  ["Open to an acquisition conversation?", "acquisition"],
  ["We offer financial backing to growing installers.", "backing"],
  ["Looking to provide backing for your business expansion.", "backing"],
  ["CAPITAL PARTNERS - quick question", "capital"],
];
for (const [m, label] of outreach) {
  const v = spam(m);
  assert.strictEqual(v.spam, true, `not caught: ${m}`);
  assert.ok(v.reasons.includes(label), `expected ${label}, got ${v.reasons}: ${m}`);
}
// Name field counts too.
assert.strictEqual(spam("Quick question about your company", "Summit Capital Group").spam, true);

// ---- Pitches and link dumps: spam ----
assert.strictEqual(spam("We can get you on the first page of Google in 30 days.").spam, true);
assert.strictEqual(spam("Affordable search engine optimization for your site.").spam, true);
assert.strictEqual(spam("Our SEO services can help.").spam, true);
assert.strictEqual(spam("We sell high quality backlinks.").spam, true);
assert.strictEqual(spam("Our lead generation services will double your sales.").spam, true);
assert.strictEqual(spam("Need business funding? Merchant cash advance in 24h.").spam, true);
const links = spam("see https://a.example https://b.example www.c.example");
assert.strictEqual(links.spam, true);
assert.ok(links.reasons.includes("3 links"));

// ---- validateLead mirrors firestore.rules ----
const base = {
  name: "Pat", email: "", phone: "8015551234", address: "1 Main St", interest: "", message: "",
  source: "landing page", status: "new", userAgent: "UA", consentText: "",
  attribution: { utm_source: "facebook" }, promoCode: "",
};
let r = validateLead({ ...base, submittedAt: "client clock" });
assert.ok("doc" in r);
assert.strictEqual(r.doc.submittedAt, undefined, "server sets submittedAt");
assert.strictEqual(r.doc.name, "Pat");
assert.ok("error" in validateLead({ ...base, name: "" }));
assert.ok("error" in validateLead({ ...base, email: "not-an-email" }));
assert.ok("error" in validateLead({ ...base, spam: false }), "clients cannot set spam");
assert.ok("error" in validateLead({ ...base, source: "other" }));
assert.ok("error" in validateLead({ ...base, preferredContact: "fax" }));
assert.ok("error" in validateLead({ ...base, marketingOptIn: "yes" }));
assert.ok("doc" in validateLead({ ...base, email: "pat@example.com", preferredContact: "text", marketingOptIn: true }));

// ---- botReason ----
assert.strictEqual(botReason("", 12000), "");
assert.strictEqual(botReason(undefined, undefined), "");
assert.strictEqual(botReason("http://x", 12000), "honeypot");
assert.strictEqual(botReason("", 900), "too-fast");

console.log("test_spamFilter: all passed");
