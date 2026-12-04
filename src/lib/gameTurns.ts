import type { ActivityEntry } from "@/types/activity";

export const GAME_TURN_OPTIONS = [
  { id: "wild", label: "Encuentro salvaje" },
  { id: "trainer", label: "Encuentro trainer" },
  { id: "item", label: "Obtuve item" },
  { id: "gym", label: "Gym lider" },
  { id: "center", label: "Poke Center" },
  { id: "shop", label: "Poke Shop" },
  { id: "none", label: "Ninguna acción" },
] as const;

export type GameTurnAction = (typeof GAME_TURN_OPTIONS)[number]["id"];
export type GameTurnEntry = {
  id: string;
  number: number;
  actions: GameTurnAction[];
  occurredAt: string;
};
export type GameTurnsState = {
  version: 1;
  userId: number;
  gameId: string;
  turn: number;
  draft: GameTurnAction[];
  history: GameTurnEntry[];
  rewardEpoch?: number;
};
export type GameTurnReference = Pick<GameTurnsState, "gameId" | "turn">;
export const GAME_TURNS_EVENT = "pokemon-player-turns-updated";

const actionIds = new Set<string>(GAME_TURN_OPTIONS.map((option) => option.id));
const queues = new Map<number, Promise<unknown>>();
const integer = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const id = () => crypto.randomUUID();

export function gameTurnsStorageKey(userId: number): string {
  if (!integer(userId) || userId === 0)
    throw new Error("La cuenta del registro de turnos no es válida.");
  return `pokemon-player-turns:v1:user:${userId}`;
}

function validActions(value: unknown): value is GameTurnAction[] {
  return (
    Array.isArray(value) &&
    value.length <= GAME_TURN_OPTIONS.length &&
    value.every(
      (action) => typeof action === "string" && actionIds.has(action),
    ) &&
    new Set(value).size === value.length &&
    (!value.includes("none") || value.length === 1)
  );
}

function validState(value: unknown, userId: number): value is GameTurnsState {
  if (
    !record(value) ||
    value.version !== 1 ||
    value.userId !== userId ||
    typeof value.gameId !== "string" ||
    !value.gameId ||
    !integer(value.turn) ||
    value.turn < 1 ||
    !validActions(value.draft) ||
    (value.rewardEpoch !== undefined && !integer(value.rewardEpoch)) ||
    !Array.isArray(value.history) ||
    value.history.length > 20
  )
    return false;
  const ids = new Set<string>();
  return value.history.every((entry: unknown) => {
    if (
      !record(entry) ||
      typeof entry.id !== "string" ||
      !entry.id ||
      ids.has(entry.id) ||
      !integer(entry.number) ||
      entry.number < 1 ||
      !validActions(entry.actions) ||
      !entry.actions.length ||
      typeof entry.occurredAt !== "string" ||
      !Number.isFinite(Date.parse(entry.occurredAt))
    )
      return false;
    ids.add(entry.id);
    return true;
  });
}

function read(userId: number): GameTurnsState | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(gameTurnsStorageKey(userId));
  } catch {
    throw new Error("No se pudo leer el registro de turnos de este navegador.");
  }
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (validState(value, userId)) return value;
  } catch {
    /* Preserve an unreadable record instead of replacing it. */
  }
  throw new Error(
    "El registro de turnos guardado no es válido. Se conserva sin cambios.",
  );
}

function write(state: GameTurnsState): GameTurnsState {
  const key = gameTurnsStorageKey(state.userId);
  const raw = JSON.stringify(state);
  try {
    localStorage.setItem(key, raw);
    if (localStorage.getItem(key) !== raw) throw new Error("Write not saved");
  } catch {
    throw new Error(
      "No se pudo guardar el turno. Revisa el espacio del navegador e inténtalo de nuevo.",
    );
  }
  window.dispatchEvent(
    new CustomEvent(GAME_TURNS_EVENT, {
      detail: { userId: state.userId },
    }),
  );
  return state;
}

/** Separate from Party/WebSocket locks: this lock only serializes this local journal. */
function withTurnLock<T>(userId: number, operation: () => T): Promise<T> {
  const key = gameTurnsStorageKey(userId);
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

function load(userId: number, rewardEpoch?: number): GameTurnsState {
  const current = read(userId);
  if (rewardEpoch !== undefined && !integer(rewardEpoch))
    throw new Error("La referencia de la partida no es válida.");
  if (!current)
    return write({
      version: 1,
      userId,
      gameId: id(),
      turn: 1,
      draft: [],
      history: [],
      ...(rewardEpoch !== undefined ? { rewardEpoch } : {}),
    });
  // The first wallet sync only adopts its baseline. A subsequent confirmed
  // reset advances the epoch; stale wallet replies never rewind this journal.
  if (rewardEpoch !== undefined && current.rewardEpoch === undefined)
    return write({ ...current, rewardEpoch });
  if (rewardEpoch !== undefined && rewardEpoch > current.rewardEpoch!)
    return write({ ...current, rewardEpoch, gameId: id(), turn: 1, draft: [] });
  return current;
}

export function loadGameTurns(
  userId: number,
  rewardEpoch?: number,
): Promise<GameTurnsState> {
  return withTurnLock(userId, () => load(userId, rewardEpoch));
}

export function toggleGameTurnSelection(
  selection: readonly GameTurnAction[],
  action: GameTurnAction,
): GameTurnAction[] {
  if (!actionIds.has(action))
    throw new Error("La opción de turno no es válida.");
  if (selection.includes(action))
    return selection.filter((entry) => entry !== action);
  if (action === "none") return ["none"];
  const selected = new Set<GameTurnAction>([
    ...selection.filter((entry) => entry !== "none"),
    action,
  ]);
  return GAME_TURN_OPTIONS.filter((option) => selected.has(option.id)).map(
    (option) => option.id,
  );
}

const sameTurn = (current: GameTurnsState, expected: GameTurnReference) =>
  current.gameId === expected.gameId && current.turn === expected.turn;

export function toggleGameTurnAction(
  userId: number,
  expected: GameTurnReference,
  action: GameTurnAction,
  rewardEpoch?: number,
): Promise<GameTurnsState> {
  return withTurnLock(userId, () => {
    const current = load(userId, rewardEpoch);
    if (!sameTurn(current, expected))
      throw new Error(
        "El turno cambió. Revisa las opciones antes de continuar.",
      );
    return write({
      ...current,
      draft: toggleGameTurnSelection(current.draft, action),
    });
  });
}

export function completeGameTurn(
  userId: number,
  expected: GameTurnReference,
  rewardEpoch?: number,
): Promise<{ state: GameTurnsState; completed: boolean }> {
  return withTurnLock(userId, () => {
    const current = load(userId, rewardEpoch);
    // Replayed clicks, another tab and a completed reset cannot end the next turn.
    if (!sameTurn(current, expected))
      return { state: current, completed: false };
    if (!current.draft.length)
      throw new Error("Selecciona al menos una opción para terminar el turno.");
    if (current.turn === Number.MAX_SAFE_INTEGER)
      throw new Error("El contador de turnos alcanzó su límite.");
    const entry: GameTurnEntry = {
      id: id(),
      number: current.turn,
      actions: [...current.draft],
      occurredAt: new Date().toISOString(),
    };
    return {
      state: write({
        ...current,
        turn: current.turn + 1,
        draft: [],
        history: [entry, ...current.history].slice(0, 20),
      }),
      completed: true,
    };
  });
}

/** Presentation only. Party history and its sequence remain byte-for-byte intact. */
export function mergeGameTurnHistory(
  partyHistory: readonly ActivityEntry[],
  turns: GameTurnsState | null,
): ActivityEntry[] {
  const turnEntries: ActivityEntry[] = (turns?.history ?? []).map((entry) => ({
    id: `game-turn:${entry.id}`,
    sequence: entry.number,
    kind: "turn",
    occurredAt: entry.occurredAt,
    title: `Turno ${entry.number} terminado`,
    details: entry.actions.map(
      (action) =>
        GAME_TURN_OPTIONS.find((option) => option.id === action)!.label,
    ),
  }));
  return [...turnEntries, ...partyHistory]
    .sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
    .slice(0, 20);
}
