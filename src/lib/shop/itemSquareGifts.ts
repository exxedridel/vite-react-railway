import type { ActivityEntry } from "@/types/activity";
import type {
  ItemSquareGiftIntent,
  ItemSquareItemId,
  ItemSquareReward,
} from "./types";

export const ITEM_SQUARE_GIFTS_EVENT = "pokemon-item-square-gifts-updated";
export type ItemSquareGiftRecord = {
  receipt: ItemSquareReward;
  occurredAt: string;
};
export type ItemSquareGiftJournal = {
  version: 1;
  userId: number;
  pending?: ItemSquareGiftIntent;
  exactReceipt?: ItemSquareGiftRecord;
  receipts: ItemSquareGiftRecord[];
};
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown, minimum = 0): value is number =>
  Number.isSafeInteger(value) && Number(value) >= minimum;
const identifier = (value: unknown, minimum = 1) =>
  typeof value === "string" &&
  value.length >= minimum &&
  /^[\w.:-]{1,128}$/.test(value);
const queues = new Map<number, Promise<unknown>>();

export function itemSquareRewardId(epoch: number, turn: number): string {
  if (!integer(epoch) || !integer(turn, 1))
    throw new Error("El turno del regalo no es válido.");
  return `item-square:${epoch}:${turn}`;
}

export function itemSquareRewardItem(
  roll: number,
): ItemSquareItemId | undefined {
  if (!integer(roll) || roll > 19) return undefined;
  if (roll <= 6) return "poke-ball";
  if (roll <= 10) return "great-ball";
  if (roll <= 13) return "ultra-ball";
  if (roll <= 15) return "max-ether";
  if (roll <= 17) return "max-elixir";
  return "full-restore";
}

export function validItemSquareGiftIntent(
  value: unknown,
): value is ItemSquareGiftIntent {
  return (
    record(value) &&
    identifier(value.requestId) &&
    identifier(value.clientId, 8) &&
    integer(value.epoch) &&
    integer(value.turn, 1)
  );
}

export function validItemSquareReward(
  value: unknown,
): value is ItemSquareReward {
  if (!record(value)) return false;
  const receipt: Record<string, unknown> = value;
  if (
    !validItemSquareGiftIntent(value) ||
    !integer(receipt.userId, 1) ||
    !integer(receipt.walletRevision) ||
    (receipt.occurredAt !== undefined &&
      (typeof receipt.occurredAt !== "string" ||
        !Number.isFinite(Date.parse(receipt.occurredAt)) ||
        new Date(receipt.occurredAt).toISOString() !== receipt.occurredAt)) ||
    receipt.rewardId !== itemSquareRewardId(value.epoch, value.turn)
  )
    return false;
  if (receipt.status === "rejected")
    return (
      receipt.quantity === 0 &&
      receipt.reason === "STALE_GAME" &&
      receipt.roll === undefined &&
      receipt.itemId === undefined
    );
  return (
    receipt.status === "granted" &&
    receipt.quantity === 1 &&
    receipt.reason === undefined &&
    integer(receipt.roll) &&
    receipt.roll <= 19 &&
    receipt.itemId === itemSquareRewardItem(receipt.roll)
  );
}

/** Canonical first receipt may originate on another device or request ID. */
export function matchingItemSquareReward(
  intent: ItemSquareGiftIntent,
  receipt: ItemSquareReward,
  userId: number,
): boolean {
  return (
    validItemSquareGiftIntent(intent) &&
    validItemSquareReward(receipt) &&
    receipt.userId === userId &&
    receipt.epoch === intent.epoch &&
    receipt.turn === intent.turn
  );
}

export function itemSquareGiftStorageKey(userId: number): string {
  if (!integer(userId, 1))
    throw new Error("La cuenta del regalo no es válida.");
  return `pokemon-item-square-gifts:v1:user:${userId}`;
}

function validJournal(
  value: unknown,
  userId: number,
): value is ItemSquareGiftJournal {
  if (
    !record(value) ||
    value.version !== 1 ||
    value.userId !== userId ||
    (value.pending !== undefined &&
      !validItemSquareGiftIntent(value.pending)) ||
    (value.exactReceipt !== undefined &&
      !validGiftRecord(value.exactReceipt, userId)) ||
    !Array.isArray(value.receipts) ||
    value.receipts.length > 30
  )
    return false;
  const ids = new Set<string>();
  return value.receipts.every((entry: unknown) => {
    if (
      !record(entry) ||
      !validItemSquareReward(entry.receipt) ||
      entry.receipt.userId !== userId ||
      ids.has(entry.receipt.rewardId) ||
      typeof entry.occurredAt !== "string" ||
      !Number.isFinite(Date.parse(entry.occurredAt))
    )
      return false;
    ids.add(entry.receipt.rewardId);
    return true;
  });
}

function validGiftRecord(
  value: unknown,
  userId: number,
): value is ItemSquareGiftRecord {
  return (
    record(value) &&
    validItemSquareReward(value.receipt) &&
    value.receipt.userId === userId &&
    typeof value.occurredAt === "string" &&
    Number.isFinite(Date.parse(value.occurredAt))
  );
}

export function readItemSquareGiftJournal(
  userId: number,
): ItemSquareGiftJournal {
  let raw: string | null;
  try {
    raw = localStorage.getItem(itemSquareGiftStorageKey(userId));
  } catch {
    throw new Error(
      "No se pudo leer el registro de regalos de este navegador.",
    );
  }
  if (raw === null) return { version: 1, userId, receipts: [] };
  try {
    const value: unknown = JSON.parse(raw);
    if (validJournal(value, userId)) return value;
  } catch {
    /* Retain the original record for recovery. */
  }
  throw new Error(
    "El registro de regalos no es válido. Se conserva sin cambios.",
  );
}

function write(journal: ItemSquareGiftJournal): ItemSquareGiftJournal {
  const raw = JSON.stringify(journal);
  const key = itemSquareGiftStorageKey(journal.userId);
  try {
    localStorage.setItem(key, raw);
    if (localStorage.getItem(key) !== raw) throw new Error("Write not saved");
  } catch {
    throw new Error(
      "No se pudo guardar el regalo. Reintenta sin volver a tirar el dado.",
    );
  }
  window.dispatchEvent(
    new CustomEvent(ITEM_SQUARE_GIFTS_EVENT, {
      detail: { userId: journal.userId },
    }),
  );
  return journal;
}

function withJournalLock<T>(userId: number, operation: () => T): Promise<T> {
  const key = itemSquareGiftStorageKey(userId);
  const run = () =>
    typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request(key, operation)
      : Promise.resolve().then(operation);
  const next = (queues.get(userId) ?? Promise.resolve()).then(run);
  queues.set(
    userId,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

/** Consent is durable before the RPC; another turn never replaces a pending intent. */
export function prepareItemSquareGift(
  userId: number,
  intent: ItemSquareGiftIntent,
): Promise<ItemSquareGiftJournal> {
  return withJournalLock(userId, () => {
    if (!validItemSquareGiftIntent(intent))
      throw new Error("La solicitud de regalo no es válida.");
    const current = readItemSquareGiftJournal(userId);
    if (
      current.pending ||
      (current.exactReceipt &&
        matchingItemSquareReward(
          intent,
          current.exactReceipt.receipt,
          userId,
        )) ||
      current.receipts.some((entry) =>
        matchingItemSquareReward(intent, entry.receipt, userId),
      )
    )
      return current;
    return write({ ...current, pending: { ...intent } });
  });
}

/** Only a matching terminal receipt settles consent, after the caller saved its wallet. */
export function recordItemSquareReward(
  userId: number,
  receipt: ItemSquareReward,
  pinExact = false,
): Promise<ItemSquareGiftJournal> {
  return withJournalLock(userId, () => {
    if (!validItemSquareReward(receipt) || receipt.userId !== userId)
      throw new Error("La confirmación del regalo no pertenece a esta cuenta.");
    const current = readItemSquareGiftJournal(userId);
    const pending =
      current.pending &&
      matchingItemSquareReward(current.pending, receipt, userId)
        ? undefined
        : current.pending;
    const previous = current.receipts.find(
      (entry) => entry.receipt.rewardId === receipt.rewardId,
    );
    const canonical =
      previous ??
      (current.exactReceipt?.receipt.rewardId === receipt.rewardId
        ? current.exactReceipt
        : undefined);
    const fields = [
      "rewardId",
      "userId",
      "clientId",
      "requestId",
      "epoch",
      "turn",
      "roll",
      "itemId",
      "quantity",
      "walletRevision",
      "status",
      "reason",
      "occurredAt",
    ] as const;
    if (
      canonical &&
      fields.some((field) => canonical.receipt[field] !== receipt[field])
    )
      throw new Error(
        "El regalo confirmado no coincide con el registro guardado.",
      );
    const incomingRecord = canonical ?? {
      receipt: { ...receipt },
      occurredAt: receipt.occurredAt ?? new Date().toISOString(),
    };
    const exactReceipt =
      pinExact || (current.pending && pending === undefined)
        ? current.exactReceipt?.receipt.rewardId === receipt.rewardId
          ? current.exactReceipt
          : incomingRecord
        : current.exactReceipt;
    const receipts = previous
      ? current.receipts
      : [incomingRecord, ...current.receipts]
          .sort(
            (a, b) =>
              b.receipt.walletRevision - a.receipt.walletRevision ||
              Date.parse(b.occurredAt) - Date.parse(a.occurredAt),
          )
          .slice(0, 30);
    const next = { ...current, pending, receipts, exactReceipt };
    if (JSON.stringify(next) === JSON.stringify(current)) return current;
    return write(next);
  });
}

export function itemSquareGiftHistory(
  journal: ItemSquareGiftJournal | null,
): ActivityEntry[] {
  const labels: Record<ItemSquareItemId, string> = {
    "poke-ball": "Poké Ball",
    "great-ball": "Great Ball",
    "ultra-ball": "Ultra Ball",
    "max-ether": "Max Ether",
    "max-elixir": "Max Elixir",
    "full-restore": "Full Restore",
  };
  return (journal?.receipts ?? [])
    .filter((entry) => entry.receipt.status === "granted")
    .map((entry) => ({
      id: `item-square-gift:${entry.receipt.rewardId}`,
      kind: "item-gift",
      sequence: entry.receipt.turn,
      occurredAt: entry.occurredAt,
      title: `Regalo recibido: ${labels[entry.receipt.itemId!]}`,
      details: [
        `Turno ${entry.receipt.turn}`,
        `D20: ${entry.receipt.roll}`,
        `+1 ${labels[entry.receipt.itemId!]}`,
      ],
    }));
}
