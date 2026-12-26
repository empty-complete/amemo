// Настройки → «Люди» (net-4): своя строка, «Знакомы» — люди облачных кристаллов, «Убраны: N». Строка открывает
// страницу человека. Поиск — по имени и «Имени у меня»; список работает без связи: он читает только свою базу.
// «Не встречались: N» (визитки, чей id здесь никому не принадлежит) с «Очистить» и «Получать»; при двух серверах с
// визитками — «Передавать визитки между кристаллами» · «Включить» (net-13). Передача выключена, пока её не включили.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { Check } from "../../ui/Check";
import { Icon } from "../../ui/icons";
import { clearNotMet, crystalsOf, nameOf, PEOPLE, type PersonRow, people, peopleSettings } from "./api";
import Card from "./Card";
import { personPage } from "./store";
import "./i18n/load";
import "./people.css";

function Row({ row, you }: { row: PersonRow; you?: boolean }) {
  const { t } = useTranslation();
  const where = crystalsOf(row.met);
  return (
    <button type="button" className="people__row" onClick={() => personPage.open(row.who)}>
      <span className="people__name">{you ? t("people.you") : nameOf(row)}</span>
      {where && <span className="people__where">{where}</span>}
      <Icon name="chev" size={13} />
    </button>
  );
}

/** «Визитка» · «не показана» · «Показать»: the own card row of the Profile, with the name of the Profile. */
function NotHere() {
  const me = useQuery({
    queryKey: ["identity"],
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
  });
  return me.data ? <Card name={me.data.name} /> : null;
}

export default function People() {
  const { t } = useTranslation();
  const list = useQuery(people.list());
  const [q, setQ] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const [showStrangers, setShowStrangers] = useState(false);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: PEOPLE });
  if (!list.data) return null;

  const needle = q.trim().toLocaleLowerCase();
  const hit = (r: PersonRow) =>
    !needle || `${r.name ?? ""} ${r.label ?? ""}`.toLocaleLowerCase().includes(needle);
  const met = list.data.met.filter(hit);
  const removed = (list.data.removed_rows ?? []).filter(hit);
  const strangers = (list.data.not_met ?? []).filter(hit);
  const strangerCount = list.data.not_met_count ?? 0;
  const empty = !list.data.met.length && !list.data.removed && !strangerCount;
  return (
    <div className="people">
      {list.data.me ? (
        <Row row={list.data.me} you />
      ) : (
        <div className="people__nothere">
          <span className="people__name">{t("people.card.title")}</span>
          <NotHere />
        </div>
      )}
      {!empty && (
        <input
          className="fld people__find"
          type="search"
          aria-label={t("people.find")}
          placeholder={t("people.find")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      )}
      {empty && <p className="people__empty">{t("people.nobody")}</p>}
      {met.length > 0 && (
        <section aria-label={t("people.met")}>
          <h3 className="people__group">{t("people.met")}</h3>
          {met.map((r) => (
            <Row key={r.who} row={r} />
          ))}
        </section>
      )}
      {strangerCount > 0 && (
        <section aria-label={t("people.not_met_n", { count: strangerCount })}>
          <div className="people__groupbar">
            <Button
              size="sm"
              variant="ghost"
              onPress={() => setShowStrangers((v) => !v)}
              aria-expanded={showStrangers}
            >
              {t("people.not_met_n", { count: strangerCount })}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => void clearNotMet().then(refresh)}>
              {t("people.clear")}
            </Button>
            <Check
              checked={list.data.get !== false}
              onChange={(on) => void peopleSettings({ get: on }).then(refresh)}
            >
              {t("people.get")}
            </Check>
          </div>
          {showStrangers && strangers.map((r) => <Row key={r.who} row={r} />)}
        </section>
      )}
      {(list.data.servers ?? 0) >= 2 && (
        <p className="people__pass">
          <span>{list.data.pass ? t("people.passing") : t("people.pass")}</span>
          <Button
            size="sm"
            variant={list.data.pass ? "ghost" : "outline"}
            onPress={() => void peopleSettings({ pass: !list.data?.pass }).then(refresh)}
          >
            {list.data.pass ? t("people.off") : t("people.on")}
          </Button>
        </p>
      )}
      {list.data.removed > 0 && (
        <section aria-label={t("people.removed_n", { count: list.data.removed })}>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => setShowRemoved((v) => !v)}
            aria-expanded={showRemoved}
          >
            {t("people.removed_n", { count: list.data.removed })}
          </Button>
          {showRemoved && removed.map((r) => <Row key={r.who} row={r} />)}
        </section>
      )}
    </div>
  );
}
