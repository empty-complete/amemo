// The empty values of a thing under «Все поля»: what is typed waits in the draft (Draft.facts) and goes with the text,
// each value as a record of its own about the thing (valueText.factProposals).
import { useTranslation } from "react-i18next";
import { unitLabel } from "../../ui/format";
import type { Blank } from "../record/Facts";
import { FieldRow } from "./fields";
import type { Draft } from "./proposal";
import { typedValue } from "./valueText";

export function Blanks({
  blanks,
  draft,
  onChange,
}: {
  blanks: readonly Blank[];
  draft: Draft;
  onChange: (next: Draft) => void;
}) {
  const { i18n } = useTranslation();
  const lang = i18n.language;
  const { facts = [] } = draft;
  const type = ({ property, name, unit }: Blank, raw: string) => {
    const rest = facts.filter((f) => f.property !== property);
    const typed = { property, label: name, raw, value: typedValue(raw, { unit }, lang) };
    const next = raw.trim() ? [...rest, typed] : rest;
    onChange({ ...draft, facts: next.length ? next : undefined });
  };
  return blanks.map((b) => (
    <FieldRow key={b.property} p={{}} name={b.name} icon="ruler">
      <input
        className="fld"
        aria-label={b.name}
        placeholder={b.unit && unitLabel(b.unit, lang)}
        value={facts.find((f) => f.property === b.property)?.raw ?? ""}
        onChange={(e) => type(b, e.target.value)}
      />
    </FieldRow>
  ));
}
