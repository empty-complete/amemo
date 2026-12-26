// A list of names of a card (authors, editors, translators): one row per person, family name and given name, «Добавить»
// and «Убрать». A name that came as one line (an organisation, CSL literal) stays one field.
import { useTranslation } from "react-i18next";
import { IconButton } from "../../../ui/IconButton";
import { Icon } from "../../../ui/icons";
import { type Name, nameText } from "./bib";
import "../i18n/load";

/** The list as it goes into the body: empty rows dropped, the parts trimmed. */
export function cleanNames(list: Name[]): Name[] {
  return list
    .map((n) => {
      if (n.literal !== undefined) return n.literal.trim() ? { ...n, literal: n.literal.trim() } : null;
      const family = (n.family ?? "").trim();
      const given = (n.given ?? "").trim();
      if (!family && !given) return null;
      const { family: _f, given: _g, ...rest } = n;
      return { ...rest, ...(family ? { family } : {}), ...(given ? { given } : {}) };
    })
    .filter((n): n is Name => n !== null);
}

export function NamesView({ list }: { list: Name[] }) {
  return <>{list.map(nameText).filter(Boolean).join(", ")}</>;
}

export function Names({
  label,
  list,
  onChange,
}: {
  label: string;
  list: Name[];
  onChange: (list: Name[]) => void;
}) {
  const { t } = useTranslation();
  const set = (i: number, part: Partial<Name>) =>
    onChange(list.map((n, j) => (j === i ? { ...n, ...part } : n)));
  return (
    <fieldset className="card-names">
      <legend>{label}</legend>
      {list.map((n, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id; a row moves only by «Убрать»
        <div className="card-names__row" key={i}>
          {n.literal !== undefined ? (
            <input
              className="fld"
              aria-label={label}
              value={n.literal}
              onChange={(e) => set(i, { literal: e.target.value })}
            />
          ) : (
            <>
              <input
                className="fld"
                aria-label={t("docs.field.family")}
                placeholder={t("docs.field.family")}
                value={n.family ?? ""}
                onChange={(e) => set(i, { family: e.target.value })}
              />
              <input
                className="fld"
                aria-label={t("docs.field.given")}
                placeholder={t("docs.field.given")}
                value={n.given ?? ""}
                onChange={(e) => set(i, { given: e.target.value })}
              />
            </>
          )}
          <IconButton
            icon="cross"
            label={t("docs.card.do.drop_name")}
            onPress={() => onChange(list.filter((_, j) => j !== i))}
          />
        </div>
      ))}
      <button
        type="button"
        className="card-names__add"
        onClick={() => onChange([...list, { family: "", given: "" }])}
      >
        <Icon name="plus" size={14} />
        {t("docs.card.do.add_name")}
      </button>
    </fieldset>
  );
}
