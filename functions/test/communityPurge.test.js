// 90-day purge of removed community posts and reviews.
const test = require("node:test");
const assert = require("node:assert");
const { FakeFirestore } = require("./fakeFirestore");
const store = require("../lib/community/store");
const { purgeRemoved, REMOVED_KEEP_MS } = require("../lib/community/purge");

test("removed posts older than 90 days are deleted with their reviews; newer and live stay", async () => {
  const db = new FakeFirestore();
  store._setDbForTests(db);
  const now = 1_800_000_000_000;
  const old = now - REMOVED_KEEP_MS - 1000;
  await db.collection("communityItems").doc("old").set({ status: "removed", removedAt: old });
  await db.collection("communityItems").doc("recent").set({ status: "removed", removedAt: now - 1000 });
  await db.collection("communityItems").doc("live").set({ status: "live", createdAt: old });
  await db.collection("communityReviews").doc("r1").set({ itemId: "old", status: "live" });
  await db.collection("communityReviews").doc("r2").set({ itemId: "live", status: "removed", moderatedAt: old });
  await db.collection("communityReviews").doc("r3").set({ itemId: "live", status: "live" });
  const r = await purgeRemoved(now);
  assert.deepStrictEqual(r, { items: 1, reviews: 2 });
  const ex = async (c, id) => (await db.collection(c).doc(id).get()).exists;
  assert.equal(await ex("communityItems", "old"), false);
  assert.equal(await ex("communityItems", "recent"), true);
  assert.equal(await ex("communityItems", "live"), true);
  assert.equal(await ex("communityReviews", "r1"), false);
  assert.equal(await ex("communityReviews", "r2"), false);
  assert.equal(await ex("communityReviews", "r3"), true);
});
