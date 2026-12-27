// Only the button beside the plus changes where a thought goes. A sole cloud destination is still named.
import { useTranslation } from "react-i18next";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { writeGate } from "../team/state";
import { CrystalPill } from "./CrystalSelect";
import { rememberTarget, useTarget } from "./choice";
import "./crystals.css";

export function CrystalTarget({ cloud }: { cloud: boolean }) {
  const { t } = useTranslation();
  const { crystal, usual, crystals } = useTarget();
  if (!crystal) return null;
  const choices = crystals.filter(
    (c) => c.id === crystal.id || (c.purpose !== "catalyst" && !writeGate(c.remote).create),
  );
  if (choices.length < 2) {
    if (!cloud && !crystal.remote) return null;
    return (
      <span className="crystal-target">
        <CrystalLabel name={crystal.name} />
      </span>
    );
  }
  return (
    <CrystalPill
      label={t("crystals.target")}
      className="crystal-target"
      crystals={choices}
      crystal={crystal}
      onSelect={(id) => rememberTarget(id === usual?.id ? null : id)}
    />
  );
}
