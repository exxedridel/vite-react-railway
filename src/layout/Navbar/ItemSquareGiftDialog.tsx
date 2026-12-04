import { useState } from "react";
import { Gift, Loader2 } from "lucide-react";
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
import { SHOP_ITEMS } from "@/lib/adminShop";
import { useItemSquareGift } from "@/hooks/useItemSquareGift";

export default function ItemSquareGiftDialog() {
  const [open, setOpen] = useState(false);
  const gift = useItemSquareGift();
  const received = gift.receipt?.status === "granted" ? gift.receipt : null;
  const item = SHOP_ITEMS.find((entry) => entry.id === received?.itemId);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="shrink-0"
          aria-label="Recibir regalo de casilla"
          title="Regalo de casilla"
          data-testid="item-square-trigger"
        >
          <Gift className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] overflow-y-auto rounded-xl sm:max-w-[400px]">
        <DialogHeader>
          <DialogTitle>Regalo de casilla</DialogTitle>
          <DialogDescription>
            Confirma que estás en una casilla de regalo para recibir un objeto.
            Puedes recibir un regalo por turno.
          </DialogDescription>
        </DialogHeader>
        <div
          className="flex flex-col items-center gap-4 py-3"
          aria-live="polite"
        >
          <svg
            viewBox="0 0 64 64"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            className="h-24 w-24 text-muted-foreground"
            aria-hidden="true"
          >
            <circle cx="32" cy="32" r="25" />
            <path d="M7 32h17m16 0h17" />
            <circle cx="32" cy="32" r="8" />
            <circle cx="32" cy="32" r="3" />
          </svg>
          {received && item ? (
            <div
              data-testid="item-square-result"
              className="space-y-3 text-center"
            >
              <p
                className="text-sm text-muted-foreground"
                data-testid="item-square-roll"
              >
                D20 (0–19):{" "}
                <strong className="text-foreground">{received.roll}</strong>
              </p>
              <div className="flex items-center justify-center gap-2">
                <img
                  src={item.image}
                  alt=""
                  className="h-9 w-9 [image-rendering:pixelated]"
                />
                <p data-testid="item-square-item" className="font-semibold">
                  1 {item.name}
                </p>
              </div>
              <p className="text-sm text-muted-foreground">
                Ya está en tu Bag. Regalo del turno {received.turn}.
              </p>
            </div>
          ) : gift.busy ? (
            <p
              role="status"
              className="flex items-center gap-2 text-sm text-muted-foreground"
            >
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Recuperando tu regalo…
            </p>
          ) : gift.pending ? (
            <p
              role="status"
              className="text-center text-sm text-muted-foreground"
            >
              Hay un regalo pendiente de confirmar. Recupéralo para conocer su
              resultado.
            </p>
          ) : !gift.available && !gift.error ? (
            <p
              role="status"
              className="text-center text-sm text-muted-foreground"
            >
              {gift.unavailableReason}
            </p>
          ) : null}
          {gift.error && (
            <p role="alert" className="text-center text-sm text-destructive">
              {gift.error}
            </p>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="outline" onClick={() => setOpen(false)}>
            {received ? "Cerrar" : "Cancelar"}
          </Button>
          {!received &&
            (gift.pending || gift.error ? (
              <Button
                data-testid="item-square-confirm"
                disabled={gift.busy}
                onClick={gift.retry}
              >
                {gift.pending ? "Recuperar regalo" : "Reintentar"}
              </Button>
            ) : (
              <Button
                data-testid="item-square-confirm"
                disabled={!gift.available || gift.busy}
                onClick={() => void gift.claim()}
              >
                Confirmar y recibir regalo
              </Button>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
