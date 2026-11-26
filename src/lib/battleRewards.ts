import type { CapturedPokemon } from "@/types/pokemon";
import type { PartyState } from "@/slices/partySlice";
import { changeLevel, getCurrentHp, isLeveled } from "@/lib/pokemonStats";

export type RewardSide = "a" | "b";
/** One actual defeat, rather than a comparison of the HP at the end of a turn.
 * The same victim can earn another event after it has genuinely been revived. */
export type CombatDefeatReward = {
  /** Frozen before the KO/capture. Absent on all historical reward events. */
  sharedCaptureIds?: string[];
  /** Missing on saved events: preserve their original strict-higher rule. */
  levelRuleVersion?: 2;
  id: string;
  winnerSide: RewardSide;
  winnerCaptureId: string;
  defeatedSide: RewardSide;
  defeatedCaptureId: string;
  winnerLevel: number;
  defeatedLevel: number;
  levels: 1 | 2;
};
export type CombatRewardLedger = {
  version: 1;
  defeats: CombatDefeatReward[];
  /** Missing on saved 2.13 battles: those retain their deferred rewards. */
  timing?: "immediate";
  eligibleSides?: RewardSide[];
  /** Frozen from central Bag only for new opted-in administrator battles. */
  expShareEligibleSides?: RewardSide[];
  appliedCount?: number;
};
export type LocalBattleRewardLedger = CombatRewardLedger & {
  encounterId: string;
  appliedCount: number;
};
export type LocalBattleOutcome = "win" | "lose" | "draw" | "escape";

export function victoryLevels(winnerLevel: number, defeatedLevel: number, rule: 1 | 2 = 2): 1 | 2 {
  return defeatedLevel > winnerLevel || (rule === 2 && defeatedLevel === winnerLevel) ? 2 : 1;
}
export function rewardedLevel(level: number, levels: number): number {
  return Math.min(100, level + levels);
}
export function hasExpShare(party: Pick<PartyState, "bag">): boolean {
  return (party.bag?.items?.["exp-share"] ?? 0) > 0;
}
export function localSharedCaptureIds(party: Pick<PartyState, "bag" | "pokemons">, winnerCaptureId: string): string[] | undefined {
  return hasExpShare(party) ? party.pokemons.filter((capture) => capture.captureId !== winnerCaptureId).map((capture) => capture.captureId) : undefined;
}
/** The author keeps its ordinary award; other frozen recipients get one each. */
export function defeatRewardLevels(reward: CombatDefeatReward, side: RewardSide, captureId: string): number {
  return reward.winnerSide !== side ? 0 : reward.winnerCaptureId === captureId ? reward.levels : reward.sharedCaptureIds?.includes(captureId) ? 1 : 0;
}
export function validCombatDefeatReward(value: unknown): value is CombatDefeatReward {
  if (!value || typeof value !== "object") return false;
  const reward = value as CombatDefeatReward;
  return typeof reward.id === "string" && !!reward.id && reward.id.length <= 200 &&
    ["a", "b"].includes(reward.winnerSide) && ["a", "b"].includes(reward.defeatedSide) &&
    reward.winnerSide !== reward.defeatedSide &&
    typeof reward.winnerCaptureId === "string" && !!reward.winnerCaptureId && reward.winnerCaptureId.length <= 128 &&
    typeof reward.defeatedCaptureId === "string" && !!reward.defeatedCaptureId && reward.defeatedCaptureId.length <= 128 &&
    Number.isSafeInteger(reward.winnerLevel) && reward.winnerLevel >= 1 && reward.winnerLevel <= 100 &&
    Number.isSafeInteger(reward.defeatedLevel) && reward.defeatedLevel >= 1 && reward.defeatedLevel <= 100 &&
    (reward.sharedCaptureIds === undefined || (Array.isArray(reward.sharedCaptureIds) && reward.sharedCaptureIds.length <= 5 &&
      reward.sharedCaptureIds.every((id) => typeof id === "string" && !!id && id.length <= 128 && id !== reward.winnerCaptureId) &&
      new Set(reward.sharedCaptureIds).size === reward.sharedCaptureIds.length)) &&
    (reward.levelRuleVersion === undefined || reward.levelRuleVersion === 2) &&
    reward.levels === victoryLevels(reward.winnerLevel, reward.defeatedLevel, reward.levelRuleVersion ?? 1);
}
export function validCombatRewardLedger(value: unknown): value is CombatRewardLedger {
  if (!value || typeof value !== "object") return false;
  const ledger = value as CombatRewardLedger;
  if (ledger.version !== 1 || !Array.isArray(ledger.defeats) || ledger.defeats.length > 8192)
    return false;
  if (ledger.timing !== undefined) {
    if (ledger.timing !== "immediate" || !Array.isArray(ledger.eligibleSides) ||
      ledger.eligibleSides.length < 1 || ledger.eligibleSides.length > 2 ||
      ledger.eligibleSides.some((side) => !["a", "b"].includes(side)) ||
      new Set(ledger.eligibleSides).size !== ledger.eligibleSides.length ||
      !Number.isSafeInteger(ledger.appliedCount) || Number(ledger.appliedCount) < 0 ||
      Number(ledger.appliedCount) > ledger.defeats.length) return false;
  } else if (ledger.eligibleSides !== undefined) return false;
  if (ledger.expShareEligibleSides !== undefined && (!Array.isArray(ledger.expShareEligibleSides) || ledger.expShareEligibleSides.length > 2 ||
    ledger.expShareEligibleSides.some((side) => !["a", "b"].includes(side) || (ledger.eligibleSides && !ledger.eligibleSides.includes(side))) ||
    new Set(ledger.expShareEligibleSides).size !== ledger.expShareEligibleSides.length)) return false;
  const ids = new Set<string>();
  for (const reward of ledger.defeats) {
    if (!validCombatDefeatReward(reward) || ids.has(reward.id)) return false;
    ids.add(reward.id);
  }
  return true;
}
export function validLocalBattleRewards(value: unknown): value is LocalBattleRewardLedger {
  if (!validCombatRewardLedger(value)) return false;
  const ledger = value as LocalBattleRewardLedger;
  return ledger.timing === undefined && ledger.expShareEligibleSides === undefined && typeof ledger.encounterId === "string" && !!ledger.encounterId && ledger.encounterId.length <= 200 &&
    Number.isSafeInteger(ledger.appliedCount) && ledger.appliedCount >= 0 && ledger.appliedCount <= ledger.defeats.length;
}
export function levelRewardTotal(ledger: CombatRewardLedger | undefined, side: RewardSide, captureId: string): number {
  return (ledger?.defeats ?? []).reduce((total, reward) =>
    total + defeatRewardLevels(reward, side, captureId), 0);
}
export function localRewardEncounter(party: Pick<PartyState, "opponent">): string | undefined {
  const opponent = party.opponent;
  return opponent ? opponent.encounterId ?? `${opponent.kind ?? "trainer"}:${opponent.pokemon.id}` : undefined;
}
/** Called in the same checked Party write as the actual engine action. */
export function recordLocalDefeats(party: PartyState, defeats: CombatDefeatReward[]): void {
  if (!defeats.length) return;
  const encounterId = localRewardEncounter(party);
  if (!encounterId) return;
  if (party.localBattleRewards?.encounterId !== encounterId)
    party.localBattleRewards = { version: 1, encounterId, defeats: [], appliedCount: 0 };
  const ledger = party.localBattleRewards!;
  for (const reward of defeats)
    if (!ledger.defeats.some((previous) => previous.id === reward.id)) ledger.defeats.push(reward);
}
/** Finalization applies only the earned, not-yet-saved events. Battle stats and
 * comparisons remain frozen until here. A fainted recipient stays fainted. */
export function finishLocalBattleRewards(party: PartyState): void {
  const ledger = party.localBattleRewards;
  if (!ledger || ledger.encounterId !== localRewardEncounter(party)) return;
  const pending = ledger.defeats.slice(ledger.appliedCount);
  for (const capture of party.pokemons) {
    if (!isLeveled(capture.pokemon)) continue;
    const levels = pending.reduce((sum, reward) => sum + defeatRewardLevels(reward, "a", capture.captureId), 0);
    if (levels && capture.pokemon.level < 100)
      capture.pokemon = changeLevel(capture.pokemon, rewardedLevel(capture.pokemon.level, levels));
  }
  ledger.appliedCount = ledger.defeats.length;
}
export function recordLocalOpponentDefeat(party: PartyState, winnerCaptureId: string, eventId: string): void {
  const winner = party.pokemons.find((capture) => capture.captureId === winnerCaptureId);
  const opponent = party.opponent;
  if (!winner || !opponent || !isLeveled(winner.pokemon) || !isLeveled(opponent.pokemon)) return;
  recordLocalDefeats(party, [{
    ...(hasExpShare(party) ? { sharedCaptureIds: localSharedCaptureIds(party, winnerCaptureId)! } : {}),
    levelRuleVersion: 2,
    id: eventId,
    winnerSide: "a", winnerCaptureId,
    defeatedSide: "b", defeatedCaptureId: "opponent",
    winnerLevel: winner.pokemon.level,
    defeatedLevel: opponent.pokemon.level,
    levels: victoryLevels(winner.pokemon.level, opponent.pokemon.level),
  }]);
}
export function activeRewardCapture(party: PartyState): CapturedPokemon | undefined {
  return party.pokemons.find((capture) => capture.captureId === party.battleField?.activeCaptureId)
    ?? party.pokemons.find((capture) => getCurrentHp(capture.pokemon) > 0);
}
