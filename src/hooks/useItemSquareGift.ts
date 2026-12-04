import { useEffect, useRef, useState } from "react";
import { useAppContext } from "@/context/AppContext";
import { useShopContext } from "@/context/ShopContext";
import { useAppSelector } from "@/store/hooks";
import {
  getActiveAccountId,
  isLocalPartyMutationBlocked,
} from "@/store/accountStorage";
import { store } from "@/store/store";
import { useGameTurns } from "@/hooks/useGameTurns";
import { loadGameTurns } from "@/lib/gameTurns";
import { localBattleActive } from "@/lib/shop/wallet";
import { pendingLocalItemOperations } from "@/lib/shop/localItems";
import {
  ITEM_SQUARE_GIFTS_EVENT,
  itemSquareGiftHistory,
  itemSquareGiftStorageKey,
  matchingItemSquareReward,
  prepareItemSquareGift,
  readItemSquareGiftJournal,
  recordItemSquareReward,
  type ItemSquareGiftJournal,
} from "@/lib/shop/itemSquareGifts";
import type { ItemSquareGiftIntent } from "@/lib/shop/types";
import type { ActivityEntry } from "@/types/activity";

function useGiftJournal() {
  const { user } = useAppContext();
  const userId: number | null =
    user?.role === "player" ? Number(user.id) : null;
  const [journal, setJournal] = useState<ItemSquareGiftJournal | null>(null);
  const [error, setError] = useState("");
  const [refreshNumber, setRefreshNumber] = useState(0);
  useEffect(() => {
    if (userId === null) {
      setJournal(null);
      setError("");
      return;
    }
    const refresh = () => {
      if (getActiveAccountId() !== userId) return;
      try {
        setJournal(readItemSquareGiftJournal(userId));
        setError("");
      } catch (reason) {
        setError(
          reason instanceof Error
            ? reason.message
            : "No se pudo leer el regalo.",
        );
      }
    };
    const onLocal = (event: Event) => {
      if ((event as CustomEvent<{ userId: number }>).detail?.userId === userId)
        refresh();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === itemSquareGiftStorageKey(userId))
        refresh();
    };
    refresh();
    window.addEventListener(ITEM_SQUARE_GIFTS_EVENT, onLocal);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(ITEM_SQUARE_GIFTS_EVENT, onLocal);
      window.removeEventListener("storage", onStorage);
    };
  }, [userId, refreshNumber]);
  return {
    userId,
    journal: journal?.userId === userId ? journal : null,
    error,
    refresh: () => setRefreshNumber((number) => number + 1),
  };
}

/** Read-only presentation hook: opening the log never starts a network claim. */
export function useItemSquareGiftHistory(): ActivityEntry[] {
  return itemSquareGiftHistory(useGiftJournal().journal);
}

export function useItemSquareGift() {
  const { userId, journal, error: readError, refresh } = useGiftJournal();
  const shop = useShopContext();
  const turns = useGameTurns();
  const party = useAppSelector((state) => state.party);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retryNumber, setRetryNumber] = useState(0);
  const inFlight = useRef(false);
  const owner = useRef(userId);
  owner.current = userId;
  const attempted = useRef("");
  const epoch = party.bag?.rewardEpoch;
  const turn = turns.state?.turn;
  const receipt =
    [
      ...(journal?.exactReceipt ? [journal.exactReceipt] : []),
      ...(journal?.receipts ?? []),
    ].find(
      (entry) => entry.receipt.epoch === epoch && entry.receipt.turn === turn,
    )?.receipt ?? null;
  let unavailableReason = "";
  if (!userId || !journal || !turns.state)
    unavailableReason = "Espera a que se cargue tu partida.";
  else if (!shop.connected || !shop.synced)
    unavailableReason = "Conecta y sincroniza tu Bag para recibir un regalo.";
  else if (shop.itemSquareRewardsVersion !== 1)
    unavailableReason =
      "El servidor necesita actualizarse para entregar regalos de casilla.";
  else if (readError || turns.error || error)
    unavailableReason = readError || turns.error || error;
  else if (turns.state.rewardEpoch !== epoch)
    unavailableReason = "Espera a que se actualice el turno de tu partida.";
  else if (receipt?.status === "granted")
    unavailableReason = "Ya recibiste el regalo de este turno.";
  else if (journal.pending)
    unavailableReason = "Recupera el regalo pendiente antes de recibir otro.";
  else if (localBattleActive(party) || party.pvpLock)
    unavailableReason = "Termina la batalla antes de recibir el regalo.";
  else if (
    shop.busy ||
    shop.restarting ||
    shop.usingItem ||
    shop.recoveringCenter ||
    isLocalPartyMutationBlocked(party) ||
    pendingLocalItemOperations(party).length ||
    party.localRewardOutbox?.length ||
    party.pokemonReleaseOutbox?.length ||
    shop.purchases.some((entry) => entry.status === "pending") ||
    shop.resets.some((entry) => entry.status === "pending") ||
    shop.uses.some((entry) => entry.status === "pending") ||
    shop.adjustments.some((entry) => entry.status === "pending") ||
    shop.centerHeals.some((entry) => entry.status === "pending")
  )
    unavailableReason =
      "Espera a que termine la operación pendiente de tu Bag.";
  else if (
    party.bag?.walletUserId !== userId ||
    !Number.isSafeInteger(epoch) ||
    Number(epoch) < 0
  )
    unavailableReason = "Sincroniza tu Bag antes de recibir el regalo.";

  const available = !unavailableReason && !busy;

  const send = async (intent: ItemSquareGiftIntent) => {
    attempted.current = `${userId}:${intent.requestId}`;
    const confirmed = await shop.claimItemSquareGift(intent);
    if (owner.current !== userId || getActiveAccountId() !== userId)
      throw new Error("La cuenta cambió al recibir el regalo.");
    await recordItemSquareReward(userId!, confirmed, true);
    if (confirmed.status === "rejected")
      throw new Error(
        "El regalo correspondía a una partida anterior al reinicio. No se entregó ningún objeto.",
      );
  };

  const run = async (recoverOnly = false): Promise<void> => {
    if (inFlight.current || userId === null || getActiveAccountId() !== userId)
      return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    let attemptedIntent: ItemSquareGiftIntent | undefined;
    try {
      const saved = readItemSquareGiftJournal(userId);
      let intent = saved.pending;
      if (!intent) {
        if (recoverOnly) return;
        if (!available)
          throw new Error(unavailableReason || "El regalo no está disponible.");
        const current = store.getState().party;
        if (localBattleActive(current) || isLocalPartyMutationBlocked(current))
          throw new Error(
            "Termina la batalla o la operación pendiente antes de recibir el regalo.",
          );
        const currentTurn = await loadGameTurns(
          userId,
          current.bag?.rewardEpoch,
        );
        if (currentTurn.turn !== turn || currentTurn.rewardEpoch !== epoch)
          throw new Error(
            "El turno cambió. Revisa el regalo antes de confirmar.",
          );
        const prepared = await prepareItemSquareGift(userId, {
          requestId: crypto.randomUUID(),
          clientId: shop.clientId,
          epoch: Number(epoch),
          turn: currentTurn.turn,
        });
        intent = prepared.pending;
        if (!intent) {
          refresh();
          return;
        }
      }
      attemptedIntent = intent;
      await send(intent);
    } catch (reason) {
      let failure = reason;
      let confirmedBeforeTimeout = false;
      if (
        attemptedIntent &&
        reason instanceof Error &&
        reason.message.startsWith("No llegó la confirmación.")
      ) {
        try {
          const durable = readItemSquareGiftJournal(userId);
          confirmedBeforeTimeout = [
            ...(durable.exactReceipt ? [durable.exactReceipt] : []),
            ...durable.receipts,
          ].some(
            (entry) =>
              entry.receipt.status === "granted" &&
              matchingItemSquareReward(attemptedIntent!, entry.receipt, userId),
          );
        } catch (storageFailure) {
          // An unreadable journal is not proof that the reward was saved.
          failure = storageFailure;
        }
      }
      if (owner.current === userId && !confirmedBeforeTimeout)
        setError(
          failure instanceof Error
            ? failure.message
            : "No se pudo confirmar el regalo.",
        );
    } finally {
      inFlight.current = false;
      if (owner.current === userId) {
        setBusy(false);
        refresh();
      }
    }
  };

  // At most one automatic attempt per connection or explicit retry. Network
  // failure never spins nor deletes consent; retry always sends the same ID.
  useEffect(() => {
    if (!shop.connected) {
      attempted.current = "";
      return;
    }
    if (
      !journal?.pending ||
      !shop.synced ||
      shop.itemSquareRewardsVersion !== 1 ||
      inFlight.current
    )
      return;
    const key = `${userId}:${journal.pending.requestId}`;
    if (attempted.current === key) return;
    void run(true);
  }, [
    userId,
    journal?.pending?.requestId,
    shop.connected,
    shop.synced,
    shop.itemSquareRewardsVersion,
    retryNumber,
  ]);

  // A canonical receipt from another device also consumes this turn's claim.
  // These receipts become visible only after ShopContext's checked wallet save.
  useEffect(() => {
    if (userId === null || !journal) return;
    let disposed = false;
    void (async () => {
      for (const confirmed of [...shop.itemSquareRewards].sort(
        (a, b) => a.walletRevision - b.walletRevision,
      )) {
        if (disposed) return;
        if (
          confirmed.userId !== userId ||
          confirmed.walletRevision > (party.bag?.walletRevision ?? -1)
        )
          continue;
        await recordItemSquareReward(userId, confirmed);
      }
    })().catch((reason) => {
      if (!disposed)
        setError(
          reason instanceof Error
            ? reason.message
            : "No se pudo guardar el regalo recibido.",
        );
    });
    return () => {
      disposed = true;
    };
  }, [
    userId,
    journal?.userId,
    shop.itemSquareRewards,
    party.bag?.walletRevision,
  ]);

  return {
    receipt,
    pending: !!journal?.pending,
    busy,
    error: readError || error,
    available,
    unavailableReason,
    claim: () => run(),
    retry: () => {
      attempted.current = "";
      setError("");
      refresh();
      setRetryNumber((number) => number + 1);
    },
    history: itemSquareGiftHistory(journal),
  };
}
