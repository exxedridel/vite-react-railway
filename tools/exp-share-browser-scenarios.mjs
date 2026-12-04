import assert from "node:assert/strict";
import { aimAndCompleteCapture } from "./capture-throw-browser-fixture.mjs";
import { waitLocalItemFlush } from "./legacy-item-browser-fixture.mjs";

/** Actual store, central inventory, native actions and player/admin UI. */
export async function runExpShareBrowserScenario({
  admin, playerA, playerB, cdp, evalArgs, waitArgs, field, clickButton,
  seedPvpTeam, partyState, frontendUrl, shopRepository, shopService,
  shopGateway, pvpRepository,
}) {
  const state = () => partyState(playerA);
  const levels = (party) => party.pokemons.map((capture) => capture.pokemon.level);
  const hp = (capture) => capture.pokemon.stats.find((stat) => stat.name === "hp").value;
  const route = async (page, path = "/dashboard") => {
    await cdp.request("Page.stopLoading", {}, page);
    await cdp.request("Page.navigate", { url: frontendUrl + path }, page);
    await waitArgs(page, async (path) => location.pathname === path &&
      !!document.querySelector(path === "/dashboard" ? '[data-testid="player-menu"], main.admin-shop-page' : "main") &&
      (await import("/src/store/accountStorage.ts")).getActiveAccountId() !== null,
    "Exp. Share route and account ready", path);
  };
  const until = async (check, label) => {
    const deadline = Date.now() + 30000;
    do {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw new Error("Timeout: " + label);
  };
  const dismiss = async (page) => {
    await waitArgs(page, () => [...document.querySelectorAll("button")].some(
      (button) => button.textContent.trim() === "Volver al combate"), "native turn summary ready");
    await clickButton(page, "Volver al combate", '[role="dialog"]');
  };
  const exitAfterSummaries = async (page, label) => {
    await waitArgs(page, (label) => {
      const visible = (button) => !button.closest('[hidden],[inert],[aria-hidden="true"],[role="dialog"][data-state="closed"]') &&
        button.getClientRects().length > 0 && getComputedStyle(button).visibility !== "hidden";
      const buttons = [...document.querySelectorAll("button")].filter(visible);
      const summary = buttons.find((button) => button.textContent.trim() === "Volver al combate" && !button.disabled);
      if (summary) { summary.click(); return false; }
      const exit = buttons.find((button) => button.textContent.trim() === label && !button.disabled);
      if (!exit) return false;
      exit.click();
      return true;
    }, "all native summaries close before saving the actual battle result", label);
  };
  await seedPvpTeam(playerA, 3, 40, 1.3);
  await waitArgs(playerA, async () => (await import("/src/store/store.ts")).store.getState().party.bag?.walletUserId === 2,
    "Exp. Share initial wallet ready");
  const wallet = await shopRepository.get(2), previous = wallet.storageRevision;
  wallet.balance = 5000; wallet.items["great-ball"] = 1;
  wallet.revision++; wallet.storageRevision++;
  assert.equal(await shopRepository.compareAndSwap(wallet, previous), true);
  await shopGateway.publish();
  await waitArgs(playerA, async () => (await import("/src/store/store.ts")).store.getState().party.bag.money === 5000,
    "Exp. Share purchase funds synchronized");
  await clickButton(admin, "Tienda");
  await waitArgs(admin, () => {
    const button = document.querySelector('[data-testid="shop-player-2"] button[aria-pressed]');
    return button && !button.disabled;
  }, "Exp. Share shopper ready");
  await evalArgs(admin, () => document.querySelector('[data-testid="shop-player-2"] button[aria-pressed]').click());
  assert.equal((await shopService.catalog.snapshot()).prices["exp-share"], 2000);
  await waitArgs(admin, () => {
    const button = document.querySelector('button[aria-label="Comprar Exp. Share"]');
    return button && !button.disabled;
  }, "Exp. Share purchase button enabled");
  await evalArgs(admin, () => document.querySelector('button[aria-label="Comprar Exp. Share"]').click());
  await waitArgs(admin, () => !!document.querySelector('input[aria-label="Cantidad de objetos"]'), "Exp. Share purchase confirmation");
  await clickButton(admin, "Aceptar compra", '[role="dialog"]');
  await waitArgs(admin, () => [...document.querySelectorAll('[role="dialog"]')].some(
    (dialog) => dialog.textContent.includes("El jugador guardó")), "Exp. Share purchase saved");
  await clickButton(admin, "Listo", '[role="dialog"]');
  assert.equal((await shopRepository.get(2)).balance, 3000);
  assert.equal((await shopRepository.get(2)).items["exp-share"], 1);
  await route(admin, "/back-office");
  await waitArgs(admin, () => !!document.querySelector('input[aria-label="Precio de Exp. Share"]'), "Exp. Share price editable");
  await field(admin, 'input[aria-label="Precio de Exp. Share"]', "2500");
  await evalArgs(admin, () => document.querySelector('button[aria-label="Guardar precio de Exp. Share"]').click());
  await until(async () => (await shopService.catalog.snapshot()).prices["exp-share"] === 2500, "Exp. Share custom price persisted");
  await waitArgs(admin, () => {
    const player = document.querySelector('[data-testid="gift-player"]');
    const option = document.querySelector('[data-testid="gift-player"] option[value="2"]');
    return player && !player.disabled && option && !option.disabled;
  }, "Exp. Share gift player ready");
  await field(admin, '[data-testid="gift-player"]', "2");
  await field(admin, '[data-testid="gift-item"]', "exp-share");
  await field(admin, '[data-testid="gift-quantity"]', "1");
  await waitArgs(admin, () => {
    const button = document.querySelector('[data-testid="gift-open"]');
    return button && !button.disabled;
  }, "Exp. Share gift action enabled after price save");
  await evalArgs(admin, () => document.querySelector('[data-testid="gift-open"]').click());
  await waitArgs(admin, () => !!document.querySelector('[data-testid="gift-confirm"]'), "Exp. Share gift review");
  await evalArgs(admin, () => document.querySelector('[data-testid="gift-confirm"]').click());
  await waitArgs(admin, () => [...document.querySelectorAll('[role="dialog"]')].some(
    (dialog) => dialog.textContent.includes("El jugador guardó el regalo.")), "Exp. Share gift saved");
  await clickButton(admin, "Listo", '[role="dialog"]');
  await waitArgs(playerA, async () => (await import("/src/store/store.ts")).store.getState().party.bag.items["exp-share"] === 2,
    "two passive Exp. Share copies synchronized");
  await waitArgs(playerA, () => !!document.querySelector('button[aria-label="Abrir Bag"]'),
    "gift is fully acknowledged and Party Bag is available");
  await evalArgs(playerA, () => document.querySelector('button[aria-label="Abrir Bag"]').click());
  await waitArgs(playerA, () => !!document.querySelector('[data-testid="bag-exp-share-active"]'), "Exp. Share passive Bag indicator");
  assert.equal(await evalArgs(playerA, () => document.querySelector('[data-testid="bag-exp-share-benefit"]').textContent.includes("No se consume")), true);
  await route(playerA);
  await route(admin, "/back-office");
  await waitArgs(admin, () => document.querySelector('input[aria-label="Precio de Exp. Share"]')?.value === "2500",
    "Exp. Share edited price restored after reload");
  assert.equal(await evalArgs(admin, () => document.querySelector('input[aria-label="Precio de Exp. Share"]').value), "2500");
  console.log("PASS: Exp. Share buys at2000, can be gifted and repriced, persists in Bag as active and needs no use action.");

  const prepare = async (kind, name, rivalLevel, administrative = false) => evalArgs(playerA,
    async (kind, name, rivalLevel, administrative) => {
      const [{ store, transactPvpParty }, stats, fields, catalog, encounter] = await Promise.all([
        import("/src/store/store.ts"), import("/src/lib/pokemonStats.ts"),
        import("/src/lib/battleField.ts"), import("/src/lib/trainerBattle/catalog.ts"),
        import("/src/lib/localEncounter.ts"),
      ]);
      await transactPvpParty(2, async (current) => {
        if (current.pvpLock || current.shopLock || current.resetLock || current.itemUseLock ||
          current.centerLock || current.captureAttempt || current.localItemOutbox?.operations.length ||
          current.localRewardOutbox?.length) throw new Error("Exp. Share fixture cannot discard pending work");
        const party = JSON.parse(JSON.stringify(current));
        if (administrative) party.pokemons.forEach((capture, index) => {
          capture.pokemon = stats.changeLevel(capture.pokemon, index === 2 ? 99 : 20);
        });
        party.pokemons.forEach((capture, index) => {
          capture.pokemon.battleStages = stats.neutralBattleStages();
          capture.statuses = index === 2 ? ["poisoned"] : []; capture.statusTurns = {};
          capture.moves = [57, 129, 150].map((id) => ({
            ...catalog.trainerMoves.find((move) => move.id === id), source: "tm", currentPp: 10,
          }));
          capture.pokemon.learnset = { versionGroup: "emerald", moves: capture.moves.map((move) => ({ id: move.id, name: move.name })) };
          capture.pokemon.stats.find((stat) => stat.name === "hp").value = index === 2 ? 0 : stats.getMaxHp(capture.pokemon);
        });
        party.opponent = null; party.emerald = undefined; party.lastEmeraldBatch = undefined;
        party.lastMovesByPlayer = {}; party.lastOpponentMove = null;
        party.battleField = { ...fields.emptyBattleField(), activeCaptureId: party.pokemons[0].captureId };
        party.starterClaimed = true; party.pvpRevision++;
        return { party, value: undefined };
      });
      if (!kind) return;
      const species = catalog.trainerSpecies.find((entry) => entry.id === 35);
      const pokemon = stats.createLeveledPokemon({ id: species.id, name: species.name, image: null,
        types: species.types, stats: species.baseStats,
        learnset: { versionGroup: "emerald", moves: [{ id: 150, name: "splash" }] } }, undefined, rivalLevel);
      pokemon.stats.find((stat) => stat.name === "hp").value = 1;
      await store.dispatch(encounter.prepareLocalEncounter({ kind, encounterId: name, pokemon,
        stages: {}, statuses: [], statusTurns: {}, automation: { enabled: true, catalogRevision: 0 },
        rewards: { version: 1, color: "pink", epoch: store.getState().party.bag.rewardEpoch ?? 0 },
        moves: [{ ...catalog.trainerMoves.find((move) => move.id === 150), source: "wild", currentPp: 40 }],
      }));
    }, kind, name, rivalLevel, administrative);
  const openBattle = async () => {
    await route(playerA);
    await evalArgs(playerA, () => document.querySelector('button[aria-label="Abrir combate de clefairy"]').click());
    await waitArgs(playerA, () => !!document.querySelector(".battle-scene"), "Exp. Share local battle mounted");
  };
  await prepare("trainer", "exp-share-local-ko", 20);
  const beforeKo = await state();
  await openBattle();
  await evalArgs(playerA, async () => {
    const [{ store }, commands] = await Promise.all([import("/src/store/store.ts"), import("/src/lib/emerald/commands.ts")]);
    await store.dispatch(commands.submitEmeraldAction(store.getState().party.pokemons[0].captureId,
      "player", { kind: "move", moveId: 129 }));
  });
  await waitArgs(playerA, async () => (await import("/src/store/store.ts")).store.getState().party.emerald?.ended,
    "native KO finalizes Exp. Share levels");
  const afterKo = await state();
  assert.deepEqual(levels(afterKo), [22, 21, 21]);
  assert.equal(hp(afterKo.pokemons[2]), 0);
  assert.deepEqual(afterKo.pokemons[2].statuses, beforeKo.pokemons[2].statuses);
  assert.deepEqual(afterKo.pokemons[2].moves, beforeKo.pokemons[2].moves);
  assert.equal(afterKo.bag.items["exp-share"], 2);
  await route(playerA);
  await waitArgs(playerA, async () => !(await import("/src/store/store.ts")).store.getState().party.localRewardOutbox?.length,
    "ordinary trainer money reward settled");
  assert.deepEqual(levels(await state()), [22, 21, 21]);
  console.log("PASS: real local KO keeps winner+2 and gives each other member only+1, including a fainted member, preserving PP/status and both passive copies after reload.");

  await prepare("wild", "exp-share-capture", 22);
  await openBattle();
  await evalArgs(playerA, () => [...document.querySelectorAll("button")].find(
    (button) => ["Oponente", "Elegir oponente"].includes(button.textContent.trim())).click());
  await waitArgs(playerA, () => {
    const button = document.querySelector('[data-testid="capture-open"]');
    return button && !button.disabled;
  }, "capture is available with stocked balls");
  await evalArgs(playerA, () => document.querySelector('[data-testid="capture-open"]').click());
  await waitArgs(playerA, () => !!document.querySelector('[data-testid="capture-ball-great-ball"]'), "Exp. Share capture ball picker");
  await evalArgs(playerA, () => {
    window.__qaExpRandom = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = function (array) {
      if (array instanceof Uint32Array && array.length === 1) { array[0] = 19; return array; }
      return window.__qaExpRandom(array);
    };
  });
  try {
    await aimAndCompleteCapture({ page: playerA, cdp, evalArgs, waitArgs,
      ballId: "great-ball", hit: true, expectedRoll: 20 });
  } finally {
    await evalArgs(playerA, () => { crypto.getRandomValues = window.__qaExpRandom; });
  }
  await waitLocalItemFlush({ playerA, waitArgs });
  const afterCapture = await state();
  assert.deepEqual(levels(afterCapture), [24, 22, 22, 22]);
  assert.equal(hp(afterCapture.pokemons[2]), 0);
  assert.equal(afterCapture.bag.items["exp-share"], 2);
  assert.equal(afterCapture.bag.items["great-ball"], 0);
  await route(playerA);
  assert.deepEqual(levels(await state()), [24, 22, 22, 22]);
  console.log("PASS: aimed capture awards+1 only to previously owned teammates; the newly captured Pokémon keeps its level, stock and rewards persist once.");

  await prepare(null, null, null, true);
  const adminBefore = await state();
  await route(admin);
  await clickButton(admin, "Panel batalla"); await clickButton(admin, "Trainer Battle");
  await waitArgs(admin, () => !!document.querySelector('select[aria-label="Jugador Trainer A"] option[value="2"]'), "Exp. Share player online for admin Trainer");
  await field(admin, 'select[aria-label="Categoría Trainer"]', "gym");
  await field(admin, 'select[aria-label="Preset Trainer"]', "kanto-brock");
  await field(admin, 'select[aria-label="Jugador Trainer A"]', "2");
  await clickButton(admin, "Solicitar equipo y preparar Trainer");
  await waitArgs(admin, () => [...document.querySelectorAll("button")].some(
    (button) => button.textContent.trim() === "Iniciar Trainer Battle" && !button.disabled), "Exp. Share Trainer snapshots ready");
  const trainerId = (await pvpRepository.locked())[0].battleId;
  assert.deepEqual((await pvpRepository.get(trainerId)).expShare, { version: 1, eligibleSides: ["a"] });
  await clickButton(admin, "Iniciar Trainer Battle");
  let trainer;
  for (let turn = 0; turn < 6; turn++) {
    await waitArgs(admin, () => {
      const button = document.querySelector('button[data-move-id="57"]');
      return (button && !button.disabled) || [...document.querySelectorAll("button")].some(
        (entry) => entry.textContent.trim() === "Salir y actualizar Party");
    }, "human Surf legal for Exp. Share Trainer turn");
    trainer = await pvpRepository.get(trainerId);
    if (trainer.session.runtime.ended) break;
    const previous = (await pvpRepository.get(trainerId)).session.runtime.serial;
    await evalArgs(admin, () => document.querySelector('button[data-move-id="57"]').click());
    await until(async () => {
      trainer = await pvpRepository.get(trainerId);
      return trainer.phase === "finished" || trainer.session.runtime.serial > previous;
    }, "Exp. Share Trainer checkpoint committed");
    await dismiss(admin);
    trainer = await pvpRepository.get(trainerId);
    if (trainer.session.runtime.ended) break;
  }
  await until(async () => {
    trainer = await pvpRepository.get(trainerId);
    return trainer.phase === "finished";
  }, "final Trainer checkpoint settled after automatic NPC choices");
  await evalArgs(admin, () => [...document.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === "Volver al combate")?.click());
  assert.equal(trainer.phase, "finished");
  assert.deepEqual(trainer.session.teams.a.pokemons.map((capture) => capture.pokemon.level), [22, 22, 100, 22]);
  assert.equal(hp(trainer.session.teams.a.pokemons[2]), 0);
  assert.deepEqual(levels(await state()), levels(adminBefore), "reserved player Party is unchanged until result save");
  await exitAfterSummaries(admin, "Salir y actualizar Party");
  await waitArgs(playerA, async () => !(await import("/src/store/store.ts")).store.getState().party.pvpLock, "shared Trainer result saved and unlocked");
  await until(async () => (await pvpRepository.get(trainerId)).phase === "finalized", "Trainer result acknowledged centrally");
  assert.deepEqual(levels(await state()), [22, 22, 100, 22]);
  assert.equal((await state()).bag.items["exp-share"], 2);
  await route(playerA);
  assert.deepEqual(levels(await state()), [22, 22, 100, 22]);
  console.log("PASS: central ownership enables immediate shared levels in admin Trainer, caps fainted recipients at100 and saves both KO rewards without a second application or item use.");

  // One equal-level KO in PvP, then forfeit; only A owns Exp. Share.
  await prepare(null, null, null, true);
  await route(playerB); await seedPvpTeam(playerB, 2, 40, 1.3);
  await evalArgs(playerB, async () => {
    const [{ transactPvpParty }, stats, { trainerMoves }] = await Promise.all([
      import("/src/store/store.ts"), import("/src/lib/pokemonStats.ts"), import("/src/lib/trainerBattle/catalog.ts"),
    ]);
    await transactPvpParty(3, async (current) => {
      const party = JSON.parse(JSON.stringify(current));
      party.pokemons.forEach((capture, index) => {
        capture.pokemon = stats.changeLevel(capture.pokemon, 20);
        capture.pokemon.stats.find((stat) => stat.name === "hp").value = index ? 1 : stats.getMaxHp(capture.pokemon);
        capture.statuses = []; capture.statusTurns = {}; capture.pokemon.battleStages = stats.neutralBattleStages();
        capture.moves = [{ ...trainerMoves.find((move) => move.id === 150), currentPp: 5, source: "starter" }];
        capture.pokemon.learnset = { versionGroup: "emerald", moves: [{ id: 150, name: "splash" }] };
      });
      party.pvpRevision++; return { party, value: undefined };
    });
  });
  await route(admin);
  await clickButton(admin, "Panel batalla");
  await waitArgs(admin, () => !!document.querySelector('select[aria-label="Jugador PvP A"] option[value="2"]') &&
    !!document.querySelector('select[aria-label="Jugador PvP B"] option[value="3"]'), "both Exp. Share PvP players online");
  await field(admin, 'select[aria-label="Jugador PvP A"]', "2");
  await field(admin, 'select[aria-label="Jugador PvP B"]', "3");
  await clickButton(admin, "Solicitar ambos equipos");
  await waitArgs(admin, () => [...document.querySelectorAll("button")].some(
    (button) => button.textContent.trim() === "Iniciar batalla PvP" && !button.disabled), "Exp. Share PvP snapshots ready");
  const pvpId = (await pvpRepository.locked())[0].battleId;
  assert.deepEqual((await pvpRepository.get(pvpId)).expShare, { version: 1, eligibleSides: ["a"] });
  const leadB = (await partyState(playerB)).pokemons[1].captureId;
  await field(admin, 'select[aria-label="Pokémon inicial B"]', leadB);
  await until(async () => (await pvpRepository.get(pvpId)).leads?.b === leadB, "PvP second lead persisted");
  await clickButton(admin, "Iniciar batalla PvP");
  await waitArgs(admin, () => {
    const button = document.querySelectorAll('section[aria-label^="Controles de"]')[0]?.querySelector('button[data-move-id="57"]');
    return button && !button.disabled;
  }, "Exp. Share PvP human move ready");
  await evalArgs(admin, () => document.querySelectorAll('section[aria-label^="Controles de"]')[0].querySelector('button[data-move-id="57"]').click());
  await waitArgs(admin, () => {
    const button = document.querySelectorAll('section[aria-label^="Controles de"]')[1]?.querySelector('button[data-move-id="150"]');
    return button && !button.disabled;
  }, "PvP response can be chosen after the first command ACK");
  await evalArgs(admin, () => document.querySelectorAll('section[aria-label^="Controles de"]')[1].querySelector('button[data-move-id="150"]').click());
  try {
    await until(async () => (await pvpRepository.get(pvpId)).session?.rewards.defeats.length === 1, "Exp. Share PvP KO accepted");
  } catch (error) {
    const current = await pvpRepository.get(pvpId);
    const details = { phase: current.phase, commands: current.commands, pending: current.session?.runtime.pending,
      requests: current.session?.runtime.requests, rewards: current.session?.rewards,
      a: current.session?.teams.a.pokemons.map((capture) => [capture.captureId, capture.pokemon.level, hp(capture)]),
      b: current.session?.teams.b.pokemons.map((capture) => [capture.captureId, capture.pokemon.level, hp(capture)]) };
    throw new Error(error.message + "; state=" + JSON.stringify(details));
  }
  const pvp = await pvpRepository.get(pvpId);
  assert.deepEqual(pvp.session.teams.a.pokemons.map((capture) => capture.pokemon.level), [22, 21, 100, 21]);
  assert.deepEqual(pvp.session.teams.b.pokemons.map((capture) => capture.pokemon.level), [20, 20]);
  await dismiss(admin);
  await evalArgs(admin, () => {
    const section = document.querySelectorAll('section[aria-label^="Controles de"]')[1];
    [...section.querySelectorAll("button")].find((button) => button.getAttribute("aria-label")?.startsWith("Cambiar a:") && !button.disabled).click();
  });
  await until(async () => !(await pvpRepository.get(pvpId)).session.runtime.requests.b.forceSwitch, "PvP replacement completed");
  await evalArgs(admin, () => [...document.querySelectorAll("button")].find(
    (button) => button.textContent.trim() === "Volver al combate")?.click());
  await waitArgs(admin, () => [...document.querySelector('section[aria-label^="Controles de"]').querySelectorAll("button")]
    .some((button) => button.textContent.trim().startsWith("Rendirse:") && !button.disabled),
  "PvP forfeit is available after the replacement checkpoint");
  await evalArgs(admin, () => [...document.querySelector('section[aria-label^="Controles de"]').querySelectorAll("button")]
    .find((button) => button.textContent.trim().startsWith("Rendirse:") && !button.disabled).click());
  await clickButton(admin, "Confirmar rendición", '[role="dialog"]');
  await until(async () => (await pvpRepository.get(pvpId)).phase === "finished", "PvP forfeit ends without another KO");
  await exitAfterSummaries(admin, "Salir y actualizar Partys");
  await waitArgs(playerA, async () => !(await import("/src/store/store.ts")).store.getState().party.pvpLock, "shared PvP result saved");
  await until(async () => (await pvpRepository.get(pvpId)).phase === "finalized", "both PvP players acknowledge the final shared result");
  assert.deepEqual(levels(await state()), [22, 21, 100, 21]);
  await route(playerA);
  assert.deepEqual(levels(await state()), [22, 21, 100, 21]);
  assert.equal((await state()).bag.items["exp-share"], 2);
  console.log("PASS: PvP shares one level per real KO only on its owner's side, preserves ordinary winner rewards, and final save/reload adds nothing twice.");
}
