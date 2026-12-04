import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  completeGameTurn,
  GAME_TURN_OPTIONS,
  gameTurnsStorageKey,
  loadGameTurns,
  mergeGameTurnHistory,
  toggleGameTurnAction,
  toggleGameTurnSelection,
} from "../src/lib/gameTurns";
import type { ActivityEntry } from "../src/types/activity";

const data = new Map<string, string>();
const written: string[] = [];
let failWrite = false;
let failRead = false;
const storage = {
  getItem(key: string) {
    if (failRead) throw new Error("Read denied");
    return data.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    if (failWrite) throw new Error("Quota exceeded");
    data.set(key, value);
    written.push(key);
  },
};
Object.defineProperty(globalThis, "localStorage", {
  value: storage,
  configurable: true,
});
Object.defineProperty(globalThis, "window", {
  value: new EventTarget(),
  configurable: true,
});
const locks = new Map<string, Promise<unknown>>();
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    locks: {
      request<T>(key: string, callback: () => T): Promise<T> {
        const next = (locks.get(key) ?? Promise.resolve()).then(callback);
        locks.set(
          key,
          next.then(
            () => undefined,
            () => undefined,
          ),
        );
        return next;
      },
    },
  },
});

beforeEach(() => {
  data.clear();
  written.length = 0;
  failWrite = false;
  failRead = false;
});

test("new journal starts at one and writes only its own account namespace", async () => {
  const state = await loadGameTurns(2, 0);
  assert.equal(state.turn, 1);
  assert.deepEqual(state.draft, []);
  assert.deepEqual(state.history, []);
  assert.deepEqual(written, [gameTurnsStorageKey(2)]);
  const before = data.get(gameTurnsStorageKey(2));
  assert.deepEqual(await loadGameTurns(2, 0), state);
  assert.equal(data.get(gameTurnsStorageKey(2)), before);
  assert.equal(
    written.length,
    1,
    "read-only refresh cannot notify itself forever",
  );
  for (const invalid of [0, -1, 1.5, NaN, Infinity])
    assert.throws(() => gameTurnsStorageKey(invalid));
});

test("seven options support multiselect, toggle and exclusive none", () => {
  assert.equal(GAME_TURN_OPTIONS.length, 7);
  assert.deepEqual(toggleGameTurnSelection(["wild"], "item"), ["wild", "item"]);
  assert.deepEqual(toggleGameTurnSelection(["wild", "item"], "none"), ["none"]);
  assert.deepEqual(toggleGameTurnSelection(["none"], "shop"), ["shop"]);
  assert.deepEqual(toggleGameTurnSelection(["none"], "none"), []);
  assert.deepEqual(toggleGameTurnSelection(["wild", "item"], "wild"), ["item"]);
});

test("draft survives rereads and finishing atomically advances and logs every selected action", async () => {
  let state = await loadGameTurns(2, 0);
  await assert.rejects(completeGameTurn(2, state, 0), /al menos una/);
  state = await toggleGameTurnAction(2, state, "wild", 0);
  state = await toggleGameTurnAction(2, state, "item", 0);
  assert.deepEqual((await loadGameTurns(2, 0)).draft, ["wild", "item"]);
  const result = await completeGameTurn(2, state, 0);
  assert.equal(result.completed, true);
  assert.equal(result.state.turn, 2);
  assert.deepEqual(result.state.draft, []);
  assert.equal(result.state.history[0].number, 1);
  assert.deepEqual(result.state.history[0].actions, ["wild", "item"]);
  assert.deepEqual(await loadGameTurns(2, 0), result.state);
});

test("concurrent and replayed finish calls can only finish their original turn once", async () => {
  const first = await loadGameTurns(2, 0);
  const selected = await toggleGameTurnAction(2, first, "none", 0);
  const results = await Promise.all([
    completeGameTurn(2, selected, 0),
    completeGameTurn(2, selected, 0),
  ]);
  assert.equal(results.filter((result) => result.completed).length, 1);
  let current = await loadGameTurns(2, 0);
  assert.equal(current.turn, 2);
  assert.equal(current.history.length, 1);
  current = await toggleGameTurnAction(2, current, "center", 0);
  assert.equal((await completeGameTurn(2, selected, 0)).completed, false);
  assert.deepEqual((await loadGameTurns(2, 0)).draft, ["center"]);
  await assert.rejects(
    toggleGameTurnAction(2, first, "shop", 0),
    /turno cambió/,
  );
});

test("first wallet epoch adopts a baseline; confirmed reset clears draft/counter once and preserves log", async () => {
  let state = await loadGameTurns(2);
  state = await toggleGameTurnAction(2, state, "none");
  state = (await completeGameTurn(2, state)).state;
  state = await loadGameTurns(2, 9);
  assert.equal(
    state.turn,
    2,
    "first sync of an existing wallet is not a new game",
  );
  state = await toggleGameTurnAction(2, state, "gym", 9);
  const reset = await loadGameTurns(2, 10);
  assert.equal(reset.turn, 1);
  assert.notEqual(reset.gameId, state.gameId);
  assert.deepEqual(reset.draft, []);
  assert.deepEqual(reset.history, state.history);
  assert.equal((await completeGameTurn(2, state, 9)).completed, false);
  assert.deepEqual(
    await loadGameTurns(2, 9),
    reset,
    "stale wallet cannot rewind the reset boundary",
  );
  assert.deepEqual(
    await loadGameTurns(2, 10),
    reset,
    "reset replay does not clear new progress",
  );
});

test("reset also fences stale Turn1 click when the counter returns to one", async () => {
  const original = await toggleGameTurnAction(
    2,
    await loadGameTurns(2, 0),
    "wild",
    0,
  );
  const reset = await loadGameTurns(2, 1);
  const selected = await toggleGameTurnAction(2, reset, "shop", 1);
  assert.equal((await completeGameTurn(2, original, 0)).completed, false);
  assert.deepEqual(await loadGameTurns(2, 1), selected);
});

test("account switch and same-account consumers read isolated persisted counters and draft", async () => {
  const a = await toggleGameTurnAction(
    2,
    await loadGameTurns(2, 0),
    "trainer",
    0,
  );
  const b = await loadGameTurns(3, 0);
  await completeGameTurn(2, a, 0);
  assert.deepEqual(await loadGameTurns(3, 0), b);
  const aAgain = await loadGameTurns(2, 0);
  assert.equal(aAgain.turn, 2);
  await Promise.all([
    toggleGameTurnAction(2, aAgain, "item", 0),
    toggleGameTurnAction(2, aAgain, "shop", 0),
  ]);
  assert.deepEqual((await loadGameTurns(2, 0)).draft, ["item", "shop"]);
});

test("quota failure preserves counter, selected options and log for retry", async () => {
  const state = await toggleGameTurnAction(
    2,
    await loadGameTurns(2, 0),
    "none",
    0,
  );
  const raw = data.get(gameTurnsStorageKey(2));
  failWrite = true;
  await assert.rejects(completeGameTurn(2, state, 0), /No se pudo guardar/);
  assert.equal(data.get(gameTurnsStorageKey(2)), raw);
  assert.deepEqual(await loadGameTurns(2, 0), state);
  failWrite = false;
  assert.equal((await completeGameTurn(2, state, 0)).state.turn, 2);
});

test("unreadable or corrupt records are preserved and never reset silently", async () => {
  data.set(gameTurnsStorageKey(2), "corrupt");
  await assert.rejects(loadGameTurns(2, 0), /no es válido/);
  assert.equal(data.get(gameTurnsStorageKey(2)), "corrupt");
  failRead = true;
  await assert.rejects(loadGameTurns(2, 0), /No se pudo leer/);
  assert.equal(written.length, 0);
});

test("last30 turn results merge chronologically into activity without mutating Party history", async () => {
  let state = await loadGameTurns(2, 0);
  for (let number = 1; number <= 33; number++) {
    state = await toggleGameTurnAction(2, state, "none", 0);
    state = (await completeGameTurn(2, state, 0)).state;
  }
  assert.equal(state.turn, 34);
  assert.equal(state.history.length, 30);
  assert.equal(state.history[0].number, 33);
  assert.equal(state.history[29].number, 4);
  const partyEntries: ActivityEntry[] = [
    {
      id: "existing",
      sequence: 91,
      kind: "reset",
      occurredAt: "2099-01-01T00:00:00.000Z",
      title: "Existing activity",
      details: [],
    },
  ];
  const original = JSON.stringify(partyEntries);
  const merged = mergeGameTurnHistory(partyEntries, state);
  assert.equal(merged.length, 30);
  assert.equal(merged[0].id, "existing");
  assert.equal(merged[1].kind, "turn");
  assert.equal(merged[1].title, "Turno 33 terminado");
  assert.deepEqual(merged[1].details, ["Ninguna acción"]);
  assert.equal(JSON.stringify(partyEntries), original);
  assert.equal(partyEntries[0].sequence, 91);
});

test("old twenty-entry turn journals load without rewriting and grow up to thirty", async () => {
  let state = await loadGameTurns(2, 0);
  for (let number = 1; number <= 20; number++) {
    state = await toggleGameTurnAction(2, state, "none", 0);
    state = (await completeGameTurn(2, state, 0)).state;
  }
  const legacyRaw = data.get(gameTurnsStorageKey(2));
  const writesBeforeLoad = written.length;
  assert.deepEqual(await loadGameTurns(2, 0), state);
  assert.equal(data.get(gameTurnsStorageKey(2)), legacyRaw);
  assert.equal(written.length, writesBeforeLoad);
  state = await toggleGameTurnAction(2, state, "item", 0);
  state = (await completeGameTurn(2, state, 0)).state;
  assert.equal(state.history.length, 21);
  assert.equal(state.history[20].number, 1);
});
