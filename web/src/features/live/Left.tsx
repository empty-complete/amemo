// «Не вошло: 2» · «Показать»/«Скрыть» (spec «Сейчас», «Общий редактор»): the fields where the shared text kept its own
// value. A value of a revision saved outside the room is seen by everyone in it, also by who came in later; an own
// value that gave way is seen by its person alone («Моё»). «Выберите: заголовок» — the values as rows, the one that
// stands now is marked; a press on a row sets it at once, on the marked one it leaves it. Nothing waits for the
// choice: «Готово» writes what stands in the text now («Сейчас»).
import { Button } from "@heroui/react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Unfold } from "../../ui/Fold";
import { Radios } from "../../ui/Radios";
import { readable } from "../review/diff";
import type { SharedText } from "./collab";
import { canSet, type LeftOut } from "./fields";
import "./i18n/load";

const REF = /\b(?:atm|ent):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;

type Side = "now" | "mine" | "theirs";

export function Left({ shared, names = {} }: { shared: SharedText; names?: Record<string, string> }) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const own = Object.keys(shared.aside);
  const mine = own.length;
  // an own value that has just given way is shown at once: the person sees both before pressing «Готово» again
  const [open, setOpen] = useState(mine > 0);
  useEffect(() => {
    if (mine) setOpen(true);
  }, [mine]);
  const left: LeftOut[] = [
    ...shared.left,
    ...own.map((field) => ({ field, value: shared.aside[field], mine: true })),
  ];
  const fields = [...new Set(left.map((p) => p.field))];
  if (!fields.length) return null;
  const text = (v: unknown) => readable(v).replace(REF, (ref) => names[ref] ?? ref);
  const lower = (name: string) => name.charAt(0).toLocaleLowerCase(i18n.language) + name.slice(1);
  const row = (value: Side, v: unknown, whose: string, set: boolean) => ({
    value,
    label: <span className="together-value">{text(v) || "—"}</span>,
    detail: whose,
    disabled: !set,
  });
  return (
    <div className="recsync together-left">
      <span className="muted">{t("live.left_out", { count: fields.length })}</span>
      <Button size="sm" variant="ghost" onPress={() => setOpen((o) => !o)} aria-expanded={open}>
        {t(open ? "live.hide" : "live.show")}
      </Button>
      <Unfold open={open}>
        <ul>
          {fields.map((field) => {
            const places = left.filter((p) => p.field === field);
            const values = places.filter((p) => "value" in p);
            const n = places.find((p) => p.revision)?.revision;
            const name = t(`review.field.${field}`, { defaultValue: field });
            const inside = shared.state === "open";
            const sets = inside && canSet(field);
            // «Сейчас» in place of an own value alone sets nothing: it can be pressed where no press can set too
            const keeps = sets || (inside && places.every((p) => p.mine));
            return (
              <li key={field}>
                <span id={`${ids}-${field}`}>
                  {values.length && keeps ? t("live.choose", { field: lower(name) }) : name}
                  {/* an older server names the field alone: the value is in that version */}
                  {!values.length && n ? ` · ${t("live.left_version", { n })}` : ""}
                </span>
                {values.length > 0 && (
                  <Radios<Side>
                    atOnce
                    labelledBy={`${ids}-${field}`}
                    value="now"
                    options={[
                      row("now", shared.fields[field], t("live.now"), keeps),
                      ...values.map((p) =>
                        p.mine
                          ? row("mine", p.value, t("live.yours"), sets)
                          : row("theirs", p.value, p.name?.trim() || t("live.someone"), sets),
                      ),
                    ]}
                    onChange={(side) => {
                      const picked = values.find((p) => !!p.mine === (side === "mine"));
                      void shared.choose(field, side === "now" ? shared.fields[field] : picked?.value);
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </Unfold>
    </div>
  );
}
