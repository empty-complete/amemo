// «Не вошло: 2» · «Показать»/«Скрыть» (spec «Сейчас», «Общий редактор»): the fields where the shared text kept its own value.
// A value of a revision saved outside the room is seen by everyone in it, also by who came in later; an own value that
// gave way is seen by its person alone («Ваше»). Both values stand side by side, and a press on one sets it. Nothing
// waits for the choice: «Записать» writes what stands in the text now («Сейчас»).
import { Button } from "@heroui/react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Unfold } from "../../ui/Fold";
import { readable } from "../review/diff";
import type { SharedText } from "./collab";
import { canSet, type LeftOut } from "./fields";
import "./i18n/load";

const REF = /\b(?:atm|ent):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;

/** One value of a field, with whose it is. */
function Value({ whose, text, onPress }: { whose: string; text: string; onPress?: () => void }) {
  return (
    <button type="button" className="together-value" disabled={!onPress} onClick={onPress}>
      <span className="muted">{whose}</span> <span>{text || "—"}</span>
    </button>
  );
}

export function Left({ shared, names = {} }: { shared: SharedText; names?: Record<string, string> }) {
  const { t } = useTranslation();
  const own = Object.keys(shared.aside);
  const mine = own.length;
  // an own value that has just given way is shown at once: the person sees both before pressing «Записать» again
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
  // «Сейчас» in place of an own value alone sets nothing, so it can be pressed for a field no press can set too
  const press = (field: string, value: unknown, sets = true) =>
    (canSet(field) || !sets) && shared.state === "open" ? () => void shared.choose(field, value) : undefined;
  return (
    <span className="together-left">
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
            return (
              <li key={field}>
                <span>
                  {t(`review.field.${field}`, { defaultValue: field })}
                  {/* an older server names the field alone: the value is in that version */}
                  {!values.length && n ? ` · ${t("live.left_version", { n })}` : ""}
                </span>
                {values.length > 0 && (
                  <Value
                    whose={t("live.now")}
                    text={text(shared.fields[field])}
                    onPress={press(field, shared.fields[field], !places.every((p) => p.mine))}
                  />
                )}
                {values.map((p) => (
                  <Value
                    key={p.mine ? "mine" : "theirs"}
                    whose={p.mine ? t("live.yours") : p.name?.trim() || t("live.someone")}
                    text={text(p.value)}
                    onPress={press(field, p.value)}
                  />
                ))}
              </li>
            );
          })}
        </ul>
      </Unfold>
    </span>
  );
}
