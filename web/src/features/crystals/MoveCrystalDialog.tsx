// «Перенести в кристалл» (Figma P-02, P-05): one record from its page, or the selected rows of a list. A single
// record's own crystal is not offered; several records may sit in different crystals, so every crystal is offered
// and the ones already in the chosen crystal stay where they are.
import { Button } from "@heroui/react";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay, Radio, RadioGroup } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { type Crystal, sortCrystals, useCrystal } from "./choice";
import { useMoveToCrystal } from "./move";
import "../write/write.css";
import "./crystals.css";

type Place = { id: string; name: string };

/** «2 записи в «Obsidian», 1 в «Основной»»: crystals of the records, the largest group first. */
function groups(places: Place[]) {
  const by = new Map<string, { name: string; n: number }>();
  for (const p of places) by.set(p.id, { name: p.name, n: (by.get(p.id)?.n ?? 0) + 1 });
  return [...by.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

export function MoveCrystalDialog({
  records,
  count,
  refs,
  onClose,
  onMoved,
}: {
  /** The records with their crystal when known (one record, or the loaded selected rows). */
  records: { ref: string; label: string; crystal?: Place }[];
  /** How many records move (all rows under a filter may be more than the loaded ones). */
  count: number;
  /** The refs to move; a function for «all under the filter» (read page by page). */
  refs: string[] | (() => Promise<string[]>);
  onClose: () => void;
  onMoved?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { crystals } = useCrystal();
  const move = useMoveToCrystal();
  const single = count === 1 && records.length === 1 ? records[0] : undefined;
  const places = records.length === count ? records.flatMap((r) => (r.crystal ? [r.crystal] : [])) : [];
  const known = places.length === count ? groups(places) : [];
  // one crystal for them all: it is not offered, and nothing needs explaining
  const same = known.length === 1 ? known[0] : undefined;
  const current = same ? places[0]?.id : undefined;
  // a cloud crystal takes records only by publishing («Опубликовать»): it is not offered as a target
  const offered: Crystal[] = sortCrystals(crystals, i18n.language).filter(
    (c) => c.id !== current && !c.remote,
  );
  const [to, setTo] = useState<string | null>(null);
  const target = offered.find((c) => c.id === to);
  const title = single ? t("crystals.move_one_title") : t("crystals.move_title", { count });
  const body = single
    ? single.crystal
      ? t("crystals.move_one_text", { label: single.label, crystal: single.crystal.name })
      : t("crystals.move_one_links")
    : same
      ? t("crystals.move_same", { crystal: same.name })
      : known.length > 1
        ? t("crystals.move_where", {
            where: t(`crystals.in_crystals_${Math.min(known.length, 5)}`, { count: known.length }),
            groups: known
              .map((g, i) =>
                i === 0
                  ? t("crystals.move_group_first", { count: g.n, name: g.name })
                  : t("crystals.move_group", { count: g.n, name: g.name }),
              )
              .join(", "),
          })
        : "";
  const confirm = () => {
    if (!target) return;
    move(
      refs,
      target.id,
      single || count === 1
        ? t("crystals.moved_one", { to: target.name })
        : t("crystals.moved_many", { count, to: target.name }),
    );
    onMoved?.();
    onClose();
  };
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal crymove">
        <Dialog className="modal__in" aria-describedby={body ? "crymove-text" : undefined}>
          <Heading slot="title">{title}</Heading>
          {body && (
            <p id="crymove-text" className="crymove__text">
              {body}
            </p>
          )}
          <RadioGroup aria-label={t("crystals.list")} className="crymove__list" value={to} onChange={setTo}>
            {offered.map((c) => (
              <Radio key={c.id} value={c.id} className="crymove__opt">
                {({ isSelected }) => (
                  <>
                    <span className="crymove__name" title={c.name}>
                      {c.name}
                    </span>
                    {isSelected && <Icon name="check" />}
                  </>
                )}
              </Radio>
            ))}
          </RadioGroup>
          {!single && !same && <p className="crymove__note">{t("crystals.move_note")}</p>}
          <div className="crymerge__actions crymove__actions">
            <Button size="sm" variant="ghost" onPress={onClose}>
              {t("crystals.cancel")}
            </Button>
            <Button size="sm" isDisabled={!target} onPress={confirm}>
              {single ? t("crystals.move_do_single") : t("crystals.move_do", { count })}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
