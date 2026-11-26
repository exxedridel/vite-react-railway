/** Two independent trainer parties share one native Gen III battle and PRNG. */
import { Battle, Dex, toID } from "@pkmn/sim";
import type { Side, Pokemon as SimPokemon } from "@pkmn/sim";
import type { BattleResult } from "@/types/battle";
import { STATUS_OPTIONS } from "@/types/pokemon";
import { changeLevel, getCurrentHp, isLeveled } from "@/lib/pokemonStats";
import { rewardedLevel } from "@/lib/battleRewards";
import { clearBattleConditions } from "@/lib/pokemonCondition";
import { installRollAudit } from "@/lib/emerald/audit";
import { installDefeatAudit } from "@/lib/emerald/defeatAudit";
import { defeatRewardLevels } from "@/lib/battleRewards";
import { turnHighlights } from "@/lib/emerald/highlights";
import {
  createEmeraldPokemonSet,
  applyEmeraldStats,
  applyEmeraldStages,
  readEmeraldStages,
  syncEmeraldStatus,
  readEmeraldStatus,
  readEmeraldRequest,
  chooseEmeraldAction,
  emeraldPublicLines,
  describeEmeraldLine,
  applyEmeraldItem,
  emeraldItemNeeded,
  initializeEmeraldPp,
  readEmeraldPp,
  restoreEmeraldBattle,
  retainEmeraldOriginalPp,
} from "@/lib/emerald/engine";
import type {
  TrainerBattleSession,
  TrainerChoice,
  TrainerSide,
  TrainerTurnSummary,
} from "./types";
import { trainerSetupErrors } from "./model";
import type { ConsumableItemId } from "@/lib/shop/types";

const dex = Dex.forGen(3);
const sides = ["a", "b"] as const;
const weatherIds = {
  rain: "raindance",
  sun: "sunnyday",
  sand: "sandstorm",
  hail: "hail",
} as const;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const actorKey = (value = "") => value.replace(/^p[12][a-z]?: /, "");
const FULL_RESTORE_EVENT = "trainerfullrestore";
function entries(session: TrainerBattleSession) {
  return sides.flatMap((side) =>
    session.teams[side].pokemons.map((capture, index) => ({
      key: `${side}${index}`,
      side,
      capture,
      label: `${capture.pokemon.name} (${session.teams[side].name})`,
    })),
  );
}
function simSide(battle: Battle, side: TrainerSide): Side {
  return side === "a" ? battle.p1 : battle.p2;
}
function prepareInitialRequests(battle: Battle) {
  for (const pokemon of battle.getAllActive()) {
    pokemon.maybeDisabled = pokemon.maybeLocked = false;
    for (const slot of pokemon.moveSlots) {
      slot.disabled = false;
      slot.disabledSource = "";
    }
    battle.runEvent("DisableMove", pokemon);
    for (const slot of pokemon.moveSlots)
      battle.singleEvent(
        "DisableMove",
        battle.dex.getActiveMove(slot.id),
        null,
        pokemon,
      );
    pokemon.trapped = pokemon.maybeTrapped = false;
    battle.runEvent("TrapPokemon", pokemon);
    if (!pokemon.knownType || battle.dex.getImmunity("trapped", pokemon))
      battle.runEvent("MaybeTrapPokemon", pokemon);
  }
  battle.makeRequest("move");
}
function orderedTeam(session: TrainerBattleSession, side: TrainerSide) {
  const team = entries(session).filter((entry) => entry.side === side);
  return [
    ...team.filter(
      (entry) =>
        entry.capture.captureId === session.teams[side].activeCaptureId,
    ),
    ...team.filter(
      (entry) =>
        entry.capture.captureId !== session.teams[side].activeCaptureId,
    ),
  ];
}
function initialPokemonSet(entry: ReturnType<typeof entries>[number]) {
  const set = createEmeraldPokemonSet(entry.capture, entry.key);
  const gender = entry.capture.trainerStatusContext?.gender;
  if (gender) set.gender = gender;
  return set;
}
/** Apply only the new native KO batch. The turn has finished resolving, so the
 * increased level affects the next legal choice without changing its past RNG,
 * PP, move continuations, condition sources, or the replacement request. */
function applyImmediateTrainerRewards(session: TrainerBattleSession, battle: Battle): string[] {
  const ledger = session.rewards;
  if (ledger?.timing !== "immediate") return [];
  const pending = ledger.defeats.slice(ledger.appliedCount ?? 0);
  const messages: string[] = [];
  const roster = entries(session);
  for (const side of ledger.eligibleSides ?? []) {
    for (const capture of session.teams[side].pokemons) {
      const levels = pending.reduce((sum, reward) => sum + defeatRewardLevels(reward, side, capture.captureId), 0);
      if (!levels || !isLeveled(capture.pokemon) || capture.pokemon.level >= 100) continue;
      const entry = roster.find((candidate) => candidate.side === side && candidate.capture.captureId === capture.captureId);
      const pokemon = simSide(battle, side).pokemon.find((candidate) =>
        candidate.set.name === entry?.key);
      if (!pokemon) throw new Error("No se encontró el Pokémon que ganó niveles en esta batalla.");
      const previousLevel = capture.pokemon.level;
      capture.pokemon = changeLevel(capture.pokemon, rewardedLevel(previousLevel, levels));
      // Transform copies the other species' battle stats, while HP and the
      // original permanent stats still belong to this Pokémon's progression.
      const transformedStats = pokemon.transformed ? { ...pokemon.storedStats } : undefined;
      applyEmeraldStats(pokemon, capture.pokemon);
      if (transformedStats) pokemon.storedStats = transformedStats;
      pokemon.updateSpeed();
      messages.push(`${capture.pokemon.name} (${session.teams[side].name}): nivel ${previousLevel} → ${capture.pokemon.level}.`);
    }
  }
  ledger.appliedCount = ledger.defeats.length;
  return messages;
}
function exportSession(
  session: TrainerBattleSession,
  battle: Battle,
  pending: Partial<Record<TrainerSide, TrainerChoice>>,
  serial: number,
) {
  const roster = entries(session);
  for (const side of sides) {
    const simulated = simSide(battle, side);
    for (const pokemon of simulated.pokemon) {
      const capture = roster.find(
        (entry) => entry.key === pokemon.set.name && entry.side === side,
      )?.capture;
      if (!capture)
        throw new Error(
          "El equipo cambió durante el combate. Vuelve a preparar la batalla.",
        );
      const hp = capture.pokemon.stats.find((stat) => stat.name === "hp");
      if (hp) hp.value = pokemon.hp;
      if (capture.moves) capture.moves = readEmeraldPp(pokemon, capture.moves);
      capture.pokemon.battleStages = readEmeraldStages(pokemon);
      readEmeraldStatus(pokemon, capture);
      // Native Perish Song uses duration; imported board counters use the same visible count.
      if (pokemon.volatiles.perishsong)
        capture.statusTurns = {
          ...capture.statusTurns,
          "perish-song": Math.max(
            1,
            Math.min(6, pokemon.volatiles.perishsong.duration ?? 1),
          ),
        };
    }
    session.teams[side].activeCaptureId =
      roster.find((entry) => entry.key === simulated.active[0]?.set.name)
        ?.capture.captureId ?? null;
  }
  const rewards = applyImmediateTrainerRewards(session, battle);
  const summary = session.history[0];
  if (rewards.length && summary?.id === `${session.id}:${serial}`) {
    summary.events.push(...rewards);
    summary.highlights.push(...rewards);
  }
  const weather = Object.entries(weatherIds).find(
    ([, id]) => id === battle.field.weather,
  )?.[0] as keyof typeof weatherIds | undefined;
  session.weather = weather
    ? {
        kind: weather,
        turnsLeft: battle.field.weatherState.duration || 5,
        ...(!battle.field.weatherState.duration ? { permanent: true } : {}),
      }
    : null;
  const winner = !battle.ended
    ? null
    : battle.winner === battle.p1.name
      ? "a"
      : battle.winner === battle.p2.name
        ? "b"
        : "draw";
  session.phase = battle.ended ? "finished" : "battle";
  session.runtime = {
    engine: "",
    serial,
    turn: battle.turn,
    pending,
    requests: {
      a: readEmeraldRequest(battle.p1),
      b: readEmeraldRequest(battle.p2),
    },
    ended: battle.ended,
    winner,
  };
  if (battle.ended)
    for (const team of Object.values(session.teams))
      for (const capture of team.pokemons) clearBattleConditions(capture);
  // Logs live in bounded session summaries; retain all actual state, PP, move history and PRNG.
  battle.log.length = 0;
  battle.inputLog.length = 0;
  battle.messageLog.length = 0;
  battle.sentLogPos = 0;
  battle.lastMoveLine = -1;
  session.runtime.engine = JSON.stringify(battle.toJSON());
  return session;
}

export function startTrainerBattle(
  input: TrainerBattleSession,
  seed: [number, number, number, number],
): TrainerBattleSession {
  if (input.phase !== "setup")
    throw new Error("Vuelve a la preparación antes de iniciar otra batalla.");
  const session = clone(input);
  const errors = trainerSetupErrors(session);
  if (errors.length) throw new Error(errors.join(" "));
  const battle = new Battle({
    formatid: toID("gen3customgame"),
    seed: seed.join(",") as `${number},${string}`,
    // Unique simulator names keep winner attribution reliable even when trainers share a name.
    p1: {
      name: "Entrenador A",
      team: orderedTeam(session, "a").map(initialPokemonSet),
    },
    p2: {
      name: "Entrenador B",
      team: orderedTeam(session, "b").map(initialPokemonSet),
    },
  });
  const roster = entries(session);
  for (const side of sides) {
    const simulated = simSide(battle, side);
    for (const pokemon of simulated.pokemon) {
      const capture = roster.find(
        (entry) => entry.key === pokemon.set.name,
      )!.capture;
      applyEmeraldStats(pokemon, capture.pokemon);
      if (session.networkBattleId) {
        const types = capture.pokemon.types.map(
          (type) => dex.types.get(type).name,
        );
        pokemon.setType(types, true);
        pokemon.baseTypes = [...types];
      }
      applyEmeraldStages(pokemon, capture.pokemon.battleStages);
      const fainted = pokemon.hp === 0;
      // Imported board state can retain primary conditions on a fainted reserve.
      // Seed those conditions before restoring its KO flag; it remains unavailable.
      if (fainted) {
        pokemon.hp = 1;
        pokemon.fainted = false;
      }
      syncEmeraldStatus(
        pokemon,
        {
          ...capture,
          statuses: capture.statuses?.filter(
            (status) => status !== "disabled" && status !== "encored",
          ),
        },
        undefined,
        simulated.foe.active[0],
      );
      // Pre-existing Disable and Encore target explicit moves, which may differ.
      for (const [status, effect, moveId] of [
        ["disabled", "disable", capture.trainerStatusContext?.disabledMoveId],
        ["encored", "encore", capture.trainerStatusContext?.encoredMoveId],
      ] as const) {
        if (!capture.statuses?.includes(status) || moveId === undefined)
          continue;
        const move = dex.moves
          .all()
          .find((move) => move.num === moveId && !move.realMove);
        if (!move)
          throw new Error("El movimiento afectado no pertenece a Gen III.");
        pokemon.lastMove = dex.getActiveMove(move.id);
        pokemon.addVolatile(
          effect,
          simulated.foe.active[0],
          dex.getActiveMove(effect),
        );
        const state = pokemon.volatiles[effect];
        const turns = capture.statusTurns?.[status];
        if (state && turns !== undefined) state.duration = turns;
      }
      const represented: Parameters<typeof readEmeraldStatus>[1] = {};
      readEmeraldStatus(pokemon, represented);
      const missing =
        capture.statuses?.filter(
          (status) => !represented.statuses?.includes(status),
        ) ?? [];
      if (missing.length) {
        const labels = missing
          .map(
            (status) =>
              STATUS_OPTIONS.find((option) => option.id === status)?.label ??
              status,
          )
          .join(", ");
        throw new Error(
          `${capture.pokemon.name}: ${labels} requiere un contexto previo compatible. Retira ese estado de la preparación y aplícalo mediante movimientos durante el combate.`,
        );
      }
      if (pokemon.volatiles.perishsong && capture.statusTurns?.["perish-song"])
        pokemon.volatiles.perishsong.duration =
          capture.statusTurns["perish-song"];
      if (fainted) {
        pokemon.hp = 0;
        pokemon.fainted = true;
      }
      initializeEmeraldPp(pokemon, capture.moves);
    }
    simulated.pokemonLeft = simulated.pokemon.filter(
      (pokemon) => pokemon.hp > 0,
    ).length;
  }
  if (session.weather) {
    battle.field.setWeather(
      weatherIds[session.weather.kind],
      battle.p1.active[0],
    );
    battle.field.weatherState.duration = session.weather.permanent
      ? 0
      : session.weather.turnsLeft;
  }
  prepareInitialRequests(battle);
  session.history = [];
  return exportSession(session, battle, {}, 0);
}

function loadBattle(input: TrainerBattleSession) {
  if (input.phase !== "battle" || !input.runtime || input.runtime.ended)
    throw new Error("No hay un combate activo.");
  return restoreEmeraldBattle(input.runtime.engine);
}

function chooseTrainerItem(
  session: TrainerBattleSession,
  battle: Battle,
  side: TrainerSide,
  choice: Extract<TrainerChoice, { kind: "item" }>,
) {
  const simulated = simSide(battle, side);
  const request = readEmeraldRequest(simulated);
  if (battle.requestState !== "move" || request.forceSwitch || request.waiting)
    throw new Error("Elige el reemplazo obligatorio antes de usar un objeto.");
  if (request.locked)
    throw new Error(
      "Debes completar el movimiento forzado o la recarga antes de usar un objeto.",
    );
  if (
    !session.teams[side].pokemons.some(
      (capture) => capture.captureId === choice.captureId,
    )
  )
    throw new Error("El objeto solo puede usarse en un Pokémon de tu equipo.");
  const entry = entries(session).find(
    (entry) =>
      entry.side === side && entry.capture.captureId === choice.captureId,
  );
  const target = simulated.pokemon.find(
    (pokemon) => pokemon.set.name === entry?.key,
  );
  if (target && choice.item === "full-restore" && (target.hp <= 0 || target.fainted))
    throw new Error("Full Restore no revive Pokémon debilitados. Usa Max Revive.");
  if (!target || !emeraldItemNeeded(target, choice.item, choice.moveId))
    throw new Error(
      choice.item === "full-restore"
        ? "Este Pokémon no necesita Full Restore."
        : "El objeto no tendría efecto en el Pokémon o movimiento elegido.",
    );
  simulated.clearChoice();
  // The native queue accepts serializable event actions. Side's public choice
  // type is narrower than the queue's supported ActionChoice union.
  const action = {
    choice: "event",
    event: FULL_RESTORE_EVENT,
    pokemon: simulated.active[0],
    order: 102,
    priority: 8,
  };
  simulated.choice.actions.push(
    action as unknown as (typeof simulated.choice.actions)[number],
  );
}

function applyTrainerFullRestore(
  session: TrainerBattleSession,
  battle: Battle,
  actingPokemon: SimPokemon,
  pending: Partial<Record<TrainerSide, TrainerChoice>>,
  onItemUsed?: (
    side: TrainerSide,
    captureId: string,
    itemId: ConsumableItemId,
    moveId?: number,
  ) => void,
) {
  const side: TrainerSide = actingPokemon.side.id === "p1" ? "a" : "b";
  const choice = pending[side];
  if (choice?.kind !== "item")
    throw new Error("El objeto pendiente ya no es válido.");
  const entry = entries(session).find(
    (entry) =>
      entry.side === side && entry.capture.captureId === choice.captureId,
  );
  const target = actingPokemon.side.pokemon.find(
    (pokemon) => pokemon.set.name === entry?.key,
  );
  if (!entry || !target)
    throw new Error("El objetivo del objeto ya no pertenece al equipo.");
  if (
    applyEmeraldItem(
      battle,
      target,
      session.teams[side].name,
      entry.capture.pokemon.name,
      choice.item,
      choice.moveId,
    )
  )
    onItemUsed?.(side, choice.captureId, choice.item, choice.moveId);
}

function resultsFrom(
  lines: string[],
  before: TrainerBattleSession,
  id: string,
): BattleResult[] {
  const roster = entries(before);
  const names = Object.fromEntries(
    roster.map((entry) => [entry.key, entry.label]),
  );
  const hp = Object.fromEntries(
    roster.map((entry) => [entry.key, getCurrentHp(entry.capture.pokemon)]),
  );
  const active: Record<TrainerSide, string> = {
    a: roster.find(
      (entry) =>
        entry.side === "a" &&
        entry.capture.captureId === before.teams.a.activeCaptureId,
    )!.key,
    b: roster.find(
      (entry) =>
        entry.side === "b" &&
        entry.capture.captureId === before.teams.b.activeCaptureId,
    )!.key,
  };
  const output: BattleResult[] = [];
  let current: BattleResult | undefined;
  let attacker = "";
  for (const line of lines) {
    const values = line.split("|");
    const event = values[1];
    if (["switch", "drag"].includes(event)) {
      active[values[2].startsWith("p1") ? "a" : "b"] = actorKey(values[2]);
      current = undefined;
    }
    if (event === "move" || event === "boardfuture" || event === "cant") {
      if (
        event === "move" &&
        values.some((value) => value.startsWith("[from] move:")) &&
        current
      ) {
        current.effectMessages!.push(`Movimiento invocado: ${values[3]}.`);
        continue;
      }
      const side = values[2].startsWith("p1") ? "a" : "b";
      attacker = actorKey(values[2]);
      const target =
        values[3] && event !== "cant"
          ? actorKey(values[4])
          : active[side === "a" ? "b" : "a"];
      const defender = names[target]
        ? target
        : active[side === "a" ? "b" : "a"];
      const move = event !== "cant" ? dex.moves.get(values[3]) : undefined;
      current = {
        id: `${id}:${output.length}`,
        captureId: roster.find((entry) => entry.key === attacker)!.capture
          .captureId,
        actorSide: side === "a" ? "player" : "opponent",
        attackerName: names[attacker],
        opponentName: names[defender],
        moveId: move?.num ?? 0,
        moveName: move?.name ?? "Acción impedida",
        outcome: event === "cant" ? "blocked" : "status",
        message:
          event === "cant"
            ? `No pudo actuar: ${values[3]}`
            : event === "boardfuture"
              ? "Impacto del ataque diferido."
              : values.includes("[still]")
                ? "Preparando movimiento"
                : "Movimiento ejecutado",
        hitChance: null,
        accuracyRoll: null,
        criticalChance: 0,
        criticalRoll: null,
        critical: false,
        damage: 0,
        appliedDamage: 0,
        wildHpBefore: null,
        wildHpAfter: null,
        level:
          roster.find((entry) => entry.key === attacker)!.capture.pokemon
            .level ?? 5,
        attack: null,
        defense: null,
        attackStage: null,
        defenseStage: null,
        baseDamage: null,
        stab: 1,
        effectiveness: 1,
        burn: 1,
        manualEffect: null,
        engine: "emerald",
        protocol: [],
        effectMessages: [],
        hpChanges: [],
      };
      output.push(current);
    }
    if (["boardend", "upkeep", "turn", "win", "tie"].includes(event))
      current = undefined;
    if (event === "-damage" || event === "-heal") {
      const target = actorKey(values[2]);
      const old = hp[target] ?? 0;
      const next = parseInt(values[3], 10);
      hp[target] = next;
      if (current) {
        const role = target === attacker ? "attacker" : "target";
        const change = current.hpChanges!.find(
          (entry) => entry.role === role && entry.name === names[target],
        );
        if (change) change.after = next;
        else
          current.hpChanges!.push({
            role,
            name: names[target] ?? target,
            before: old,
            after: next,
          });
        if (
          event === "-damage" &&
          role === "target" &&
          !values.some((value) => value.startsWith("[from]"))
        ) {
          current.appliedDamage = current.damage += Math.max(0, old - next);
          current.outcome = "hit";
        }
      }
    }
    if (!current) continue;
    current.protocol!.push(line);
    if (event === "-crit") current.critical = true;
    if (event === "-immune") current.outcome = "immune";
    if (event === "-fail" || event === "-miss") {
      current.outcome = "miss";
      current.message = "El movimiento falló.";
    }
    const description = describeEmeraldLine(line, names);
    if (description) current.effectMessages!.push(description);
  }
  return output;
}

export function chooseTrainerAction(
  input: TrainerBattleSession,
  side: TrainerSide,
  choice: TrainerChoice,
  options: {
    allowNetworkItem?: boolean;
    onItemUsed?: (
      side: TrainerSide,
      captureId: string,
      itemId: ConsumableItemId,
      moveId?: number,
    ) => void;
  } = {},
): TrainerBattleSession {
  if (choice.kind === "forfeit") return forfeitTrainerBattle(input, side);
  if (
    input.networkBattleId &&
    choice.kind === "item" &&
    !options.allowNetworkItem
  )
    throw new Error("Los objetos del modo manual no se usan en PvP.");
  const session = clone(input);
  const battle = loadBattle(session);
  const runtime = session.runtime!;
  const simulated = simSide(battle, side);
  if (runtime.pending[side])
    throw new Error("Este jugador ya eligió una acción. Cancélala primero.");
  if (readEmeraldRequest(simulated).waiting)
    throw new Error("Este jugador debe esperar el reemplazo rival.");
  const pending = clone(runtime.pending);
  if (choice.kind === "item") chooseTrainerItem(session, battle, side, choice);
  else {
    let internal = choice;
    if (choice.kind === "switch") {
      const entry = entries(session).find(
        (entry) =>
          entry.side === side && entry.capture.captureId === choice.captureId,
      );
      if (!entry) throw new Error("El reemplazo no pertenece al equipo.");
      internal = { kind: "switch", captureId: entry.key };
    }
    chooseEmeraldAction(battle, simulated, internal);
  }
  pending[side] = clone(choice);
  for (const forcedSide of sides) {
    const player = simSide(battle, forcedSide);
    const request = readEmeraldRequest(player);
    if (
      !pending[forcedSide] &&
      request.locked &&
      !request.forceSwitch &&
      !request.waiting &&
      request.moves.length === 1 &&
      !request.moves[0].disabled
    ) {
      const forced: TrainerChoice = {
        kind: "move",
        moveId: request.moves[0].id,
      };
      chooseEmeraldAction(battle, player, forced);
      pending[forcedSide] = forced;
    }
  }
  const committed = battle.allChoicesDone();
  const turn = battle.turn;
  const start = battle.log.length;
  if (committed) {
    const original = battle.runAction;
    battle.runAction = function (action) {
      if (action.choice === "event" && action.event === FULL_RESTORE_EVENT)
        applyTrainerFullRestore(
          session,
          this,
          action.pokemon,
          pending,
          options.onItemUsed,
        );
      const originalSlots =
        action.choice === "move"
          ? action.pokemon.baseMoveSlots.slice()
          : undefined;
      const result = original.call(this, action);
      if (originalSlots && action.choice === "move")
        retainEmeraldOriginalPp(action.pokemon, originalSlots);
      if (action.choice === "move") this.add("boardend");
      return result;
    };
    const uninstall = installRollAudit(battle);
    const roster = entries(session);
    const defeatAudit = installDefeatAudit(battle, `${session.id}:${runtime.serial + 1}`, (pokemon) => {
      const entry = roster.find((candidate) => candidate.key === pokemon.set.name &&
        candidate.side === (pokemon.side.id === "p1" ? "a" : "b"));
      return entry ? { side: entry.side, captureId: entry.capture.captureId, level: entry.capture.pokemon.level ?? 5 } : undefined;
    }, (winner) => session.rewards?.expShareEligibleSides?.includes(winner.side)
      ? session.teams[winner.side].pokemons.filter((capture) => capture.captureId !== winner.captureId).map((capture) => capture.captureId)
      : undefined);
    try {
      battle.commitChoices();
    } finally {
      uninstall();
      defeatAudit.uninstall();
      Reflect.deleteProperty(battle, "runAction");
    }
    if (defeatAudit.defeats.length) {
      session.rewards ??= { version: 1, defeats: [] };
      session.rewards.defeats.push(...defeatAudit.defeats);
    }
    delete pending.a;
    delete pending.b;
  }
  const raw = emeraldPublicLines(battle.log.slice(start));
  if (committed) {
    const id = `${session.id}:${runtime.serial + 1}`;
    const roster = entries(input);
    const names = Object.fromEntries(
      roster.map((entry) => [entry.key, entry.label]),
    );
    const initialHp = Object.fromEntries(
      roster.map((entry) => [entry.key, getCurrentHp(entry.capture.pokemon)]),
    );
    const summary: TrainerTurnSummary = {
      id,
      turn,
      completed: true,
      results: resultsFrom(raw, input, id),
      events: raw
        .map((line) => describeEmeraldLine(line, names))
        .filter((event): event is string => !!event),
      highlights: turnHighlights(raw, names, initialHp),
    };
    session.history = [summary, ...session.history].slice(0, 50);
  }
  return exportSession(session, battle, pending, runtime.serial + 1);
}

export function forfeitTrainerBattle(
  input: TrainerBattleSession,
  side: TrainerSide,
): TrainerBattleSession {
  const session = clone(input);
  const battle = loadBattle(session);
  const runtime = session.runtime!;
  if (
    runtime.pending[side] ||
    readEmeraldRequest(simSide(battle, side)).waiting
  )
    throw new Error("La rendición debe elegirse durante tu acción disponible.");
  const winner = side === "a" ? "b" : "a";
  battle.win(simSide(battle, winner));
  session.history = [
    {
      id: `${session.id}:${runtime.serial + 1}`,
      turn: runtime.turn,
      completed: true,
      results: [],
      events: [
        `${session.teams[side].name} se rindió. Victoria de ${session.teams[winner].name}.`,
      ],
      highlights: [`Rendición de ${session.teams[side].name}.`],
    },
    ...session.history,
  ].slice(0, 50);
  return exportSession(session, battle, {}, runtime.serial + 1);
}

export function cancelTrainerAction(
  input: TrainerBattleSession,
  side: TrainerSide,
): TrainerBattleSession {
  const session = clone(input);
  const battle = loadBattle(session);
  const runtime = session.runtime!;
  if (!runtime.pending[side]) return session;
  const player = simSide(battle, side);
  battle.undoChoice(side === "a" ? "p1" : "p2");
  if (player.choice.actions.length)
    throw new Error("Esta acción ya no se puede cancelar.");
  const pending = clone(runtime.pending);
  delete pending[side];
  return exportSession(session, battle, pending, runtime.serial + 1);
}
