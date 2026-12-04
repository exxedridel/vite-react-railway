import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import {
  itemSquareGiftHistory,
  itemSquareGiftStorageKey,
  itemSquareRewardId,
  itemSquareRewardItem,
  matchingItemSquareReward,
  prepareItemSquareGift,
  readItemSquareGiftJournal,
  recordItemSquareReward,
  validItemSquareGiftIntent,
  validItemSquareReward,
} from "../src/lib/shop/itemSquareGifts";
import type {
  ItemSquareGiftIntent,
  ItemSquareReward,
} from "../src/lib/shop/types";

const data = new Map<string, string>();
const written: string[] = [];
let failWrite = false;
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem(key: string, value: string) {
      if (failWrite) throw new Error("Quota exceeded");
      data.set(key, value);
      written.push(key);
    },
  },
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
});
const intent = (turn = 1, epoch = 0): ItemSquareGiftIntent => ({
  requestId: `request-${turn}`,
  clientId: "test-client-2",
  epoch,
  turn,
});
const receipt = (turn = 1, roll = 0, epoch = 0): ItemSquareReward => ({
  ...intent(turn, epoch),
  rewardId: itemSquareRewardId(epoch, turn),
  userId: 2,
  roll,
  itemId: itemSquareRewardItem(roll),
  quantity: 1,
  walletRevision: turn,
  status: "granted",
});

test("all twenty rolls follow the exact inclusive gift table and invalid dice are rejected", () => {
  const expected = [
    ...Array(7).fill("poke-ball"),
    ...Array(4).fill("great-ball"),
    ...Array(3).fill("ultra-ball"),
    ...Array(2).fill("max-ether"),
    ...Array(2).fill("max-elixir"),
    ...Array(2).fill("full-restore"),
  ];
  for (let roll = 0; roll < 20; roll++) {
    assert.equal(itemSquareRewardItem(roll), expected[roll]);
    assert.equal(validItemSquareReward(receipt(1, roll)), true);
  }
  for (const roll of [-1, 0.5, 20, Infinity, NaN])
    assert.equal(itemSquareRewardItem(roll), undefined);
  assert.equal(
    validItemSquareReward({ ...receipt(), itemId: "full-restore" }),
    false,
  );
  assert.equal(validItemSquareReward({ ...receipt(), quantity: 2 }), false);
  assert.equal(validItemSquareReward({ ...receipt(), roll: 20 }), false);
  assert.equal(validItemSquareGiftIntent({ ...intent(), turn: 0 }), false);
  assert.equal(validItemSquareGiftIntent({ ...intent(), epoch: -1 }), false);
});

test("consent saves only in its account journal, survives reload, and cannot be replaced by another turn", async () => {
  assert.deepEqual(readItemSquareGiftJournal(2), {
    version: 1,
    userId: 2,
    receipts: [],
  });
  const first = await prepareItemSquareGift(2, intent());
  assert.deepEqual(first.pending, intent());
  assert.deepEqual(readItemSquareGiftJournal(2), first);
  assert.deepEqual(await prepareItemSquareGift(2, intent(2)), first);
  assert.deepEqual(written, [itemSquareGiftStorageKey(2)]);
  assert.deepEqual(readItemSquareGiftJournal(3).receipts, []);
  assert.equal(readItemSquareGiftJournal(3).pending, undefined);
});

test("intent quota failure saves nothing, so no RPC may start before prepare succeeds", async () => {
  failWrite = true;
  await assert.rejects(
    prepareItemSquareGift(2, intent()),
    /No se pudo guardar/,
  );
  assert.equal(readItemSquareGiftJournal(2).pending, undefined);
  assert.equal(data.size, 0);
  failWrite = false;
  assert.deepEqual(
    (await prepareItemSquareGift(2, intent())).pending,
    intent(),
  );
});

test("canonical receipt from another client/request settles the same account/epoch/turn only once", async () => {
  await prepareItemSquareGift(2, intent());
  const canonical = {
    ...receipt(1, 19),
    clientId: "other-client",
    requestId: "other-request",
  };
  assert.equal(matchingItemSquareReward(intent(), canonical, 2), true);
  const saved = await recordItemSquareReward(2, canonical);
  assert.equal(saved.pending, undefined);
  assert.equal(saved.receipts.length, 1);
  assert.equal(
    itemSquareGiftHistory(saved)[0].title,
    "Regalo recibido: Full Restore",
  );
  assert.deepEqual(itemSquareGiftHistory(saved)[0].details, [
    "Turno 1",
    "D20: 19",
    "+1 Full Restore",
  ]);
  const raw = data.get(itemSquareGiftStorageKey(2));
  const reversed = Object.fromEntries(
    Object.entries(canonical).reverse(),
  ) as ItemSquareReward;
  await recordItemSquareReward(2, reversed);
  assert.equal(
    data.get(itemSquareGiftStorageKey(2)),
    raw,
    "replay must not rewrite or duplicate history",
  );
  assert.equal(
    (await prepareItemSquareGift(2, { ...intent(), requestId: "new-request" }))
      .pending,
    undefined,
  );
});

test("receipt write failure retains the original intent for recovery without a new roll", async () => {
  await prepareItemSquareGift(2, intent());
  const raw = data.get(itemSquareGiftStorageKey(2));
  failWrite = true;
  await assert.rejects(
    recordItemSquareReward(2, receipt(1, 13)),
    /No se pudo guardar/,
  );
  assert.equal(data.get(itemSquareGiftStorageKey(2)), raw);
  assert.deepEqual(readItemSquareGiftJournal(2).pending, intent());
  failWrite = false;
  const saved = await recordItemSquareReward(2, receipt(1, 13));
  assert.equal(saved.receipts[0].receipt.roll, 13);
  assert.equal(saved.pending, undefined);
});

test("reset-stale rejection settles the old intent without an item or success log, then new epoch can claim", async () => {
  await prepareItemSquareGift(2, intent());
  const rejected: ItemSquareReward = {
    ...intent(),
    userId: 2,
    rewardId: itemSquareRewardId(0, 1),
    quantity: 0,
    walletRevision: 3,
    status: "rejected",
    reason: "STALE_GAME",
  };
  assert.equal(validItemSquareReward(rejected), true);
  const saved = await recordItemSquareReward(2, rejected);
  assert.equal(saved.pending, undefined);
  assert.deepEqual(itemSquareGiftHistory(saved), []);
  assert.equal(
    validItemSquareReward({ ...rejected, itemId: "poke-ball" }),
    false,
  );
  assert.deepEqual(
    (await prepareItemSquareGift(2, intent(1, 1))).pending,
    intent(1, 1),
  );
});

test("another turn or account cannot settle a pending intent; a conflicting canonical result is rejected", async () => {
  await prepareItemSquareGift(2, intent());
  await assert.rejects(recordItemSquareReward(3, receipt()), /no pertenece/);
  const unrelated = await recordItemSquareReward(2, receipt(2, 7));
  assert.deepEqual(unrelated.pending, intent());
  await recordItemSquareReward(2, receipt(1, 6));
  const raw = data.get(itemSquareGiftStorageKey(2));
  await assert.rejects(
    recordItemSquareReward(2, receipt(1, 19)),
    /no coincide/,
  );
  assert.equal(data.get(itemSquareGiftStorageKey(2)), raw);
});

test("journal and success history retain thirty distinct receipts; corrupt records remain intact", async () => {
  for (let turn = 1; turn <= 35; turn++)
    await recordItemSquareReward(2, receipt(turn, turn % 20));
  const saved = readItemSquareGiftJournal(2);
  assert.equal(saved.receipts.length, 30);
  assert.equal(saved.receipts[0].receipt.turn, 35);
  assert.equal(saved.receipts[29].receipt.turn, 6);
  assert.equal(itemSquareGiftHistory(saved).length, 30);
  data.set(itemSquareGiftStorageKey(3), "corrupt");
  assert.throws(() => readItemSquareGiftJournal(3), /no es válido/);
  await assert.rejects(prepareItemSquareGift(3, intent()), /no es válido/);
  assert.equal(data.get(itemSquareGiftStorageKey(3)), "corrupt");
});

test("canonical reward time survives replay and reingesting an evicted receipt cannot bump recent history", async () => {
  const dated = (turn: number): ItemSquareReward => ({
    ...receipt(turn, 18),
    occurredAt: new Date(Date.UTC(2026, 11, 4, 12, 0, turn)).toISOString(),
  });
  for (let turn = 1; turn <= 31; turn++)
    await recordItemSquareReward(2, dated(turn));
  const saved = readItemSquareGiftJournal(2);
  assert.equal(saved.receipts.length, 30);
  assert.equal(saved.receipts[29].receipt.turn, 2);
  assert.equal(saved.receipts[0].occurredAt, dated(31).occurredAt);
  const raw = data.get(itemSquareGiftStorageKey(2));
  const writesBefore = written.length;
  await recordItemSquareReward(2, dated(1));
  await recordItemSquareReward(2, receipt(1, 18));
  assert.equal(data.get(itemSquareGiftStorageKey(2)), raw);
  assert.equal(
    written.length,
    writesBefore,
    "discarded old replay emits no new journal event",
  );
  await recordItemSquareReward(2, dated(31));
  assert.equal(data.get(itemSquareGiftStorageKey(2)), raw);
  assert.equal(
    validItemSquareReward({ ...dated(1), occurredAt: "not-a-date" }),
    false,
  );
});

test("an exact old receipt settles fresh-device consent without displacing the latest thirty activity entries", async () => {
  for (let turn = 2; turn <= 32; turn++)
    await recordItemSquareReward(2, receipt(turn, 7));
  const priorHistory = itemSquareGiftHistory(readItemSquareGiftJournal(2));
  await prepareItemSquareGift(2, intent(1));
  const saved = await recordItemSquareReward(2, receipt(1, 19), true);
  assert.equal(saved.pending, undefined);
  assert.equal(saved.exactReceipt?.receipt.turn, 1);
  assert.equal(saved.exactReceipt?.receipt.roll, 19);
  assert.equal(saved.receipts.length, 30);
  assert.equal(saved.receipts[29].receipt.turn, 3);
  assert.deepEqual(itemSquareGiftHistory(saved), priorHistory);
  assert.equal((await prepareItemSquareGift(2, intent(1))).pending, undefined);
  await recordItemSquareReward(2, receipt(32, 7));
  assert.equal(
    readItemSquareGiftJournal(2).exactReceipt?.receipt.turn,
    1,
    "background cache ingress cannot replace the explicitly recovered receipt",
  );
});
