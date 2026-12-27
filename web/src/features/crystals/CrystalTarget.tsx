// Where a new thought goes: the pill in the row of the capture field, the one owner of this choice (choice.ts). The name
// always stands, cut with «…». Only the crystals one may write to are offered; with a single crystal there is nothing
// to choose and nothing to mistake.
import { useTranslation } from "react-i18next";
import { writeGate } from "../team/state";
import { CrystalPill } from "./CrystalSelect";
import { rememberTarget, useTarget } from "./choice";
import "./crystals.css";

export function CrystalTarget() {
  const { t } = useTranslation();
  const { crystal, usual, crystals } = useTarget();
  if (!crystal || crystals.length < 2) return null;
  return (
    <CrystalPill
      label={t("crystals.target")}
      className="crystal-target"
      crystals={crystals.filter(
        (c) => c.id === crystal.id || (c.purpose !== "catalyst" && !writeGate(c.remote).create),
      )}
      crystal={crystal}
      onSelect={(id) => rememberTarget(id === usual?.id ? null : id)}
    />
  );
}
