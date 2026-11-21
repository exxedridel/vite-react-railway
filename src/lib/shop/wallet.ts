import partyReducer, { resetGame, type PartyState } from "@/slices/partySlice";
import { transactPvpParty } from "@/store/store";
import { getCurrentHp } from "@/lib/pokemonStats";
import { pvpPartyRevision } from "@/store/accountStorage";
import { pendingLocalItemOperations, validConsumptionAck } from "./localItems";
import { KANTO_BADGES } from "@/lib/trainerBag";
import {
  SHOP_ITEM_IDS,
  type BalanceAdjustment,
  type ShopCatalog,
  type GameReset,
  type ShopPurchase,
  type Wallet,
  type GiftPrepare,
} from "./types";

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const integer = (value: unknown, min = 0): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min;
export function validWallet(value: unknown): value is Wallet {
  if (
    !record(value) ||
    value.currencyVersion !== 1 ||
    !integer(value.userId, 1) ||
    !integer(value.balance) ||
    !integer(value.revision) ||
    (value.badges !== undefined &&
      (!Array.isArray(value.badges) ||
        new Set(value.badges).size !== value.badges.length ||
        !value.badges.every((id) =>
          KANTO_BADGES.some((badge) => badge.id === id),
        ))) ||
    (value.rewardEpoch !== undefined && !integer(value.rewardEpoch)) ||
    !record(value.items)
  )
    return false;
  if (
    value.consumptionAck !== undefined &&
    !validConsumptionAck(value.consumptionAck)
  )
    return false;
  return Object.entries(value.items).every(
    ([item, quantity]) =>
      SHOP_ITEM_IDS.includes(item as (typeof SHOP_ITEM_IDS)[number]) &&
      integer(quantity),
  );
}
export function validPurchase(value: unknown): value is ShopPurchase {
  if (!record(value)) return false;
  return (
    ["purchaseId", "requestId", "clientId"].every(
      (key) =>
        typeof value[key] === "string" &&
        String(value[key]).length > 0 &&
        String(value[key]).length <= 128,
    ) &&
    integer(value.adminUserId, 1) &&
    integer(value.userId, 1) &&
    integer(value.quantity, 1) &&
    Number(value.quantity) <= 99 &&
    integer(value.unitPrice) &&
    (value.kind === undefined ||
      (value.kind === "gift" &&
        value.unitPrice === 0 &&
        value.total === 0 &&
        value.balanceBefore === value.balanceAfter)) &&
    integer(value.total) &&
    value.total === Number(value.quantity) * Number(value.unitPrice) &&
    integer(value.balanceBefore) &&
    integer(value.balanceAfter) &&
    value.balanceAfter === Number(value.balanceBefore) - Number(value.total) &&
    integer(
      value.walletRevision,
      value.kind === "gift" && value.status === "cancelled" ? 0 : 1,
    ) &&
    SHOP_ITEM_IDS.includes(value.itemId as (typeof SHOP_ITEM_IDS)[number]) &&
    (["pending", "applied"].includes(String(value.status)) ||
      (value.kind === "gift" && value.status === "cancelled"))
  );
}

export function validShopCatalog(value: unknown): value is ShopCatalog {
  return (
    record(value) &&
    integer(value.revision) &&
    (value.automaticOpponents === undefined ||
      typeof value.automaticOpponents === "boolean") &&
    (value.captureDifficulty === undefined ||
      (integer(value.captureDifficulty) &&
        Number(value.captureDifficulty) <= 20)) &&
    record(value.prices) &&
    Object.keys(value.prices).length === SHOP_ITEM_IDS.length &&
    SHOP_ITEM_IDS.every(
      (item) =>
        integer((value.prices as Record<string, unknown>)[item]) &&
        Number((value.prices as Record<string, unknown>)[item]) <=
          Math.floor(Number.MAX_SAFE_INTEGER / 99),
    )
  );
}

/** Request IDs are scoped to an administrator. A terminal receipt from one
 * admin must never hide another admin's valid request with the same ID. */
export function mergeShopPurchases(
  previous: ShopPurchase[],
  incoming: ShopPurchase[],
  exact?: ShopPurchase,
): ShopPurchase[] {
  const key = (entry: ShopPurchase) =>
    JSON.stringify([entry.adminUserId, entry.userId, entry.requestId]);
  const saved = new Map(previous.map((entry) => [key(entry), entry]));
  const merged = new Map<string, ShopPurchase>();
  for (const entry of [...incoming, ...(exact ? [exact] : [])]) {
    const terminal = saved.get(key(entry));
    merged.set(
      key(entry),
      terminal && terminal.status !== "pending" ? terminal : entry,
    );
  }
  return [...merged.values()];
}

export function validBalanceAdjustment(
  value: unknown,
): value is BalanceAdjustment {
  if (!record(value)) return false;
  return (
    ["adjustmentId", "requestId", "clientId"].every(
      (key) =>
        typeof value[key] === "string" &&
        /^[\w.:-]{1,128}$/.test(String(value[key])),
    ) &&
    integer(value.adminUserId, 1) &&
    integer(value.userId, 1) &&
    Number.isSafeInteger(value.delta) &&
    value.delta !== 0 &&
    integer(value.balanceBefore) &&
    integer(value.balanceAfter) &&
    Number.isSafeInteger(Number(value.balanceBefore) + Number(value.delta)) &&
    value.balanceAfter === Number(value.balanceBefore) + Number(value.delta) &&
    integer(value.walletRevision, 1) &&
    ["pending", "applied", "cancelled"].includes(String(value.status)) &&
    (value.status === "cancelled"
      ? integer(value.cancelledWalletRevision, 1) &&
        value.cancelledWalletRevision === Number(value.walletRevision) + 1 &&
        value.cancelledBalance === value.balanceBefore
      : value.cancelledWalletRevision === undefined &&
        value.cancelledBalance === undefined)
  );
}

export function validGameReset(value: unknown): value is GameReset {
  return (
    record(value) &&
    (value.starterItemsVersion === undefined || value.starterItemsVersion === 1) &&
    typeof value.requestId === "string" &&
    /^[\w.:-]{1,128}$/.test(value.requestId) &&
    typeof value.clientId === "string" &&
    /^[\w.:-]{1,128}$/.test(value.clientId) &&
    integer(value.userId, 1) &&
    integer(value.walletRevision) &&
    ["pending", "applied", "cancelled"].includes(String(value.status)) &&
    (value.status === "cancelled" || Number(value.walletRevision) >= 1)
  );
}

export function localBattleActive(party: PartyState): boolean {
  return (
    !!party.captureAttempt ||
    !!party.pvpLock ||
    !!(party.emerald && !party.emerald.ended) ||
    !!(party.opponent && getCurrentHp(party.opponent.pokemon) > 0)
  );
}

/** Canonical snapshots replace currency/items and awarded badges, preserving
 * historic local badges. Revision fencing prevents replays from restoring cash.
 */
export function partyWithWallet(party: PartyState, wallet: Wallet): PartyState {
  if (!validWallet(wallet)) throw new Error("El saldo recibido no es válido.");
  const current = party.bag;
  const sameOwner =
    current?.walletUserId === wallet.userId && current.currencyVersion === 1;
  const rewardEpoch =
    wallet.rewardEpoch ?? (sameOwner ? (current.rewardEpoch ?? 0) : 0);
  if (sameOwner && rewardEpoch < (current.rewardEpoch ?? 0)) return party;
  const rewardBadges = wallet.badges ?? current?.rewardBadges;
  const badges =
    rewardBadges === undefined
      ? [...(current?.badges ?? [])]
      : [
          ...new Set([
            ...(current?.badges ?? []).filter(
              (id) => !current?.rewardBadges?.includes(id),
            ),
            ...rewardBadges,
          ]),
        ];
  if (
    sameOwner &&
    current?.consumptionAck &&
    wallet.consumptionAck?.clientId === current.consumptionAck.clientId &&
    wallet.consumptionAck.throughSequence <
      current.consumptionAck.throughSequence
  )
    return party;
  if (
    pendingLocalItemOperations(party).length &&
    wallet.consumptionAck === undefined
  )
    return party;
  if (
    sameOwner &&
    typeof current.walletRevision === "number" &&
    current.walletRevision > wallet.revision
  )
    return party;
  const ack = wallet.consumptionAck ?? current?.consumptionAck;
  const outbox = party.localItemOutbox;
  if (outbox?.operations.length && (!ack || ack.clientId !== outbox.clientId))
    throw new Error(
      "El inventario pendiente pertenece a otro navegador. Conserva esta partida para recuperarlo.",
    );
  const remaining =
    outbox?.operations.filter(
      (operation) => operation.sequence > (ack?.throughSequence ?? 0),
    ) ?? [];
  const items = { ...wallet.items };
  for (const operation of remaining) {
    const available = items[operation.itemId] ?? 0;
    items[operation.itemId] = Math.max(0, available - operation.quantity);
  }
  const nextOutbox = outbox
    ? {
        ...outbox,
        operations: remaining,
        nextSequence: Math.max(
          outbox.nextSequence,
          (ack?.throughSequence ?? 0) + 1,
        ),
      }
    : undefined;
  const priorThrough =
    current?.consumptionAck?.clientId === ack?.clientId
      ? (current?.consumptionAck?.throughSequence ?? 0)
      : 0;
  const newlyRejected = (ack?.rejected ?? []).filter(
    (entry) => entry.sequence > priorThrough,
  );
  const conflicts = newlyRejected.length
    ? [...(party.localItemConflicts ?? []), ...newlyRejected].slice(-50)
    : party.localItemConflicts;
  const advancedAck =
    !!ack &&
    ack.throughSequence > (current?.consumptionAck?.throughSequence ?? -1);
  if (sameOwner && typeof current.walletRevision === "number") {
    if (current.walletRevision > wallet.revision) return party;
    if (current.walletRevision === wallet.revision) {
      if (
        current.money !== wallet.balance ||
        (wallet.badges !== undefined &&
          current.rewardBadges !== undefined &&
          (current.rewardBadges.length !== wallet.badges.length ||
            !current.rewardBadges.every((id) =>
              wallet.badges!.includes(id),
            ))) ||
        (!advancedAck &&
          !SHOP_ITEM_IDS.every(
            (id) => (current.items?.[id] ?? 0) === (items[id] ?? 0),
          ))
      )
        throw new Error(
          "El saldo confirmado no coincide. Actualiza la conexión de Tienda.",
        );
      if (
        JSON.stringify(current.consumptionAck) === JSON.stringify(ack) &&
        (current.rewardEpoch ?? 0) === rewardEpoch &&
        JSON.stringify(current.rewardBadges) === JSON.stringify(rewardBadges) &&
        JSON.stringify(current.badges) === JSON.stringify(badges) &&
        JSON.stringify(outbox) === JSON.stringify(nextOutbox)
      )
        return party;
    }
  }
  return {
    ...party,
    pvpRevision: pvpPartyRevision(party) + 1,
    ...(nextOutbox ? { localItemOutbox: nextOutbox } : {}),
    ...(conflicts ? { localItemConflicts: conflicts } : {}),
    bag: {
      money: wallet.balance,
      badges,
      ...(rewardBadges !== undefined
        ? { rewardBadges: [...rewardBadges] }
        : {}),
      items,
      ...(ack ? { consumptionAck: ack } : {}),
      currencyVersion: 1,
      walletRevision: wallet.revision,
      walletUserId: wallet.userId,
      rewardEpoch,
    },
  };
}

export function applyShopWallet(
  wallet: Wallet,
  pendingRequestIds: string[] = [],
  proof: {
    appliedPurchases?: ShopPurchase[];
    abortUnlockRequestId?: string;
  } = {},
): Promise<void> {
  if (!validWallet(wallet))
    return Promise.reject(new Error("El saldo recibido no es válido."));
  return transactPvpParty(wallet.userId, async (party) => {
    if (
      party.bag?.walletUserId === wallet.userId &&
      (party.bag.walletRevision ?? -1) > wallet.revision
    )
      return { party, value: undefined };
    // A reset wallet must arrive together with its matching reset receipt.
    // Cache/presence responses cannot advance the wallet before the party reset.
    if (
      party.resetLock &&
      party.resetLock.appliedWalletRevision === undefined &&
      wallet.revision > party.resetLock.expectedWalletRevision
    )
      return { party, value: undefined };
    if (
      party.itemUseLock &&
      party.itemUseLock.appliedWalletRevision === undefined &&
      wallet.revision > party.itemUseLock.expectedWalletRevision
    )
      return { party, value: undefined };
    if (
      (party.shopLock?.operation === "balance-adjustment" ||
        party.shopLock?.operation === "gift") &&
      party.shopLock.appliedWalletRevision === undefined &&
      wallet.revision > party.shopLock.expectedWalletRevision!
    )
      return { party, value: undefined };
    let next = partyWithWallet(party, wallet);
    const lock = next.shopLock;
    const confirmedApplied =
      lock &&
      lock.operation === undefined &&
      lock.userId === wallet.userId &&
      lock.appliedWalletRevision === undefined &&
      proof.appliedPurchases?.some(
        (purchase) =>
          purchase.kind === undefined &&
          purchase.status === "applied" &&
          purchase.requestId === lock.requestId &&
          purchase.userId === wallet.userId &&
          purchase.clientId === lock.clientId &&
          purchase.walletRevision <= wallet.revision,
      );
    const confirmedAbort =
      lock &&
      lock.operation !== "gift" &&
      lock.appliedWalletRevision === undefined &&
      lock.userId === wallet.userId &&
      proof.abortUnlockRequestId === lock.requestId &&
      !pendingRequestIds.includes(lock.requestId);
    if (lock && (confirmedApplied || confirmedAbort))
      next = {
        ...next,
        pvpRevision: pvpPartyRevision(next) + 1,
        shopLock: undefined,
      };
    return { party: next, value: undefined };
  });
}

export function prepareShopParty(
  userId: number,
  clientId: string,
  requestId: string,
  revision: number,
  operation?: "balance-adjustment" | "gift",
  gift?: GiftPrepare,
): Promise<number> {
  if (
    operation === "gift" &&
    (!gift ||
      !integer(gift.adminUserId, 1) ||
      !SHOP_ITEM_IDS.includes(gift.itemId) ||
      !integer(gift.quantity, 1) ||
      gift.quantity > 99)
  )
    return Promise.reject(new Error("La preparación del regalo no es válida."));
  return transactPvpParty(userId, async (party) => {
    if (party.localRewardOutbox?.length || party.pokemonReleaseOutbox?.length)
      throw new Error(
        "Espera a que se sincronicen los Pokedollars del combate antes de comprar o ajustar el saldo.",
      );
    if (pendingLocalItemOperations(party).length)
      throw new Error(
        "Espera a que se sincronicen los objetos utilizados antes de recibir una compra o regalo.",
      );
    if (
      party.resetLock ||
      party.itemUseLock ||
      party.centerLock ||
      party.captureAttempt
    )
      throw new Error("Hay un reinicio de partida pendiente de confirmación.");
    if (localBattleActive(party))
      throw new Error("El jugador está en batalla.");
    if (
      party.bag?.walletUserId !== userId ||
      party.bag.walletRevision !== revision
    )
      throw new Error("Actualiza el saldo antes de comprar.");
    if (
      party.shopLock &&
      (party.shopLock.requestId !== requestId ||
        party.shopLock.clientId !== clientId ||
        party.shopLock.userId !== userId ||
        party.shopLock.operation !== operation ||
        (operation === "gift" &&
          (party.shopLock.adminUserId !== gift!.adminUserId ||
            party.shopLock.itemId !== gift!.itemId ||
            party.shopLock.quantity !== gift!.quantity)) ||
        (operation !== undefined &&
          party.shopLock.expectedWalletRevision !== revision))
    )
      throw new Error("Hay otra compra pendiente de confirmación.");
    return {
      party: party.shopLock
        ? party
        : {
            ...party,
            pvpRevision: pvpPartyRevision(party) + 1,
            shopLock: {
              userId,
              clientId,
              requestId,
              ...(operation !== undefined
                ? { operation, expectedWalletRevision: revision }
                : {}),
              ...(operation === "gift" ? gift : {}),
            },
          },
      value: revision,
    };
  });
}

/** A gift uses the purchase ledger but requires its own PREPARE operation.
 * Persist the canonical wallet and applied marker before acknowledging it;
 * neither a free store purchase nor an absent receipt can release this lock. */
export function applyGiftPurchase(
  wallet: Wallet,
  receipt: ShopPurchase,
  clientId: string,
): Promise<"pending" | "applied" | "cancelled" | "ignored"> {
  if (
    !validWallet(wallet) ||
    !validPurchase(receipt) ||
    receipt.kind !== "gift" ||
    receipt.userId !== wallet.userId
  )
    return Promise.reject(new Error("El regalo recibido no es válido."));
  if (receipt.clientId !== clientId) return Promise.resolve("ignored");
  return transactPvpParty(wallet.userId, async (party) => {
    const lock = party.shopLock;
    if (!lock || lock.operation !== "gift") {
      if (
        receipt.status === "pending" &&
        (party.bag?.walletUserId !== wallet.userId ||
          (party.bag.walletRevision ?? -1) < receipt.walletRevision)
      )
        throw new Error(
          "Recupera el regalo desde su reserva y navegador originales.",
        );
      return { party, value: "ignored" as const };
    }
    if (
      lock.requestId !== receipt.requestId ||
      lock.clientId !== clientId ||
      lock.userId !== wallet.userId ||
      lock.adminUserId !== receipt.adminUserId ||
      lock.itemId !== receipt.itemId ||
      lock.quantity !== receipt.quantity ||
      lock.expectedWalletRevision! +
        (receipt.status === "cancelled" ? 0 : 1) !==
        receipt.walletRevision
    )
      throw new Error("El regalo no corresponde a la operación reservada.");
    if (receipt.status === "cancelled") {
      if (lock.appliedWalletRevision !== undefined)
        throw new Error(
          "El regalo ya se guardó; una cancelación tardía no puede revertirlo.",
        );
      return {
        party: {
          ...party,
          pvpRevision: pvpPartyRevision(party) + 1,
          shopLock: undefined,
        },
        value: "cancelled" as const,
      };
    }
    if (
      wallet.revision < receipt.walletRevision ||
      (wallet.revision === receipt.walletRevision &&
        wallet.balance !== receipt.balanceAfter)
    )
      throw new Error("Recupera el inventario confirmado del regalo.");
    let next = party;
    if (lock.appliedWalletRevision === undefined) {
      next = partyWithWallet(party, wallet);
      next = {
        ...next,
        pvpRevision: pvpPartyRevision(next) + 1,
        shopLock: { ...lock, appliedWalletRevision: receipt.walletRevision },
      };
    } else if (lock.appliedWalletRevision !== receipt.walletRevision)
      throw new Error("La confirmación guardada pertenece a otro regalo.");
    if (receipt.status === "applied")
      return {
        party: {
          ...next,
          pvpRevision: pvpPartyRevision(next) + 1,
          shopLock: undefined,
        },
        value: "applied" as const,
      };
    return { party: next, value: "pending" as const };
  });
}

/** Store the exact authoritative balance change before acknowledging it. The
 * marker prevents a replay or an abort barrier from releasing an applied use. */
export function applyBalanceAdjustment(
  wallet: Wallet,
  receipt: BalanceAdjustment,
  clientId: string,
): Promise<"pending" | "applied" | "cancelled" | "ignored"> {
  if (
    !validWallet(wallet) ||
    !validBalanceAdjustment(receipt) ||
    receipt.userId !== wallet.userId
  )
    return Promise.reject(
      new Error("El ajuste de Pokedollars recibido no es válido."),
    );
  return transactPvpParty(wallet.userId, async (party) => {
    if (receipt.clientId !== clientId && receipt.status === "pending")
      return { party, value: "ignored" as const };
    const lock = party.shopLock;
    const matches =
      !!lock &&
      lock.userId === wallet.userId &&
      lock.clientId === receipt.clientId &&
      lock.requestId === receipt.requestId;
    const terminalRevision =
      receipt.status === "cancelled"
        ? receipt.cancelledWalletRevision!
        : receipt.walletRevision;
    if (
      (party.bag?.walletRevision ?? -1) > wallet.revision ||
      terminalRevision > wallet.revision
    )
      return { party, value: "ignored" as const };
    if (
      receipt.status === "pending" &&
      receipt.walletRevision <= (party.balanceAdjustmentRevision ?? 0)
    )
      return { party, value: "ignored" as const };
    if (
      (lock && !matches) ||
      party.pvpLock ||
      party.resetLock ||
      party.itemUseLock ||
      party.centerLock ||
      party.captureAttempt
    )
      throw new Error(
        "La Party conserva otra operación. Recupera el ajuste sin eliminar su reserva.",
      );
    if (
      receipt.status === "pending" &&
      matches &&
      lock.operation === "balance-adjustment" &&
      lock.expectedWalletRevision !== receipt.walletRevision - 1
    )
      throw new Error("La revisión del ajuste no corresponde a esta partida.");
    if (receipt.status === "pending") {
      const before =
        party.bag?.walletRevision === receipt.walletRevision - 1 &&
        party.bag?.money === receipt.balanceBefore;
      const alreadyStored =
        party.bag?.walletRevision === receipt.walletRevision &&
        party.bag?.money === receipt.balanceAfter;
      if (
        (!before && !alreadyStored) ||
        wallet.revision !== receipt.walletRevision ||
        wallet.balance !== receipt.balanceAfter ||
        party.bag?.walletUserId !== wallet.userId ||
        SHOP_ITEM_IDS.some(
          (item) =>
            (wallet.items[item] ?? 0) !== (party.bag?.items?.[item] ?? 0),
        )
      )
        throw new Error(
          "El saldo o la Bag no coincide con el ajuste. Recupera la operación original.",
        );
      const next = partyWithWallet(party, wallet);
      return {
        party: {
          ...next,
          pvpRevision: pvpPartyRevision(next) + 1,
          shopLock: {
            requestId: receipt.requestId,
            userId: wallet.userId,
            clientId,
            operation: "balance-adjustment" as const,
            expectedWalletRevision: receipt.walletRevision - 1,
            appliedWalletRevision: receipt.walletRevision,
          },
        },
        value: "pending" as const,
      };
    }
    const terminalBalance =
      receipt.status === "cancelled"
        ? receipt.cancelledBalance!
        : receipt.balanceAfter;
    if (
      wallet.revision === terminalRevision &&
      wallet.balance !== terminalBalance
    )
      throw new Error(
        "El saldo confirmado no coincide con el resultado del ajuste.",
      );
    const next = {
      ...partyWithWallet(party, wallet),
      pvpRevision: pvpPartyRevision(party) + 1,
      balanceAdjustmentRevision: Math.max(
        party.balanceAdjustmentRevision ?? 0,
        terminalRevision,
      ),
      ...(matches ? { shopLock: undefined } : {}),
    };
    return { party: next, value: receipt.status };
  });
}

/** Store consent before a network request. Nothing from the game is deleted yet. */
export function prepareGameReset(
  userId: number,
  clientId: string,
  requestId: string,
  expectedWalletRevision: number,
): Promise<void> {
  return transactPvpParty(userId, async (party) => {
    if (pendingLocalItemOperations(party).length)
      throw new Error(
        "Sincroniza los objetos utilizados antes de reiniciar la partida.",
      );
    if (localBattleActive(party))
      throw new Error("Termina la batalla antes de reiniciar la partida.");
    if (
      party.shopLock ||
      party.itemUseLock ||
      party.centerLock ||
      party.captureAttempt
    )
      throw new Error(
        "Recupera la compra pendiente antes de reiniciar la partida.",
      );
    if (
      party.bag?.walletUserId !== userId ||
      party.bag.walletRevision !== expectedWalletRevision
    )
      throw new Error(
        "Actualiza tus Pokedollars antes de reiniciar la partida.",
      );
    if (party.resetLock) {
      if (
        party.resetLock.userId !== userId ||
        party.resetLock.clientId !== clientId ||
        party.resetLock.requestId !== requestId ||
        party.resetLock.expectedWalletRevision !== expectedWalletRevision
      )
        throw new Error(
          "Hay otro reinicio pendiente. Recupéralo desde el navegador original.",
        );
      return { party, value: undefined };
    }
    return {
      party: {
        ...party,
        pvpRevision: pvpPartyRevision(party) + 1,
        resetLock: { userId, clientId, requestId, expectedWalletRevision, starterItemsVersion: 1 },
      },
      value: undefined,
    };
  });
}

/** Apply a committed new game once, before ACK. Only terminal server receipts
 * release the intent; absence from any cache or sync never means cancellation.
 */
export function applyGameReset(
  wallet: Wallet,
  receipt: GameReset,
  clientId: string,
): Promise<"pending" | "applied" | "cancelled" | "ignored"> {
  if (
    !validWallet(wallet) ||
    !validGameReset(receipt) ||
    receipt.userId !== wallet.userId
  )
    return Promise.reject(new Error("El reinicio recibido no es válido."));
  return transactPvpParty(wallet.userId, async (party) => {
    const lock = party.resetLock;
    if (
      !lock ||
      receipt.clientId !== clientId ||
      lock.clientId !== clientId ||
      lock.userId !== wallet.userId ||
      lock.requestId !== receipt.requestId
    )
      return { party, value: "ignored" as const };
    if (lock.starterItemsVersion !== receipt.starterItemsVersion)
      throw new Error("Los objetos iniciales del reinicio no corresponden a esta partida.");
    if (
      (party.bag?.walletRevision ?? -1) > wallet.revision ||
      receipt.walletRevision > wallet.revision
    )
      return { party, value: "ignored" as const };
    if (receipt.status === "cancelled") {
      if (lock.appliedWalletRevision !== undefined)
        throw new Error(
          "La cancelación no coincide con el reinicio ya guardado.",
        );
      return {
        party: {
          ...party,
          pvpRevision: pvpPartyRevision(party) + 1,
          resetLock: undefined,
        },
        value: "cancelled" as const,
      };
    }
    if (
      party.pvpLock ||
      party.shopLock ||
      party.centerLock ||
      party.captureAttempt
    )
      throw new Error(
        "La partida conserva otra reserva pendiente; no se aplicó el reinicio.",
      );
    if (receipt.walletRevision !== lock.expectedWalletRevision + 1)
      throw new Error(
        "La revisión del reinicio no corresponde a esta partida.",
      );
    let next = party;
    if (lock.appliedWalletRevision === undefined) {
      if (
        wallet.revision !== receipt.walletRevision ||
        wallet.balance !== 500 ||
        SHOP_ITEM_IDS.some((itemId) => (wallet.items[itemId] ?? 0) !==
          (receipt.starterItemsVersion === 1 && itemId === "poke-ball" ? 6 : 0))
      )
        throw new Error(
          "Recupera la cartera correspondiente al reinicio antes de continuar.",
        );
      // The public Redux reset dispatch is guarded; only this checked transaction
      // calls the pure reducer after receiving the server's exact receipt.
      next = partyWithWallet(
        {
          ...partyReducer({ ...party, resetLock: undefined }, resetGame()),
          ...(party.bag?.consumptionAck
            ? {
                bag: {
                  ...partyReducer(undefined, { type: "init" }).bag!,
                  consumptionAck: party.bag.consumptionAck,
                },
              }
            : {}),
          ...(party.localItemOutbox
            ? { localItemOutbox: party.localItemOutbox }
            : {}),
        },
        wallet,
      );
      next = {
        ...next,
        pvpRevision:
          Math.max(pvpPartyRevision(next), pvpPartyRevision(party)) + 1,
        resetLock: { ...lock, appliedWalletRevision: receipt.walletRevision },
      };
    } else if (lock.appliedWalletRevision !== receipt.walletRevision) {
      throw new Error("El reinicio guardado no coincide con su confirmación.");
    }
    if (receipt.status === "applied")
      next = {
        ...next,
        pvpRevision: pvpPartyRevision(next) + 1,
        resetLock: undefined,
      };
    return { party: next, value: receipt.status };
  });
}
