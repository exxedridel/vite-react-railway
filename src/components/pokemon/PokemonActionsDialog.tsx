import { useEffect, useRef, useState } from "react";
import { Loader2, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { usePokemonProgression } from "@/hooks/usePokemonProgression";
import { useAppSelector } from "@/store/hooks";
import { useShopContext } from "@/context/ShopContext";
import { isLocalPartyMutationBlocked } from "@/store/accountStorage";
import { localBattleActive } from "@/lib/shop/wallet";
import { getCurrentHp } from "@/lib/pokemonStats";
import { getPokemonReleaseAmount } from "@/lib/shop/combatRewards";
import type { CapturedPokemon } from "@/types/pokemon";
import PpRestoreControls from "./PpRestoreControls";
import PokemonConsumableControl from "./PokemonConsumableControl";

type Props = {
  capturedPokemon: CapturedPokemon;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRelease: (pokemon: CapturedPokemon) => Promise<void>;
};

export default function PokemonActionsDialog({
  capturedPokemon,
  open,
  onOpenChange,
  onRelease,
}: Props) {
  const party = useAppSelector((state) => state.party);
  const shop = useShopContext();
  const partySize = party.pokemons.length;
  const stock = party.bag?.items?.["full-restore"] ?? 0;
  const fainted = getCurrentHp(capturedPokemon.pokemon) <= 0;
  const nativeTurn =
    party.emerald && !party.emerald.ended ? party.emerald : null;
  const turnUnavailable =
    !!nativeTurn &&
    (!!nativeTurn.pending.player ||
      nativeTurn.requests.player.waiting ||
      nativeTurn.requests.player.forceSwitch ||
      nativeTurn.requests.player.locked);
  const restoreUnavailable =
    stock < 1 ||
    fainted ||
    shop.usingItem ||
    !shop.localItemsReady ||
    isLocalPartyMutationBlocked(party) ||
    turnUnavailable ||
    (localBattleActive(party) &&
      !!(
        party.battleField?.playerItemUsedThisTurn ||
        party.battleField?.playerSwitchedThisTurn
      ));
  const [confirmingRelease, setConfirmingRelease] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [releaseError, setReleaseError] = useState("");
  const [restoring, setRestoring] = useState(false);
  const releaseSubmittedRef = useRef(false);
  const cancelReleaseRef = useRef<HTMLButtonElement>(null);
  const { ready, isError, retry } = usePokemonProgression(
    capturedPokemon.pokemon,
  );
  const { pokemon, captureId } = capturedPokemon;
  const releaseAmount = getPokemonReleaseAmount(pokemon.level);
  const releaseRewardText =
    releaseAmount === undefined
      ? "El Pokémon necesita un nivel entero entre 1 y 100 para liberarlo."
      : `Recibirás ${releaseAmount} Pokedollars (nivel ${pokemon.level} × 10).`;
  const releaseUnavailable =
    partySize <= 1 ||
    releaseAmount === undefined ||
    !shop.connected ||
    !shop.synced ||
    shop.busy ||
    shop.usingItem ||
    isLocalPartyMutationBlocked(party) ||
    localBattleActive(party);

  useEffect(() => {
    if (!open) {
      setConfirmingRelease(false);
      setReleaseError("");
    }
  }, [open]);
  useEffect(() => {
    if (confirmingRelease) cancelReleaseRef.current?.focus();
  }, [confirmingRelease]);

  async function restore() {
    if (!ready || restoring || restoreUnavailable) return;
    setRestoring(true);
    try {
      await shop.useFullRestore(captureId);
      toast.success(`Full Restore confirmado para ${pokemon.name}.`);
      onOpenChange(false);
    } catch (error: unknown) {
      toast.error(
        error instanceof Error
          ? error.message
          : "No se pudo aplicar Full restore.",
      );
    } finally {
      setRestoring(false);
    }
  }

  async function release() {
    if (releaseSubmittedRef.current || restoring || releaseUnavailable) return;
    releaseSubmittedRef.current = true;
    setReleasing(true);
    setReleaseError("");
    try {
      await onRelease(capturedPokemon);
      onOpenChange(false);
    } catch (error: unknown) {
      setReleaseError(
        error instanceof Error
          ? error.message
          : "No se pudo liberar el Pokémon. Tu equipo se conserva.",
      );
    } finally {
      releaseSubmittedRef.current = false;
      setReleasing(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!restoring && !releasing) onOpenChange(next);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="w-full min-w-0 px-1 sm:px-3"
          disabled={restoring || releasing}
          aria-label={`Acciones de ${pokemon.name}`}
        >
          Acciones
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>
            {confirmingRelease ? "Liberar a " : "Acciones de "}
            <span className="capitalize">{pokemon.name}</span>
          </DialogTitle>
          <DialogDescription>
            {confirmingRelease
              ? `${releaseRewardText} Se perderán sus estadísticas y movimientos guardados. Esta acción no permite elegir otro inicial ni se puede deshacer.`
              : "Aplica un objeto o administra este Pokémon de tu equipo."}
          </DialogDescription>
        </DialogHeader>
        {confirmingRelease ? (
          <>
            <p className="text-sm">
              ¿Quieres liberar a{" "}
              <span className="font-semibold capitalize">{pokemon.name}</span>?
            </p>
            {releaseError && (
              <p role="alert" className="text-sm text-destructive">
                {releaseError}
              </p>
            )}
            {releaseUnavailable && !releasing && (
              <p role="status" className="text-sm text-muted-foreground">
                {partySize <= 1
                  ? "No puedes liberar al último Pokémon de tu equipo."
                  : releaseAmount === undefined
                    ? releaseRewardText
                    : !shop.connected || !shop.synced
                      ? "Conecta y sincroniza tu cuenta antes de liberar un Pokémon."
                      : "Termina la batalla o la operación pendiente antes de liberar un Pokémon."}
              </p>
            )}
            <DialogFooter className="gap-2">
              <Button
                ref={cancelReleaseRef}
                type="button"
                variant="outline"
                disabled={releasing}
                onClick={() => setConfirmingRelease(false)}
              >
                Cancelar
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={restoring || releasing || releaseUnavailable}
                aria-busy={releasing}
                title={releaseRewardText}
                data-testid="release-confirm"
                onClick={() => void release()}
              >
                {releasing ? "Liberando…" : "Liberar"}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2 rounded-xl border p-3">
              <Button
                type="button"
                variant="outline"
                className="w-full gap-2"
                disabled={!ready || restoring || restoreUnavailable}
                aria-busy={restoring}
                aria-label={`Usar Full Restore en ${pokemon.name}`}
                onClick={() => void restore()}
              >
                {restoring ? (
                  <Loader2
                    className="h-5 w-5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <img
                    src="/admin-shop/full-restore.png"
                    alt=""
                    className="h-6 w-6 object-contain [image-rendering:pixelated]"
                  />
                )}
                {restoring ? "Aplicando…" : `Full Restore · ${stock}`}
              </Button>
              <p className="text-xs text-muted-foreground">
                Recupera todo el HP, elimina los estados negativos y restablece
                los modificadores de combate a 0.
                {nativeTurn || party.opponent
                  ? " En combate consume tu acción del turno."
                  : " Consume 1 unidad de tu Bag."}
              </p>
              {fainted && (
                <p role="status" className="text-xs text-muted-foreground">
                  Este Pokémon está debilitado. Usa Max Revive para revivirlo.
                </p>
              )}
              {stock < 1 && (
                <p role="status" className="text-xs text-muted-foreground">
                  No tienes Full Restore en la Bag.
                </p>
              )}
              {stock > 0 && !shop.localItemsReady && (
                <p role="status" className="text-xs text-muted-foreground">
                  Sincroniza la Bag una primera vez para habilitar el uso local
                  de objetos.
                </p>
              )}
              {turnUnavailable && (
                <p role="status" className="text-xs text-muted-foreground">
                  Espera una acción libre de tu turno antes de usar el objeto.
                </p>
              )}
              {!ready && (
                <p role="status" className="text-xs text-muted-foreground">
                  {isError
                    ? "No se pudieron cargar las estadísticas."
                    : "Preparando estadísticas…"}
                </p>
              )}
              {isError && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={retry}
                >
                  Reintentar
                </Button>
              )}
            </div>
            <PokemonConsumableControl
              itemId="max-revive"
              captureId={captureId}
              disabled={!ready || restoring}
              onBusyChange={setRestoring}
              onUsed={() => onOpenChange(false)}
            />
            <PpRestoreControls
              captureId={captureId}
              disabled={!ready || restoring}
              onUsed={() => onOpenChange(false)}
              onBusyChange={setRestoring}
            />
            <PokemonConsumableControl
              itemId="rare-candy"
              captureId={captureId}
              disabled={!ready || restoring}
              onBusyChange={setRestoring}
              onUsed={() => onOpenChange(false)}
            />
            <div className="space-y-2 rounded-xl border p-3">
              <Button
                type="button"
                variant="destructive"
                className="w-full gap-2"
                data-testid="release-open"
                title={releaseRewardText}
                disabled={restoring || releasing || releaseUnavailable}
                onClick={() => {
                  setReleaseError("");
                  setConfirmingRelease(true);
                }}
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
                Liberar Pokémon
                {releaseAmount !== undefined && (
                  <span className="font-normal">· {releaseAmount} PD</span>
                )}
              </Button>
              <p className="text-xs text-muted-foreground">
                {partySize <= 1
                  ? "No puedes liberar al último Pokémon de tu equipo."
                  : releaseAmount === undefined
                    ? releaseRewardText
                    : !shop.connected || !shop.synced
                      ? "Conecta y sincroniza tu cuenta antes de liberar un Pokémon."
                      : localBattleActive(party)
                        ? "Termina la batalla antes de liberar un Pokémon."
                        : releaseUnavailable
                          ? "Termina la operación pendiente antes de liberar un Pokémon."
                          : `${releaseRewardText} Requiere confirmación.`}
              </p>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
