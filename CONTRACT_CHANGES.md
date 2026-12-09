# Community contract: additions and clarifications (feat/community-web)

Everything in BRIEF_COMMUNITY_CONTRACT.md is implemented as written. The
points below are additive (an app built strictly to the contract still works)
or pin down details the contract left open. Server: functions/src/community/.

## Additions
1. **communityReport works without X-AG-Install.** The website has no install
   identity, so a report with no header is keyed by a hashed IP (10 per day
   per network). With a header it is keyed by install (20 per day). Both count
   toward the 3-distinct-reporters auto-hide.
2. **communityRegister** also returns the cleaned `name`: `{installId, token, name}`.
   `installId` is 32 lowercase hex, `token` 64 lowercase hex. The header must be
   exactly `X-AG-Install: <32hex>.<64hex>`.
3. **communityGet** with a valid header also returns `myReview` (the caller's own
   review, `{id, stars, text, authorName, createdAt}`) when one exists, so the
   app can prefill an edit. The author can also fetch their own **hidden** item
   (other callers get 404); `item.status` is included only when `mine` is true.
4. **communityRename** returns `{ok:true, name}` and updates `authorName` on the
   caller's existing posts and reviews.

## Clarifications
5. **Look normalisation.** The server rebuilds every look field by field:
   `id = "community-<itemId>"` (steps: `"community-<itemId>-<n>"`), `name = title`
   (steps keep their own name if it passes the filter, else `"<title> <n>"`),
   `description`, `category = item category`. Accepted: `effect` 0..20 (all of
   Effects.names), `colors` up to 16 hex (stored `#rrggbb` lower case),
   `colorCounts` (1..200 each, padded/trimmed to colors), `perLed` up to 512 hex,
   `speed` clamped 0.1..5, `density` clamped 1..64, optional `subcategory`.
   Unknown keys are dropped. Rainbow (effect 7) may have no colors.
6. **Sequences without `look`:** `item.look` is set to the first step's look so
   every card has a preview.
7. **communityApplied requires the header** (dedupe is per install per UTC day).
   An author applying their own post is not counted.
8. **communityDelete** is a soft delete (`status: "removed"`); the post
   disappears everywhere.
9. **Review ids** are opaque 24-hex strings (a hash of item + install).
   `Review.createdAt` is the time of the latest edit. Reviews are one per
   install per item; resubmitting overwrites. A review a moderator removed
   cannot be resubmitted (403); a hidden one stays hidden when edited.
10. **Report `reason`**: free text up to 200 chars. Suggested leading codes:
    `hate, harassment, sexual, violence, spam, personal, impersonation,
    copyright, illegal, other` (the website sends `"<code>: <optional note>"`).
11. **Errors:** 400 bad input (message is user-ready, e.g. filter rejections),
    401 missing/invalid header ("Please open the community again to sign in."
    — the app should call communityRegister again and store the new pair),
    403 banned or not allowed, 404 not found / not live, 405 wrong method,
    413 body over 64 KB, 429 daily limit, 500 unexpected.
12. **Limits:** submit 5/day, review 30/day, report 20/day (app) or 10/day
    (web, per network), rename 5/day, register 10/day per network. UTC days.
13. **communityList:** `limit` 1..50 (default 30). The cursor is only valid for
    the same sort/category/kind/q. `q` matches word prefixes in title,
    description, author name and category. Responses without a header are
    cacheable for 30 s; results can lag writes by up to a minute.
14. **Bans** with `bannedUntil` in the past are treated as lifted.
