import { useState } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { useGameTurns } from "@/hooks/useGameTurns";
import { GAME_TURN_OPTIONS } from "@/lib/gameTurns";

/** Manual record only: these controls do not execute game or WebSocket actions. */
export default function PlayerTurnsAccordion() {
  const [open, setOpen] = useState("");
  const { state, error, busy, toggleAction, finishTurn, retry } =
    useGameTurns();
  const unavailable = !state || busy || !!error;

  const finish = async () => {
    if (unavailable || !state.draft.length) return;
    if (await finishTurn()) setOpen("");
  };

  return (
    <Accordion
      type="single"
      collapsible
      value={open}
      onValueChange={setOpen}
      className="relative shrink-0"
    >
      <AccordionItem value="turn" className="border-0">
        <AccordionTrigger
          data-testid="game-turn-trigger"
          className="h-9 gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm tabular-nums shadow-sm hover:bg-accent hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="whitespace-nowrap">Turno {state?.turn ?? 1}</span>
        </AccordionTrigger>
        <AccordionContent className="absolute right-0 top-full z-50 mt-2 max-h-[calc(100dvh-6rem)] w-72 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-xl border bg-card text-card-foreground shadow-lg">
          <div className="space-y-3 px-3 pt-3" aria-busy={busy}>
            <fieldset disabled={unavailable} className="space-y-1">
              <legend className="mb-2 text-sm font-medium">
                ¿Qué hiciste en este turno?
              </legend>
              {GAME_TURN_OPTIONS.map((option) => (
                <label
                  key={option.id}
                  className={`flex min-h-[40px] items-center gap-3 rounded-md px-2 py-2 text-sm ${unavailable ? "cursor-default opacity-60" : "cursor-pointer hover:bg-muted"}`}
                >
                  <input
                    type="checkbox"
                    data-testid={`game-turn-option-${option.id}`}
                    checked={state?.draft.includes(option.id) ?? false}
                    onChange={() => void toggleAction(option.id)}
                    className="h-4 w-4 shrink-0 accent-[hsl(var(--brand))]"
                  />
                  {option.label}
                </label>
              ))}
            </fieldset>
            {error && (
              <div className="space-y-2">
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={retry}
                >
                  Reintentar
                </Button>
              </div>
            )}
            <div className="border-t pt-3">
              <Button
                type="button"
                data-testid="game-turn-finish"
                className="w-full"
                disabled={unavailable || !state?.draft.length}
                onClick={() => void finish()}
              >
                Terminar turno
              </Button>
            </div>
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
