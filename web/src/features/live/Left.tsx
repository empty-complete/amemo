// Values left out of the shared text, one field at a time. A press on a row decides it at once.
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Radios } from "../../ui/Radios";
import { readable } from "../review/diff";
import type { SharedText } from "./collab";
import { canSet, type LeftOut } from "./fields";
import "../record/choice.css";
import "./i18n/load";

const REF = /\b(?:atm|ent):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;

type Side = "now" | "mine" | "theirs";

export function Left({ shared, names = {} }: { shared: SharedText; names?: Record<string, string> }) {
  const { t } = useTranslation();
  const ids = useId();
  const own = Object.keys(shared.aside);
  const left: LeftOut[] = [
    ...shared.left,
    ...own.map((field) => ({ field, value: shared.aside[field], mine: true })),
  ];
  const fields = [...new Set(left.map((p) => p.field))];
  if (!fields.length) return null;
  const text = (v: unknown) => readable(v).replace(REF, (ref) => names[ref] ?? ref);
  const row = (value: Side, v: unknown, whose: string, set: boolean) => ({
    value,
    label: whose,
    detail: <span className="together-value">{text(v) || "—"}</span>,
    disabled: !set,
  });
  return (
    <ul className="together-left">
      {fields.map((field) => {
        const places = left.filter((p) => p.field === field);
        const values = places.filter((p) => "value" in p);
        const n = places.find((p) => p.revision)?.revision;
        const name =
          field === "label" ? t("live.title") : t(`review.field.${field}`, { defaultValue: field });
        const inside = shared.state === "open";
        const sets = inside && canSet(field);
        // «Сейчас» in place of an own value alone sets nothing: it can be pressed where no press can set too
        const keeps = sets || (inside && places.every((p) => p.mine));
        return (
          <li key={field} className="join__choice">
            <span className="join__name" id={`${ids}-${field}`}>
              {name}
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
  );
}
