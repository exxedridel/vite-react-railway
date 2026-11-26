import assert from "node:assert/strict";
import partyReducer, {
  addPokemon,
  configureGame,
  changeBagMoney,
  changePokemonHp,
  resetGame,
} from "../src/slices/partySlice";
import {
  changeLevel,
  getCurrentHp,
  getMaxHp,
  isLeveled,
  neutralBattleStages,
} from "../src/lib/pokemonStats";
import {
  accountStorage,
  accountStorageKey,
  encodeAccountParty,
  PVP_PARTY_COMMIT,
} from "../src/store/accountStorage";
import type { PartyState } from "../src/slices/partySlice";
import type { PvpResult } from "../src/lib/pvp/types";
declare const testStorage: {
  getItem(key: string): string | null;
  seed(key: string, value: string): void;
  failWritesFor: Set<string>;
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function fixture(): PartyState {
  let party = partyReducer(undefined, { type: "init" });
  party = partyReducer(
    party,
    configureGame({ regions: ["kanto"], startingLevel: 20, hpMultiplier: 1.3 }),
  );
  party = clone(
    partyReducer(
      party,
      addPokemon({
        id: 1,
        name: "bulbasaur",
        image: null,
        types: ["grass", "poison"],
        stats: [
          "hp",
          "attack",
          "defense",
          "special-attack",
          "special-defense",
          "speed",
        ].map((name) => ({ name, value: 50 })),
        learnset: {
          versionGroup: "emerald",
          moves: [{ id: 33, name: "tackle" }],
        },
      }),
    ),
  );
  const capture = party.pokemons[0];
  capture.moves = [
    {
      id: 33,
      name: "tackle",
      displayName: "Tackle",
      type: "normal",
      damageClass: "physical",
      power: 35,
      accuracy: 95,
      pp: 35,
      priority: 0,
      description: "Test",
      source: "starter",
    },
  ];
  capture.pokemon.stats.find((stat) => stat.name === "hp")!.value = 17;
  capture.statuses = ["burned", "confused"];
  capture.statusTurns = { confused: 2 };
  party.bag = { money: 77, badges: ["boulder"] };
  return party;
}
function saved(id: number): PartyState {
  return JSON.parse(
    JSON.parse(testStorage.getItem(accountStorageKey(id))!).party,
  );
}
export async function runAccountStorageTests() {
  const {
    store,
    persistor,
    activateAccountStore,
    clearAccountStore,
    transactPvpParty,
  } = await import("../src/store/store");
  const {
    reservePvpParty,
    holdPvpParty,
    applyPvpResult,
    releasePvpParty,
    recoverPvpPartyLock,
    syncPvpSavedParty,
    setPvpSyncBlocked,
    hashPvpPokemons,
  } = await import("../src/lib/pvpParty");
  const id = 2001,
    other = 2002,
    passed: string[] = [];
  const original = fixture();
  testStorage.seed(accountStorageKey(id), encodeAccountParty(original));
  await activateAccountStore(id);
  setPvpSyncBlocked(true);
  store.dispatch(changeBagMoney({ amount: 10, direction: "add" }));
  assert.equal(store.getState().party.bag!.money, 77);
  setPvpSyncBlocked(false);
  const snapshot = await reservePvpParty({
    battleId: "battle-1",
    userId: id,
    clientId: "client-owner",
  });
  assert.equal(snapshot.pokemons.length, 1);
  assert.equal(getCurrentHp(snapshot.pokemons[0].pokemon), 17);
  assert.deepEqual(snapshot.pokemons[0].statuses, ["burned", "confused"]);
  assert.equal(snapshot.baseHash.length, 64);
  assert.equal(snapshot.pokemons[0].moves![0].currentPp, 35);
  const reserved = clone(store.getState().party);
  store.dispatch(resetGame());
  store.dispatch(changeBagMoney({ amount: 300, direction: "add" }));
  store.dispatch(
    changePokemonHp({ captureId: snapshot.pokemons[0].captureId, amount: 100 }),
  );
  assert.deepEqual(store.getState().party, reserved);
  passed.push(
    "reserve preserves the full current team and blocks reset, healing and bag changes",
  );
  assert.deepEqual(
    await reservePvpParty({
      battleId: "battle-1",
      userId: id,
      clientId: "client-owner",
    }),
    snapshot,
  );
  await clearAccountStore();
  await activateAccountStore(id);
  assert.equal(store.getState().party.pvpLock!.battleId, snapshot.battleId);
  assert.equal(getCurrentHp(store.getState().party.pokemons[0].pokemon), 17);
  passed.push(
    "logout/reload preserve a reservation and snapshot retries keep their identity",
  );
  await accountStorage.setItem("persist:root", encodeAccountParty(original));
  assert.equal(saved(id).pvpLock!.battleId, snapshot.battleId);
  store.dispatch({ type: PVP_PARTY_COMMIT, payload: original });
  store.dispatch(changeBagMoney({ amount: 1, direction: "add" }));
  assert.equal(store.getState().party.bag!.money, 77);
  await syncPvpSavedParty();
  assert.equal(store.getState().party.pvpLock!.battleId, snapshot.battleId);
  passed.push(
    "a stale tab cannot overwrite a disk reservation or mutate before syncing it",
  );
  const result: PvpResult = {
    battleId: snapshot.battleId,
    resultId: "result-1",
    userId: id,
    snapshotId: snapshot.snapshotId,
    baseHash: snapshot.baseHash,
    outcome: "lose",
    patches: snapshot.pokemons.map((capture) => ({
      captureId: capture.captureId,
      hp: 2,
      statuses: ["poisoned"],
      statusTurns: {},
    })),
  };
  await assert.rejects(
    applyPvpResult({ ...result, userId: other }),
    /otra cuenta/,
  );
  await assert.rejects(
    applyPvpResult({
      ...result,
      patches: [{ ...result.patches[0], captureId: "foreign" }],
    }),
    /capturas|válidos/,
  );
  assert.equal(getCurrentHp(store.getState().party.pokemons[0].pokemon), 17);
  testStorage.failWritesFor.add(accountStorageKey(id));
  await assert.rejects(applyPvpResult(result), /guardar/);
  assert.equal(saved(id).pvpReceipts?.length ?? 0, 0);
  assert.equal(getCurrentHp(saved(id).pokemons[0].pokemon), 17);
  testStorage.failWritesFor.clear();
  await applyPvpResult(result);
  const applied = clone(store.getState().party);
  assert.equal(getCurrentHp(applied.pokemons[0].pokemon), 2);
  assert.deepEqual(applied.pokemons[0].statuses, ["poisoned"]);
  assert.deepEqual(applied.bag, original.bag);
  assert.deepEqual(applied.pokemons[0].moves, snapshot.pokemons[0].moves);
  assert.equal(applied.pvpLock!.phase, "saved");
  assert.equal(saved(id).pvpReceipts!.length, 1);
  passed.push(
    "result writes HP/primary conditions and receipt atomically; failures keep the original locked party",
  );
  await applyPvpResult(result);
  assert.deepEqual(store.getState().party, applied);
  await assert.rejects(
    applyPvpResult({ ...result, patches: [{ ...result.patches[0], hp: 3 }] }),
    /distinto/,
  );
  await releasePvpParty(snapshot.battleId, result.resultId);
  setPvpSyncBlocked(false);
  // This fixture represents a later, confirmed new game. Public reset dispatches
  // now require the server coordinator and cannot clear a party directly.
  await transactPvpParty(id, async (party) => ({
    party: partyReducer(party, resetGame()),
    value: undefined,
  }));
  await persistor.flush();
  await applyPvpResult(result);
  assert.equal(store.getState().party.pokemons.length, 0);
  assert.equal(store.getState().party.pvpReceipts!.length, 1);
  passed.push(
    "duplicate results never reapply, including after confirmed release and a new local game",
  );
  testStorage.seed(accountStorageKey(other), encodeAccountParty(fixture()));
  await activateAccountStore(other);
  await assert.rejects(applyPvpResult(result), /otra cuenta/);
  assert.equal(getCurrentHp(store.getState().party.pokemons[0].pokemon), 17);
  const foreign = { ...snapshot, battleId: "battle-conflict", userId: other };
  await assert.rejects(recoverPvpPartyLock(foreign), /no coincide/);
  assert.equal(store.getState().party.pvpLock!.phase, "held");
  assert.ok(store.getState().party.pvpLock!.conflict);
  assert.equal(getCurrentHp(saved(other).pokemons[0].pokemon), 17);
  passed.push(
    "a different account or divergent device cannot receive another team's result and remains safely locked",
  );
  for (const [owner, kind] of [
    [2003, "purchase"],
    [2004, "reset"],
  ] as const) {
    const locked = fixture();
    if (kind === "purchase")
      locked.shopLock = {
        userId: owner,
        clientId: "client-owner",
        requestId: "pending-purchase",
      };
    else
      locked.resetLock = {
        userId: owner,
        clientId: "client-owner",
        requestId: "pending-reset",
        expectedWalletRevision: 0,
      };
    testStorage.seed(accountStorageKey(owner), encodeAccountParty(locked));
    await activateAccountStore(owner);
    await assert.rejects(
      reservePvpParty({
        userId: owner,
        clientId: "client-owner",
        battleId: "blocked-battle",
      }),
      /compra|reinicio/,
    );
    assert.equal(saved(owner).pvpLock, undefined);
    assert.equal(saved(owner).pokemons.length, 1);
    assert.ok(
      kind === "purchase" ? saved(owner).shopLock : saved(owner).resetLock,
    );
  }
  passed.push(
    "pending purchases and new-game intents cannot submit a PvP snapshot or erase their existing lock",
  );
  const ppUser = 2005;
  const depleted = fixture();
  depleted.pokemons[0].moves![0].currentPp = 2;
  testStorage.seed(accountStorageKey(ppUser), encodeAccountParty(depleted));
  await activateAccountStore(ppUser);
  const ppSnapshot = await reservePvpParty({
    battleId: "battle-pp",
    userId: ppUser,
    clientId: "pp-client",
  });
  assert.equal(ppSnapshot.pokemons[0].moves![0].currentPp, 2);
  const ppResult: PvpResult = {
    ...result,
    battleId: ppSnapshot.battleId,
    resultId: "result-pp",
    userId: ppUser,
    snapshotId: ppSnapshot.snapshotId,
    baseHash: ppSnapshot.baseHash,
    patches: ppSnapshot.pokemons.map((capture) => ({
      captureId: capture.captureId,
      hp: 10,
      statuses: [],
      statusTurns: {},
      movesPp: [{ moveId: 33, currentPp: 0 }],
    })),
  };
  for (const movesPp of [
    [],
    [{ moveId: 33, currentPp: 36 }],
    [{ moveId: 34, currentPp: 0 }],
    [{ moveId: 33, currentPp: -1 }],
    [{ moveId: 33, currentPp: 0.5 }],
  ]) {
    await assert.rejects(
      applyPvpResult({
        ...ppResult,
        patches: [{ ...ppResult.patches[0], movesPp }],
      }),
      /PP|movimientos/,
    );
    assert.equal(saved(ppUser).pokemons[0].moves![0].currentPp, 2);
    assert.equal(saved(ppUser).pvpLock!.phase, "reserved");
  }
  await applyPvpResult(ppResult);
  assert.equal(saved(ppUser).pokemons[0].moves![0].currentPp, 0);
  assert.equal(saved(ppUser).pokemons[0].moves![0].pp, 35);
  assert.deepEqual(saved(ppUser).bag, depleted.bag);
  await applyPvpResult(ppResult);
  await releasePvpParty(ppSnapshot.battleId, ppResult.resultId);
  await clearAccountStore();
  await activateAccountStore(ppUser);
  assert.equal(saved(ppUser).pokemons[0].moves![0].currentPp, 0);
  passed.push(
    "PP result maps must match every original learned move and its maximum; empty PP persist through duplicate ACK, release and reload without changing Bag or catalog PP",
  );
  const legacyUser = 2006;
  const legacy = fixture();
  const legacySnapshot = {
    ...snapshot,
    battleId: "old-battle",
    userId: legacyUser,
    baseHash: await hashPvpPokemons(legacy.pokemons),
    pokemons: clone(legacy.pokemons),
    activeCaptureId: legacy.pokemons[0].captureId,
  };
  legacy.pvpLock = {
    version: 1,
    battleId: legacySnapshot.battleId,
    userId: legacyUser,
    clientId: legacySnapshot.clientId,
    phase: "reserved",
    snapshot: legacySnapshot,
    lockedAt: "legacy",
  };
  testStorage.seed(accountStorageKey(legacyUser), encodeAccountParty(legacy));
  await activateAccountStore(legacyUser);
  assert.equal(
    store.getState().party.pokemons[0].moves![0].currentPp,
    undefined,
  );
  assert.equal(
    await hashPvpPokemons(store.getState().party.pokemons),
    legacySnapshot.baseHash,
  );
  await recoverPvpPartyLock(legacySnapshot);
  assert.equal(store.getState().party.pvpLock!.conflict, undefined);
  passed.push(
    "an unresolved older battle keeps its original snapshot hash without a PP migration before recovery",
  );
  const queuedUser = 2007;
  const queued = fixture();
  const queuedClient = "collecting-local-client";
  queued.bag = {
    money: 500,
    badges: ["boulder"],
    items: { "full-restore": 1 },
    walletUserId: queuedUser,
    walletRevision: 0,
    currencyVersion: 1,
    consumptionAck: { clientId: queuedClient, throughSequence: 0 },
  };
  queued.localItemOutbox = {
    version: 1,
    clientId: queuedClient,
    nextSequence: 2,
    operations: [
      {
        operationId: "queued-before-collection",
        sequence: 1,
        itemId: "full-restore",
        quantity: 1,
        captureId: queued.pokemons[0].captureId,
        context: "party",
      },
    ],
  };
  testStorage.seed(accountStorageKey(queuedUser), encodeAccountParty(queued));
  await activateAccountStore(queuedUser);
  const reservation = {
    battleId: "collection-during-local-sync",
    userId: queuedUser,
    clientId: queuedClient,
  };
  await holdPvpParty(reservation);
  await assert.rejects(reservePvpParty(reservation), /Sincroniza/);
  assert.equal(saved(queuedUser).pvpLock!.phase, "held");
  assert.equal(saved(queuedUser).pvpLock!.snapshot, undefined);
  const { applyShopWallet } = await import("../src/lib/shop/wallet");
  await applyShopWallet({
    userId: queuedUser,
    balance: 500,
    revision: 1,
    currencyVersion: 1,
    items: { "full-restore": 1 },
    consumptionAck: { clientId: queuedClient, throughSequence: 1 },
  });
  assert.equal(saved(queuedUser).localItemOutbox!.operations.length, 0);
  assert.equal(saved(queuedUser).pvpLock!.battleId, reservation.battleId);
  const afterSettlement = await reservePvpParty(reservation);
  assert.deepEqual(afterSettlement.consumptionBarrier, {
    clientId: queuedClient,
    throughSequence: 1,
  });
  assert.equal(saved(queuedUser).pvpLock!.phase, "reserved");
  assert.deepEqual(afterSettlement.pokemons, store.getState().party.pokemons);
  passed.push(
    "a collecting battle keeps its held reservation while the local outbox settles, then submits the same party with its confirmed inventory barrier",
  );
  const rewardUser = 2008;
  const beforeReward = fixture();
  beforeReward.pokemons[0].moves![0].currentPp = 2;
  testStorage.seed(
    accountStorageKey(rewardUser),
    encodeAccountParty(beforeReward),
  );
  await activateAccountStore(rewardUser);
  const rewardSnapshot = await reservePvpParty({
    battleId: "battle-level-reward",
    userId: rewardUser,
    clientId: "reward-client",
  });
  const rewardMember = clone(rewardSnapshot.pokemons[0]);
  if (!isLeveled(rewardMember.pokemon))
    throw new Error("The reward fixture must have level-based stats.");
  const originalLevel = rewardMember.pokemon.level;
  const oldMaxHp = getMaxHp(rewardMember.pokemon)!;
  // A Full Restore during the match can leave more HP than at reservation.
  // One point below the old maximum scales above that old maximum here, so
  // accepting this result requires validating against the rewarded level.
  rewardMember.pokemon.stats.find((stat) => stat.name === "hp")!.value =
    oldMaxHp - 1;
  const expectedRewardPokemon = changeLevel(
    rewardMember.pokemon,
    originalLevel + 2,
  );
  const finalHp = getCurrentHp(expectedRewardPokemon);
  assert.ok(finalHp > oldMaxHp);
  const rewardResult: PvpResult = {
    battleId: rewardSnapshot.battleId,
    resultId: "result-level-reward",
    userId: rewardUser,
    snapshotId: rewardSnapshot.snapshotId,
    baseHash: rewardSnapshot.baseHash,
    outcome: "win",
    patches: [
      {
        captureId: rewardMember.captureId,
        level: originalLevel + 2,
        hp: finalHp,
        statuses: ["asleep"],
        statusTurns: { asleep: 3 },
        movesPp: [{ moveId: 33, currentPp: 1 }],
      },
    ],
  };
  const lockedBeforeReward = clone(store.getState().party);
  const diskBeforeReward = clone(saved(rewardUser));
  for (const level of [originalLevel - 1, 101, null]) {
    const invalid = clone(rewardResult);
    // Deliberately malformed wire payload; null must not mean "level omitted".
    (invalid.patches[0] as { level: unknown }).level = level;
    await assert.rejects(applyPvpResult(invalid), /capturas|v[aá]lidos/);
    assert.deepEqual(store.getState().party, lockedBeforeReward);
    assert.deepEqual(saved(rewardUser), diskBeforeReward);
  }
  testStorage.failWritesFor.add(accountStorageKey(rewardUser));
  await assert.rejects(applyPvpResult(rewardResult), /guardar/);
  assert.deepEqual(saved(rewardUser), diskBeforeReward);
  assert.equal(store.getState().party.pokemons[0].pokemon.level, originalLevel);
  assert.equal(saved(rewardUser).pvpLock!.phase, "reserved");
  assert.equal(saved(rewardUser).pvpReceipts?.length ?? 0, 0);
  testStorage.failWritesFor.clear();
  await applyPvpResult(rewardResult);
  const rewardedParty = clone(store.getState().party);
  assert.equal(rewardedParty.pvpLock!.phase, "saved");
  assert.deepEqual(rewardedParty.pokemons[0].pokemon, {
    ...expectedRewardPokemon,
    battleStages: neutralBattleStages(),
  });
  assert.deepEqual(rewardedParty.pokemons[0].statuses, ["asleep"]);
  assert.deepEqual(rewardedParty.pokemons[0].statusTurns, { asleep: 3 });
  assert.equal(rewardedParty.pokemons[0].moves![0].currentPp, 1);
  assert.equal(rewardedParty.pokemons[0].moves![0].pp, 35);
  assert.deepEqual(rewardedParty.bag, beforeReward.bag);
  assert.equal(saved(rewardUser).pvpReceipts!.length, 1);
  await applyPvpResult(rewardResult);
  assert.deepEqual(store.getState().party, rewardedParty);
  await clearAccountStore();
  await activateAccountStore(rewardUser);
  await applyPvpResult(rewardResult);
  assert.deepEqual(store.getState().party.pokemons, rewardedParty.pokemons);
  await releasePvpParty(rewardSnapshot.battleId, rewardResult.resultId);
  await applyPvpResult(rewardResult);
  await clearAccountStore();
  await activateAccountStore(rewardUser);
  await applyPvpResult(rewardResult);
  assert.equal(store.getState().party.pvpLock, null);
  assert.deepEqual(store.getState().party.pokemons, rewardedParty.pokemons);
  assert.equal(saved(rewardUser).pvpReceipts!.length, 1);
  passed.push(
    "level rewards validate new max HP and reject decrease/over-100/null; checked storage failures preserve the locked original, then retry/replay/release/reload award once with PP and primary status intact",
  );
  const sharedResultUser = 2009;
  const sharedParty = fixture();
  const sharedFainted = clone(sharedParty.pokemons[0]); sharedFainted.captureId = "shared-fainted";
  if (!isLeveled(sharedFainted.pokemon)) throw new Error("Shared reward fixture needs leveled Pokemon");
  sharedFainted.pokemon = changeLevel(sharedFainted.pokemon, 10);
  sharedFainted.pokemon.stats.find((stat) => stat.name === "hp")!.value = 0;
  sharedFainted.statuses = ["poisoned"]; sharedFainted.statusTurns = {};
  sharedFainted.moves![0].currentPp = 0;
  const sharedMaximum = clone(sharedFainted); sharedMaximum.captureId = "shared-maximum";
  if (!isLeveled(sharedMaximum.pokemon)) throw new Error("Shared reward fixture needs leveled Pokemon");
  sharedMaximum.pokemon = changeLevel(sharedMaximum.pokemon, 100);
  sharedParty.pokemons.push(sharedFainted, sharedMaximum);
  sharedParty.bag!.items = { "exp-share": 3 };
  testStorage.seed(accountStorageKey(sharedResultUser), encodeAccountParty(sharedParty));
  await activateAccountStore(sharedResultUser);
  const sharedSnapshot = await reservePvpParty({ battleId: "shared-result-battle", userId: sharedResultUser, clientId: "shared-client" });
  const sharedPatches = sharedSnapshot.pokemons.map((capture, index) => {
    if (!isLeveled(capture.pokemon)) throw new Error("Shared reward fixture needs leveled Pokemon");
    const pokemon = changeLevel(capture.pokemon, Math.min(100, capture.pokemon.level + (index === 0 ? 2 : 1)));
    return { captureId: capture.captureId, level: pokemon.level, hp: getCurrentHp(pokemon),
      statuses: index === 0 ? ["burned" as const] : ["poisoned" as const], statusTurns: {}, movesPp: [{ moveId: 33, currentPp: index === 0 ? 34 : 0 }] };
  });
  const sharedResult: PvpResult = { battleId: sharedSnapshot.battleId, resultId: "shared-result", userId: sharedResultUser,
    snapshotId: sharedSnapshot.snapshotId, baseHash: sharedSnapshot.baseHash, outcome: "win", patches: sharedPatches };
  const beforeSharedApply = clone(saved(sharedResultUser));
  testStorage.failWritesFor.add(accountStorageKey(sharedResultUser));
  await assert.rejects(applyPvpResult(sharedResult), /guardar/);
  testStorage.failWritesFor.clear();
  assert.deepEqual(saved(sharedResultUser), beforeSharedApply);
  await applyPvpResult(sharedResult);
  const afterSharedApply = clone(saved(sharedResultUser));
  assert.deepEqual(afterSharedApply.pokemons.map((capture) => capture.pokemon.level), [22, 11, 100]);
  assert.equal(getCurrentHp(afterSharedApply.pokemons[1].pokemon), 0);
  assert.equal(getCurrentHp(afterSharedApply.pokemons[2].pokemon), 0);
  assert.equal(afterSharedApply.pokemons[1].moves![0].currentPp, 0);
  assert.deepEqual(afterSharedApply.pokemons[1].statuses, ["poisoned"]);
  assert.deepEqual(afterSharedApply.bag, sharedParty.bag);
  await applyPvpResult(sharedResult);
  await releasePvpParty(sharedSnapshot.battleId, sharedResult.resultId);
  await clearAccountStore();
  await activateAccountStore(sharedResultUser);
  await applyPvpResult(sharedResult);
  assert.deepEqual(saved(sharedResultUser).pokemons, afterSharedApply.pokemons);
  assert.equal(saved(sharedResultUser).pvpReceipts!.length, 1);
  assert.equal(saved(sharedResultUser).bag!.items!["exp-share"], 3);
  passed.push("Exp. Share absolute results save the author's normal levels and shared fainted/cap100 teammates together; checked-write failure, duplicate ACK, release and reload preserve HP0, PP, statuses and the permanent item without rewarding again");
  return passed;
}
