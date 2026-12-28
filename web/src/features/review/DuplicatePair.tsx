// Пункт очереди «дубликат» (спецификация дубликатов): обе записи рядом (на телефоне — одна под другой), что
// совпадает и что различается, фраза Каталиста у пары по смыслу. Действия — в полосе решения (DuplicateDecide).
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { type LangString, pickText } from "../../ui/lang";
import { StatusText } from "../../ui/StatusText";
import { summaryOf, textOf, wholeText } from "../../ui/textOf";
import { DistinctMark } from "../record/DistinctMarks";
import { recordPath } from "../records/RecordLinks";
import "./duplicate.css";
import "../documents/i18n/load";
import { CreditAuthor } from "../../ui/Author";

type View = components["schemas"]["RecordView"];
type Pair = components["schemas"]["DuplicatePair"];

function Side({ view, keep, pages }: { view: View; keep: boolean; pages?: number | null }) {
  const { t, i18n } = useTranslation();
  const p = view.payload as {
    label?: LangString;
    aliases?: string[];
  };
  const text = summaryOf(p, i18n.language) || textOf(p, i18n.language);
  return (
    <section className="dpair__side" aria-label={pickText(p.label, i18n.language) || view.ref}>
      <p className="dpair__role muted">{keep ? t("dup.stays") : t("dup.goes")}</p>
      <h2 className="dpair__name">
        <Link {...recordPath(view.ref)}>{pickText(p.label, i18n.language) || view.ref}</Link>
      </h2>
      {!!p.aliases?.length && <p className="muted">{p.aliases.join(" · ")}</p>}
      <p className="muted dpair__meta">
        <StatusText status={view.status} />
        {/* each part is whole: a line never begins with a dot of its own */}
        <span>
          <CreditAuthor credit={view.credit} />
        </span>
        <span>{formatDate(view.recorded_at, i18n.language)}</span>
        {pages != null && <span>{t("docs.pair.pages", { n: pages })}</span>}
      </p>
      {text ? (
        <p className="dpair__text">{text}</p>
      ) : (
        !wholeText(p, i18n.language) && <p className="muted">{t("record.no_body")}</p>
      )}
    </section>
  );
}

type Claim = { id: string; agent: string; reason: string };

export function DuplicatePair({ pair, record, claim }: { pair: Pair; record: View; claim?: Claim }) {
  const { t } = useTranslation();
  const field = (f: string) => t(`dup.f.${f}`, { defaultValue: f.replaceAll("_", " ") });
  return (
    <section className="widget dpair" aria-label={t("dup.title")}>
      <p className="dpair__why">
        <Icon name="merge" />
        {t(`dup.rule.${pair.rule}`)}
        {pair.why && <span className="muted"> · {pair.why}</span>}
      </p>
      {claim && (
        <DistinctMark
          person
          mark={{
            id: claim.id,
            agent: claim.agent,
            reason: claim.reason,
            by_person: false,
            other: { ref: pair.other.ref, label: null },
          }}
        />
      )}
      <div className="dpair__cols">
        <Side view={pair.other} keep pages={pair.files?.pages[0]} />
        <Side view={record} keep={false} pages={pair.files?.pages[1]} />
      </div>
      <ul className="dpair__cmp">
        {pair.files?.other_file && (
          <li>
            <Icon name="dash" /> {t("source.state.other_file")}
            {pair.files.differ != null && <> · {t("docs.pair.differ", { n: pair.files.differ })}</>}
          </li>
        )}
        {pair.same.length > 0 && (
          <li>
            <Icon name="check" /> {t("dup.same")}: {pair.same.map(field).join(", ")}
          </li>
        )}
        {pair.differs.length > 0 && (
          <li>
            <Icon name="dash" /> {t("dup.differs")}: {pair.differs.map(field).join(", ")}
          </li>
        )}
      </ul>
    </section>
  );
}
