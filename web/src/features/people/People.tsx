// Настройки → «Люди» (net-4): своя строка, «Знакомы» — люди облачных кристаллов, «Убраны: N». Строка открывает
// страницу человека. Поиск — по имени и «Имени у меня»; список работает без связи: он читает только свою базу.
// «Не встречались», «Очистить», «Получать» и передача визиток приходят с визитками (net-12, net-13).
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { crystalsOf, nameOf, type PersonRow, people } from "./api";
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

export default function People() {
  const { t } = useTranslation();
  const list = useQuery(people.list());
  const [q, setQ] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  if (!list.data) return null;
  const needle = q.trim().toLocaleLowerCase();
  const hit = (r: PersonRow) =>
    !needle || `${r.name ?? ""} ${r.label ?? ""}`.toLocaleLowerCase().includes(needle);
  const met = list.data.met.filter(hit);
  const removed = (list.data.removed_rows ?? []).filter(hit);
  const empty = !list.data.met.length && !list.data.removed;
  return (
    <div className="people">
      {list.data.me && <Row row={list.data.me} you />}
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
