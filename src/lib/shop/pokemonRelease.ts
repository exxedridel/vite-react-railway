import partyReducer, { removePokemon } from "@/slices/partySlice";
import { transactPvpParty } from "@/store/store";
import { isLocalPartyMutationBlocked, pvpPartyRevision } from "@/store/accountStorage";
import { localBattleActive, validWallet } from "./wallet";
import { matchingPokemonReleaseReward, validPokemonReleaseClaim, validPokemonReleaseOutbox, type CombatReward } from "./combatRewards";
import type { Wallet } from "./types";

/** Remove the capture and save its central-money claim in one checked write.
 * No network request or optimistic currency change happens before persistence. */
export function commitPokemonRelease(userId: number, captureId: string, canRelease: () => boolean): Promise<void> {
  return transactPvpParty(userId, async (party) => {
    if (!canRelease()) throw new Error("Conecta con la versión actual del servidor antes de liberar un Pokémon.");
    if (isLocalPartyMutationBlocked(party) || localBattleActive(party))
      throw new Error("Termina la batalla o la operación pendiente antes de liberar un Pokémon.");
    const epoch = party.bag?.rewardEpoch;
    if (party.bag?.walletUserId !== userId || !Number.isSafeInteger(epoch) || Number(epoch) < 0)
      throw new Error("Sincroniza tus Pokedollars antes de liberar un Pokémon.");
    const claim = { captureId, epoch: Number(epoch) };
    if (!validPokemonReleaseClaim(claim)) throw new Error("El Pokémon elegido no es válido.");
    const pending = party.pokemonReleaseOutbox ?? [];
    if (pending.some((entry) => entry.captureId === captureId && entry.epoch === epoch)) return { party, value: undefined };
    if (!party.pokemons.some((capture) => capture.captureId === captureId)) throw new Error("Este Pokémon ya no está en tu Party.");
    if (party.pokemons.length <= 1) throw new Error("No puedes liberar el último Pokémon de tu Party.");
    const next = partyReducer(party, removePokemon(captureId));
    if (next.pokemons.length !== party.pokemons.length - 1) throw new Error("No se pudo liberar el Pokémon elegido.");
    const outbox = [...pending, claim];
    if (!validPokemonReleaseOutbox(outbox)) throw new Error("Sincroniza las liberaciones pendientes antes de continuar.");
    return {
      party: { ...next, pokemonReleaseOutbox: outbox, pvpRevision: pvpPartyRevision(party) + 1 },
      value: undefined,
    };
  });
}

/** Only an exact authenticated terminal receipt settles a saved claim. Wallet
 * application stays in the existing coordinator, preserving every other lock. */
export function acknowledgePokemonReleases(userId: number, rewards: CombatReward[], wallet?: Wallet): Promise<CombatReward[]> {
  if (wallet && (!validWallet(wallet) || wallet.userId !== userId))
    return Promise.reject(new Error("La cartera de la liberación no corresponde a esta cuenta."));
  return transactPvpParty(userId, async (party) => {
    const pending = party.pokemonReleaseOutbox ?? [];
    const revision = Math.max(party.bag?.walletRevision ?? -1, wallet?.revision ?? -1);
    const receipts = pending.flatMap((claim) => {
      const receipt = rewards.find((entry) => matchingPokemonReleaseReward(claim, entry, userId) && entry.walletRevision <= revision);
      return receipt ? [receipt] : [];
    });
    if (!receipts.length) return { party, value: receipts };
    return {
      party: { ...party, pvpRevision: pvpPartyRevision(party) + 1,
        pokemonReleaseOutbox: pending.filter((claim) => !receipts.some((receipt) => matchingPokemonReleaseReward(claim, receipt, userId))) },
      value: receipts,
    };
  });
}
