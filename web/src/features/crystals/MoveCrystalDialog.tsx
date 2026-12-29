// «Перенести в кристалл» (Figma P-02, P-05): the selected rows of a list, or one record its server refused. The
// crystal they are in stands dimmed, «сейчас здесь»; when they sit in different ones, each says how many it has, and
// those already in the chosen crystal stay where they are.
import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { Radios } from "../../ui/Radios";
import { Window, WindowFoot } from "../../ui/Window";
import { type Crystal, sortCrystals, useCrystal } from "./choice";
import { useMoveToCrystal } from "./move";
import "../write/move.css";
import "./crystals.css";

export function MoveCrystalDialog({
  records,
  count,
  refs,
  onClose,
  onMoved,
  onUndo,
}: {
  /** The records with their crystal when known (one record, or the loaded selected rows). */
  records: { crystal?: { id: string } }[];
  /** How many records move (all rows under a filter may be more than the loaded ones). */
  count: number;
  /** The refs to move; a function for «all under the filter» (read page by page). */
  refs: string[] | (() => Promise<string[]>);
  onClose: () => void;
  onMoved?: () => void;
  onUndo?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { crystals } = useCrystal();
  const move = useMoveToCrystal();
  const single = count === 1;
  const places = records.flatMap((r) => (r.crystal ? [r.crystal.id] : []));
  // «all under the filter» may be more than the loaded rows: then nobody can say who is where
  const known = places.length === count;
  const here = (id: string) => (known ? places.filter((x) => x === id).length : 0);
  // a cloud crystal takes records only by publishing («Опубликовать»): it is here only when the record is in it
  const shown = sortCrystals(crystals, i18n.language).filter((c) => !c.remote || here(c.id) > 0);
  const [to, setTo] = useState<string | null>(null);
  const target = shown.find((c) => c.id === to);
  // Only the records that actually move count in the confirmation.
  const mixed = known && new Set(places).size > 1;
  const moving = target ? count - here(target.id) : count;
  const option = (c: Crystal) => {
    const n = here(c.id);
    const reason = n === count ? t("crystals.now_here") : n > 0 ? n.toLocaleString(i18n.language) : "";
    return {
      value: c.id,
      disabled: n === count,
      label: (
        <>
          <Icon name={c.remote ? "cloud" : "crystal"} />
          <span className="mv__name" data-name>
            {c.name}
          </span>
          {reason && " "}
          <small className="mv__why">
            {reason && <span>{reason}</span>}
            {to === c.id && <Icon name="tick" className="mv__tick" />}
          </small>
        </>
      ),
    };
  };
  const confirm = () => {
    if (!target) return;
    move(
      refs,
      target.id,
      single
        ? t("crystals.moved_one", { to: target.name })
        : t("crystals.moved_many", { count: moving, to: target.name }),
      onUndo,
    );
    onMoved?.();
    onClose();
  };
  return (
    <Window
      className="modal move-window"
      title={single ? t("crystals.move_one_title") : t("crystals.move_title", { count })}
      onOpenChange={(open) => !open && onClose()}
    >
      <div className="mv">
        {mixed && <small className="crymove__counts">{t("crystals.now_here")}</small>}
        <Radios
          rows={{ list: "mv__tree", item: "mv__row" }}
          label={t("crystals.list")}
          value={to}
          onChange={setTo}
          options={shown.map(option)}
        />
      </div>
      {!single && !known && <p className="crymove__note">{t("crystals.move_note")}</p>}
      <WindowFoot>
        <Button size="sm" variant="outline" onPress={onClose}>
          {t("crystals.cancel")}
        </Button>
        <Button size="sm" isDisabled={!target} onPress={confirm}>
          {t("crystals.move_do_single")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
