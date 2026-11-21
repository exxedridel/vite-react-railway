import type { PartyState } from "@/slices/partySlice";
import { stablePvpJson } from "@/lib/pvp/types";
import { getMaxMovePp } from "@/lib/movePp";
import { KANTO_BADGES } from "@/lib/trainerBag";
import { validLocalBattleRewards } from "@/lib/battleRewards";
import {
  validLocalRewardOutbox,
  validLocalRewardClaim,
  validPokemonReleaseOutbox,
} from "@/lib/shop/combatRewards";
import {
  validConsumptionAck,
  validLocalItemOutbox,
} from "@/lib/shop/localItems";
import {
  BALL_ITEM_IDS,
  USABLE_ITEM_IDS,
  SHOP_ITEM_IDS,
} from "@/lib/shop/types";

export const PVP_PARTY_COMMIT = "party/pvpCommit";
let pvpSyncBlocked = false;
let shopSyncBlocked = false;
let resetSyncBlocked = false;
let itemUseSyncBlocked = false;
let centerSyncBlocked = false;
export function setCenterSyncBlocked(blocked: boolean): void {
  centerSyncBlocked = blocked;
}
let accountTransactionBlocked = false;
export function setAccountTransactionBlocked(blocked: boolean): void {
  accountTransactionBlocked = blocked;
}
export function isAccountTransactionBlocked(): boolean {
  return accountTransactionBlocked;
}
export function setItemUseSyncBlocked(blocked: boolean): void {
  itemUseSyncBlocked = blocked;
}
export function setResetSyncBlocked(blocked: boolean): void {
  resetSyncBlocked = blocked;
}
export function setShopSyncBlocked(blocked: boolean): void {
  shopSyncBlocked = blocked;
}
export function isShopSyncBlocked(): boolean {
  return shopSyncBlocked;
}
export function setPvpSyncBlocked(blocked: boolean): void {
  pvpSyncBlocked = blocked;
}
export function isPvpSyncBlocked(): boolean {
  return pvpSyncBlocked;
}

export const LEGACY_PARTY_KEY = "persist:root";
export const LEGACY_PARTY_BACKUP_KEY = "pokemon-legacy-party-backup:v1";
export const LEGACY_PARTY_OWNER_KEY = "pokemon-legacy-party-owner:v1";
export const LEGACY_PARTY_RESERVATION_KEY =
  "pokemon-legacy-party-reservation:v1";
export const LEGACY_NICKNAME_KEY = "trainer_nickname";
export const ACCOUNT_NICKNAME_EVENT = "pokemon-account-nickname-updated";
let activeAccountId: number | null = null;

export function accountStorageKey(userId: number): string {
  if (!Number.isSafeInteger(userId) || userId <= 0)
    throw new Error("La cuenta no tiene un identificador válido.");
  return `persist:root:user:${userId}`;
}

export function accountNicknameKey(userId: number): string {
  accountStorageKey(userId);
  return `trainer_nickname:user:${userId}`;
}

export function getActiveAccountId(): number | null {
  return activeAccountId;
}

/** Only the session coordinator in store.ts changes the owner after flushing. */
export function selectAccountStorage(userId: number | null): void {
  if (userId !== null) accountStorageKey(userId);
  activeAccountId = userId;
}

export function readLocalValue(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    throw new Error(
      "No se pudo leer el almacenamiento de este navegador. Tus partidas guardadas se conservan.",
    );
  }
}

export function writeLocalValue(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    throw new Error(
      "No se pudo guardar en este navegador. Revisa el espacio y los permisos de almacenamiento; la partida anterior se conserva.",
    );
  }
}

export const accountStorage = {
  getItem(_key: string): Promise<string | null> {
    const owner = activeAccountId;
    if (owner === null) return Promise.resolve(null);
    try {
      return Promise.resolve(readLocalValue(accountStorageKey(owner)));
    } catch (error) {
      return Promise.reject(error);
    }
  },
  setItem(_key: string, value: string): Promise<void> {
    // Capture the owner now; waiting on another tab must not redirect this write.
    const owner = activeAccountId;
    if (owner === null) return Promise.resolve();
    return withAccountStorageLock(owner, async () => {
      writeNormalAccountRoot(owner, value);
    });
  },
  removeItem(_key: string): Promise<void> {
    // Account transitions and logout must never purge a saved party.
    return Promise.resolve();
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function validPokemon(value: unknown): boolean {
  return (
    isRecord(value) &&
    Number.isSafeInteger(value.id) &&
    typeof value.name === "string" &&
    Array.isArray(value.types) &&
    value.types.every((type) => typeof type === "string") &&
    Array.isArray(value.stats) &&
    value.stats.every(
      (stat) =>
        isRecord(stat) &&
        typeof stat.name === "string" &&
        typeof stat.value === "number" &&
        Number.isFinite(stat.value),
    )
  );
}

/** Redux Persist serializes each root field as a JSON string inside root JSON. */
export function decodeAccountParty(
  raw: string | null,
): { party: PartyState } | undefined {
  if (raw === null) return undefined;
  try {
    const root: unknown = JSON.parse(raw);
    if (!isRecord(root)) throw new Error();
    if (root.party === undefined) return undefined;
    if (typeof root.party !== "string") throw new Error();
    const party: unknown = JSON.parse(root.party);
    if (!isRecord(party) || !Array.isArray(party.pokemons)) throw new Error();
    const ids = new Set<string>();
    for (const capture of party.pokemons) {
      if (
        !isRecord(capture) ||
        typeof capture.captureId !== "string" ||
        !capture.captureId ||
        ids.has(capture.captureId) ||
        !validPokemon(capture.pokemon)
      )
        throw new Error();
      ids.add(capture.captureId);
      validateStoredMovePp(capture.moves);
    }
    if (
      party.opponent !== undefined &&
      party.opponent !== null &&
      (!isRecord(party.opponent) || !validPokemon(party.opponent.pokemon))
    )
      throw new Error();
    if (isRecord(party.opponent)) validateStoredMovePp(party.opponent.moves);
    if (isRecord(party.opponent) && party.opponent.rewards !== undefined) {
      const reward = party.opponent.rewards;
      if (
        !isRecord(reward) ||
        reward.version !== 1 ||
        (reward.outcome !== undefined &&
          (reward.lossPenaltyVersion !== 1 ||
            !["win", "lose", "draw", "escape"].includes(
              String(reward.outcome),
            ))) ||
        (reward.lossPenaltyVersion !== undefined &&
          reward.lossPenaltyVersion !== 1) ||
        !validLocalRewardClaim({
          encounterId: party.opponent.encounterId,
          epoch: reward.epoch,
          color: reward.color,
        })
      )
        throw new Error();
    }
    if (
      party.localRewardOutbox !== undefined &&
      !validLocalRewardOutbox(party.localRewardOutbox)
    )
      throw new Error();
    if (party.pokemonReleaseOutbox !== undefined && !validPokemonReleaseOutbox(party.pokemonReleaseOutbox))
      throw new Error();
    if (
      party.localBattleRewards !== undefined &&
      !validLocalBattleRewards(party.localBattleRewards)
    )
      throw new Error();
    if (
      isRecord(party.bag) &&
      party.bag.rewardEpoch !== undefined &&
      (!Number.isSafeInteger(party.bag.rewardEpoch) ||
        Number(party.bag.rewardEpoch) < 0)
    )
      throw new Error();
    if (
      isRecord(party.bag) &&
      party.bag.rewardBadges !== undefined &&
      (!Array.isArray(party.bag.rewardBadges) ||
        new Set(party.bag.rewardBadges).size !==
          party.bag.rewardBadges.length ||
        !party.bag.rewardBadges.every((id) =>
          KANTO_BADGES.some((badge) => badge.id === id),
        ))
    )
      throw new Error();
    if (
      party.localItemOutbox !== undefined &&
      !validLocalItemOutbox(party.localItemOutbox)
    )
      throw new Error();
    if (
      isRecord(party.bag) &&
      party.bag.consumptionAck !== undefined &&
      !validConsumptionAck(party.bag.consumptionAck)
    )
      throw new Error();
    if (
      party.pvpRevision !== undefined &&
      (!Number.isSafeInteger(party.pvpRevision) ||
        (party.pvpRevision as number) < 0)
    )
      throw new Error();
    if (party.pvpLock !== undefined && party.pvpLock !== null) {
      const lock = party.pvpLock;
      if (
        !isRecord(lock) ||
        lock.version !== 1 ||
        typeof lock.battleId !== "string" ||
        !Number.isSafeInteger(lock.userId) ||
        typeof lock.clientId !== "string" ||
        !["held", "reserved", "saved"].includes(String(lock.phase))
      )
        throw new Error();
    }
    if (
      party.balanceAdjustmentRevision !== undefined &&
      (!Number.isSafeInteger(party.balanceAdjustmentRevision) ||
        Number(party.balanceAdjustmentRevision) < 0)
    )
      throw new Error();
    if (
      party.centerHealingRevision !== undefined &&
      (!Number.isSafeInteger(party.centerHealingRevision) ||
        Number(party.centerHealingRevision) < 0)
    )
      throw new Error();
    if (party.centerLock !== undefined) {
      const lock = party.centerLock;
      const identifier = (value: unknown) =>
        typeof value === "string" && /^[\w.:-]{1,128}$/.test(value);
      const digest = (value: unknown) =>
        typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
      if (
        !isRecord(lock) ||
        !identifier(lock.requestId) ||
        !identifier(lock.clientId) ||
        !Number.isSafeInteger(lock.userId) ||
        Number(lock.userId) <= 0 ||
        !Number.isSafeInteger(lock.adminUserId) ||
        Number(lock.adminUserId) <= 0 ||
        !digest(lock.partyHash) ||
        !digest(lock.planHash) ||
        !Number.isSafeInteger(lock.partyRevision) ||
        Number(lock.partyRevision) < 0 ||
        !Number.isSafeInteger(lock.centerRevision) ||
        Number(lock.centerRevision) <= 0 ||
        (lock.applied !== undefined && typeof lock.applied !== "boolean") ||
        !Array.isArray(lock.captureIds) ||
        lock.captureIds.length < 1 ||
        lock.captureIds.length > 2 ||
        !lock.captureIds.every(identifier) ||
        new Set(lock.captureIds).size !== lock.captureIds.length ||
        !Array.isArray(lock.preparedPokemons) ||
        lock.preparedPokemons.length !== lock.captureIds.length
      )
        throw new Error();
      for (const [index, capture] of lock.preparedPokemons.entries()) {
        if (
          !isRecord(capture) ||
          capture.captureId !== lock.captureIds[index] ||
          !validPokemon(capture.pokemon)
        )
          throw new Error();
        validateStoredMovePp(capture.moves);
      }
    }
    if (party.captureAttempt !== undefined) {
      const attempt = party.captureAttempt;
      const id = (value: unknown) =>
        typeof value === "string" && /^[\w.:-]{1,128}$/.test(value);
      if (
        !isRecord(attempt) ||
        attempt.version !== 1 ||
        ![
          attempt.attemptId,
          attempt.clientId,
          attempt.encounterId,
          attempt.captureId,
          attempt.resultCaptureId,
        ].every(id) ||
        !Number.isSafeInteger(attempt.userId) ||
        Number(attempt.userId) <= 0 ||
        !(BALL_ITEM_IDS as readonly unknown[]).includes(attempt.ballId) ||
        !Number.isSafeInteger(attempt.minimum) ||
        Number(attempt.minimum) < 1 ||
        Number(attempt.minimum) > 20 ||
        !(
          (attempt.captureRevision === undefined &&
            attempt.captureDifficulty === undefined) ||
          (Number.isSafeInteger(attempt.captureRevision) &&
            Number(attempt.captureRevision) >= 0 &&
            Number.isSafeInteger(attempt.captureDifficulty) &&
            Number(attempt.captureDifficulty) >= 0 &&
            Number(attempt.captureDifficulty) <= 20)
        ) ||
        typeof attempt.pokemonName !== "string" ||
        !attempt.pokemonName ||
        attempt.pokemonName.length > 128 ||
        !Array.isArray(attempt.seed) ||
        attempt.seed.length !== 4 ||
        !attempt.seed.every(
          (n) =>
            Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) <= 65535,
        ) ||
        typeof attempt.expectedCombatHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(attempt.expectedCombatHash)
      )
        throw new Error();
    }
    if (party.lastCaptureResult !== undefined) {
      const result = party.lastCaptureResult;
      const id = (value: unknown) =>
        typeof value === "string" && /^[\w.:-]{1,128}$/.test(value);
      if (
        !isRecord(result) ||
        !id(result.attemptId) ||
        !Number.isSafeInteger(result.userId) ||
        Number(result.userId) <= 0 ||
        !(BALL_ITEM_IDS as readonly unknown[]).includes(result.ballId) ||
        typeof result.pokemonName !== "string" ||
        !result.pokemonName ||
        result.pokemonName.length > 128 ||
        (result.throwHit !== undefined &&
          (typeof result.throwHit !== "boolean" ||
            !Number.isSafeInteger(result.minimum) ||
            Number(result.minimum) < 1 ||
            Number(result.minimum) > 20 ||
            (result.throwHit === false
              ? result.outcome !== "escaped" || result.roll !== undefined
              : !Number.isSafeInteger(result.roll) ||
                Number(result.roll) < 1 ||
                Number(result.roll) > 20 ||
                result.outcome !==
                  (Number(result.roll) >= Number(result.minimum)
                    ? "caught"
                    : "escaped")))) ||
        (result.outcome === "caught"
          ? !id(result.captureId)
          : result.outcome !== "escaped" || result.captureId !== undefined)
      )
        throw new Error();
    }
    if (party.shopLock !== undefined) {
      const lock = party.shopLock;
      if (
        !isRecord(lock) ||
        typeof lock.requestId !== "string" ||
        !lock.requestId ||
        typeof lock.clientId !== "string" ||
        !lock.clientId ||
        !Number.isSafeInteger(lock.userId) ||
        Number(lock.userId) <= 0 ||
        (lock.operation !== undefined &&
          lock.operation !== "balance-adjustment" &&
          lock.operation !== "gift") ||
        ((lock.operation === "balance-adjustment" ||
          lock.operation === "gift") &&
          (!Number.isSafeInteger(lock.expectedWalletRevision) ||
            Number(lock.expectedWalletRevision) < 0 ||
            (lock.appliedWalletRevision !== undefined &&
              lock.appliedWalletRevision !==
                Number(lock.expectedWalletRevision) + 1))) ||
        (lock.operation === undefined &&
          (lock.expectedWalletRevision !== undefined ||
            lock.appliedWalletRevision !== undefined)) ||
        (lock.operation === "gift"
          ? !Number.isSafeInteger(lock.adminUserId) ||
            Number(lock.adminUserId) <= 0 ||
            !SHOP_ITEM_IDS.includes(
              lock.itemId as (typeof SHOP_ITEM_IDS)[number],
            ) ||
            !Number.isSafeInteger(lock.quantity) ||
            Number(lock.quantity) < 1 ||
            Number(lock.quantity) > 99
          : lock.adminUserId !== undefined ||
            lock.itemId !== undefined ||
            lock.quantity !== undefined)
      )
        throw new Error();
    }
    if (party.resetLock !== undefined) {
      const lock = party.resetLock;
      if (
        !isRecord(lock) ||
        (lock.starterItemsVersion !== undefined && lock.starterItemsVersion !== 1) ||
        typeof lock.requestId !== "string" ||
        !lock.requestId ||
        typeof lock.clientId !== "string" ||
        !lock.clientId ||
        !Number.isSafeInteger(lock.userId) ||
        Number(lock.userId) <= 0 ||
        !Number.isSafeInteger(lock.expectedWalletRevision) ||
        Number(lock.expectedWalletRevision) < 0 ||
        (lock.appliedWalletRevision !== undefined &&
          (!Number.isSafeInteger(lock.appliedWalletRevision) ||
            Number(lock.appliedWalletRevision) !==
              Number(lock.expectedWalletRevision) + 1))
      )
        throw new Error();
    }
    if (party.itemUseLock !== undefined) {
      const lock = party.itemUseLock;
      if (
        !isRecord(lock) ||
        typeof lock.requestId !== "string" ||
        !/^[\w.:-]{1,128}$/.test(lock.requestId) ||
        typeof lock.clientId !== "string" ||
        !/^[\w.:-]{1,128}$/.test(lock.clientId) ||
        typeof lock.captureId !== "string" ||
        !lock.captureId ||
        (lock.itemId !== undefined &&
          !(USABLE_ITEM_IDS as readonly unknown[]).includes(lock.itemId)) ||
        (lock.itemId === "max-ether" || lock.itemId === "tm"
          ? !Number.isSafeInteger(lock.moveId) ||
            Number(lock.moveId) < 1 ||
            Number(lock.moveId) > 354
          : lock.moveId !== undefined) ||
        !["party", "local-battle"].includes(String(lock.context)) ||
        (["tm", "rare-candy"].includes(String(lock.itemId)) &&
          lock.context !== "party") ||
        ((BALL_ITEM_IDS as readonly unknown[]).includes(lock.itemId) &&
          lock.context !== "local-battle") ||
        (lock.captureRevision !== undefined &&
          (!(BALL_ITEM_IDS as readonly unknown[]).includes(lock.itemId) ||
            !Number.isSafeInteger(lock.captureRevision) ||
            Number(lock.captureRevision) < 0)) ||
        typeof lock.planHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(lock.planHash) ||
        typeof lock.expectedCombatHash !== "string" ||
        !/^[a-f0-9]{64}$/.test(lock.expectedCombatHash) ||
        !Number.isSafeInteger(lock.userId) ||
        Number(lock.userId) <= 0 ||
        !Number.isSafeInteger(lock.expectedWalletRevision) ||
        Number(lock.expectedWalletRevision) < 0 ||
        (lock.appliedWalletRevision !== undefined &&
          lock.appliedWalletRevision !==
            Number(lock.expectedWalletRevision) + 1) ||
        !isRecord(lock.prepared) ||
        lock.prepared.itemUseLock ||
        lock.prepared.pvpLock ||
        lock.prepared.shopLock ||
        lock.prepared.resetLock ||
        lock.prepared.centerLock ||
        (lock.prepared.captureAttempt &&
          !(BALL_ITEM_IDS as readonly unknown[]).includes(lock.itemId))
      )
        throw new Error();
      // Prepared effects are local, never sent to Nest. Reject corrupt snapshots
      // before a pending consumption could overwrite the saved party.
      decodeAccountParty(encodeAccountParty(lock.prepared as PartyState));
    }
    return {
      party: { ...party, opponent: party.opponent ?? null } as PartyState,
    };
  } catch {
    throw new Error(
      "La partida guardada no se pudo interpretar. Se conserva sin sobrescribir para poder recuperarla.",
    );
  }
}

function validateStoredMovePp(moves: unknown): void {
  if (moves === undefined) return;
  if (!Array.isArray(moves)) throw new Error();
  for (const move of moves) {
    if (!isRecord(move)) throw new Error();
    if (move.currentPp === undefined) continue;
    if (
      !Number.isSafeInteger(move.id) ||
      !Number.isSafeInteger(move.currentPp) ||
      Number(move.currentPp) < 0 ||
      Number(move.currentPp) >
        getMaxMovePp({
          id: Number(move.id),
          pp: typeof move.pp === "number" ? move.pp : null,
        })
    )
      throw new Error();
  }
}

export function encodeAccountParty(party: PartyState): string {
  return JSON.stringify({
    party: JSON.stringify(party),
    _persist: JSON.stringify({ version: -1, rehydrated: true }),
  });
}

export function readAccountParty(
  userId: number,
): { party: PartyState } | undefined {
  return decodeAccountParty(readLocalValue(accountStorageKey(userId)));
}

export function writeAccountParty(userId: number, party: PartyState): void {
  writeNormalAccountRoot(userId, encodeAccountParty(party));
}

export function pvpPartyRevision(party: PartyState | undefined): number {
  return party?.pvpRevision ?? 0;
}

function writeNormalAccountRoot(userId: number, raw: string): void {
  const incoming = decodeAccountParty(raw)?.party;
  if (!incoming) return;
  const key = accountStorageKey(userId);
  const previousRaw = readLocalValue(key);
  if (previousRaw === raw) return;
  const previous = decodeAccountParty(previousRaw)?.party;
  if (previous) {
    if (pvpPartyRevision(previous) > pvpPartyRevision(incoming)) return;
    if (
      (previous.pvpLock ||
        previous.shopLock ||
        previous.resetLock ||
        previous.itemUseLock ||
        previous.centerLock ||
        previous.captureAttempt) &&
      pvpPartyRevision(previous) === pvpPartyRevision(incoming) &&
      stablePvpJson(previous) !== stablePvpJson(incoming)
    )
      return;
    if (
      previous.localItemOutbox?.operations.length &&
      pvpPartyRevision(previous) === pvpPartyRevision(incoming) &&
      stablePvpJson(previous.localItemOutbox) !==
        stablePvpJson(incoming.localItemOutbox)
    )
      return;
    if (
      previous.localRewardOutbox?.length &&
      pvpPartyRevision(previous) === pvpPartyRevision(incoming) &&
      stablePvpJson(previous.localRewardOutbox) !==
        stablePvpJson(incoming.localRewardOutbox)
    )
      return;
    if (previous.pokemonReleaseOutbox?.length && pvpPartyRevision(previous) === pvpPartyRevision(incoming) &&
      stablePvpJson(previous.pokemonReleaseOutbox) !== stablePvpJson(incoming.pokemonReleaseOutbox)) return;
  }
  writeLocalValue(key, raw);
}

/** Only the PvP coordinator writes here, while holding the account Web Lock. */
export function writePvpAccountParty(userId: number, party: PartyState): void {
  const raw = encodeAccountParty(party);
  if (readLocalValue(accountStorageKey(userId)) !== raw)
    writeLocalValue(accountStorageKey(userId), raw);
}

export async function withAccountStorageLock<T>(
  userId: number,
  operation: () => Promise<T>,
  required = false,
): Promise<T> {
  accountStorageKey(userId);
  if (typeof navigator !== "undefined" && navigator.locks?.request)
    return navigator.locks.request(
      `pokemon-account-party:${userId}`,
      { mode: "exclusive" },
      operation,
    );
  if (required)
    throw new Error(
      "Este navegador no permite proteger la partida entre pestañas. PvP requiere un navegador compatible y una conexión segura.",
    );
  return operation();
}

export function isLocalPartyMutationBlocked(party: PartyState): boolean {
  if (
    pvpSyncBlocked ||
    shopSyncBlocked ||
    resetSyncBlocked ||
    itemUseSyncBlocked ||
    centerSyncBlocked ||
    party.pvpLock ||
    party.shopLock ||
    party.resetLock ||
    party.itemUseLock ||
    party.centerLock ||
    party.captureAttempt ||
    activeAccountId === null
  )
    return true;
  try {
    const saved = readAccountParty(activeAccountId)?.party;
    return (
      !!saved?.pvpLock ||
      !!saved?.shopLock ||
      !!saved?.resetLock ||
      !!saved?.itemUseLock ||
      !!saved?.centerLock ||
      !!saved?.captureAttempt ||
      pvpPartyRevision(saved) > pvpPartyRevision(party)
    );
  } catch {
    return true;
  }
}

export function getStoredNickname(userId: number): string {
  try {
    return readLocalValue(accountNicknameKey(userId))?.trim() || "";
  } catch {
    return "";
  }
}

/** Reservation is created only after explicit consent, and survives failed imports. */
export function legacyAvailableTo(userId: number): boolean {
  accountStorageKey(userId);
  const owner = readLocalValue(LEGACY_PARTY_OWNER_KEY);
  const reserved = readLocalValue(LEGACY_PARTY_RESERVATION_KEY);
  return owner === null && (reserved === null || reserved === String(userId));
}

export async function withLegacyImportLock<T>(
  operation: () => Promise<T>,
): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks?.request)
    throw new Error(
      "Este navegador no permite asegurar una importación única. Usa un navegador compatible en una conexión segura; la partida anterior se conserva.",
    );
  return navigator.locks.request(
    "pokemon-legacy-party-import:v1",
    { mode: "exclusive" },
    operation,
  );
}

export function notifyNicknameChanged(userId: number): void {
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent(ACCOUNT_NICKNAME_EVENT, { detail: { userId } }),
    );
}
