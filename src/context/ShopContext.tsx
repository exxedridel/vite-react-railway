import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { io, type Socket } from "socket.io-client";
import type { ChatUser } from "@/lib/testMessages";
import type { PokemonMove } from "@/types/moves";
import { getCurrentHp } from "@/lib/pokemonStats";
import { BALL_ITEM_IDS, SHOP_ITEM_IDS } from "@/lib/shop/types";
import { testMessagesUrl } from "@/lib/testMessages";
import { store, transactPvpParty } from "@/store/store";
import { commitLocalItemUse } from "@/lib/localItemUse";
import { pendingLocalItemOperations } from "@/lib/shop/localItems";
import { acknowledgePokemonReleases, commitPokemonRelease } from "@/lib/shop/pokemonRelease";
import { matchingItemSquareReward, validItemSquareGiftIntent, validItemSquareReward } from "@/lib/shop/itemSquareGifts";
import {
  matchingLocalReward,
  validCombatReward,
} from "@/lib/shop/combatRewards";
import { toast } from "sonner";
import {
  accountStorageKey,
  pvpPartyRevision,
  isLocalPartyMutationBlocked,
  setResetSyncBlocked,
  setShopSyncBlocked,
  setItemUseSyncBlocked,
  setCenterSyncBlocked,
} from "@/store/accountStorage";
import {
  applyCenterHealing,
  centerCancelPayload,
  prepareCenterHealing,
  previewCenterParty,
  validCenterHeal,
  validCenterPreview,
} from "@/lib/shop/centerHealing";
import { applyItemUse, prepareItemUse, validItemUse } from "@/lib/shop/itemUse";
import {
  applyShopWallet,
  applyGameReset,
  localBattleActive,
  prepareGameReset,
  prepareShopParty,
  validGameReset,
  validPurchase,
  validWallet,
  validShopCatalog,
  validBalanceAdjustment,
  applyBalanceAdjustment,
  applyGiftPurchase,
  mergeShopPurchases,
} from "@/lib/shop/wallet";
import type {
  ShopAck,
  ShopItemId,
  ShopPlayer,
  ShopPurchase,
  ShopState,
  GameReset,
  ItemUse,
  ConsumableItemId,
  UsableItemId,
  Wallet,
  ShopCatalog,
  BalanceAdjustment,
  CenterHeal,
  CenterPreview,
  CenterPrepare,
  BallItemId,
  CaptureQuote,
  CaptureSettings,
  GiftPrepare,
  ItemSquareGiftIntent,
  ItemSquareReward,
} from "@/lib/shop/types";

type ShopContextValue = {
  user: ChatUser | null;
  clientId: string;
  connected: boolean;
  synced: boolean;
  players: ShopPlayer[];
  wallet: Wallet | null;
  itemSquareRewardsVersion?: 1;
  itemSquareRewards: ItemSquareReward[];
  claimItemSquareGift: (intent: ItemSquareGiftIntent) => Promise<ItemSquareReward>;
  purchases: ShopPurchase[];
  catalog: ShopCatalog | null;
  adjustments: BalanceAdjustment[];
  setPrice: (
    itemId: ShopItemId,
    price: number,
    expectedCatalogRevision: number,
    requestId?: string,
  ) => Promise<ShopCatalog>;
  setCaptureDifficulty: (
    modifier: number,
    expectedCatalogRevision: number,
    requestId?: string,
  ) => Promise<ShopCatalog>;
  setOpponentAutomation: (
    enabled: boolean,
    expectedCatalogRevision: number,
    requestId?: string,
  ) => Promise<ShopCatalog>;
  adjustBalance: (
    player: ShopPlayer,
    delta: number,
    expectedWalletRevision?: number,
    requestId?: string,
  ) => Promise<BalanceAdjustment | null>;
  abortBalance: (adjustmentId: string) => Promise<BalanceAdjustment>;
  centerHeals: CenterHeal[];
  previewCenter: (player: ShopPlayer) => Promise<CenterPreview>;
  healCenter: (
    player: ShopPlayer,
    preview: CenterPreview,
    captureIds: string[],
    requestId?: string,
  ) => Promise<CenterHeal | null>;
  cancelCenter: (
    receipt: Pick<CenterHeal, "requestId" | "userId" | "clientId">,
  ) => Promise<CenterHeal>;
  recoverCenter: () => Promise<void>;
  recoveringCenter: boolean;
  resets: GameReset[];
  restarting: boolean;
  uses: ItemUse[];
  usingItem: boolean;
  error: string;
  busy: boolean;
  localItemsReady: boolean;
  localItemPendingCount: number;
  localItemSyncError: string;
  rewardPendingCount: number;
  rewardSyncError: string;
  localItemConflicts: import("@/lib/shop/types").LocalConsumptionConflict[];
  dismissLocalItemConflicts: () => Promise<void>;
  sync: () => Promise<void>;
  restartGame: () => Promise<void>;
  releasePokemon: (captureId: string) => Promise<number>;
  useFullRestore: (captureId: string) => Promise<void>;
  useRareCandy: (captureId: string) => Promise<void>;
  throwBall: (
    ballId: BallItemId,
    quote?: CaptureQuote,
    throwHit?: boolean,
  ) => Promise<void>;
  useTm: (
    captureId: string,
    move: PokemonMove,
    replaceMoveId?: number,
  ) => Promise<void>;
  useItem: (
    itemId: ConsumableItemId,
    captureId: string,
    moveId?: number,
  ) => Promise<void>;
  purchase: (
    player: ShopPlayer,
    itemId: ShopItemId,
    quantity: number,
    expectedRevision?: number,
    requestId?: string,
    expectedCatalogRevision?: number,
  ) => Promise<ShopPurchase | null>;
  giftItems: (
    player: ShopPlayer,
    itemId: ShopItemId,
    quantity: number,
    requestId?: string,
  ) => Promise<ShopPurchase>;
};
const ShopContext = createContext<ShopContextValue | null>(null);
export function useShopContext() {
  const value = useContext(ShopContext);
  if (!value) throw new Error("La conexión de Tienda no está disponible.");
  return value;
}
const SESSION_ERRORS = new Set([
  "TOKEN_REQUIRED",
  "TOKEN_EXPIRED",
  "INVALID_TOKEN",
  "SESSION_REVOKED",
  "ACCOUNT_NOT_FOUND",
]);
const TIMEOUT = 15000;
class ShopResponseError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : "No se pudo sincronizar la Tienda.";
function token() {
  try {
    return localStorage.getItem("bearer_token");
  } catch {
    return null;
  }
}
function clientFor(user: ChatUser) {
  const storage = user.role === "admin" ? sessionStorage : localStorage;
  const key = `pokemon-pvp-client:v1:${user.role}:${user.id}`;
  const found = storage.getItem(key);
  if (found && /^[\w.:-]{8,128}$/.test(found)) return found;
  const value = crypto.randomUUID();
  storage.setItem(key, value);
  return value;
}
function validState(value: unknown): value is ShopState {
  if (!value || typeof value !== "object") return false;
  const state = value as ShopState;
  return (
    (state.itemSquareRewardsVersion === undefined || state.itemSquareRewardsVersion === 1) &&
    (!state.itemSquareReward || validItemSquareReward(state.itemSquareReward)) &&
    (!state.itemSquareRewards || (Array.isArray(state.itemSquareRewards) &&
      state.itemSquareRewards.every(validItemSquareReward))) &&
    (state.resetStarterItemsVersion === undefined || state.resetStarterItemsVersion === 1) &&
    (state.releaseRewardsVersion === undefined || state.releaseRewardsVersion === 1 || state.releaseRewardsVersion === 2) &&
    (!state.centerPreview || validCenterPreview(state.centerPreview)) &&
    (!state.centerHeal || validCenterHeal(state.centerHeal)) &&
    (!state.centerHeals ||
      (Array.isArray(state.centerHeals) &&
        state.centerHeals.every(validCenterHeal))) &&
    (!state.catalog || validShopCatalog(state.catalog)) &&
    (!state.adjustment || validBalanceAdjustment(state.adjustment)) &&
    (!state.adjustments ||
      (Array.isArray(state.adjustments) &&
        state.adjustments.every(validBalanceAdjustment))) &&
    (!state.wallet || validWallet(state.wallet)) &&
    (!state.rewards ||
      (Array.isArray(state.rewards) &&
        state.rewards.every(validCombatReward))) &&
    (!state.purchases ||
      (Array.isArray(state.purchases) &&
        state.purchases.every(validPurchase))) &&
    (!state.purchase || validPurchase(state.purchase)) &&
    (!state.reset || validGameReset(state.reset)) &&
    (!state.resets ||
      (Array.isArray(state.resets) && state.resets.every(validGameReset))) &&
    (!state.use || validItemUse(state.use)) &&
    (!state.uses ||
      (Array.isArray(state.uses) && state.uses.every(validItemUse))) &&
    (!state.players ||
      (Array.isArray(state.players) &&
        state.players.every(
          (player) =>
            player?.user?.role === "player" &&
            Number.isSafeInteger(player.user.id) &&
            typeof player.clientId === "string" &&
            typeof player.online === "boolean" &&
            typeof player.ready === "boolean" &&
            typeof player.inBattle === "boolean" &&
            typeof player.pending === "boolean" &&
            (player.supportsBalanceAdjustments === undefined ||
              typeof player.supportsBalanceAdjustments === "boolean") &&
            (player.supportsCenterHealing === undefined ||
              typeof player.supportsCenterHealing === "boolean") &&
            (player.supportsItemGifts === undefined ||
              typeof player.supportsItemGifts === "boolean") &&
            (player.pendingCenter === undefined ||
              typeof player.pendingCenter === "boolean") &&
            (player.wallet === null || validWallet(player.wallet)),
        )))
  );
}

export default function ShopProvider({
  user,
  onSessionExpired,
  children,
}: {
  user: ChatUser | null;
  onSessionExpired: (token?: string) => Promise<unknown>;
  children: ReactNode;
}) {
  const partyState = useSyncExternalStore(
    store.subscribe,
    () => store.getState().party,
  );
  const [clientId, setClientId] = useState("");
  const [connected, setConnected] = useState(false);
  const [synced, setSynced] = useState(false);
  const [players, setPlayers] = useState<ShopPlayer[]>([]);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [itemSquareRewardsVersion, setItemSquareRewardsVersion] = useState<1>();
  const [itemSquareRewards, setItemSquareRewards] = useState<ItemSquareReward[]>([]);
  const [purchases, setPurchases] = useState<ShopPurchase[]>([]);
  const [catalog, setCatalog] = useState<ShopCatalog | null>(null);
  const catalogRef = useRef<ShopCatalog | null>(null);
  const [adjustments, setAdjustments] = useState<BalanceAdjustment[]>([]);
  const [centerHeals, setCenterHeals] = useState<CenterHeal[]>([]);
  const [recoveringCenter, setRecoveringCenter] = useState(false);
  const [resets, setResets] = useState<GameReset[]>([]);
  const [restarting, setRestarting] = useState(false);
  const [uses, setUses] = useState<ItemUse[]>([]);
  const [usingItem, setUsingItem] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [localItemSyncError, setLocalItemSyncError] = useState("");
  const [rewardSyncError, setRewardSyncError] = useState("");
  const socketRef = useRef<Socket | null>(null);
  const ownerRef = useRef(user);
  ownerRef.current = user;
  const expiryRef = useRef(onSessionExpired);
  expiryRef.current = onSessionExpired;
  const generation = useRef(0);
  const queueState = useRef<
    (
      value: ShopState,
      proof?: { abortUnlockRequestId?: string },
    ) => Promise<void>
  >(async () => {});
  const mutation = useRef(false);
  const recoverResetRef = useRef<() => Promise<void>>(async () => {});
  const recoverCenterRef = useRef<() => Promise<void>>(async () => {});
  const recoverGiftRef = useRef<() => Promise<void>>(async () => {});
  const flushConsumptionRef = useRef<() => Promise<void>>(async () => {});
  const restartRef = useRef<() => Promise<void>>(async () => {
    throw new Error("Inicia sesión para reiniciar la partida.");
  });
  const restartGame = useCallback(() => restartRef.current(), []);
  const releasePokemonRef = useRef<(captureId: string) => Promise<number>>(async () => {
    throw new Error("Inicia sesión para liberar un Pokémon.");
  });
  const releasePokemon = useCallback((captureId: string) => releasePokemonRef.current(captureId), []);
  const claimItemSquareGiftRef = useRef<(intent: ItemSquareGiftIntent) => Promise<ItemSquareReward>>(async () => {
    throw new Error("Conecta tu cuenta para recibir el regalo.");
  });
  const claimItemSquareGift = useCallback((intent: ItemSquareGiftIntent) => claimItemSquareGiftRef.current(intent), []);
  const recoverItemUseRef = useRef<() => Promise<void>>(async () => {});
  const useItemRef = useRef<
    (
      itemId: UsableItemId,
      captureId: string,
      moveId?: number,
      learning?: { move: PokemonMove; replaceMoveId?: number },
      captureQuote?: CaptureQuote,
      throwHit?: boolean,
    ) => Promise<void>
  >(async () => {
    throw new Error("Inicia sesión para usar objetos de tu Bag.");
  });
  const useItem = useCallback(
    (itemId: ConsumableItemId, captureId: string, moveId?: number) =>
      useItemRef.current(itemId, captureId, moveId),
    [],
  );
  const useFullRestore = useCallback(
    (captureId: string) => useItemRef.current("full-restore", captureId),
    [],
  );
  const useRareCandy = useCallback(
    (captureId: string) => useItemRef.current("rare-candy", captureId),
    [],
  );
  const throwBall = useCallback(
    (ballId: BallItemId, quote?: CaptureQuote, throwHit?: boolean) => {
      const party = store.getState().party;
      const active =
        party.pokemons.find(
          (capture) => capture.captureId === party.battleField?.activeCaptureId,
        ) ??
        party.pokemons.find((capture) => getCurrentHp(capture.pokemon) > 0);
      if (!active)
        return Promise.reject(
          new Error("Selecciona un Pokémon con HP antes de lanzar."),
        );
      return useItemRef.current(
        ballId,
        active.captureId,
        undefined,
        undefined,
        quote,
        throwHit,
      );
    },
    [],
  );
  const useTm = useCallback(
    (captureId: string, move: PokemonMove, replaceMoveId?: number) =>
      useItemRef.current("tm", captureId, move.id, {
        move,
        ...(replaceMoveId === undefined ? {} : { replaceMoveId }),
      }),
    [],
  );

  const emit = useCallback(
    async (
      event: string,
      payload: unknown,
    ): Promise<Extract<ShopAck, { ok: true }>> => {
      const socket = socketRef.current;
      const owner = ownerRef.current?.id;
      const capturedToken =
        typeof socket?.auth === "object"
          ? (socket.auth.token as string)
          : undefined;
      if (!socket?.connected)
        throw new Error("Reconecta con la Tienda para continuar.");
      return new Promise((resolve, reject) => {
        socket
          .timeout(TIMEOUT)
          .emit(event, payload, (timeout: Error | null, response: ShopAck) => {
            if (
              socketRef.current !== socket ||
              ownerRef.current?.id !== owner ||
              token() !== capturedToken
            ) {
              reject(new Error("La sesión cambió durante la compra."));
              return;
            }
            if (timeout) {
              reject(
                new Error(
                  "No llegó la confirmación. Actualiza la conexión para recuperar la transacción.",
                ),
              );
              return;
            }
            if (!response || response.ok !== true) {
              const detail =
                response && !response.ok ? response.error : undefined;
              if (detail && SESSION_ERRORS.has(detail.code))
                void expiryRef.current(capturedToken);
              reject(
                new ShopResponseError(
                  detail?.message ??
                    "El servidor rechazó la operación de Tienda.",
                  detail?.code,
                ),
              );
              return;
            }
            if (!validState(response)) {
              reject(
                new Error("La Tienda devolvió una respuesta incompatible."),
              );
              return;
            }
            resolve(response);
          });
      });
    },
    [],
  );

  const sync = useCallback(async () => {
    const socket = socketRef.current;
    if (!socket) throw new Error("Inicia sesión para conectar con la Tienda.");
    if (!socket.connected) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          window.clearTimeout(timer);
          socket.off("connect", done);
          socket.off("connect_error", fail);
        };
        const done = () => {
          cleanup();
          resolve();
        };
        const fail = (reason: Error) => {
          cleanup();
          reject(reason);
        };
        const timer = window.setTimeout(
          () => fail(new Error("No se pudo recuperar la conexión con Tienda.")),
          TIMEOUT,
        );
        socket.once("connect", done);
        socket.once("connect_error", fail);
        socket.connect();
      });
    }
    // This request is emitted after the prepare ACK. The server serializes its
    // read behind that purchase, so it can prove an absent request was aborted.
    const balanceLock = store.getState().party.shopLock;
    const abortUnlockRequestId =
      balanceLock?.operation === "gift" ? undefined : balanceLock?.requestId;
    const centerLock = store.getState().party.centerLock;
    const response = await emit("shop:sync", {
      ...(balanceLock?.operation === "balance-adjustment"
        ? { adjustmentRequestId: balanceLock.requestId }
        : {}),
      ...(balanceLock && balanceLock.operation !== "balance-adjustment"
        ? { purchaseRequestId: balanceLock.requestId }
        : {}),
      ...(centerLock ? { centerRequestId: centerLock.requestId } : {}),
    });
    await queueState.current(response, { abortUnlockRequestId });
    void flushConsumptionRef.current();
    await recoverGiftRef.current();
    await recoverResetRef.current();
    await recoverItemUseRef.current();
    await recoverCenterRef.current();
  }, [emit]);

  useEffect(() => {
    const run = ++generation.current;
    setClientId("");
    setConnected(false);
    setSynced(false);
    setPlayers([]);
    setWallet(null);
    setItemSquareRewardsVersion(undefined);
    setItemSquareRewards([]);
    setPurchases([]);
    setCatalog(null);
    catalogRef.current = null;
    setAdjustments([]);
    setCenterHeals([]);
    setRecoveringCenter(false);
    setResets([]);
    setRestarting(false);
    setUses([]);
    setUsingItem(false);
    setError("");
    setBusy(false);
    setLocalItemSyncError("");
    setRewardSyncError("");
    mutation.current = false;
    if (!user) {
      setShopSyncBlocked(false);
      setResetSyncBlocked(false);
      setItemUseSyncBlocked(false);
      setCenterSyncBlocked(false);
      return;
    }
    const actor = user;
    let id: string, capturedToken: string, endpoint: string;
    try {
      id = clientFor(actor);
      const saved = token();
      if (!saved) throw new Error("Inicia sesión para conectar con la Tienda.");
      capturedToken = saved;
      endpoint = new URL(
        "/shop",
        testMessagesUrl(
          import.meta.env.VITE_WEBSOCKET_URL,
          import.meta.env.VITE_BASE_SERVICES,
        ),
      ).toString();
    } catch (reason) {
      setError(message(reason));
      return;
    }
    setClientId(id);
    const socket = io(endpoint, {
      auth: { token: capturedToken, clientId: id },
      autoConnect: false,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: TIMEOUT,
    });
    socketRef.current = socket;
    let reconciliation = Promise.resolve();
    let consumptionPresenceReported = false;
    let applied = false;
    let latestWallet: Wallet | null = null;
    let latestPurchases: ShopPurchase[] = [];
    let latestAdjustments: BalanceAdjustment[] = [];
    let latestCenterHeals: CenterHeal[] = [];
    let centerRecovery: Promise<void> | null = null;
    const centerAcknowledgements = new Set<string>();
    let latestResets: GameReset[] = [];
    let resetStarterItemsVersion: 1 | undefined;
    let releaseRewardsVersion: 1 | 2 | undefined;
    let itemSquareRewardsVersion: 1 | undefined;
    let latestItemSquareRewards: ItemSquareReward[] = [];
    let resetRecovery: Promise<void> | null = null;
    let resetStarting = false;
    let latestUses: ItemUse[] = [];
    let itemRecovery: Promise<void> | null = null;
    let itemStarting = false;
    let presenceTimer: number | undefined;
    let presenceKey = "";
    let presenceReports: Promise<void> = Promise.resolve();
    const current = () =>
      generation.current === run &&
      socketRef.current === socket &&
      ownerRef.current?.id === actor.id &&
      token() === capturedToken;
    const reportPresence = (force = false): Promise<void> => {
      // Serialize reports through their ACK and reconciliation. An earlier
      // ready=false report cannot arrive after a forced fresh report.
      const operation = presenceReports.catch(() => {}).then(async () => {
        if (!current() || !socket.connected || actor.role !== "player") return;
        const party = store.getState().party;
        const localBattle = localBattleActive(party);
        const ready =
          applied &&
          !localBattle &&
          !party.shopLock &&
          !party.resetLock &&
          !party.itemUseLock &&
          !party.centerLock &&
          !party.captureAttempt &&
          !pendingLocalItemOperations(party).length &&
          !party.localRewardOutbox?.length &&
          !party.pokemonReleaseOutbox?.length &&
          !latestResets.some((reset) => reset.status === "pending") &&
          !latestUses.some((use) => use.status === "pending") &&
          !latestAdjustments.some((entry) => entry.status === "pending") &&
          !latestPurchases.some(
            (entry) => entry.kind === "gift" && entry.status === "pending",
          ) &&
          !latestCenterHeals.some((entry) => entry.status === "pending");
        const pendingConsumption = !!pendingLocalItemOperations(party).length;
        const next = JSON.stringify([ready, localBattle, pendingConsumption]);
        if (!force && next === presenceKey) return;
        presenceKey = next;
        try {
          const response = await emit("shop:presence", {
            ready, localBattle,
            supportsBalanceAdjustments: true,
            supportsCenterHealing: true,
            supportsItemGifts: true,
            supportsBackgroundItemUses: true,
            pendingConsumption,
          });
          consumptionPresenceReported = true;
          void flushConsumption().catch(() => {});
          void flushRewards().catch(() => {});
          await receive(response);
        } catch (reason) {
          presenceKey = "";
          if (current()) setError(message(reason));
          throw reason;
        }
      });
      presenceReports = operation.catch(() => {});
      return operation;
    };
    const schedulePresence = () => {
      if (presenceTimer !== undefined) window.clearTimeout(presenceTimer);
      presenceTimer = window.setTimeout(() => {
        presenceTimer = undefined;
        void reportPresence().catch(() => {});
      }, 50);
    };
    async function reconcile(
      next: ShopState,
      proof?: { abortUnlockRequestId?: string },
    ) {
      if (!current()) return;
      if (actor.role === "player" && next.rewards?.length && store.getState().party.pokemonReleaseOutbox?.length) {
        const confirmed = await acknowledgePokemonReleases(actor.id, next.rewards, next.wallet ?? undefined);
        if (!current()) return;
        const epoch = next.wallet?.rewardEpoch ?? store.getState().party.bag?.rewardEpoch;
        const amount = confirmed.reduce((sum, entry) => sum +
          (entry.status === "credited" && entry.epoch === epoch ? entry.amount : 0), 0);
        if (amount) toast.success(`Liberación: +${amount} Pokedollars`);
      }
      if (
        actor.role === "player" &&
        next.rewards?.length &&
        store.getState().party.localRewardOutbox?.length
      ) {
        const confirmed = await transactPvpParty(actor.id, async (party) => {
          const pending = party.localRewardOutbox ?? [];
          const receipts = pending.flatMap((claim) => {
            const receipt = next.rewards!.find((entry) =>
              matchingLocalReward(claim, entry, actor.id),
            );
            return receipt ? [receipt] : [];
          });
          if (!receipts.length) return { party, value: receipts };
          return {
            party: {
              ...party,
              pvpRevision: pvpPartyRevision(party) + 1,
              localRewardOutbox: pending.filter(
                (claim) =>
                  !receipts.some((entry) =>
                    matchingLocalReward(claim, entry, actor.id),
                  ),
              ),
            },
            value: receipts,
          };
        });
        if (!current()) return;
        const amount = confirmed.reduce(
          (total, entry) =>
            total + (entry.status === "credited" ? entry.amount : 0),
          0,
        );
        if (amount) toast.success(`Recompensa: +${amount} Pokedollars`);
        const penalties = confirmed.filter(
          (entry) => entry.status === "debited",
        );
        if (penalties.length) {
          const charged = penalties.reduce(
            (total, entry) => total + entry.amount,
            0,
          );
          toast.info(`Penalización por derrota: −${charged} Pokedollars`);
        }
        if (confirmed.some((entry) => entry.status === "rejected"))
          toast.info(
            "Se descartó un resultado de una partida anterior al reinicio.",
          );
      }
      if (next.centerHeals || next.centerHeal) {
        const previous = new Map(
          latestCenterHeals.map((entry) => [entry.requestId, entry]),
        );
        const merged = new Map<string, CenterHeal>();
        for (const entry of next.centerHeals ?? latestCenterHeals) {
          const saved = previous.get(entry.requestId);
          merged.set(
            entry.requestId,
            saved && saved.status !== "pending" ? saved : entry,
          );
        }
        if (next.centerHeal) {
          const saved = previous.get(next.centerHeal.requestId);
          merged.set(
            next.centerHeal.requestId,
            saved && saved.status !== "pending" ? saved : next.centerHeal,
          );
        }
        const terminal = Math.max(
          store.getState().party.centerHealingRevision ?? 0,
          ...[...merged.values()]
            .filter((entry) => entry.status !== "pending")
            .map((entry) => entry.centerRevision),
        );
        latestCenterHeals = [...merged.values()].filter(
          (entry) =>
            actor.role === "admin" ||
            entry.status !== "pending" ||
            entry.centerRevision > terminal,
        );
        setCenterHeals(latestCenterHeals);
      }
      if (
        actor.role === "player" &&
        next.wallet &&
        next.wallet.revision <
          Math.max(
            latestWallet?.revision ?? -1,
            store.getState().party.bag?.walletRevision ?? -1,
          )
      )
        return;
      if (
        next.catalog &&
        next.catalog.revision >= (catalogRef.current?.revision ?? -1)
      ) {
        catalogRef.current = next.catalog;
        setCatalog(next.catalog);
      }
      if (next.adjustments || next.adjustment) {
        const previous = new Map(
          latestAdjustments.map((entry) => [entry.adjustmentId, entry]),
        );
        const merged = new Map<string, BalanceAdjustment>();
        for (const entry of next.adjustments ?? latestAdjustments) {
          const saved = previous.get(entry.adjustmentId);
          merged.set(
            entry.adjustmentId,
            saved && saved.status !== "pending" ? saved : entry,
          );
        }
        if (next.adjustment) {
          const saved = previous.get(next.adjustment.adjustmentId);
          merged.set(
            next.adjustment.adjustmentId,
            saved && saved.status !== "pending" ? saved : next.adjustment,
          );
        }
        const terminalRevision = Math.max(
          store.getState().party.balanceAdjustmentRevision ?? 0,
          ...[...merged.values()]
            .filter((entry) => entry.status !== "pending")
            .map((entry) =>
              entry.status === "cancelled"
                ? entry.cancelledWalletRevision!
                : entry.walletRevision,
            ),
        );
        latestAdjustments = [...merged.values()].filter(
          (entry) =>
            actor.role === "admin" ||
            entry.status !== "pending" ||
            entry.walletRevision > terminalRevision,
        );
        setAdjustments(latestAdjustments);
      }
      if (actor.role === "admin") {
        if (next.players) setPlayers(next.players);
        if (next.purchases) setPurchases(next.purchases);
        setSynced(true);
        setError("");
        return;
      }
      {
        const centerLock = store.getState().party.centerLock;
        const receipt =
          latestCenterHeals.find(
            (entry) =>
              entry.requestId === centerLock?.requestId &&
              entry.userId === actor.id,
          ) ??
          (!centerLock
            ? latestCenterHeals
                .filter(
                  (entry) =>
                    entry.userId === actor.id &&
                    entry.status !== "pending" &&
                    entry.centerRevision >
                      (store.getState().party.centerHealingRevision ?? 0),
                )
                .sort((a, b) => b.centerRevision - a.centerRevision)[0]
            : undefined);
        if (receipt) {
          const status = await applyCenterHealing(receipt, id);
          if (!current()) return;
          if (
            status === "pending" &&
            !centerAcknowledgements.has(receipt.requestId)
          ) {
            centerAcknowledgements.add(receipt.requestId);
            // The effect is already saved. Waiting for its network ACK here
            // would prevent a terminal cancellation from reaching this same
            // local queue. Deduplicate ACKs without holding reconciliation.
            void emit("shop:center-applied", {
              requestId: receipt.requestId,
              centerRevision: receipt.centerRevision,
              planHash: receipt.planHash,
            })
              .then((confirmed) => receive(confirmed))
              .catch((reason) => {
                if (
                  current() &&
                  store.getState().party.centerLock?.requestId ===
                    receipt.requestId &&
                  latestCenterHeals.some(
                    (entry) =>
                      entry.requestId === receipt.requestId &&
                      entry.status === "pending",
                  )
                )
                  setError(message(reason));
              })
              .finally(() => centerAcknowledgements.delete(receipt.requestId));
          }
        }
        setCenterSyncBlocked(
          !!store.getState().party.centerLock ||
            latestCenterHeals.some((entry) => entry.status === "pending"),
        );
      }
      if (next.wallet) {
        if (next.wallet.userId !== actor.id)
          throw new Error("El saldo recibido pertenece a otra cuenta.");
        const savedRevision =
          store.getState().party.bag?.walletUserId === actor.id
            ? (store.getState().party.bag?.walletRevision ?? -1)
            : -1;
        if (
          next.wallet.revision <
          Math.max(latestWallet?.revision ?? -1, savedRevision)
        )
          return;
        latestWallet = next.wallet;
      }
      if (next.catalog?.captureDifficulty !== undefined) {
        const settings = {
          captureDifficulty: next.catalog.captureDifficulty,
          captureRevision: next.catalog.revision,
        };
        if (
          (store.getState().party.captureSettings?.captureRevision ?? -1) <
          settings.captureRevision
        )
          await transactPvpParty(actor.id, async (party) => ({
            party:
              (party.captureSettings?.captureRevision ?? -1) <
              settings.captureRevision
                ? { ...party, captureSettings: settings }
                : party,
            value: undefined,
          }));
      }
      if (next.purchases || next.purchase) {
        latestPurchases = mergeShopPurchases(
          latestPurchases,
          next.purchases ?? latestPurchases,
          next.purchase,
        );
        setPurchases(latestPurchases);
      }
      if (next.resets || next.reset) {
        const previous = new Map(
          latestResets.map((reset) => [reset.requestId, reset]),
        );
        const incoming = next.resets ?? latestResets;
        latestResets = incoming.map((reset) => {
          const saved = previous.get(reset.requestId);
          return saved &&
            saved.status !== "pending" &&
            reset.status === "pending"
            ? saved
            : reset;
        });
        if (next.reset) {
          const reset = next.reset;
          const index = latestResets.findIndex(
            (entry) => entry.requestId === reset.requestId,
          );
          if (index < 0) latestResets.push(reset);
          else if (
            latestResets[index].status === "pending" ||
            reset.status !== "pending"
          )
            latestResets[index] = reset;
        }
        setResets(latestResets);
      }
      if (next.uses || next.use) {
        const previous = new Map(latestUses.map((use) => [use.requestId, use]));
        latestUses = (next.uses ?? latestUses).map((use) => {
          const saved = previous.get(use.requestId);
          return saved && saved.status !== "pending" && use.status === "pending"
            ? saved
            : use;
        });
        if (next.use) {
          const use = next.use;
          const index = latestUses.findIndex(
            (entry) => entry.requestId === use.requestId,
          );
          if (index < 0) latestUses.push(use);
          else if (
            latestUses[index].status === "pending" ||
            use.status !== "pending"
          )
            latestUses[index] = use;
        }
        setUses(latestUses);
      }
      if (!latestWallet)
        throw new Error("Falta recuperar el saldo de Pokedollars.");
      const resetLock = store.getState().party.resetLock;
      const receipt =
        resetLock &&
        latestResets.find(
          (entry) =>
            entry.requestId === resetLock.requestId &&
            entry.userId === actor.id &&
            entry.clientId === id,
        );
      if (receipt) {
        const resetStatus = await applyGameReset(latestWallet, receipt, id);
        if (!current()) return;
        if (resetStatus === "pending") {
          const confirmed = await emit("shop:reset-applied", {
            requestId: receipt.requestId,
            revision: receipt.walletRevision,
          });
          // Reconcile the ACK inline, rather than waiting on our own queue.
          await reconcile(confirmed);
          return;
        }
      }
      const itemLock = store.getState().party.itemUseLock;
      const itemReceipt =
        itemLock &&
        latestUses.find(
          (use) =>
            use.requestId === itemLock.requestId &&
            use.userId === actor.id &&
            use.clientId === id,
        );
      if (itemReceipt) {
        const itemStatus = await applyItemUse(latestWallet, itemReceipt, id);
        if (!current()) return;
        if (itemStatus === "pending") {
          const confirmed = await emit("shop:use-applied", {
            requestId: itemReceipt.requestId,
            revision: itemReceipt.walletRevision,
          });
          await reconcile(confirmed);
          return;
        }
      }
      const pending = latestPurchases.filter(
        (purchase) =>
          purchase.userId === actor.id && purchase.status === "pending",
      );
      const balanceLock = store.getState().party.shopLock;
      const balanceRevision =
        store.getState().party.balanceAdjustmentRevision ?? 0;
      const ownAdjustments = latestAdjustments.filter(
        (entry) =>
          entry.userId === actor.id &&
          (entry.clientId === id ||
            (entry.status !== "pending" &&
              !!balanceLock &&
              entry.requestId === balanceLock.requestId &&
              entry.clientId === balanceLock.clientId)),
      );
      {
        const receipt =
          ownAdjustments.find(
            (entry) => entry.requestId === balanceLock?.requestId,
          ) ??
          ownAdjustments.find(
            (entry) =>
              entry.status === "pending" &&
              entry.walletRevision > balanceRevision,
          ) ??
          (!balanceLock &&
          !store.getState().party.pvpLock &&
          !store.getState().party.itemUseLock &&
          !store.getState().party.resetLock &&
          !store.getState().party.centerLock &&
          !store.getState().party.captureAttempt
            ? ownAdjustments
                .filter(
                  (entry) =>
                    entry.status !== "pending" &&
                    (entry.status === "cancelled"
                      ? entry.cancelledWalletRevision!
                      : entry.walletRevision) > balanceRevision,
                )
                .sort(
                  (a, b) =>
                    (b.cancelledWalletRevision ?? b.walletRevision) -
                    (a.cancelledWalletRevision ?? a.walletRevision),
                )[0]
            : undefined);
        if (receipt) {
          const status = await applyBalanceAdjustment(
            latestWallet,
            receipt,
            id,
          );
          if (!current()) return;
          if (status === "pending") {
            await reconcile(
              await emit("shop:balance-applied", {
                adjustmentId: receipt.adjustmentId,
                revision: receipt.walletRevision,
              }),
            );
            return;
          }
        }
      }
      {
        const giftLock = store.getState().party.shopLock;
        const gift = latestPurchases.find(
          (entry) =>
            entry.kind === "gift" &&
            entry.userId === actor.id &&
            (giftLock?.operation === "gift"
              ? entry.requestId === giftLock.requestId &&
                entry.adminUserId === giftLock.adminUserId &&
                entry.userId === giftLock.userId &&
                entry.clientId === giftLock.clientId
              : entry.status === "pending" && entry.clientId === id),
        );
        if (gift) await applyGiftPurchase(latestWallet, gift, id);
        if (!current()) return;
      }
      await applyShopWallet(
        latestWallet,
        [
          ...pending.map((purchase) => purchase.requestId),
          ...latestAdjustments
            .filter((entry) => entry.status === "pending")
            .map((entry) => entry.requestId),
        ],
        {
          appliedPurchases: next.purchases?.filter(
            (purchase) => purchase.status === "applied",
          ),
          abortUnlockRequestId: proof?.abortUnlockRequestId,
        },
      );
      if (!current()) return;
      applied = true;
      if (next.itemSquareRewards || next.itemSquareReward) {
        const merged = new Map(latestItemSquareRewards.map((entry) => [entry.rewardId, entry]));
        for (const entry of [...(next.itemSquareRewards ?? []), ...(next.itemSquareReward ? [next.itemSquareReward] : [])]) {
          if (entry.userId !== actor.id)
            throw new Error("El regalo recibido pertenece a otra cuenta.");
          if (entry.walletRevision <= (store.getState().party.bag?.walletRevision ?? -1))
            merged.set(entry.rewardId, merged.get(entry.rewardId) ?? entry);
        }
        latestItemSquareRewards = [...merged.values()].sort((a, b) => b.walletRevision - a.walletRevision).slice(0, 30);
        setItemSquareRewards(latestItemSquareRewards);
      }
      setWallet(latestWallet);
      setSynced(true);
      setError("");
      setShopSyncBlocked(
        !!store.getState().party.shopLock ||
          latestPurchases.some(
            (entry) => entry.kind === "gift" && entry.status === "pending",
          ) ||
          latestAdjustments.some((entry) => entry.status === "pending"),
      );
      setResetSyncBlocked(
        !!store.getState().party.resetLock ||
          latestResets.some((reset) => reset.status === "pending"),
      );
      setItemUseSyncBlocked(
        !!store.getState().party.itemUseLock ||
          latestUses.some((use) => use.status === "pending"),
      );
      schedulePresence();
      for (const purchase of pending) {
        if (
          purchase.clientId !== id ||
          purchase.walletRevision > latestWallet.revision
        )
          continue;
        const response = await emit("shop:applied", {
          purchaseId: purchase.purchaseId,
          revision: purchase.walletRevision,
        });
        // Append instead of awaiting our own reconciliation queue.
        void receive(response);
      }
    }
    function receive(
      next: ShopState,
      proof?: { abortUnlockRequestId?: string },
    ): Promise<void> {
      if (!current()) return Promise.resolve();
      if (!validState(next)) {
        setError("La Tienda envió datos incompatibles.");
        setSynced(false);
        return Promise.resolve();
      }
      if (next.resetStarterItemsVersion === 1) resetStarterItemsVersion = 1;
      if (next.itemSquareRewardsVersion === 1) {
        itemSquareRewardsVersion = 1;
        setItemSquareRewardsVersion(1);
      }
      if ((next.releaseRewardsVersion === 1 || next.releaseRewardsVersion === 2) && next.releaseRewardsVersion >= (releaseRewardsVersion ?? 0))
        releaseRewardsVersion = next.releaseRewardsVersion;
      const operation = reconciliation
        .catch(() => {})
        .then(() => reconcile(next, proof));
      reconciliation = operation.catch((reason) => {
        if (current()) {
          applied = false;
          setSynced(false);
          setError(message(reason));
          setShopSyncBlocked(
            !!store.getState().party.shopLock ||
              latestPurchases.some(
                (entry) => entry.kind === "gift" && entry.status === "pending",
              ) ||
              latestAdjustments.some((entry) => entry.status === "pending"),
          );
          setResetSyncBlocked(
            !!store.getState().party.resetLock ||
              latestResets.some((reset) => reset.status === "pending"),
          );
          setItemUseSyncBlocked(
            !!store.getState().party.itemUseLock ||
              latestUses.some((use) => use.status === "pending"),
          );
          setCenterSyncBlocked(
            !!store.getState().party.centerLock ||
              latestCenterHeals.some((entry) => entry.status === "pending"),
          );
        }
      });
      return operation;
    }
    queueState.current = receive;
    claimItemSquareGiftRef.current = async (intent) => {
      if (!current() || actor.role !== "player" || !socket.connected || !applied)
        throw new Error("Conecta y sincroniza tu Bag antes de recibir el regalo.");
      if (itemSquareRewardsVersion !== 1)
        throw new Error("El servidor necesita actualizarse para entregar regalos de casilla.");
      if (!validItemSquareGiftIntent(intent)) throw new Error("La solicitud de regalo no es válida.");
      // Synced local state can precede the debounced presence update at Nest.
      // Publish the latest real guards and await its ACK before a first claim;
      // a receipt replay is still accepted by Nest even when ready is false.
      await reportPresence(true);
      if (!current() || !socket.connected || !applied)
        throw new Error("Conecta y sincroniza tu Bag antes de recibir el regalo.");
      if (itemSquareRewardsVersion !== 1)
        throw new Error("El servidor necesita actualizarse para entregar regalos de casilla.");
      const response = await emit("shop:item-gift-claim", intent);
      await receive(response);
      if (!current()) throw new Error("La cuenta cambió al recibir el regalo.");
      const receipt = response.itemSquareReward ?? response.itemSquareRewards?.find((entry) =>
        matchingItemSquareReward(intent, entry, actor.id));
      if (!receipt || !matchingItemSquareReward(intent, receipt, actor.id))
        throw new Error("El servidor no confirmó el regalo de este turno.");
      const bag = store.getState().party.bag;
      if (bag?.walletUserId !== actor.id || (bag.walletRevision ?? -1) < receipt.walletRevision)
        throw new Error("Falta guardar la Bag del regalo. Reintenta para recuperar el mismo resultado.");
      return receipt;
    };
    let consumptionFlush: Promise<void> | null = null;
    let consumptionTimer: number | undefined;
    function flushConsumption(): Promise<void> {
      if (consumptionFlush) return consumptionFlush;
      if (
        !current() ||
        actor.role !== "player" ||
        !socket.connected ||
        !consumptionPresenceReported
      )
        return Promise.resolve();
      const operation = (async () => {
        while (current() && socket.connected) {
          const outbox = store.getState().party.localItemOutbox;
          if (!outbox?.operations.length || outbox.clientId !== id) return;
          const response = await emit("shop:consume-batch", {
            clientId: id,
            operations: outbox.operations.slice(0, 100),
          });
          await receive(response);
          if (current()) setLocalItemSyncError("");
          const remaining = store.getState().party.localItemOutbox;
          if (
            remaining?.operations[0]?.sequence === outbox.operations[0].sequence
          )
            throw new Error(
              "El servidor no confirmó la sincronización de los objetos utilizados.",
            );
        }
      })();
      consumptionFlush = operation;
      void operation
        .catch((reason) => {
          if (current()) setLocalItemSyncError(message(reason));
        })
        .finally(() => {
          if (consumptionFlush === operation) consumptionFlush = null;
          if (
            current() &&
            socket.connected &&
            pendingLocalItemOperations(store.getState().party).length
          )
            consumptionTimer = window.setTimeout(() => {
              void flushConsumption().catch(() => {});
            }, 2000);
        });
      return operation;
    }
    flushConsumptionRef.current = flushConsumption;
    let rewardFlush: Promise<void> | null = null;
    let rewardTimer: number | undefined;
    function flushRewards(): Promise<void> {
      if (rewardFlush) return rewardFlush;
      if (
        !current() ||
        actor.role !== "player" ||
        !socket.connected ||
        !applied
      )
        return Promise.resolve();
      const operation = (async () => {
        while (current() && socket.connected) {
          const claims = store.getState().party.localRewardOutbox ?? [];
          const releases = store.getState().party.pokemonReleaseOutbox ?? [];
          const releaseBatch = (releaseRewardsVersion === 2 ? releases : releases.filter((entry) => entry.level === undefined)).slice(0, 100);
          if (!claims.length && !releases.length) return;
          if (!claims.length && (!releaseRewardsVersion || !releaseBatch.length))
            throw new Error("Actualiza el servidor para recuperar los Pokedollars de la liberación pendiente.");
          const response = claims.length
            ? await emit("shop:reward-claim", { rewards: claims.slice(0, 100) })
            : await emit("shop:release-claim", { releases: releaseBatch });
          await receive(response);
          if (current()) setRewardSyncError("");
          if (
            claims.length ? store
              .getState()
              .party.localRewardOutbox?.some(
                (entry) => entry.encounterId === claims[0].encounterId,
              ) : store.getState().party.pokemonReleaseOutbox?.some((entry) =>
                entry.captureId === releaseBatch[0].captureId && entry.epoch === releaseBatch[0].epoch)
          )
            throw new Error(
              "El servidor no confirmó los Pokedollars de la recompensa pendiente.",
            );
        }
      })();
      rewardFlush = operation;
      void operation
        .catch((reason) => {
          if (current()) setRewardSyncError(message(reason));
        })
        .finally(() => {
          if (rewardFlush === operation) rewardFlush = null;
          if (
            current() &&
            socket.connected &&
            (store.getState().party.localRewardOutbox?.length || store.getState().party.pokemonReleaseOutbox?.length)
          )
            rewardTimer = window.setTimeout(() => {
              rewardTimer = undefined;
              void flushRewards().catch(() => {});
            }, 2000);
        });
      return operation;
    }
    releasePokemonRef.current = async (captureId) => {
      const canRelease = () => current() && actor.role === "player" && socket.connected && applied &&
        releaseRewardsVersion === 2 && !resetStarting && !itemStarting && !mutation.current;
      if (!canRelease()) throw new Error("Conecta y sincroniza con la versión actual del servidor antes de liberar un Pokémon.");
      const amount = await commitPokemonRelease(actor.id, captureId, canRelease);
      if (current()) {
        schedulePresence();
        void flushRewards().catch(() => {});
      }
      return amount;
    };
    let recoveringGift: Promise<void> | null = null;
    recoverGiftRef.current = () => {
      if (recoveringGift) return recoveringGift;
      const lock = store.getState().party.shopLock;
      if (
        actor.role !== "player" ||
        !current() ||
        !socket.connected ||
        lock?.operation !== "gift" ||
        lock.userId !== actor.id ||
        lock.clientId !== id ||
        latestPurchases.some(
          (entry) =>
            entry.kind === "gift" &&
            entry.adminUserId === lock.adminUserId &&
            entry.userId === lock.userId &&
            entry.clientId === lock.clientId &&
            entry.requestId === lock.requestId,
        )
      )
        return Promise.resolve();
      const operation = (async () => {
        const response = await emit("shop:gift-cancel", {
          requestId: lock.requestId,
          adminUserId: lock.adminUserId,
          playerUserId: lock.userId,
          clientId: lock.clientId,
          itemId: lock.itemId,
          quantity: lock.quantity,
          expectedWalletRevision: lock.expectedWalletRevision,
        });
        await receive(response);
      })();
      recoveringGift = operation;
      void operation
        .finally(() => {
          if (recoveringGift === operation) recoveringGift = null;
        })
        .catch(() => {});
      return operation;
    };
    async function sendResetIntent() {
      const lock = store.getState().party.resetLock;
      if (!lock) return;
      if (
        !current() ||
        !socket.connected ||
        actor.role !== "player" ||
        lock.userId !== actor.id ||
        lock.clientId !== id
      )
        throw new Error(
          "Reconecta el navegador original para recuperar el reinicio de la partida.",
        );
      const payload = {
        requestId: lock.requestId,
        expectedWalletRevision: lock.expectedWalletRevision,
        ...(lock.starterItemsVersion !== undefined
          ? { starterItemsVersion: lock.starterItemsVersion }
          : {}),
      };
      let response: Extract<ShopAck, { ok: true }>;
      let rejected: unknown;
      try {
        response = await emit("shop:reset", payload);
      } catch (reason) {
        if (
          !(reason instanceof ShopResponseError) ||
          !current() ||
          !socket.connected
        )
          throw reason;
        // Persist a cancellation tombstone before releasing local consent. A
        // delayed copy of this request can then never reset a later game.
        rejected = reason;
        response = await emit("shop:reset-cancel", payload);
      }
      await receive(response);
      if (!current()) throw new Error("La sesión cambió durante el reinicio.");
      const receipt =
        response.reset ??
        response.resets?.find((entry) => entry.requestId === lock.requestId);
      if (store.getState().party.resetLock)
        throw new Error(
          "El reinicio sigue pendiente. Recupera la conexión en este navegador.",
        );
      if (receipt?.status === "cancelled")
        throw (
          rejected ??
          new Error("El reinicio se canceló; tu partida anterior se conserva.")
        );
    }
    function recoverReset(): Promise<void> {
      if (actor.role !== "player" || !store.getState().party.resetLock)
        return Promise.resolve();
      if (resetRecovery) return resetRecovery;
      setRestarting(true);
      const operation = sendResetIntent();
      resetRecovery = operation;
      void operation
        .catch((reason) => {
          if (current()) setError(message(reason));
        })
        .finally(() => {
          if (resetRecovery === operation) resetRecovery = null;
          if (current()) setRestarting(false);
        });
      return operation;
    }
    recoverResetRef.current = recoverReset;
    restartRef.current = async () => {
      if (resetStarting || resetRecovery)
        throw new Error("Espera la confirmación del reinicio anterior.");
      if (!current() || !socket.connected || !applied || !latestWallet)
        throw new Error(
          "Conecta y sincroniza tus Pokedollars antes de reiniciar la partida.",
        );
      if (actor.role !== "player")
        throw new Error("Sólo un jugador puede reiniciar su partida.");
      if (resetStarterItemsVersion !== 1)
        throw new Error(
          "Actualiza el servicio de Tienda antes de reiniciar con las 6 Poké Balls iniciales.",
        );
      if (
        isLocalPartyMutationBlocked(store.getState().party) ||
        localBattleActive(store.getState().party)
      )
        throw new Error(
          "Termina la batalla o compra pendiente antes de reiniciar la partida.",
        );
      resetStarting = true;
      setRestarting(true);
      setError("");
      setResetSyncBlocked(true);
      try {
        await prepareGameReset(
          actor.id,
          id,
          crypto.randomUUID(),
          latestWallet.revision,
        );
        if (!current() || !socket.connected)
          throw new Error(
            "La conexión cambió; recupera el reinicio desde este navegador.",
          );
        await recoverReset();
      } catch (reason) {
        if (current()) setError(message(reason));
        throw reason;
      } finally {
        resetStarting = false;
        if (current()) {
          setRestarting(false);
          setResetSyncBlocked(
            !!store.getState().party.resetLock ||
              latestResets.some((reset) => reset.status === "pending"),
          );
        }
      }
    };
    async function sendItemIntent() {
      const lock = store.getState().party.itemUseLock;
      if (!lock) return;
      if (
        !current() ||
        !socket.connected ||
        actor.role !== "player" ||
        lock.userId !== actor.id ||
        lock.clientId !== id
      )
        throw new Error(
          "Reconecta el navegador original para recuperar el uso del objeto.",
        );
      const payload = {
        requestId: lock.requestId,
        captureId: lock.captureId,
        ...(lock.itemId === undefined ? {} : { itemId: lock.itemId }),
        ...(lock.moveId === undefined ? {} : { moveId: lock.moveId }),
        ...(lock.captureRevision === undefined
          ? {}
          : { expectedCaptureRevision: lock.captureRevision }),
        context: lock.context,
        planHash: lock.planHash,
        expectedWalletRevision: lock.expectedWalletRevision,
      };
      let response: Extract<ShopAck, { ok: true }>;
      let rejected: unknown;
      try {
        response = await emit("shop:use", payload);
      } catch (reason) {
        if (
          !(reason instanceof ShopResponseError) ||
          !current() ||
          !socket.connected
        )
          throw reason;
        rejected = reason;
        response = await emit("shop:use-cancel", payload);
      }
      await receive(response);
      if (!current())
        throw new Error("La sesión cambió durante el uso del objeto.");
      const receipt =
        response.use ??
        response.uses?.find((entry) => entry.requestId === lock.requestId);
      if (store.getState().party.itemUseLock)
        throw new Error(
          "El uso del objeto sigue pendiente. Recupera la operación desde este navegador.",
        );
      if (receipt?.status === "cancelled")
        throw (
          rejected ??
          new Error(
            "El uso del objeto se canceló; tu inventario y Pokémon se conservan.",
          )
        );
    }
    function recoverItemUse(): Promise<void> {
      if (actor.role !== "player" || !store.getState().party.itemUseLock)
        return Promise.resolve();
      if (itemRecovery) return itemRecovery;
      setUsingItem(true);
      const operation = sendItemIntent();
      itemRecovery = operation;
      void operation
        .catch((reason) => {
          if (current()) setError(message(reason));
        })
        .finally(() => {
          if (itemRecovery === operation) itemRecovery = null;
          if (current()) setUsingItem(false);
        });
      return operation;
    }
    recoverItemUseRef.current = recoverItemUse;
    recoverCenterRef.current = () => {
      if (actor.role !== "player" || !store.getState().party.centerLock)
        return Promise.resolve();
      if (centerRecovery) return centerRecovery;
      const operation = (async () => {
        const lock = store.getState().party.centerLock;
        if (!lock) return;
        if (
          !current() ||
          !socket.connected ||
          lock.userId !== actor.id ||
          lock.clientId !== id
        )
          throw new Error(
            "Reconecta el navegador original para recuperar Poké Center.",
          );
        setRecoveringCenter(true);
        const state = await emit("shop:sync", {
          centerRequestId: lock.requestId,
        });
        await receive(state);
        if (!current()) return;
        const remaining = store.getState().party.centerLock;
        if (!remaining || remaining.requestId !== lock.requestId) return;
        const receipt =
          state.centerHeal ??
          state.centerHeals?.find(
            (entry) => entry.requestId === lock.requestId,
          );
        if (!receipt && !remaining.applied) {
          // A serialized read cannot prove that a delayed request will never
          // arrive; persist a cancellation tombstone before releasing PREPARE.
          await receive(
            await emit("shop:center-cancel", centerCancelPayload(remaining)),
          );
        }
        if (
          store.getState().party.centerLock &&
          !centerAcknowledgements.has(lock.requestId)
        )
          throw new Error(
            "La recuperación sigue pendiente. Reintenta o cancélala para continuar.",
          );
      })();
      centerRecovery = operation;
      void operation
        .catch((reason) => {
          if (current()) setError(message(reason));
        })
        .finally(() => {
          if (centerRecovery === operation) centerRecovery = null;
          if (current()) setRecoveringCenter(false);
        });
      return operation;
    };
    useItemRef.current = async (
      itemId,
      captureId,
      moveId,
      learning,
      captureQuote,
      throwHit,
    ) => {
      if (itemStarting || itemRecovery)
        throw new Error("Espera a que termine el uso del objeto anterior.");
      if (!current() || actor.role !== "player")
        throw new Error(
          "Conecta y sincroniza tu inventario antes de usar un objeto.",
        );
      if (isLocalPartyMutationBlocked(store.getState().party))
        throw new Error(
          "Termina la batalla reservada o la operación pendiente antes de usar un objeto.",
        );
      if ((store.getState().party.bag?.items?.[itemId] ?? 0) < 1)
        throw new Error("No tienes existencias de este objeto en tu Bag.");
      itemStarting = true;
      setUsingItem(true);
      setError("");
      try {
        // Load before the storage transaction. The resulting effects are planned
        // once against its latest state and persisted before any server debit.
        const planner = await import("@/lib/fullRestorePlan");
        const ball = (BALL_ITEM_IDS as readonly string[]).includes(itemId);
        if (itemId !== "tm" && itemId !== "rare-candy")
          await planner.loadFullRestoreEngine();
        const capturePlanner = ball
          ? await import("@/lib/shop/ballCapture")
          : null;
        if (ball) await import("@/lib/captureTurn");
        const captureCatalog = ball ? catalogRef.current : null;
        const captureSettings: CaptureSettings | undefined = captureCatalog
          ? {
              captureDifficulty: captureCatalog.captureDifficulty ?? 0,
              captureRevision: captureCatalog.revision,
            }
          : store.getState().party.captureSettings;
        const requestId = crypto.randomUUID();
        const resultCaptureId = ball ? crypto.randomUUID() : "";
        const seed: [number, number, number, number] = ball
          ? (Array.from(crypto.getRandomValues(new Uint16Array(4))) as [
              number,
              number,
              number,
              number,
            ])
          : [0, 0, 0, 0];
        if (!current())
          throw new Error("La conexión cambió antes de preparar el objeto.");
        await commitLocalItemUse({
          userId: actor.id,
          clientId: id,
          operationId: requestId,
          itemId,
          captureId,
          ...(moveId !== undefined ? { moveId } : {}),
          plan: (party) => {
            if (ball && capturePlanner) {
              return capturePlanner.prepareAutomaticBallCaptureParty(
                party,
                captureId,
                itemId as BallItemId,
                { userId: actor.id, clientId: id, requestId },
                seed,
                resultCaptureId,
                captureQuote,
                captureSettings,
                undefined,
                throwHit,
              );
            }
            if (itemId === "rare-candy")
              return planner.prepareRareCandyParty(party, captureId);
            if (itemId === "tm") {
              if (!learning || learning.move.id !== moveId)
                throw new Error(
                  "Selecciona un movimiento compatible antes de usar una TM.",
                );
              return planner.prepareTmParty(
                party,
                captureId,
                learning.move,
                learning.replaceMoveId,
              );
            }
            return planner.preparePartyItem(
              party,
              captureId,
              itemId as ConsumableItemId,
              moveId,
            );
          },
        });
        void flushConsumption().catch(() => {});
      } catch (reason) {
        if (current()) setError(message(reason));
        throw reason;
      } finally {
        itemStarting = false;
        if (current()) {
          setUsingItem(false);
          setItemUseSyncBlocked(
            !!store.getState().party.itemUseLock ||
              latestUses.some((use) => use.status === "pending"),
          );
        }
      }
    };
    socket.on(
      "shop:center-snapshot",
      (
        request: { playerUserId?: unknown; clientId?: unknown },
        acknowledge: (value: unknown) => void,
      ) => {
        const operation = reconciliation
          .catch(() => {})
          .then(async () => {
            if (
              !current() ||
              !applied ||
              actor.role !== "player" ||
              request?.playerUserId !== actor.id ||
              request?.clientId !== id ||
              isLocalPartyMutationBlocked(store.getState().party)
            )
              throw new Error(
                "El jugador debe estar conectado y fuera de otra operación.",
              );
            const preview = await previewCenterParty(actor.id, id);
            if (!current() || !socket.connected)
              throw new Error("La conexión cambió al leer el equipo.");
            acknowledge({ ok: true, preview });
          });
        reconciliation = operation.catch((reason) =>
          acknowledge({
            ok: false,
            error: { code: "PLAYER_NOT_READY", message: message(reason) },
          }),
        );
      },
    );
    socket.on(
      "shop:center-prepare",
      (request: CenterPrepare, acknowledge: (value: unknown) => void) => {
        const operation = reconciliation
          .catch(() => {})
          .then(async () => {
            if (
              !current() ||
              !applied ||
              actor.role !== "player" ||
              request?.playerUserId !== actor.id ||
              request?.clientId !== id
            )
              throw new Error(
                "La recuperación no pertenece a esta instancia del jugador.",
              );
            const existing = store.getState().party.centerLock;
            if (
              !existing &&
              isLocalPartyMutationBlocked(store.getState().party)
            )
              throw new Error(
                "Termina la operación pendiente antes de recuperar el equipo.",
              );
            setCenterSyncBlocked(true);
            const lock = await prepareCenterHealing(request, id);
            if (!current() || !socket.connected)
              throw new Error(
                "La conexión cambió antes de confirmar la recuperación.",
              );
            acknowledge({
              ok: true,
              operation: "center-heal",
              planHash: lock.planHash,
              partyHash: lock.partyHash,
              partyRevision: lock.partyRevision,
            });
            void sync().catch((reason) => {
              if (current()) setError(message(reason));
            });
          });
        reconciliation = operation.catch((reason) => {
          if (current()) {
            setCenterSyncBlocked(
              !!store.getState().party.centerLock ||
                latestCenterHeals.some((entry) => entry.status === "pending"),
            );
            setError(message(reason));
          }
          acknowledge({
            ok: false,
            error: { code: "PLAYER_NOT_READY", message: message(reason) },
          });
        });
      },
    );
    socket.on("shop:state", (next: ShopState) => {
      void receive(next).catch(() => {});
    });
    socket.on(
      "shop:prepare",
      (
        request: {
          requestId?: unknown;
          playerUserId?: unknown;
          clientId?: unknown;
          expectedWalletRevision?: unknown;
          operation?: "balance-adjustment" | "gift";
          adminUserId?: unknown;
          itemId?: unknown;
          quantity?: unknown;
        },
        acknowledge: (response: unknown) => void,
      ) => {
        if (
          !current() ||
          actor.role !== "player" ||
          !request ||
          request.playerUserId !== actor.id ||
          request.clientId !== id ||
          typeof request.requestId !== "string" ||
          !/^[\w.:-]{1,128}$/.test(request.requestId) ||
          !Number.isSafeInteger(request.expectedWalletRevision) ||
          Number(request.expectedWalletRevision) < 0 ||
          (request.operation !== undefined &&
            request.operation !== "balance-adjustment" &&
            request.operation !== "gift") ||
          (request.operation === "gift" &&
            (!Number.isSafeInteger(request.adminUserId) ||
              Number(request.adminUserId) < 1 ||
              typeof request.itemId !== "string" ||
              !SHOP_ITEM_IDS.includes(request.itemId as ShopItemId) ||
              !Number.isSafeInteger(request.quantity) ||
              Number(request.quantity) < 1 ||
              Number(request.quantity) > 99))
        ) {
          acknowledge({
            ok: false,
            error: {
              code: "INVALID_PREPARE",
              message: "La compra no pertenece a esta instancia del jugador.",
            },
          });
          return;
        }
        setShopSyncBlocked(true);
        const prepare = reconciliation
          .catch(() => {})
          .then(async () => {
            if (!current() || !applied)
              throw new Error("Recupera el saldo antes de comprar.");
            const revision = await prepareShopParty(
              actor.id,
              id,
              request.requestId as string,
              request.expectedWalletRevision as number,
              request.operation,
              request.operation === "gift"
                ? ({
                    adminUserId: request.adminUserId,
                    itemId: request.itemId,
                    quantity: request.quantity,
                  } as GiftPrepare)
                : undefined,
            );
            if (!current() || !socket.connected)
              throw new Error("La conexión cambió durante la compra.");
            acknowledge({
              ok: true,
              revision,
              ...(request.operation ? { operation: request.operation } : {}),
            });
            // Do not await: sync reconciliation runs after this prepare and
            // its server read waits for purchase completion or cancellation.
            void sync().catch((reason) => {
              if (current()) setError(message(reason));
            });
          });
        reconciliation = prepare.catch((reason) => {
          if (current()) {
            setShopSyncBlocked(
              !!store.getState().party.shopLock ||
                latestPurchases.some(
                  (entry) =>
                    entry.kind === "gift" && entry.status === "pending",
                ) ||
                latestAdjustments.some((entry) => entry.status === "pending"),
            );
            setError(message(reason));
          }
          acknowledge({
            ok: false,
            error: { code: "PLAYER_NOT_READY", message: message(reason) },
          });
        });
      },
    );
    socket.on("shop:error", (detail: { code?: string; message?: string }) => {
      if (!current()) return;
      setError(detail?.message ?? "No se pudo recuperar la Tienda.");
      if (detail?.code && SESSION_ERRORS.has(detail.code))
        void expiryRef.current(capturedToken);
    });
    socket.on("connect", () => {
      if (!current()) return;
      applied = false;
      resetStarterItemsVersion = undefined;
      releaseRewardsVersion = undefined;
      itemSquareRewardsVersion = undefined;
      setItemSquareRewardsVersion(undefined);
      consumptionPresenceReported = false;
      setConnected(true);
      setSynced(false);
      presenceKey = "";
      void sync().catch((reason) => {
        if (current()) setError(message(reason));
      });
    });
    socket.on("disconnect", () => {
      if (!current()) return;
      applied = false;
      resetStarterItemsVersion = undefined;
      releaseRewardsVersion = undefined;
      setConnected(false);
      setSynced(false);
      presenceKey = "";
    });
    socket.on(
      "connect_error",
      (reason: Error & { data?: { code?: string } }) => {
        if (!current()) return;
        setConnected(false);
        setSynced(false);
        setError(message(reason));
        if (reason.data?.code && SESSION_ERRORS.has(reason.data.code))
          void expiryRef.current(capturedToken);
      },
    );
    const unsubscribe = store.subscribe(() => {
      schedulePresence();
      if (!consumptionFlush) void flushConsumption().catch(() => {});
      if (!rewardFlush && rewardTimer === undefined)
        void flushRewards().catch(() => {});
    });
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === accountStorageKey(actor.id) &&
        current() &&
        latestWallet
      )
        void receive({
          wallet: latestWallet,
        }).catch(() => {});
    };
    window.addEventListener("storage", onStorage);
    setShopSyncBlocked(
      !!store.getState().party.shopLock ||
        latestPurchases.some(
          (entry) => entry.kind === "gift" && entry.status === "pending",
        ) ||
        latestAdjustments.some((entry) => entry.status === "pending"),
    );
    setResetSyncBlocked(!!store.getState().party.resetLock);
    setItemUseSyncBlocked(!!store.getState().party.itemUseLock);
    setCenterSyncBlocked(!!store.getState().party.centerLock);
    socket.connect();
    return () => {
      unsubscribe();
      window.removeEventListener("storage", onStorage);
      if (presenceTimer !== undefined) window.clearTimeout(presenceTimer);
      if (consumptionTimer !== undefined) window.clearTimeout(consumptionTimer);
      if (rewardTimer !== undefined) window.clearTimeout(rewardTimer);
      socket.removeAllListeners();
      socket.disconnect();
      if (socketRef.current === socket) {
        socketRef.current = null;
        queueState.current = async () => {};
        recoverResetRef.current = async () => {};
        restartRef.current = async () => {
          throw new Error("Inicia sesión para reiniciar la partida.");
        };
        releasePokemonRef.current = async () => { throw new Error("Inicia sesión para liberar un Pokémon."); };
        claimItemSquareGiftRef.current = async () => { throw new Error("Conecta tu cuenta para recibir el regalo."); };
        recoverItemUseRef.current = async () => {};
        recoverCenterRef.current = async () => {};
        recoverGiftRef.current = async () => {};
        flushConsumptionRef.current = async () => {};
        useItemRef.current = async () => {
          throw new Error("Inicia sesión para usar un objeto.");
        };
      }
      setShopSyncBlocked(false);
      setResetSyncBlocked(false);
      setItemUseSyncBlocked(false);
      setCenterSyncBlocked(false);
    };
  }, [user?.id, user?.role, sync, emit]);

  const purchase = async (
    player: ShopPlayer,
    itemId: ShopItemId,
    quantity: number,
    expectedRevision = player.wallet?.revision,
    requestId: string = crypto.randomUUID(),
    expectedCatalogRevision = catalogRef.current?.revision,
  ): Promise<ShopPurchase | null> => {
    if (ownerRef.current?.role !== "admin")
      throw new Error("Sólo el administrador puede confirmar compras.");
    if (mutation.current)
      throw new Error("Espera la confirmación de la compra anterior.");
    mutation.current = true;
    setBusy(true);
    setError("");
    try {
      if (expectedCatalogRevision === undefined)
        throw new Error("Recupera los precios antes de confirmar la compra.");
      const response = await emit("shop:purchase", {
        requestId,
        playerUserId: player.user.id,
        clientId: player.clientId,
        itemId,
        quantity,
        expectedWalletRevision: expectedRevision,
        expectedCatalogRevision,
      });
      await queueState.current(response);
      return (
        response.purchase ??
        response.purchases?.find((entry) => entry.requestId === requestId) ??
        null
      );
    } catch (reason) {
      setError(message(reason));
      throw reason;
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  };
  async function adminMutation(
    event: string,
    payload: unknown,
  ): Promise<Extract<ShopAck, { ok: true }>> {
    if (ownerRef.current?.role !== "admin")
      throw new Error("Esta operación requiere una cuenta administradora.");
    if (mutation.current)
      throw new Error("Espera a que termine la operación anterior.");
    mutation.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await emit(event, payload);
      await queueState.current(response);
      return response;
    } catch (reason) {
      setError(message(reason));
      throw reason;
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }
  async function giftItems(
    player: ShopPlayer,
    itemId: ShopItemId,
    quantity: number,
    requestId: string = crypto.randomUUID(),
  ): Promise<ShopPurchase> {
    if (player.supportsItemGifts !== true)
      throw new Error(
        "El jugador debe actualizar la app para recibir regalos.",
      );
    if (
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > 99 ||
      !SHOP_ITEM_IDS.includes(itemId)
    )
      throw new Error("Elige entre 1 y 99 objetos para el regalo.");
    const response = await adminMutation("shop:gift", {
      requestId,
      playerUserId: player.user.id,
      clientId: player.clientId,
      itemId,
      quantity,
      expectedWalletRevision: player.wallet?.revision,
    });
    const receipt =
      response.purchase ??
      response.purchases?.find((entry) => entry.requestId === requestId);
    if (!receipt || receipt.kind !== "gift" || receipt.requestId !== requestId)
      throw new Error("No se recibió la confirmación del regalo.");
    return receipt;
  }
  async function setPrice(
    itemId: ShopItemId,
    price: number,
    expectedCatalogRevision: number,
    requestId: string = crypto.randomUUID(),
  ): Promise<ShopCatalog> {
    const response = await adminMutation("shop:price-set", {
      requestId,
      itemId,
      price,
      expectedCatalogRevision,
    });
    if (!response.catalog)
      throw new Error("No se recibió el catálogo actualizado.");
    return response.catalog;
  }
  async function setCaptureDifficulty(
    modifier: number,
    expectedCatalogRevision: number,
    requestId: string = crypto.randomUUID(),
  ): Promise<ShopCatalog> {
    const response = await adminMutation("shop:capture-difficulty-set", {
      requestId,
      modifier,
      expectedCatalogRevision,
    });
    if (!response.catalog)
      throw new Error("No se recibió la dificultad de captura actualizada.");
    return response.catalog;
  }
  async function setOpponentAutomation(
    enabled: boolean,
    expectedCatalogRevision: number,
    requestId: string = crypto.randomUUID(),
  ): Promise<ShopCatalog> {
    const response = await adminMutation("shop:opponent-automation-set", {
      requestId,
      enabled,
      expectedCatalogRevision,
    });
    if (!response.catalog)
      throw new Error("No se recibió el control de rivales actualizado.");
    return response.catalog;
  }
  async function adjustBalance(
    player: ShopPlayer,
    delta: number,
    expectedWalletRevision = player.wallet?.revision,
    requestId: string = crypto.randomUUID(),
  ): Promise<BalanceAdjustment | null> {
    const response = await adminMutation("shop:balance-adjust", {
      requestId,
      playerUserId: player.user.id,
      clientId: player.clientId,
      delta,
      expectedWalletRevision,
    });
    return (
      response.adjustment ??
      response.adjustments?.find((entry) => entry.requestId === requestId) ??
      null
    );
  }
  async function abortBalance(
    adjustmentId: string,
  ): Promise<BalanceAdjustment> {
    if (mutation.current)
      throw new Error("Espera a que termine la operación anterior.");
    mutation.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await emit("shop:balance-abort", { adjustmentId });
      await queueState.current(response);
      if (!response.adjustment)
        throw new Error("No se recibió el resultado de la cancelación.");
      return response.adjustment;
    } catch (reason) {
      setError(message(reason));
      throw reason;
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }
  async function previewCenter(player: ShopPlayer): Promise<CenterPreview> {
    const response = await adminMutation("shop:center-preview", {
      playerUserId: player.user.id,
      clientId: player.clientId,
    });
    if (!response.centerPreview)
      throw new Error("No se recibió el equipo del jugador.");
    return response.centerPreview;
  }
  async function healCenter(
    player: ShopPlayer,
    preview: CenterPreview,
    captureIds: string[],
    requestId: string = crypto.randomUUID(),
  ): Promise<CenterHeal | null> {
    if (
      preview.userId !== player.user.id ||
      preview.clientId !== player.clientId
    )
      throw new Error("Carga el equipo del jugador seleccionado.");
    const response = await adminMutation("shop:center-heal", {
      requestId,
      playerUserId: player.user.id,
      clientId: player.clientId,
      partyHash: preview.partyHash,
      partyRevision: preview.partyRevision,
      captureIds,
    });
    return (
      response.centerHeal ??
      response.centerHeals?.find((entry) => entry.requestId === requestId) ??
      null
    );
  }
  async function cancelCenter(
    receipt: Pick<CenterHeal, "requestId" | "userId" | "clientId">,
  ): Promise<CenterHeal> {
    if (mutation.current)
      throw new Error("Espera a que termine la operación anterior.");
    mutation.current = true;
    setBusy(true);
    setError("");
    try {
      const lock = store.getState().party.centerLock;
      const payload =
        ownerRef.current?.role === "player" &&
        lock?.requestId === receipt.requestId &&
        lock.userId === receipt.userId &&
        lock.clientId === receipt.clientId
          ? centerCancelPayload(lock)
          : {
              requestId: receipt.requestId,
              playerUserId: receipt.userId,
              clientId: receipt.clientId,
            };
      const response = await emit("shop:center-cancel", payload);
      await queueState.current(response);
      if (!response.centerHeal)
        throw new Error(
          "No se recibió la confirmación de cancelación de Poké Center.",
        );
      return response.centerHeal;
    } catch (reason) {
      setError(message(reason));
      throw reason;
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  }
  return (
    <ShopContext.Provider
      value={{
        user,
        clientId,
        connected,
        synced,
        players,
        wallet,
        itemSquareRewardsVersion,
        itemSquareRewards,
        claimItemSquareGift,
        purchases,
        catalog,
        adjustments,
        setPrice,
        setCaptureDifficulty,
        setOpponentAutomation,
        adjustBalance,
        abortBalance,
        centerHeals,
        previewCenter,
        healCenter,
        cancelCenter,
        recoverCenter: sync,
        recoveringCenter,
        resets,
        restarting,
        uses,
        usingItem,
        error,
        busy,
        localItemsReady:
          !!clientId &&
          partyState.bag?.consumptionAck?.clientId === clientId &&
          partyState.bag?.walletUserId === user?.id,
        localItemPendingCount: pendingLocalItemOperations(partyState).length,
        localItemSyncError,
        rewardPendingCount: (partyState.localRewardOutbox?.length ?? 0) + (partyState.pokemonReleaseOutbox?.length ?? 0),
        rewardSyncError,
        localItemConflicts: partyState.localItemConflicts ?? [],
        dismissLocalItemConflicts: async () => {
          const id = ownerRef.current?.id;
          if (!id) return;
          await transactPvpParty(id, async (party) => ({
            party: party.localItemConflicts?.length
              ? { ...party, localItemConflicts: [] }
              : party,
            value: undefined,
          }));
        },
        sync,
        restartGame,
        releasePokemon,
        useFullRestore,
        useRareCandy,
        throwBall,
        useTm,
        useItem,
        purchase,
        giftItems,
      }}
    >
      {children}
    </ShopContext.Provider>
  );
}
