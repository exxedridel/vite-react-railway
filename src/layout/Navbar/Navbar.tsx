import { ModeToggle } from "@/components/ui/mode-toggle";
import BattleMusicControl from "@/components/pokemon/BattleMusicControl";
import DropdownUser from "./DropdownUser";
import PlayerTurnsAccordion from "./PlayerTurnsAccordion";
import ItemSquareGiftDialog from "./ItemSquareGiftDialog";
import { useAppContext } from "@/context/AppContext";

function Navbar() {
  const { user } = useAppContext();
  return (
    <div className="my-2 flex flex-wrap items-center justify-between gap-2">
      <div className="ml-3 flex min-w-0 items-center gap-2">
        <DropdownUser />
        <ModeToggle />
        {user?.role === "player" && <ItemSquareGiftDialog key={user.id} />}
      </div>

      <div className="ml-auto mr-3 flex shrink-0 items-center gap-2">
        <BattleMusicControl compact />
        {user?.role === "player" && <PlayerTurnsAccordion key={user.id} />}
      </div>
    </div>
  );
}

export default Navbar;
