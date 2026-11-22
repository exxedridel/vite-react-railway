import assert from "node:assert/strict";

/** Actual Party UI and isolated central wallet; no production accounts or data. */
export async function runPokemonReleaseBrowserScenario({
  admin, playerA, cdp, evalArgs, waitArgs, clickButton, seedPvpTeam,
  shopRepository, shopService, shopGateway,
}) {
  const state = () => evalArgs(playerA, async () => JSON.parse(JSON.stringify(
    (await import("/src/store/store.ts")).store.getState().party,
  )));
  const reload = async () => {
    await cdp.request("Page.reload", {}, playerA);
    await waitArgs(playerA, async () => {
      const [{ store }, storage] = await Promise.all([
        import("/src/store/store.ts"), import("/src/store/accountStorage.ts"),
      ]);
      return storage.getActiveAccountId() === 2 && store.getState().party.bag?.walletUserId === 2 &&
        !!document.querySelector('[data-testid="player-menu"]');
    }, "release owner and Party restored after reload");
  };
  const until = async (check, label) => {
    const deadline = Date.now() + 30000;
    do {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    } while (Date.now() < deadline);
    throw new Error(`Timeout: ${label}`);
  };
  const actions = async (index) => {
    await waitArgs(playerA, (index) => document.querySelectorAll('button[aria-label="Acciones de clefairy"]').length > index,
      "release target Party actions mounted", index);
    await evalArgs(playerA, (index) => document.querySelectorAll('button[aria-label="Acciones de clefairy"]')[index].click(), index);
    await waitArgs(playerA, () => !!document.querySelector('[data-testid="release-open"]'), "release action mounted");
  };
  const confirmPanel = async (index) => {
    const expectedAmount = (await state()).pokemons[index].pokemon.level * 10;
    await actions(index);
    await waitArgs(playerA, () => !document.querySelector('[data-testid="release-open"]').disabled,
      "connected idle Party may release its target");
    await evalArgs(playerA, () => document.querySelector('[data-testid="release-open"]').click());
    await waitArgs(playerA, (amount) => !!document.querySelector('[data-testid="release-confirm"]') &&
      document.querySelector('[role="dialog"]').textContent.includes(`${amount} Pokedollars`),
    "release confirmation explains the Pokémon's level times ten reward", expectedAmount);
  };
  const confirmTwice = () => evalArgs(playerA, () => {
    const button = document.querySelector('[data-testid="release-confirm"]');
    if (!button || button.disabled) throw new Error("Release confirmation unavailable");
    button.click(); button.click();
  });
  const settled = async (count, balance) => {
    await waitArgs(playerA, async (count, balance) => {
      const party = (await import("/src/store/store.ts")).store.getState().party;
      return party.pokemons.length === count && party.bag.money === balance &&
        !party.pokemonReleaseOutbox?.length;
    }, `release settled to ${count} Pokémon and ${balance} PD`, count, balance);
    assert.equal((await shopRepository.get(2)).balance, balance);
  };
  await seedPvpTeam(playerA, 3, 45, 1.3);
  await clickButton(admin, "Tienda");
  // Finish the normal legacy-PP hydration before taking an immutable baseline.
  await reload();
  const before = await state();
  assert.equal(before.bag.money, 500);
  const releasedCapture = before.pokemons[1].captureId;
  const firstReward = before.pokemons[1].pokemon.level * 10;
  const firstBalance = before.bag.money + firstReward;

  // Missing capability must leave the actual capture untouched.
  const originalState = shopService.state;
  shopService.state = async function (...args) {
    const next = await originalState.apply(this, args);
    next.releaseRewardsVersion = 1;
    return next;
  };
  try {
    await reload();
    await confirmPanel(1);
    await confirmTwice();
    await waitArgs(playerA, () => document.querySelector('[role="dialog"]')?.textContent.includes("versión actual del servidor"),
      "old server is rejected before releasing a Pokémon");
    assert.deepEqual((await state()).pokemons, before.pokemons);
    assert.equal((await shopRepository.get(2)).balance, 500);
    assert.equal((await state()).pokemonReleaseOutbox?.length ?? 0, 0);
    await clickButton(playerA, "Cancelar", '[role="dialog"]');
  } finally {
    shopService.state = originalState;
  }
  await reload();
  await confirmPanel(1);
  await clickButton(playerA, "Cancelar", '[role="dialog"]');
  assert.deepEqual((await state()).pokemons, before.pokemons);
  await reload();
  console.log("PASS: release confirmation shows level×10 PD; cancel and a server with the old fixed-price rule leave Party and central money untouched.");

  const originalClaim = shopService.releaseClaim;
  let releaseRequests = [], releaseBatch, entered = false;
  const held = new Promise((resolve) => { releaseBatch = resolve; });
  shopService.releaseClaim = async function (actor, payload) {
    entered = true; releaseRequests.push(JSON.parse(JSON.stringify(payload)));
    await held;
    return originalClaim.call(this, actor, payload);
  };
  try {
    await confirmPanel(1);
    await confirmTwice();
    await until(() => entered, "release outbox reaches the background server worker");
    const local = await state();
    assert.equal(local.pokemons.length, 2);
    assert.equal(local.pokemons.some((capture) => capture.captureId === releasedCapture), false);
    assert.equal(local.pokemonReleaseOutbox.length, 1);
    assert.equal(local.bag.money, 500, "PD remain central while credit waits");
    assert.equal((await shopRepository.get(2)).balance, 500);
    assert.deepEqual(local.bag.items, before.bag.items);
    assert.equal(await evalArgs(playerA, () => !!document.querySelector(
      '[data-testid="shop-party-lock"], [data-testid="item-use-lock"], [data-testid="shop-reset-lock"]',
    )), false, "a queued credit never covers the game");
    await reload();
    await until(() => releaseRequests.length >= 2, "reload resends the exact durable release");
    assert.deepEqual(releaseRequests[1], releaseRequests[0]);
    assert.equal((await state()).pokemons.length, 2);
  } finally {
    shopService.releaseClaim = originalClaim;
    releaseBatch();
  }
  await settled(2, firstBalance);
  assert.equal((await shopRepository.get(2)).rewards.filter((reward) => reward.source === "pokemon-release").length, 1);
  await waitArgs(admin, (balance) => document.querySelector('[data-testid="shop-balance-2"]')?.textContent.replace(/[^0-9]/g, "") === String(balance),
    "administrator Poké Mart sees the level×10 credit", firstBalance);
  await reload(); await settled(2, firstBalance);
  assert.equal(releaseRequests[0].releases[0].level, before.pokemons[1].pokemon.level,
    "the durable claim freezes the released Pokémon's current level");
  console.log("PASS: double click and reload preserve one checked release intent with its level, keep the game available during delayed credit, and award level×10 PD exactly once to both panels.");

  // A second target with a different level proves the amount is not fixed.
  await evalArgs(playerA, async () => {
    const [{ transactPvpParty }, stats] = await Promise.all([
      import("/src/store/store.ts"), import("/src/lib/pokemonStats.ts"),
    ]);
    await transactPvpParty(2, async (current) => {
      const party = JSON.parse(JSON.stringify(current));
      party.pokemons[1].pokemon = stats.changeLevel(party.pokemons[1].pokemon, 100);
      party.pvpRevision++;
      return { party, value: undefined };
    });
  });
  const secondBalance = firstBalance + 1000;

  // Failing the write that removes a capture must never enqueue or pay it.
  await evalArgs(playerA, () => {
    const original = Storage.prototype.setItem;
    window.__qaReleaseRestoreStorage = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function (key, value) {
      if (key === "persist:root:user:2") {
        const party = JSON.parse(JSON.parse(value).party);
        if (party.pokemons.length === 1) throw new Error("QA checked release write failure");
      }
      return original.call(this, key, value);
    };
  });
  const beforeFailedWrite = await state();
  try {
    await confirmPanel(1); await confirmTwice();
    await waitArgs(playerA, () => document.querySelector('[role="dialog"]')?.textContent.toLowerCase().includes("guardar"),
      "release write failure remains in its confirmation dialog");
    assert.deepEqual((await state()).pokemons, beforeFailedWrite.pokemons);
    assert.equal((await state()).pokemonReleaseOutbox?.length ?? 0, 0);
    assert.equal((await shopRepository.get(2)).balance, firstBalance);
  } finally {
    await evalArgs(playerA, () => window.__qaReleaseRestoreStorage());
  }
  await confirmTwice();
  await settled(1, secondBalance);
  await actions(0);
  assert.equal(await evalArgs(playerA, () => document.querySelector('[data-testid="release-open"]').disabled), true,
    "the last Pokémon cannot be released for money");
  await reload(); await settled(1, secondBalance);
  assert.equal((await shopRepository.get(2)).rewards.filter((reward) => reward.source === "pokemon-release").length, 2);
  console.log("PASS: a failed checked write preserves its Pokémon and earns nothing; retry on a level100 target pays1000 PD once and the last remaining Pokémon cannot be released.");

  // A stale claim after reset cannot bring an old game's money forward.
  const epoch = before.bag.rewardEpoch ?? 0;
  const active = [...shopGateway.namespace.sockets.values()].find((socket) => socket.data.identity?.user.id === 2);
  assert.ok(active);
  const actor = { user: active.data.identity.user, token: active.data.token,
    clientId: active.data.clientId, socketId: active.id };
  const current = await shopRepository.get(2);
  const reset = await shopService.reset(actor, { requestId: "qa-release-reset", expectedWalletRevision: current.revision, starterItemsVersion: 1 });
  await shopService.resetApplied(actor, { requestId: "qa-release-reset", revision: reset.reset.walletRevision });
  const stale = await originalClaim.call(shopService, actor, { releases: [{ captureId: "qa-never-paid-old-capture", epoch, level: 100 }] });
  assert.equal(stale.rewards.find((reward) => reward.captureId === "qa-never-paid-old-capture").status, "rejected");
  assert.equal((await shopRepository.get(2)).balance, 500);
  assert.deepEqual((await shopRepository.get(2)).items, { "poke-ball": 6 });
  console.log("PASS: resetting the game keeps500 PD/six starter balls and rejects delayed release money from the previous epoch.");
}
