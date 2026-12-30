// The bibliography of a document as it is read (atoms/FINAL 3.7): the filled fields in rows «word – value» with those of
// every record, in the order of the type; what one seldom looks for (the language, the Latin form, the label) stands
// under «Ещё 4 ⌄». The title is the title of the page. An older version is compared row by row.
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../../api/queries";
import { usePageMemory } from "../../../app/tabs/memory";
import { Icon } from "../../../ui/icons";
import { Change, FactRow } from "../../record/Facts";
import { ownService } from "../../record/rights";
import { cardOf } from "../../write/card";
import {
  ALL,
  type Bib,
  type CardType,
  DATES,
  dateText,
  fieldKey,
  fieldsOf,
  languageName,
  NAMES,
  names,
  nameText,
  openLink,
  plainText,
  SELDOM,
  typeOf,
} from "./bib";
import { useTypes } from "./query";
import "../i18n/load";

type Payload = Record<string, unknown>;
type Said = { text: string; link?: string };

function useSaid(code: string) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  return (field: string, bib: Bib): Said => {
    const value = bib[field];
    if (NAMES.has(field)) return { text: names(value).map(nameText).filter(Boolean).join(", ") };
    if (field === "type")
      return { text: code === "document" ? "" : t(`docs.types.${code}`, { defaultValue: code }) };
    if (field === "status" && value === "retracted") return { text: t("docs.card.retracted") };
    if (field === "language") return { text: languageName(value, lang) };
    const text = DATES.has(field) ? dateText(value) : plainText(value);
    const link = field === "DOI" || field === "URL" ? openLink({ [field]: value }) : null;
    return link ? { text, link } : { text };
  };
}

export default function CardRows({ payload, base }: { payload: Payload; base?: Payload }) {
  const { t } = useTranslation();
  const [all, setAll] = usePageMemory("record.open.card", false);
  const session = useQuery(q.session());
  const own = ownService(session.data);
  const types = useTypes(own);
  const known: CardType[] = types.data ?? [];
  const now = cardOf(payload);
  const was = base && cardOf(base);
  const code = typeOf(now.bib, known);
  const said = useSaid(code);
  // the order is that of the type: without it the rows would change their places
  if (session.isPending || (own && types.isPending)) return null;
  const retracted = now.bib.status === "retracted";
  const { first, more } = fieldsOf({ ...was?.bib, ...now.bib }, code, known);
  const fields = [...new Set(["type", ...(retracted ? ["status"] : []), ...first, ...more])];
  const name = (field: string) => {
    if (field === "type") return t("docs.card.type");
    if (field === "citation-key") return t("docs.card.label");
    return t(`docs.field.${fieldKey(field, code)}`, { defaultValue: field });
  };
  const rows = [
    ...[...fields.filter((field) => field !== "title"), "citation-key"].map((field) => ({
      key: field,
      name: name(field),
      now: said(field, now.bib),
      was: was && said(field, was.bib).text,
      seldom: SELDOM.has(field),
    })),
    ...ALL.map((field) => ({
      key: `en-${field}`,
      name: t("docs.card.latin", { field: name(field) }),
      now: said(field, now.en),
      was: was && said(field, was.en).text,
      seldom: true,
    })),
  ].filter((r) => r.now.text || r.was);
  // what changed since the compared version is never behind a press
  const late = rows.filter((r) => r.seldom && !(was && r.was !== r.now.text));
  const seen = all ? rows : rows.filter((r) => !late.includes(r));
  const draw = ({ now, was }: { now: Said; was?: string }): ReactNode => {
    if (now.link && (was === undefined || was === now.text))
      return (
        <a href={now.link} target="_blank" rel="noreferrer noopener">
          {now.text}
        </a>
      );
    return <Change was={was} now={now.text} />;
  };
  if (!rows.length) return null;
  return (
    <>
      {seen.length > 0 && (
        <dl className="facts">
          {seen.map((r) => (
            <FactRow key={r.key} name={r.name}>
              <span className={r.key === "status" && retracted ? "rec__bad" : undefined}>{draw(r)}</span>
            </FactRow>
          ))}
        </dl>
      )}
      {late.length > 0 && (
        <button type="button" className="morebtn" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("page.less") : t("page.more_n", { count: late.length })}
          <Icon name="down" size={14} className="turns" />
        </button>
      )}
    </>
  );
}
