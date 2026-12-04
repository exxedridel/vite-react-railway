import { useCallback, useEffect, useRef, useState } from "react";
import { useAppContext } from "@/context/AppContext";
import { useAppSelector } from "@/store/hooks";
import { getActiveAccountId } from "@/store/accountStorage";
import {
  completeGameTurn,
  GAME_TURNS_EVENT,
  gameTurnsStorageKey,
  loadGameTurns,
  toggleGameTurnAction,
  type GameTurnAction,
  type GameTurnsState,
} from "@/lib/gameTurns";

export function useGameTurns() {
  const { user } = useAppContext();
  const userId: number | null =
    user?.role === "player" ? Number(user.id) : null;
  const rewardEpoch = useAppSelector((state) => state.party.bag?.rewardEpoch);
  const [state, setState] = useState<GameTurnsState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const owner = useRef(userId);
  owner.current = userId;
  const [retryNumber, setRetryNumber] = useState(0);

  useEffect(() => {
    let disposed = false;
    if (userId === null) {
      setState(null);
      setError("");
      return;
    }
    const refresh = () => {
      if (getActiveAccountId() !== userId) return;
      void loadGameTurns(userId, rewardEpoch).then(
        (next) => {
          if (!disposed) {
            setState(next);
            setError("");
          }
        },
        (cause: unknown) => {
          if (!disposed)
            setError(
              cause instanceof Error
                ? cause.message
                : "No se pudo leer el turno.",
            );
        },
      );
    };
    const onLocalChange = (event: Event) => {
      if ((event as CustomEvent<{ userId: number }>).detail?.userId === userId)
        refresh();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === gameTurnsStorageKey(userId))
        refresh();
    };
    refresh();
    window.addEventListener(GAME_TURNS_EVENT, onLocalChange);
    window.addEventListener("storage", onStorage);
    return () => {
      disposed = true;
      window.removeEventListener(GAME_TURNS_EVENT, onLocalChange);
      window.removeEventListener("storage", onStorage);
    };
  }, [userId, rewardEpoch, retryNumber]);

  const run = async (action?: GameTurnAction): Promise<boolean> => {
    if (
      inFlight.current ||
      userId === null ||
      !state ||
      state.userId !== userId ||
      getActiveAccountId() !== userId
    )
      return false;
    inFlight.current = true;
    setBusy(true);
    try {
      const result =
        action === undefined
          ? await completeGameTurn(userId, state, rewardEpoch)
          : {
              state: await toggleGameTurnAction(
                userId,
                state,
                action,
                rewardEpoch,
              ),
              completed: true,
            };
      if (owner.current === userId) {
        setState(result.state);
        setError("");
      }
      return owner.current === userId && result.completed;
    } catch (cause) {
      if (owner.current === userId)
        setError(
          cause instanceof Error
            ? cause.message
            : "No se pudo guardar el turno.",
        );
      return false;
    } finally {
      inFlight.current = false;
      if (owner.current === userId) setBusy(false);
    }
  };

  return {
    state: state?.userId === userId ? state : null,
    error,
    busy,
    toggleAction: (action: GameTurnAction) => run(action),
    finishTurn: () => run(),
    retry: useCallback(() => setRetryNumber((number) => number + 1), []),
  };
}
