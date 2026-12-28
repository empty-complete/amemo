import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Button as AriaButton, Tooltip, TooltipTrigger } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { CreditAuthor } from "../../ui/Author";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { formatDate, formatValue, type ValueLike } from "../../ui/format";
import { useHintState } from "../../ui/IconButton";
import { Icon, type IconName } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { summaryOf } from "../../ui/textOf";
import { useFamily } from "../../ui/useFamily";
import { recordPath } from "../records/RecordLinks";
import { groundOf } from "./ground";

type View = components["schemas"]["RecordView"];
type Value = ValueLike & {
  property: string;
  label?: LangString;
  qualifiers?: (ValueLike & { property: string; label?: LangString })[];
};
export type Payload = {
  kind?: string;
  label: LangString;
  summary_plain?: LangString;
  description?: LangString;
  body?: LangString;
  content?: { values?: Value[] };
  tags?: string[];
  codes?: string[];
  basis?: string;
  confidence?: number;
  valid_from?: string;
  valid_to?: string;
  qualifiers?: { property: string; label?: LangString; value_text?: string }[];
};

/** Подсказка при наведении и фокусе (React Aria Tooltip); без текста — просто подпись. */
export function Hint({ text, children }: { text?: string; children: ReactNode }) {
  const state = useHintState();
  if (!text) return <span>{children}</span>;
  return (
    <TooltipTrigger {...state} delay={300} closeDelay={100}>
      <AriaButton className="hint">{children}</AriaButton>
      <Tooltip className="tip" placement="top start" offset={6}>
        {text}
      </Tooltip>
    </TooltipTrigger>
  );
}

function Row({
  icon,
  name,
  hint,
  children,
}: {
  icon: IconName;
  name: string;
  /** Что это за свойство и откуда берётся. */
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="prop">
      <dt className="k">
        <Icon name={icon} size={14} />
        <Hint text={hint}>{name}</Hint>
      </dt>
      <dd className="v">{children}</dd>
    </div>
  );
}

/** Значение параметра одной строкой: «±2 % в диапазоне 10…90 %». */
export function valueLine(v: Value, lang: string) {
  const q = (v.qualifiers ?? []).map((x) => `${pickText(x.label, lang)} ${formatValue(x, lang)}`.trim());
  return [formatValue(v, lang), ...q].filter(Boolean).join(" ");
}

/** Свойства как в Obsidian: значок типа, имя, значение; только заполненные. Технические поля — в «Как видит агент». */
export function Properties({ view, kindLabel }: { view: View; kindLabel: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const p = view.payload as unknown as Payload;
  const kind = p.kind ?? "";
  const family = useFamily();
  // описания величин — из словаря свойств: подсказка у имени значения
  const props = useQuery({ ...q.vocab("property"), enabled: !!p.content?.values?.length });
  // what a deviation replaced: the same links the page shows below, so one request for both
  const links = useQuery({ ...q.links(view.ref), enabled: kind === "deviation" });
  const was = (links.data ?? []).filter((l) => l.rel === "supersedes" && l.direction === "out");
  // «Суть» — свойство, как в Obsidian: строка над остальными, не отдельный абзац
  const summary = summaryOf(p, lang);
  const ground = groundOf(t, p.basis, view.sources.length);
  // значение параметра стоит крупно над текстом — в свойствах только остальные
  const values = (p.content?.values ?? []).slice(kind === "parameter" ? 1 : 0);
  return (
    <dl className="props" aria-label={t("record.props")}>
      {was.length > 0 && (
        <Row icon="archive" name={t("teamwork.deviation.was")}>
          {was.map(({ id, other }) => (
            <Link key={id} className="pill" data-tip="" {...recordPath(other.ref)}>
              <span className="pill__t" data-name>
                {other.label || other.ref}
              </span>
            </Link>
          ))}
        </Row>
      )}
      <Row icon="stack" name={t("record.p_kind")}>
        <span className="pill kind" data-family={family(kind)}>
          {kindLabel}
        </span>
      </Row>
      {summary && (
        <Row icon="text" name={t("record.p_summary")}>
          <span className="gist">{summary}</span>
        </Row>
      )}
      {!!view.about?.length && (
        <Row icon="link" name={t("record.p_about")}>
          {view.about.map((a) => (
            <Link key={a.ref} className="pill" data-tip="" {...recordPath(a.ref)}>
              <span className="pill__t" data-name>
                {a.label}
              </span>
            </Link>
          ))}
        </Row>
      )}
      {values.length > 0 && (
        <Row icon="ruler" name={t("record.p_values")}>
          {values.map((v) => (
            <span key={v.property} className="num">
              {pickText(v.label, lang) && (
                <span className="muted">
                  <Hint text={pickText(props.data?.find((x) => x.code === v.property)?.definition, lang)}>
                    {pickText(v.label, lang)}
                  </Hint>{" "}
                </span>
              )}
              {valueLine(v, lang)}
            </span>
          ))}
        </Row>
      )}
      {!!p.codes?.length && (
        <Row icon="hash" name={t("record.p_codes")}>
          {p.codes.map((c) => (
            <code key={c} className="code">
              {c}
            </code>
          ))}
        </Row>
      )}
      {(p.valid_from || p.valid_to) && (
        <Row icon="calendar" name={t("record.p_when")}>
          {[p.valid_from && formatDate(p.valid_from, lang), p.valid_to && formatDate(p.valid_to, lang)]
            .filter(Boolean)
            .join(" — ")}
        </Row>
      )}
      {!!p.tags?.length && (
        <Row icon="tag" name={t("record.p_tags")}>
          {p.tags.map((tag) => (
            // the records with this tag, as the tag filter of the records page shows them
            <Link key={tag} className="pill" to="/records" search={{ tag: [tag] } as never}>
              #{tag}
            </Link>
          ))}
        </Row>
      )}
      {ground && (
        <Row icon="shield" name={t("record.p_basis")}>
          {ground}
        </Row>
      )}
      {(p.qualifiers ?? [])
        .filter((q) => q.value_text)
        .map((q) => (
          <Row key={q.property} icon="dash" name={pickText(q.label, lang) || q.property}>
            {q.value_text}
          </Row>
        ))}
      <Row icon="user" name={t("record.p_by")}>
        {/* one line of text that wraps as words on a phone, not as two boxes */}
        <span>
          <CreditAuthor credit={view.credit} />
          {p.confidence != null && view.credit?.writer?.startsWith("model:") && (
            <span className="muted">
              {" · "}
              {t("record.p_confidence")} {Math.round(p.confidence * 100)} %
            </span>
          )}
        </span>
      </Row>
      {view.crystal && (
        <Row icon="crystal" name={t("crystals.switcher")}>
          <CrystalLabel name={view.crystal.name} variant="pill" />
        </Row>
      )}
    </dl>
  );
}
