import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { formatValue, unitLabel } from "../../ui/format";
import { langString } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { RecordRow } from "../records/RecordList";
import { useRemoteOf } from "../team/state";
import { usePlaceAbout } from "../team-work/allowed";
import { useSubmit } from "../write/useSubmit";
import { CardTable, ExtraValues, type Fill, usePropertyName } from "./properties/CardTable";
import { type Card, ORDER, summarize } from "./properties/card";
import { Notes } from "./properties/Notes";
import "../records/records.css";
import "./properties/card.css";
import { Fold } from "../../ui/Fold";
import { useKindVocab } from "../crystals/kindVocab";

function Summary({ card }: { card: Card }) {
  const { t } = useTranslation();
  const name = usePropertyName();
  const s = summarize(card, (f) => name(f.property, f.label));
  const line = [
    t("card.summary", { known: s.parts.known, total: s.total }),
    [
      s.parts.conflict ? t("card.conflicts", { count: s.parts.conflict }) : "",
      s.parts.asked ? t("card.asked_n", { count: s.parts.asked }) : "",
      s.blockers.length ? t("card.blockers_n", { count: s.blockers.length }) : "",
    ]
      .filter(Boolean)
      .join(", ")
      // второе предложение строки — с заглавной: «Известно 2 из 4. Нет обязательного: …»
      .replace(/^./, (c) => c.toLocaleUpperCase()),
  ]
    .filter(Boolean)
    .join(" ")
    .replace(/([^.])$/, "$1.");
  return (
    <div className="fill">
      <div className="fill__bar" role="img" aria-label={line}>
        {ORDER.filter((st) => s.parts[st]).map((st) => (
          <span key={st} data-state={st} style={{ flexGrow: s.parts[st] }} />
        ))}
      </div>
      <p className="fill__line">{line}</p>
      {/* перечень незаполненного — по запросу: стена из сорока полей в строку не читается */}
      {s.blockers.length > 0 && (
        <Fold className="fill__more" summary={t("card.blockers_show")}>
          <ul>
            {s.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Fold>
      )}
    </div>
  );
}

/** Заполнение свойств на месте: значение, вопрос или принятое умолчание — новые записи «о» этой. Ложатся в её кристалл,
 * когда он их принимает, иначе — к себе. Запись облачного кристалла: строка с «Отменить» говорит, кто это увидит. */
function useFill(recordRef: string, crystal: string | undefined, card: Card | undefined): Fill {
  const { t, i18n } = useTranslation();
  const submit = useSubmit();
  const place = usePlaceAbout(crystal);
  const { remote } = useRemoteOf(crystal);
  const about = [recordRef];
  const write = (
    kind: "parameter" | "question",
    label: string,
    what: string,
    payload: Record<string, unknown>,
  ) => {
    const to = place(kind);
    const seen = to?.remote ? t("session.saved_seen", { crystal: to.name }) : t("session.saved_own");
    submit(
      {
        proposals: [
          {
            target: "atom",
            record_id: null,
            payload: { kind, label: langString(label, i18n.language), about, ...payload },
          },
        ],
        crystal: to?.id,
      },
      {
        label,
        what,
        toast: to && remote ? seen : undefined,
        kind,
        about,
        family: kind === "parameter" ? "source" : undefined,
      },
    );
  };
  return {
    value: (f, v) => {
      const label = `${f.label ?? f.property}: ${[v.amount ?? v.value_text, v.unit ? unitLabel(v.unit, i18n.language) : ""].filter((x) => x != null && x !== "").join(" ")}`;
      write("parameter", label, t("card.what_value"), {
        basis: "author",
        content: { values: [{ property: f.property, ...v }] },
      });
    },
    unknown: (f) => {
      const label = t("card.question_label", { what: (f.label ?? f.property).toLowerCase() });
      write("question", label, t("card.what_question"), {
        basis: "author",
        content: { values: [{ property: f.property, value_state: "unknown" }] },
      });
    },
    accept: (f) => {
      const v = (f.default ?? {}) as Record<string, unknown>;
      const label = `${f.label ?? f.property}: ${formatValue(v as never, i18n.language)}`;
      write("parameter", label, t("card.what_default"), {
        basis: "default",
        derived_from: [`profile:${card?.profile ?? ""}#${f.property}`],
        content: { values: [{ property: f.property, ...v }] },
      });
    },
  };
}

/** «Свойства» записи (спецификация objects-as-atoms, разд. 2.5): поля профиля её вида и значения вне профиля.
 * У вида без профиля и без значений блока нет. */
export function PropertyView({ recordRef, crystal }: { recordRef: string; crystal?: string }) {
  const { t } = useTranslation();
  const card = useQuery(q.card(recordRef));
  const fill = useFill(recordRef, crystal, card.data);
  if (card.isPending) return null;
  if (card.isError) {
    return (
      <RegionState
        state="error"
        message={errorText(card.error, t("region.offline"))}
        retry={() => card.refetch()}
      />
    );
  }
  const profiled = !!card.data.fields.length;
  const extra = card.data.extra ?? [];
  if (!card.data.profile && !profiled && !extra.length) {
    return <span data-testid="property-view-empty" hidden />;
  }
  return (
    <section className="widget props-view" aria-label={t("record.properties")}>
      <h2>{t("record.properties")}</h2>
      {card.data.profile && <p className="muted">{t("card.profile", { name: card.data.profile })}</p>}
      {profiled && <Summary card={card.data} />}
      {profiled && <CardTable groups={summarize(card.data).groups} fill={fill} />}
      <ExtraValues items={extra} />
      {profiled && <Notes recordRef={recordRef} />}
    </section>
  );
}

/** «Упоминания»: записи, которые говорят «о» этой записи; блок есть, только когда такие записи есть. */
export function MentionsWidget({ recordRef }: { recordRef: string }) {
  const { t } = useTranslation();
  const list = useQuery(q.about(recordRef));
  const vocab = useKindVocab();
  if (!list.data?.items.length) return null;
  return (
    <section className="widget" aria-label={t("record.mentions")}>
      <h2>{t("record.mentions")}</h2>
      <ul className="rows">
        {list.data.items.map((r) => (
          <RecordRow key={r.ref} r={r} vocab={vocab.data} />
        ))}
      </ul>
    </section>
  );
}
