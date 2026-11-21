import assert from "node:assert/strict";
import { test } from "node:test";
import { matchingPokemonReleaseReward, validCombatReward, validPokemonReleaseClaim, validPokemonReleaseOutbox, type CombatReward } from "../src/lib/shop/combatRewards";

const claim = { captureId: "captured-pokemon", epoch: 4 };
const receipt: CombatReward = {
  rewardId: "release:4:captured-pokemon", userId: 7, source: "pokemon-release", captureId: claim.captureId,
  epoch: 4, amount: 150, walletRevision: 8, status: "credited",
};
test("release claims bind the exact capture and game epoch and reject duplicate outbox identities", () => {
  assert(validPokemonReleaseClaim(claim));
  for (const captureId of ["", "wrong/id", "x".repeat(129), 1]) assert.equal(validPokemonReleaseClaim({ ...claim, captureId }), false);
  for (const epoch of [-1, 1.5, "4", null, Number.MAX_SAFE_INTEGER + 1]) assert.equal(validPokemonReleaseClaim({ ...claim, epoch }), false);
  assert(validPokemonReleaseOutbox([claim, { ...claim, epoch: 5 }]));
  assert.equal(validPokemonReleaseOutbox([claim, claim]), false);
  assert.equal(validPokemonReleaseOutbox(null), false);
});
test("release receipts accept only the fixed 150 credit or a terminal zero stale-game rejection", () => {
  assert(validCombatReward(receipt));
  assert(validCombatReward({ ...receipt, status: "rejected", amount: 0, reason: "STALE_GAME" }));
  for (const amount of [0, 149, 151]) assert.equal(validCombatReward({ ...receipt, amount }), false);
  assert.equal(validCombatReward({ ...receipt, status: "debited" }), false);
  assert.equal(validCombatReward({ ...receipt, status: "rejected", amount: 150, reason: "STALE_GAME" }), false);
  assert.equal(validCombatReward({ ...receipt, status: "rejected", amount: 0 }), false);
});
test("a release receipt cannot carry another reward identity, an item bundle or a client-selected amount", () => {
  for (const fields of [{ rewardId: "release:5:captured-pokemon" }, { captureId: "other" }, { encounterId: "battle" },
    { battleId: "battle" }, { color: "pink" }, { presetId: "kanto-brock" }, { items: { tm: 1 } }, { badgeId: "boulder" },
    { rewardBundleVersion: 1 }, { penaltyVersion: 1 }, { nominalAmount: 150 }, { balanceBefore: 500 }, { balanceAfter: 650 }])
    assert.equal(validCombatReward({ ...receipt, ...fields }), false);
});
test("only the authenticated user's exact capture and epoch receipt settles a release claim", () => {
  assert(matchingPokemonReleaseReward(claim, receipt, 7));
  assert.equal(matchingPokemonReleaseReward(claim, receipt, 8), false);
  assert.equal(matchingPokemonReleaseReward({ ...claim, epoch: 5 }, receipt, 7), false);
  assert.equal(matchingPokemonReleaseReward({ ...claim, captureId: "other" }, receipt, 7), false);
  assert.equal(matchingPokemonReleaseReward(claim, { ...receipt, amount: 300 }, 7), false);
});
test("maximum capture and safe epoch IDs fit release receipts while historic source limits stay unchanged", () => {
  const captureId = "x".repeat(128), epoch = Number.MAX_SAFE_INTEGER;
  assert(validCombatReward({ ...receipt, captureId, epoch, rewardId: `release:${epoch}:${captureId}` }));
  assert.equal(validCombatReward({ ...receipt, captureId: "x".repeat(129), rewardId: `release:4:${"x".repeat(129)}` }), false);
  assert.equal(validCombatReward({ ...receipt, source: "local-trainer", rewardId: "x".repeat(135) }), false);
});
