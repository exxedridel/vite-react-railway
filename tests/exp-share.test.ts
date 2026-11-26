import assert from "node:assert/strict";
import { test } from "node:test";
import { Battle } from "@pkmn/sim";
import reducer, { commitEmeraldAction, executePokemonMove, type PartyState } from "../src/slices/partySlice";
import { createLeveledPokemon, changeLevel, getCurrentHp, getMaxHp, neutralBattleStages } from "../src/lib/pokemonStats";
import { trainerMoves, trainerSpecies } from "../src/lib/trainerBattle/catalog";
import { createTrainerBattleSession, validTrainerBattleSession } from "../src/lib/trainerBattle/model";
import { chooseTrainerAction, forfeitTrainerBattle, startTrainerBattle } from "../src/lib/trainerBattle/engine";
import { pvpTeamPatches } from "../src/lib/pvp/battleAdapter";
import { emptyBattleField } from "../src/lib/battleField";
import { battleContextKey } from "../src/lib/battleEngine";
import { combatKey } from "../src/lib/emerald/types";
import { runPlayerActionWithAutomaticOpponent } from "../src/lib/opponentAutomation";
import { prepareAutomaticBallCaptureParty } from "../src/lib/shop/ballCapture";
import { finishLocalBattleRewards, hasExpShare, levelRewardTotal, recordLocalOpponentDefeat, validCombatDefeatReward, validCombatRewardLedger, validLocalBattleRewards } from "../src/lib/battleRewards";
import { CONSUMABLE_ITEM_IDS, USABLE_ITEM_IDS, SHOP_ITEM_IDS } from "../src/lib/shop/types";
import type { CapturedPokemon } from "../src/types/pokemon";
import type { TrainerBattleSession, TrainerChoice } from "../src/lib/trainerBattle/types";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const seed: [number, number, number, number] = [1, 2, 3, 4];
function member(captureId: string, level = 20, speciesId = 65, moveIds = [94, 150]): CapturedPokemon {
  const species = trainerSpecies.find((entry) => entry.id === speciesId)!;
  return { captureId, pokemon: createLeveledPokemon({ id: species.id, name: species.name, image: null,
    types: [...species.types], stats: clone(species.baseStats),
    learnset: { versionGroup: "emerald", moves: moveIds.map((id) => ({ id, name: `move-${id}` })) } }, undefined, level),
    moves: moveIds.map((id) => ({ ...clone(trainerMoves.find((move) => move.id === id)!), currentPp: 5 })), statuses: [], statusTurns: {} };
}
function setHp(capture: CapturedPokemon, hp: number) { capture.pokemon.stats.find((stat) => stat.name === "hp")!.value = hp; }
function roster(): CapturedPokemon[] {
  const living = member("living", 10), fainted = member("fainted", 15), maximum = member("maximum", 100);
  setHp(living, 17); living.statuses = ["poisoned"];
  setHp(fainted, 0); fainted.statuses = ["poisoned"]; fainted.moves![0].currentPp = 0;
  maximum.moves![0].currentPp = 0;
  return [member("own"), living, fainted, maximum];
}
function local(stock = 1, wild = false): PartyState {
  const before = reducer(undefined, { type: "test/init" }), opponent = member("opponent", 20, 35, [150]);
  setHp(opponent, 1);
  return { ...before, starterClaimed: true,
    gameSettings: { version: 1, ruleset: "rse-emerald", regions: ["kanto"], startingLevel: 5, hpMultiplier: 1.3 },
    pokemons: roster(), bag: { ...before.bag!, items: { "exp-share": stock, "great-ball": 2 } },
    opponent: { kind: wild ? "wild" : "trainer", encounterId: "exp-share-local", pokemon: opponent.pokemon,
      moves: opponent.moves, statuses: [], stages: neutralBattleStages(), automation: { enabled: true, catalogRevision: 0 } },
    battleField: { ...emptyBattleField(), activeCaptureId: "own" } };
}
function resolve(party: PartyState) {
  const update = runPlayerActionWithAutomaticOpponent(party, "own", { kind: "move", moveId: 94 }, seed, "exp-share-turn");
  const action = commitEmeraldAction({ expected: combatKey(party), update, id: "exp-share-turn" });
  return { update, action, party: reducer(party, action) };
}
function setup(a: CapturedPokemon[], b: CapturedPokemon[], immediate = true, eligible: ("a" | "b")[] = ["a"], shared: ("a" | "b")[] = ["a"]): TrainerBattleSession {
  const session = createTrainerBattleSession();
  session.teams.a = { name: "Player A", pokemons: a, activeCaptureId: a[0].captureId };
  session.teams.b = { name: "Player B", pokemons: b, activeCaptureId: b[0].captureId };
  session.rewards = { version: 1, expShareEligibleSides: shared, defeats: [],
    ...(immediate ? { timing: "immediate" as const, eligibleSides: eligible, appliedCount: 0 } : {}) };
  return session;
}
function turn(session: TrainerBattleSession, a: TrainerChoice = { kind: "move", moveId: 94 }, b: TrainerChoice = { kind: "move", moveId: 150 }) {
  return chooseTrainerAction(chooseTrainerAction(clone(session), "a", a), "b", b);
}

test("Exp. Share is one passive catalog item, excluded from every consumable/use list", () => {
  assert(SHOP_ITEM_IDS.includes("exp-share"));
  assert.equal((CONSUMABLE_ITEM_IDS as readonly string[]).includes("exp-share"), false);
  assert.equal((USABLE_ITEM_IDS as readonly string[]).includes("exp-share"), false);
  assert.equal(hasExpShare(local(0)), false);
  assert(hasExpShare(local(1)));
  assert(hasExpShare(local(9)));
});
for (const stock of [0, 1, 3]) test(`local KO with Exp. Share stock${stock} saves normal author levels plus one per other Party member without consuming stock`, () => {
  const before = local(stock), original = clone(before), result = resolve(before), sharing = stock > 0;
  assert.deepEqual(before, original);
  assert.equal(result.update.pokemons[0].pokemon.level, 20, "native battle stats remain frozen until the checked Party turn saves");
  assert.equal(result.party.pokemons[0].pokemon.level, 22);
  for (const index of [1, 2, 3]) {
    const previous = before.pokemons[index], after = result.party.pokemons[index];
    const expected = changeLevel(previous.pokemon as ReturnType<typeof createLeveledPokemon>, Math.min(100, previous.pokemon.level! + (sharing ? 1 : 0)));
    assert.equal(after.pokemon.level, expected.level);
    assert.equal(getCurrentHp(after.pokemon), getCurrentHp(expected));
    assert.deepEqual(after.moves, previous.moves);
    assert.deepEqual(after.statuses, previous.statuses);
  }
  assert.equal(getCurrentHp(result.party.pokemons[2].pokemon), 0);
  assert.deepEqual(result.party.bag, before.bag);
  assert.deepEqual(result.party.localBattleRewards!.defeats[0].sharedCaptureIds, sharing ? ["living", "fainted", "maximum"] : undefined);
  assert.equal(result.party.localBattleRewards!.appliedCount, 1);
  assert(validLocalBattleRewards(result.party.localBattleRewards));
  assert.deepEqual(reducer(result.party, result.action), result.party, "replay cannot award levels or consume the permanent item again");
});
test("Exp. Share does not draw extra randomness or change move damage, native choices, or PP", () => {
  const without = resolve(local(0)), withItem = resolve(local(1));
  assert.deepEqual(JSON.parse(without.update.emerald!.engine).prng, JSON.parse(withItem.update.emerald!.engine).prng);
  assert.deepEqual(without.update.results, withItem.update.results);
  assert.equal(withItem.party.pokemons[0].moves![0].currentPp, 4);
});
test("a successful capture freezes only the pre-capture Party as shared recipients, and the newly caught Pokemon keeps its own level", async () => {
  const before = local(2, true);
  const after = await prepareAutomaticBallCaptureParty(before, "own", "great-ball", { userId: 2, clientId: "exp-browser", requestId: "exp-capture" },
    seed, "newly-caught", undefined, { captureDifficulty: 0, captureRevision: 0 }, () => 20);
  assert.equal(after.lastCaptureResult!.outcome, "caught");
  assert.deepEqual(after.localBattleRewards!.defeats[0].sharedCaptureIds, ["living", "fainted", "maximum"]);
  assert.deepEqual(after.pokemons.map((capture) => capture.pokemon.level), [22, 11, 16, 100, 20]);
  assert.equal(getCurrentHp(after.pokemons[2].pokemon), 0);
  assert.equal(after.bag!.items!["exp-share"], 2);
  assert.equal(before.bag!.items!["great-ball"], 2);
});
test("a missed capture never invents a victory or shared level award", async () => {
  const before = local(1, true);
  const after = await prepareAutomaticBallCaptureParty(before, "own", "great-ball", { userId: 2, clientId: "exp-browser", requestId: "exp-miss" },
    seed, "not-caught", undefined, { captureDifficulty: 0, captureRevision: 0 }, () => { throw new Error("a miss cannot roll"); }, false);
  assert.equal(after.lastCaptureResult!.outcome, "escaped");
  assert.deepEqual(after.pokemons.map((capture) => capture.pokemon.level), before.pokemons.map((capture) => capture.pokemon.level));
  assert.equal(after.localBattleRewards?.defeats.length ?? 0, 0);
  assert.equal(after.bag!.items!["exp-share"], 1);
});
test("legacy manual KOs also freeze and apply Exp. Share recipients", () => {
  const before = local();
  delete before.opponent!.automation;
  const action = executePokemonMove({ captureId: "own", moveId: 94, commandId: "exp-legacy", conditionsConfirmed: true,
    expectedContext: battleContextKey(before.pokemons[0], before.opponent!, before.battleField) });
  action.payload.rolls = { accuracy: 0, critical: 0.9, extra: Array(64).fill(0.9) };
  const after = reducer(before, action);
  assert.deepEqual(after.pokemons.map((capture) => capture.pokemon.level), [22, 11, 16, 100]);
  assert.deepEqual(after.localBattleRewards!.defeats[0].sharedCaptureIds, ["living", "fainted", "maximum"]);
  assert.deepEqual(reducer(after, action), after);
});
test("old pending/applied events retain their bytes and never acquire retroactive shared rewards when a new event is appended", () => {
  const party = local(), old = { id: "old-event", winnerSide: "a" as const, winnerCaptureId: "own", defeatedSide: "b" as const,
    defeatedCaptureId: "opponent", winnerLevel: 20, defeatedLevel: 20, levels: 1 as const };
  party.localBattleRewards = { version: 1, encounterId: party.opponent!.encounterId!, appliedCount: 0, defeats: [old] };
  const prefix = JSON.stringify(old);
  finishLocalBattleRewards(party);
  assert.deepEqual(party.pokemons.map((capture) => capture.pokemon.level), [21, 10, 15, 100]);
  recordLocalOpponentDefeat(party, "own", "new-event");
  finishLocalBattleRewards(party);
  assert.equal(JSON.stringify(party.localBattleRewards.defeats[0]), prefix);
  assert.deepEqual(party.pokemons.map((capture) => capture.pokemon.level), [22, 11, 16, 100]);
  const restored = clone(party);
  finishLocalBattleRewards(restored);
  assert.deepEqual(restored, party);
});
test("immediate admin rewards progress every eligible teammate during combat and final absolute patches never apply them twice", () => {
  const first = member("first", 20, 35, [150]), second = member("second", 20, 35, [150]);
  setHp(first, 1); setHp(second, 1);
  let session = startTrainerBattle(setup(roster(), [first, second]), seed);
  session = turn(session);
  assert.equal(session.phase, "battle");
  assert.deepEqual(session.teams.a.pokemons.map((capture) => capture.pokemon.level), [22, 11, 16, 100]);
  assert.equal(session.rewards!.appliedCount, 1);
  const native = Battle.fromJSON(session.runtime!.engine);
  assert.equal(native.p1.active[0].level, 22);
  const fainted = native.p1.pokemon.find((pokemon) => pokemon.set.name === "a2")!;
  assert.equal(fainted.level, 16); assert.equal(fainted.hp, 0); assert.equal(fainted.fainted, true);
  assert.equal(native.p1.pokemonLeft, 3);
  assert(session.history[0].highlights.some((message) => message.includes("nivel 10 → 11")));
  session = chooseTrainerAction(clone(session), "b", { kind: "switch", captureId: "second" });
  session = turn(session);
  assert.equal(session.phase, "finished");
  assert.deepEqual(session.teams.a.pokemons.map((capture) => capture.pokemon.level), [23, 12, 17, 100]);
  const patches = pvpTeamPatches(session, "a");
  assert.deepEqual(patches.map((patch) => patch.level), [23, 12, 17, 100]);
  assert.equal(patches[2].hp, 0);
  assert.deepEqual(pvpTeamPatches(clone(session), "a"), patches);
  assert(validTrainerBattleSession(session));
});
test("deferred administrator battles preserve combat stats and export shared levels once only at finalization", () => {
  const target = member("target", 20, 35, [150]); setHp(target, 1);
  const session = turn(startTrainerBattle(setup(roster(), [target], false), seed));
  assert.deepEqual(session.teams.a.pokemons.map((capture) => capture.pokemon.level), [20, 10, 15, 100]);
  assert.deepEqual(pvpTeamPatches(session, "a").map((patch) => patch.level), [22, 11, 16, undefined]);
  assert.equal(pvpTeamPatches(session, "a")[2].hp, 0);
  assert(validTrainerBattleSession(session));
});
test("an NPC KO awards no shared levels or progression to the preset team", () => {
  const own = member("own", 20, 35, [150]); setHp(own, 1);
  const session = turn(startTrainerBattle(setup([own, member("reserve", 20, 35, [150])], [member("npc"), member("npc-bench")]), seed),
    { kind: "move", moveId: 150 }, { kind: "move", moveId: 94 });
  assert.equal(session.rewards!.defeats[0].winnerSide, "b");
  assert.equal(session.rewards!.defeats[0].sharedCaptureIds, undefined);
  assert.deepEqual(session.teams.b.pokemons.map((capture) => capture.pokemon.level), [20, 20]);
  assert.deepEqual(session.teams.a.pokemons.map((capture) => capture.pokemon.level), [20, 20]);
  assert(validTrainerBattleSession(session));
});
test("Future Sight shares with the currently active teammate while its original fainted author receives only its ordinary reward", () => {
  const source = member("source", 50, 65, [248, 150]), target = member("target", 50, 35, [129, 150]);
  setHp(source, 1); setHp(target, 1);
  let session = startTrainerBattle(setup([source, member("active", 50)], [target]), seed);
  session = turn(session, { kind: "move", moveId: 248 }, { kind: "move", moveId: 129 });
  session = chooseTrainerAction(clone(session), "a", { kind: "switch", captureId: "active" });
  for (let i = 0; i < 3 && session.phase !== "finished"; i++) session = turn(session, { kind: "move", moveId: 150 });
  const event = session.rewards!.defeats.find((reward) => reward.winnerCaptureId === "source")!;
  assert.deepEqual(event.sharedCaptureIds, ["active"]);
  assert.equal(levelRewardTotal(session.rewards, "a", "source"), 2);
  assert.equal(session.teams.a.pokemons[0].pokemon.level, 52);
  assert.equal(getCurrentHp(session.teams.a.pokemons[0].pokemon), 0);
  assert.equal(session.teams.a.pokemons[1].pokemon.level, 51);
  assert(validTrainerBattleSession(session));
});
test("double KO in PvP shares independently with both human teams and does not revive either loser", () => {
  const source = member("source", 20, 101, [153, 150]), target = member("target", 20, 35, [150]); setHp(target, 1);
  const session = turn(startTrainerBattle(setup([source, member("a-bench", 10)], [target, member("b-bench", 12)], true, ["a", "b"], ["a", "b"]), seed),
    { kind: "move", moveId: 153 });
  assert.deepEqual(session.teams.a.pokemons.map((capture) => capture.pokemon.level), [22, 11]);
  assert.deepEqual(session.teams.b.pokemons.map((capture) => capture.pokemon.level), [22, 13]);
  assert.equal(getCurrentHp(session.teams.a.pokemons[0].pokemon), 0);
  assert.equal(getCurrentHp(session.teams.b.pokemons[0].pokemon), 0);
  assert(validTrainerBattleSession(session));
});
test("forfeit without a KO never grants shared levels", () => {
  const session = forfeitTrainerBattle(startTrainerBattle(setup(roster(), [member("target")]), seed), "b");
  assert.equal(session.rewards!.defeats.length, 0);
  assert.deepEqual(session.teams.a.pokemons.map((capture) => capture.pokemon.level), [20, 10, 15, 100]);
});
test("reward validation rejects duplicate, self, foreign or reordered recipients and unentitled administrator awards", () => {
  const event = { levelRuleVersion: 2 as const, id: "ko", winnerSide: "a" as const, winnerCaptureId: "own", defeatedSide: "b" as const,
    defeatedCaptureId: "target", winnerLevel: 20, defeatedLevel: 20, levels: 2 as const, sharedCaptureIds: ["living", "fainted", "maximum"] };
  assert(validCombatDefeatReward(event));
  for (const sharedCaptureIds of [["own"], ["living", "living"], [""], Array(6).fill("other"), null])
    assert.equal(validCombatDefeatReward({ ...event, sharedCaptureIds }), false);
  assert.equal(validCombatRewardLedger({ version: 1, defeats: [], expShareEligibleSides: ["a", "a"] }), false);
  const session = setup(roster(), [member("target")], false);
  session.rewards!.defeats = [event];
  assert(validTrainerBattleSession(session));
  for (const sharedCaptureIds of [["living", "foreign"], ["fainted", "living", "maximum"], []]) {
    const invalid = clone(session); invalid.rewards!.defeats[0].sharedCaptureIds = sharedCaptureIds;
    assert.equal(validTrainerBattleSession(invalid), false);
  }
  const unentitled = clone(session); unentitled.rewards!.expShareEligibleSides = [];
  assert.equal(validTrainerBattleSession(unentitled), false);
  const legacy = clone(session); delete legacy.rewards!.expShareEligibleSides;
  assert.equal(validTrainerBattleSession(legacy), false);
});
