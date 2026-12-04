import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Actual player UI, checked local journal and isolated central wallet. */
export async function runItemSquareGiftsBrowserScenario({
  admin, playerA, playerB, cdp, evalArgs, waitArgs, clickButton,
  seedPvpTeam, partyState, frontendUrl, shopRepository, shopService, shopGateway,
}) {
  const trigger = '[data-testid="item-square-trigger"]';
  const confirm = '[data-testid="item-square-confirm"]';
  const result = '[data-testid="item-square-result"]';
  const state = () => partyState(playerA);
  const journal = () => evalArgs(playerA, async () =>
    (await import("/src/lib/shop/itemSquareGifts.ts")).readItemSquareGiftJournal(2));
  const ledger = async () => (await shopRepository.get(2)).itemSquareRewards ?? [];
  const granted = async () => (await ledger()).filter((entry) => entry.status === "granted");
  const until = async (check, label) => {
    const deadline = Date.now() + 30000;
    do {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    } while (Date.now() < deadline);
    throw new Error("Timeout: " + label);
  };
  const reload = async () => {
    await cdp.request("Page.reload", {}, playerA);
    await waitArgs(playerA, async (selector) => {
      const [{ store }, storage] = await Promise.all([
        import("/src/store/store.ts"), import("/src/store/accountStorage.ts"),
      ]);
      return storage.getActiveAccountId() === 2 && store.getState().party.bag?.walletUserId === 2 &&
        !!document.querySelector(selector);
    }, "gift owner, Party and navbar restored after reload", trigger);
  };
  const routeAdmin = async () => {
    await cdp.request("Page.navigate", { url: frontendUrl + "/dashboard" }, admin);
    await waitArgs(admin, () => !!document.querySelector('[data-testid="player-menu"]') ||
      [...document.querySelectorAll("button")].some((button) => button.textContent.trim() === "Tienda"),
    "administrator dashboard restored");
  };
  const open = async (page = playerA) => {
    await waitArgs(page, (selector) => {
      const button = document.querySelector(selector);
      return button && !button.disabled;
    }, "gift trigger available", trigger);
    await evalArgs(page, (selector) => document.querySelector(selector).click(), trigger);
    await waitArgs(page, () => !!document.querySelector('[role="dialog"]'), "gift dialog mounted");
  };
  const close = async (page = playerA) => {
    await evalArgs(page, () => {
      const dialog = document.querySelector('[role="dialog"]');
      const button = [...(dialog?.querySelectorAll("button") ?? [])].find((entry) =>
        ["Cancelar", "Cerrar", "Listo", "Continuar"].includes(entry.textContent.trim())) ??
        dialog?.querySelector('button[aria-label="Close"]');
      if (!button) throw new Error("Gift dialog close action missing");
      button.click();
    });
    await waitArgs(page, () => !document.querySelector('[role="dialog"][data-state="open"]'), "gift dialog closes");
  };
  const confirmTwice = async () => {
    await waitArgs(playerA, (selector) => {
      const button = document.querySelector(selector);
      return button && !button.disabled;
    }, "manual gift confirmation enabled", confirm);
    await evalArgs(playerA, (selector) => {
      const button = document.querySelector(selector);
      button.click(); button.click();
    }, confirm);
  };
  const giftForRoll = (roll) => roll <= 6 ? "poke-ball" : roll <= 10 ? "great-ball" :
    roll <= 13 ? "ultra-ball" : roll <= 15 ? "max-ether" : roll <= 17 ? "max-elixir" : "full-restore";
  const waitResult = async (turn) => {
    await waitArgs(playerA, (selector) => !!document.querySelector(selector), "gift result is presented", result);
    const receipt = (await granted()).find((entry) => entry.turn === turn);
    assert.ok(receipt, `turn${turn} has a durable central grant`);
    assert.ok(Number.isInteger(receipt.roll) && receipt.roll >= 0 && receipt.roll <= 19);
    assert.equal(receipt.itemId, giftForRoll(receipt.roll));
    assert.equal(receipt.quantity, 1);
    assert.equal(receipt.rewardId, `item-square:${receipt.epoch}:${turn}`);
    await waitArgs(playerA, async (itemId, count) =>
      ((await import("/src/store/store.ts")).store.getState().party.bag.items[itemId] ?? 0) === count,
    "central item quantity is saved in the player's Bag", receipt.itemId,
    (await shopRepository.get(2)).items[receipt.itemId]);
    const displayedRoll = await evalArgs(playerA, () =>
      Number(document.querySelector('[data-testid="item-square-roll"] strong').textContent.trim()));
    assert.equal(displayedRoll, receipt.roll, "dialog explains the actual persisted D20 roll");
    return receipt;
  };
  const endTurn = async (expected) => {
    await evalArgs(playerA, () => {
      const button = document.querySelector('[data-testid="game-turn-trigger"]');
      if (button.getAttribute("aria-expanded") !== "true") button.click();
    });
    await waitArgs(playerA, () => !!document.querySelector('[data-testid="game-turn-option-item"]'), "turn actions mounted");
    await evalArgs(playerA, () => {
      const input = document.querySelector('[data-testid="game-turn-option-item"]');
      if (!input.checked) input.click();
    });
    await waitArgs(playerA, () => {
      const button = document.querySelector('[data-testid="game-turn-finish"]');
      return button && !button.disabled;
    }, "recorded item action may finish the turn");
    await evalArgs(playerA, () => document.querySelector('[data-testid="game-turn-finish"]').click());
    await waitArgs(playerA, (number) => document.querySelector('[data-testid="game-turn-trigger"]')?.textContent.trim() === `Turno ${number}`,
      "next registered turn is active", expected);
  };
  const openHistory = async () => {
    await evalArgs(playerA, () => {
      const button = document.querySelector('[data-testid="player-menu"]');
      button.focus(); button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await waitArgs(playerA, () => !!document.querySelector('[role="menu"]'), "user menu opens");
    await evalArgs(playerA, () => [...document.querySelectorAll('[role="menuitem"]')]
      .find((item) => item.textContent.includes("Historial de actividad")).click());
    await waitArgs(playerA, () => !!document.querySelector('button[aria-label="Abrir historial de actividad. Arrastra para cambiar de esquina."]'),
      "history launcher mounted");
    await evalArgs(playerA, () => document.querySelector('button[aria-label="Abrir historial de actividad. Arrastra para cambiar de esquina."]').click());
    await waitArgs(playerA, () => !!document.querySelector('[data-activity-history="true"]'), "activity history opens");
  };
  const closeHistory = async () => {
    await clickButton(playerA, "Cerrar", '[data-activity-history="true"]');
    await evalArgs(playerA, () => document.querySelector('button[aria-label="Ocultar botón del historial"]').click());
  };

  await seedPvpTeam(playerA, 2, 17, 1.3);
  await reload();
  await waitArgs(playerA, () => document.querySelector('[data-testid="game-turn-trigger"]')?.textContent.trim() === "Turno 1",
    "new registered turn starts at one");
  assert.equal(await evalArgs(admin, (selector) => !!document.querySelector(selector), trigger), false);
  await waitArgs(playerB, (selector) => !!document.querySelector(selector), "other player also sees the gift control", trigger);
  const placement = await evalArgs(playerA, (selector) => {
    const theme = [...document.querySelectorAll("button")].find((button) => button.textContent.includes("Toggle theme"));
    const gift = document.querySelector(selector), turn = document.querySelector('[data-testid="game-turn-trigger"]');
    return { theme: theme.getBoundingClientRect().left, gift: gift.getBoundingClientRect().left,
      turn: turn.getBoundingClientRect().left };
  }, trigger);
  assert.ok(placement.theme < placement.gift && placement.gift < placement.turn,
    "gift control sits between theme and turn");
  const initialWallet = await shopRepository.get(2), initialParty = await state();
  await open();
  assert.equal(await evalArgs(playerA, () => !!document.querySelector('[role="dialog"] svg')), true,
    "confirmation contains the monochrome Pokeball illustration");
  await close();
  const cancelledWallet = await shopRepository.get(2);
  assert.equal(cancelledWallet.balance, initialWallet.balance);
  assert.deepEqual(cancelledWallet.items, initialWallet.items, "opening/cancelling never draws or grants an item");
  assert.equal((await granted()).length, 0);

  // An older relay must not create a fake local item or an unrecoverable intent.
  const originalState = shopService.state;
  shopService.state = async function (...args) {
    const next = await originalState.apply(this, args);
    delete next.itemSquareRewardsVersion;
    return next;
  };
  try {
    await reload(); await open();
    assert.equal(await evalArgs(playerA, (selector) => {
      const button = document.querySelector(selector);
      return !button || button.disabled;
    }, confirm), true);
    assert.equal((await ledger()).length, 0);
    await close();
  } finally { shopService.state = originalState; }
  await reload();
  console.log("PASS: player-only gift icon sits between theme/turn, manual dialog cancellation spends nothing, and an older Nest cannot create a local gift.");

  await open(); await confirmTwice();
  const first = await waitResult(1);
  assert.equal((await granted()).length, 1);
  const firstWallet = await shopRepository.get(2), firstParty = await state();
  assert.equal(firstWallet.balance, initialWallet.balance);
  assert.deepEqual(firstParty.pokemons, initialParty.pokemons);
  assert.deepEqual(firstParty.activityHistory, initialParty.activityHistory, "gift log is separate from snapshot-hashed Party history");
  assert.equal(firstParty.bag.money, initialParty.bag.money);
  assert.equal(firstWallet.items[first.itemId], (initialWallet.items[first.itemId] ?? 0) + 1);
  assert.equal((await journal()).receipts.length, 1);
  assert.equal((await journal()).pending, undefined);
  await close(); await open();
  assert.equal(await evalArgs(playerA, (selector) => {
    const button = document.querySelector(selector);
    return !button || button.disabled;
  }, confirm), true, "the same turn cannot draw a second gift");
  await close(); await reload(); await open();
  await waitResult(1);
  assert.equal((await granted()).length, 1);
  await close();
  await openHistory();
  const firstHistory = await evalArgs(playerA, () => [...document.querySelectorAll('[data-activity-history="true"] ol > li')]
    .map((entry) => entry.textContent));
  assert.equal(firstHistory.filter((text) => text.includes("D20")).length, 1, "replay and reload keep one gift history entry");
  await closeHistory();
  console.log("PASS: confirmation double-click grants exactly one D20-mapped item to central/local Bag, preserves PD/Party, records once and remains claimed after reopen/reload.");

  await endTurn(2);
  await evalArgs(playerA, async () => {
    const [{ store }, encounter] = await Promise.all([
      import("/src/store/store.ts"), import("/src/lib/localEncounter.ts"),
    ]);
    const capture = store.getState().party.pokemons[0];
    await store.dispatch(encounter.prepareLocalEncounter({ kind: "wild", encounterId: "qa-gift-battle",
      pokemon: JSON.parse(JSON.stringify(capture.pokemon)), moves: JSON.parse(JSON.stringify(capture.moves)),
      stages: {}, statuses: [], statusTurns: {} }));
  });
  await open();
  assert.equal(await evalArgs(playerA, (selector) => document.querySelector(selector)?.disabled, confirm), true,
    "a new gift cannot be claimed during an active encounter");
  assert.equal((await granted()).length, 1);
  await close();
  await evalArgs(playerA, async () => {
    const [{ transactPvpParty }, { default: reducer, setBattleOpponent }] = await Promise.all([
      import("/src/store/store.ts"), import("/src/slices/partySlice.ts"),
    ]);
    await transactPvpParty(2, async (current) => ({
      party: { ...reducer(current, setBattleOpponent(null)), pvpRevision: current.pvpRevision + 1 }, value: undefined,
    }));
  });
  const originalClaim = shopService.itemGiftClaim;
  assert.equal(typeof originalClaim, "function", "isolated Nest exposes the typed gift endpoint");
  const stateBeforeHeldAck = shopService.state;
  // Also drop this receipt from unrelated pushes: simulate a missed ACK and
  // publication without changing the committed canonical wallet or endpoint.
  shopService.state = async function (...args) {
    const next = await stateBeforeHeldAck.apply(this, args);
    if (next.itemSquareReward?.turn === 2) delete next.itemSquareReward;
    if (next.itemSquareRewards)
      next.itemSquareRewards = next.itemSquareRewards.filter((entry) => entry.turn !== 2);
    return next;
  };
  let releaseAck, entered = false, calls = [];
  const gate = new Promise((resolve) => { releaseAck = resolve; });
  shopService.itemGiftClaim = async function (actor, payload) {
    calls.push(JSON.parse(JSON.stringify(payload)));
    const response = await originalClaim.call(this, actor, payload);
    if (!entered) { entered = true; await gate; }
    return response;
  };
  try {
    await open(); await confirmTwice();
    await until(() => entered, "second turn commits before its ACK is delayed");
    assert.equal((await granted()).length, 2);
    const savedIntent = (await journal()).pending;
    assert.ok(savedIntent, "manual consent remains durable while the first ACK waits");
    assert.deepEqual(savedIntent, calls[0]);
    assert.equal(await evalArgs(playerA, () => !!document.querySelector(
      '[data-testid="shop-party-lock"], [data-testid="item-use-lock"], [data-testid="shop-reset-lock"]')),
    false, "a delayed gift result does not create a whole-game lock");
    await reload(); await open();
    await waitResult(2);
    assert.equal((await journal()).pending, undefined);
    assert.equal((await journal()).receipts.filter((entry) => entry.receipt.turn === 2).length, 1);
    assert.equal((await granted()).length, 2);
    if (calls.length > 1) assert.deepEqual(calls[1], calls[0], "recovery resends the saved identity without rerolling");
  } finally {
    shopService.itemGiftClaim = originalClaim;
    shopService.state = stateBeforeHeldAck;
    releaseAck();
  }
  await close(); await reload();
  assert.equal((await granted()).length, 2);
  assert.equal((await shopRepository.get(2)).balance, initialWallet.balance);
  console.log("PASS: finishing a registered turn enables one new gift; a committed result with delayed ACK survives reload and recovers without a second roll or global gate.");

  // A different player receives a canonical push while its original RPC ACK is
  // lost. The eventual request timeout must not leave a stale error next turn.
  await seedPvpTeam(playerB, 1, 22, 1.3);
  await cdp.request("Page.reload", {}, playerB);
  await waitArgs(playerB, (selector) => !!document.querySelector(selector), "second player restored for independent timeout coverage", trigger);
  let releaseBroadcastAck, broadcastEntered = false;
  const broadcastGate = new Promise((resolve) => { releaseBroadcastAck = resolve; });
  shopService.itemGiftClaim = async function (actor, payload) {
    const response = await originalClaim.call(this, actor, payload);
    if (actor.user.id === 3 && !broadcastEntered) {
      broadcastEntered = true;
      await shopGateway.publish();
      await broadcastGate;
    }
    return response;
  };
  try {
    await open(playerB);
    await waitArgs(playerB, (selector) => {
      const button = document.querySelector(selector);
      return button && !button.disabled;
    }, "second player's manual gift confirmation is ready", confirm);
    await evalArgs(playerB, (selector) => document.querySelector(selector).click(), confirm);
    await until(() => broadcastEntered, "second player grant reaches canonical push before ACK loss");
    await waitArgs(playerB, (selector) => !!document.querySelector(selector), "broadcast grants a visible result before the missing RPC ACK", result);
    assert.equal((await shopRepository.get(3)).itemSquareRewards.filter((entry) => entry.status === "granted").length, 1);
    await new Promise((resolve) => setTimeout(resolve, 16500));
    assert.equal(await evalArgs(playerB, () => !!document.querySelector('[role="dialog"] [role="alert"]')), false,
      "an RPC timeout cannot overwrite a durably confirmed gift with a stale error");
    await close(playerB);
    await evalArgs(playerB, async () => {
      const [{ store }, turns] = await Promise.all([import("/src/store/store.ts"), import("/src/lib/gameTurns.ts")]);
      const epoch = store.getState().party.bag.rewardEpoch ?? 0;
      let current = await turns.loadGameTurns(3, epoch);
      current = await turns.toggleGameTurnAction(3, current, "item", epoch);
      await turns.completeGameTurn(3, current, epoch);
    });
    await waitArgs(playerB, () => document.querySelector('[data-testid="game-turn-trigger"]')?.textContent.trim() === "Turno 2",
      "second player advances independently after its receipt was confirmed");
    await open(playerB);
    await waitArgs(playerB, (selector) => {
      const button = document.querySelector(selector);
      return button && !button.disabled && button.textContent.includes("Confirmar");
    }, "the next turn is available after a lost ACK without a stale retry loop", confirm);
    await close(playerB);
    assert.equal((await shopRepository.get(3)).itemSquareRewards.filter((entry) => entry.status === "granted").length, 1);
  } finally {
    shopService.itemGiftClaim = originalClaim;
    releaseBroadcastAck();
  }
  console.log("PASS: an independent player's canonical broadcast saves one gift despite a15s lost-ACK timeout, leaves no stale error and allows the next turn normally.");

  // Exercise ordinary administrator transactions after the new central grant.
  await routeAdmin(); await clickButton(admin, "Tienda");
  await waitArgs(admin, () => {
    const button = document.querySelector('[data-testid="shop-player-2"] button[aria-pressed]');
    return button && !button.disabled;
  }, "gift recipient is still ready at Poké Mart");
  await evalArgs(admin, () => document.querySelector('[data-testid="shop-player-2"] button[aria-pressed]').click());
  const beforePurchase = await shopRepository.get(2);
  await waitArgs(admin, () => {
    const button = document.querySelector('button[aria-label="Comprar Poké Ball"]');
    return button && !button.disabled;
  }, "normal priced purchase remains available");
  await evalArgs(admin, () => document.querySelector('button[aria-label="Comprar Poké Ball"]').click());
  await waitArgs(admin, () => !!document.querySelector('input[aria-label="Cantidad de objetos"]'), "normal purchase confirmation");
  await clickButton(admin, "Aceptar compra", '[role="dialog"]');
  await waitArgs(admin, () => [...document.querySelectorAll('[role="dialog"]')].some((dialog) => dialog.textContent.includes("El jugador guardó")),
    "normal purchase PREPARE/save/ACK completes after gifts");
  await clickButton(admin, "Listo", '[role="dialog"]');
  const purchased = await shopRepository.get(2);
  assert.equal(purchased.balance, beforePurchase.balance - 150);
  assert.equal(purchased.items["poke-ball"], (beforePurchase.items["poke-ball"] ?? 0) + 1);
  assert.equal(purchased.purchases.at(-1).status, "applied");
  await routeAdmin(); await clickButton(admin, "Poké Center");
  await waitArgs(admin, () => {
    const button = document.querySelector('[data-testid="center-player-2"] button[aria-pressed]');
    return button && !button.disabled;
  }, "gift recipient remains ready at Poké Center");
  await evalArgs(admin, () => document.querySelector('[data-testid="center-player-2"] button[aria-pressed]').click());
  await waitArgs(admin, () => !!document.querySelector('[data-testid="center-team"]'), "Center preview loads after gifts and purchase");
  const captureId = (await state()).pokemons[0].captureId;
  await evalArgs(admin, (id) => document.querySelector(`[data-testid="center-pokemon-${id}"]`).click(), captureId);
  await evalArgs(admin, () => document.querySelector('[data-testid="center-review"]').click());
  await waitArgs(admin, () => !document.querySelector('[data-testid="center-confirm"]')?.disabled, "Center confirms the current exact snapshot");
  await evalArgs(admin, () => document.querySelector('[data-testid="center-confirm"]').click());
  await waitArgs(admin, () => document.querySelector('[data-testid="center-result"]')?.textContent.includes("Recuperación guardada"), "Center healing and ACK complete");
  await waitArgs(playerA, async () => !(await import("/src/store/store.ts")).store.getState().party.centerLock &&
    !!document.querySelector('[data-testid="item-square-trigger"]'), "player remains mounted after Center");
  assert.equal((await granted()).length, 2);
  console.log("PASS: ordinary paid Poké Mart and exact-snapshot Poké Center transactions complete after gifts, without extra rewards or altered receipt guards.");

  // Build existing manual turn history through its real separate checked journal.
  await evalArgs(playerA, async () => {
    const [{ store }, turns] = await Promise.all([import("/src/store/store.ts"), import("/src/lib/gameTurns.ts")]);
    const epoch = store.getState().party.bag.rewardEpoch ?? 0;
    let current = await turns.loadGameTurns(2, epoch);
    for (let index = 0; index < 32; index++) {
      current = await turns.toggleGameTurnAction(2, current, "none", epoch);
      current = (await turns.completeGameTurn(2, current, epoch)).state;
    }
  });
  await waitArgs(playerA, () => document.querySelector('[data-testid="game-turn-trigger"]')?.textContent.trim() === "Turno 34",
    "thirty retained manual actions populate the activity view");
  await open(); await confirmTwice(); await waitResult(34); await close();
  await openHistory();
  const recent = await evalArgs(playerA, () => ({
    count: document.querySelectorAll('[data-activity-history="true"] ol > li').length,
    text: document.querySelector('[data-activity-history="true"]').textContent,
  }));
  assert.equal(recent.count, 30);
  assert.ok(recent.text.includes("de 30 acciones"));
  assert.ok(recent.text.includes("D20"));
  await closeHistory();
  await open();
  await cdp.request("Emulation.setDeviceMetricsOverride", { width: 375, height: 844, deviceScaleFactor: 1, mobile: false }, playerA);
  await evalArgs(playerA, async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(document.querySelector('[role="dialog"]').getAnimations().map((animation) => animation.finished));
  });
  const fit = await evalArgs(playerA, () => ({ viewport: innerWidth, scroll: document.documentElement.scrollWidth,
    dialog: document.querySelector('[role="dialog"]').getBoundingClientRect().toJSON() }));
  const shot = await cdp.request("Page.captureScreenshot", { format: "png" }, playerA);
  const screenshotPath = join(tmpdir(), "pokemon-item-square-gift-mobile.png");
  await writeFile(screenshotPath, Buffer.from(shot.data, "base64"));
  console.log("Gift visual QA375px: " + screenshotPath);
  assert.ok(fit.scroll <= fit.viewport, JSON.stringify(fit));
  assert.ok(fit.dialog.left >= 0 && fit.dialog.right <= fit.viewport, JSON.stringify(fit));
  await cdp.request("Emulation.clearDeviceMetricsOverride", {}, playerA);
  assert.deepEqual(cdp.exceptions, [], "gift, history and ordinary WebSocket operations produce no JavaScript exceptions");
  console.log("PASS: gift and manual-turn results share the latest30 actions, the gift dialog fits375px, and no JavaScript exceptions occurred.");
}
