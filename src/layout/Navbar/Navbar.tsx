import { ModeToggle } from "@/components/ui/mode-toggle";
import BattleMusicControl from "@/components/pokemon/BattleMusicControl";
import DropdownUser from "./DropdownUser";
import PlayerTurnsAccordion from "./PlayerTurnsAccordion";
import { Link } from "react-router-dom";
import { MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppContext } from "@/context/AppContext";

function Navbar() {
  const { user } = useAppContext();
  return (
    <div className="my-2 flex flex-wrap items-center justify-between gap-2">
      <div className="ml-3 flex min-w-0 items-center gap-2">
        <DropdownUser />
        <ModeToggle />
        {user && (
          <Button asChild variant="outline" size="sm" className="gap-2">
            <Link to="/mensajes-prueba" aria-label="Mensajes">
              <MessageCircle className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Mensajes</span>
            </Link>
          </Button>
        )}
      </div>

      <div className="ml-auto mr-3 flex shrink-0 items-center gap-2">
        <BattleMusicControl compact />
        {user?.role === "player" && <PlayerTurnsAccordion key={user.id} />}
      </div>
    </div>
  );
}

export default Navbar;
