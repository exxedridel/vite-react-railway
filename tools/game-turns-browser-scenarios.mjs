import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Real player/admin DOM with isolated auth and Nest; no production accounts. */
export async function runGameTurnsBrowserScenario({
  admin, playerA, playerB, cdp, evalArgs, waitArgs, field, clickButton,
  seedPvpTeam, partyState, frontendUrl, shopRepository, credentials,
}) {
  const trigger = '[data-testid="game-turn-trigger"]';
  const finish = '[data-testid="game-turn-finish"]';
  const option = (id) => `[data-testid="game-turn-option-${id}"]`;
  const ready = async (page = playerA, number = null) => waitArgs(page, (selector, number) => {
    const button = document.querySelector(selector);
    return button && !button.disabled && (number === null || button.textContent.trim() === `Turno ${number}`);
  }, "player turn counter is ready", trigger, number);
  const route = async (page, path = "/dashboard") => {
    await cdp.request("Page.stopLoading", {}, page);
    await cdp.request("Page.navigate", { url: frontendUrl + path }, page);
    await waitArgs(page, async (path) => location.pathname === path &&
      !!document.querySelector('[data-testid="player-menu"], main.admin-shop-page') &&
      (await import("/src/store/accountStorage.ts")).getActiveAccountId() !== null,
    "turns dashboard mounted for the current account", path);
  };
  const open = async (page = playerA) => {
    await ready(page);
    await evalArgs(page, (selector) => {
      const button = document.querySelector(selector);
      if (button.getAttribute("aria-expanded") !== "true") button.click();
    }, trigger);
    await waitArgs(page, (selector) => !!document.querySelector(selector), "turn actions expanded", finish);
  };
  const mark = async (id, checked = true, page = playerA) => {
    await waitArgs(page, (selector) => {
      const input = document.querySelector(selector);
      return input && !input.disabled;
    }, "turn checkbox ready", option(id));
    await evalArgs(page, (selector, checked) => {
      const input = document.querySelector(selector);
      if (input.checked !== checked) input.click();
    }, option(id), checked);
    await waitArgs(page, (selector, checked) => document.querySelector(selector)?.checked === checked,
      "turn checkbox is saved", option(id), checked);
  };
  const complete = async (next, twice = false, page = playerA) => {
    await waitArgs(page, (selector) => {
      const button = document.querySelector(selector);
      return button && !button.disabled;
    }, "selected actions can finish the turn", finish);
    await evalArgs(page, (selector, twice) => {
      const button = document.querySelector(selector);
      button.click();
      if (twice) button.click();
    }, finish, twice);
    await ready(page, next);
  };
  const openMenu = async () => {
    await waitArgs(playerA, () => !!document.querySelector('[data-testid="player-menu"]'), "player menu ready");
    await evalArgs(playerA, () => {
      const button = document.querySelector('[data-testid="player-menu"]');
      button.focus();
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await waitArgs(playerA, () => !!document.querySelector('[role="menu"]'), "player menu expanded");
  };
  const persistedParty = () => evalArgs(playerA, async () => {
    const [{ persistor }, accounts] = await Promise.all([
      import("/src/store/store.ts"), import("/src/store/accountStorage.ts"),
    ]);
    await persistor.flush();
    return JSON.parse(localStorage.getItem(accounts.accountStorageKey(accounts.getActiveAccountId()))).party;
  });
  const logout = async () => {
    await cdp.request("Page.navigate", { url: frontendUrl + "/logout" }, playerA);
    await waitArgs(playerA, () => !!document.querySelector('input[name="email"]'), "logout returns to login");
  };

  await seedPvpTeam(playerA, 2, 17, 1.3);
  await seedPvpTeam(playerB, 1, 23, 1.3);
  // The shared legacy fixture intentionally omits currentPp. Let the normal
  // account loader hydrate it before taking a byte-for-byte Party baseline.
  await cdp.request("Page.reload", {}, playerA);
  await ready(playerA, 1);
  await ready(playerB, 1);
  assert.equal(await evalArgs(admin, (selector) => !!document.querySelector(selector), trigger), false);
  await waitArgs(playerA, async () => {
    const party = (await import("/src/store/store.ts")).store.getState().party;
    return party.bag?.walletUserId === 2 && !party.shopLock && !party.resetLock;
  }, "wallet initial sync settled before exact Party comparison");
  const beforeTurns = await partyState(playerA);
  const beforeTurnsRaw = await persistedParty();
  await open();
  assert.equal(await evalArgs(playerA, (selector) => document.querySelector(selector).disabled, finish), true,
    "an empty selection cannot finish a turn");
  assert.equal(await evalArgs(playerA, () => document.querySelectorAll('[data-testid^="game-turn-option-"]').length), 7);
  await mark("wild");
  await mark("item");
  await cdp.request("Page.reload", {}, playerA);
  await ready(playerA, 1);
  await open();
  for (const id of ["wild", "item"]) assert.equal(await evalArgs(playerA,
    (selector) => document.querySelector(selector).checked, option(id)), true);
  await mark("none");
  for (const id of ["wild", "item"]) assert.equal(await evalArgs(playerA,
    (selector) => document.querySelector(selector).checked, option(id)), false);
  await mark("trainer");
  assert.equal(await evalArgs(playerA, (selector) => document.querySelector(selector).checked, option("none")), false);
  await mark("gym");
  await complete(2, true);
  assert.deepEqual(await partyState(playerA), beforeTurns,
    "drafts and completed turns never mutate Party, snapshots, wallet or pvpRevision");
  assert.equal(await persistedParty(), beforeTurnsRaw, "persisted Party JSON remains byte-for-byte identical");
  await ready(playerB, 1);
  await cdp.request("Page.reload", {}, playerA);
  await ready(playerA, 2);
  await openMenu();
  await evalArgs(playerA, () => [...document.querySelectorAll('[role="menuitem"]')]
    .find((item) => item.textContent.includes("Historial de actividad")).click());
  await waitArgs(playerA, () => !!document.querySelector('button[aria-label="Abrir historial de actividad. Arrastra para cambiar de esquina."]'),
    "history launcher available");
  await evalArgs(playerA, () => document.querySelector('button[aria-label="Abrir historial de actividad. Arrastra para cambiar de esquina."]').click());
  await waitArgs(playerA, () => {
    const history = document.querySelector('[data-activity-history="true"]');
    return history?.textContent.includes("Turno 1") && history.textContent.includes("Encuentro trainer") && history.textContent.includes("Gym lider");
  }, "turn result and both selected actions appear in the existing activity log");
  await clickButton(playerA, "Cerrar", '[data-activity-history="true"]');
  await evalArgs(playerA, () => document.querySelector('button[aria-label="Ocultar botón del historial"]').click());
  console.log("PASS: seven player-only turn options, multiselect, exclusive none, required selection, reload, double-click, durable activity log and exact unchanged Party.");

  // Actual logout/login in the same browser must not leak the previous player's counter.
  await logout();
  const login = async (email, number) => {
    await field(playerA, 'input[name="email"]', email);
    await field(playerA, 'input[name="password"]', credentials.password);
    await waitArgs(playerA, () => !document.querySelector('button[type="submit"]')?.disabled, "login enabled");
    await evalArgs(playerA, () => document.querySelector('button[type="submit"]').click());
    await ready(playerA, number);
  };
  await login(credentials.other, 1);
  await logout();
  await login(credentials.player, 2);
  await open();
  await mark("center");
  for (const [label, width, height] of [["desktop", 1280, 960], ["mobile", 375, 844]]) {
    await cdp.request("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, playerA);
    const box = await evalArgs(playerA, (selector) => {
      const button = document.querySelector(selector), panel = document.querySelector('[data-testid="game-turn-finish"]')?.closest('[role="region"]');
      return { viewport: innerWidth, scroll: document.documentElement.scrollWidth,
        trigger: button.getBoundingClientRect().toJSON(), panel: panel?.getBoundingClientRect().toJSON() };
    }, trigger);
    assert.ok(box.scroll <= box.viewport, `${label} navbar has no horizontal overflow`);
    assert.ok(box.trigger.right <= box.viewport && box.trigger.left >= 0, `${label} trigger stays on screen`);
    if (box.panel) assert.ok(box.panel.left >= 0 && box.panel.right <= box.viewport, `${label} actions stay on screen`);
    const shot = await cdp.request("Page.captureScreenshot", { format: "png" }, playerA);
    const path = join(tmpdir(), `pokemon-simple-turns-${label}.png`);
    await writeFile(path, Buffer.from(shot.data, "base64"));
    console.log(`Turn visual QA ${label}: ${path}`);
  }
  await cdp.request("Emulation.clearDeviceMetricsOverride", {}, playerA);
  await open();
  assert.equal(await evalArgs(playerA, (selector) => document.querySelector(selector).checked, option("center")), true);
  await complete(3);
  console.log("PASS: logout keeps the saved turn, accounts remain isolated, and the navbar accordion fits desktop and375px.");

  // Complete a local turn after the admin has requested an exact Center snapshot.
  // No tolerance or server protocol change should be necessary.
  await clickButton(admin, "Poké Center");
  await waitArgs(admin, () => {
    const button = document.querySelector('[data-testid="center-player-2"] button[aria-pressed]');
    return button && !button.disabled;
  }, "player available at Center");
  await evalArgs(admin, () => document.querySelector('[data-testid="center-player-2"] button[aria-pressed]').click());
  await waitArgs(admin, () => !!document.querySelector('[data-testid="center-team"]'), "Center snapshot ready");
  const previewParty = await partyState(playerA);
  await open();
  await mark("center");
  await complete(4);
  assert.deepEqual(await partyState(playerA), previewParty, "ending a turn preserves the exact Center snapshot");
  const captureId = previewParty.pokemons[0].captureId;
  await evalArgs(admin, (id) => document.querySelector(`[data-testid="center-pokemon-${id}"]`).click(), captureId);
  await evalArgs(admin, () => document.querySelector('[data-testid="center-review"]').click());
  await waitArgs(admin, () => {
    const button = document.querySelector('[data-testid="center-confirm"]');
    return button && !button.disabled;
  }, "Center confirmation enabled after local turn recording");
  await evalArgs(admin, () => document.querySelector('[data-testid="center-confirm"]').click());
  await waitArgs(admin, () => document.querySelector('[data-testid="center-result"]')?.textContent.includes("Recuperación guardada"),
    "Center healing completes with the original exact snapshot");
  await waitArgs(playerA, async () => !(await import("/src/store/store.ts")).store.getState().party.centerLock &&
    !!document.querySelector('button[aria-label="Abrir Bag"]'), "Center ACK and player UI restored");
  await ready(playerA, 4);
  console.log("PASS: admin Center snapshot → local turn completion → healing/ACK succeeds without changing snapshot hashes or guards.");

  // A Bag modal and expanded turn accordion must survive the normal PREPARE gate.
  await route(admin);
  await clickButton(admin, "Tienda");
  await waitArgs(admin, () => {
    const button = document.querySelector('[data-testid="shop-player-2"] button[aria-pressed]');
    return button && !button.disabled;
  }, "player available at Mart");
  await evalArgs(admin, () => document.querySelector('[data-testid="shop-player-2"] button[aria-pressed]').click());
  await open();
  await mark("shop");
  await evalArgs(playerA, () => document.querySelector('button[aria-label="Abrir Bag"]').click());
  await waitArgs(playerA, () => !!document.querySelector('[role="dialog"]'), "player Bag mounted before purchase");
  await waitArgs(admin, () => {
    const button = document.querySelector('button[aria-label="Comprar Poké Ball"]');
    return button && !button.disabled;
  }, "Poké Ball purchase available");
  await evalArgs(admin, () => document.querySelector('button[aria-label="Comprar Poké Ball"]').click());
  await waitArgs(admin, () => !!document.querySelector('input[aria-label="Cantidad de objetos"]'), "purchase confirmation ready");
  await clickButton(admin, "Aceptar compra", '[role="dialog"]');
  await waitArgs(admin, () => [...document.querySelectorAll('[role="dialog"]')].some((dialog) => dialog.textContent.includes("El jugador guardó")),
    "Bag/modal teardown, PREPARE, wallet save and ACK succeed");
  await clickButton(admin, "Listo", '[role="dialog"]');
  await ready(playerA, 4);
  await open();
  assert.equal(await evalArgs(playerA, (selector) => document.querySelector(selector).checked, option("shop")), true);
  await complete(5);
  const bought = await shopRepository.get(2);
  assert.equal(bought.balance, 350);
  assert.equal(bought.items["poke-ball"], 1);
  assert.equal(bought.purchases.at(-1).status, "applied");
  console.log("PASS: open Bag + turn accordion → actual Mart PREPARE/save/ACK restores the player and preserves draft/counter.");

  // Reset through the existing confirmed coordinator; merely opening/cancelling does nothing.
  await openMenu();
  await evalArgs(playerA, () => document.querySelector('[data-testid="restart-game"]').click());
  await waitArgs(playerA, () => !!document.querySelector('[data-testid="confirm-restart-game"]'), "game reset confirmation");
  await clickButton(playerA, "Cancelar", '[role="dialog"]');
  await ready(playerA, 5);
  await openMenu();
  await evalArgs(playerA, () => document.querySelector('[data-testid="restart-game"]').click());
  await waitArgs(playerA, () => {
    const button = document.querySelector('[data-testid="confirm-restart-game"]');
    return button && !button.disabled;
  }, "confirmed reset is allowed");
  await evalArgs(playerA, () => document.querySelector('[data-testid="confirm-restart-game"]').click());
  await ready(playerA, 1);
  await cdp.request("Page.reload", {}, playerA);
  await ready(playerA, 1);
  const reset = await shopRepository.get(2);
  assert.equal(reset.balance, 500);
  assert.equal(reset.items["poke-ball"], 6);
  assert.equal((await partyState(playerA)).pokemons.length, 0);
  assert.deepEqual(cdp.exceptions, [], "turns and actual WebSocket operations produce no JavaScript exceptions");
  console.log("PASS: cancelling reset preserves turns; confirmed game reset returns toTurn1 with500PD/sixballs, reload stable; no JS exceptions.");
}
