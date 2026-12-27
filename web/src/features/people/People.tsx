// Настройки → «Люди» (net-4): своя строка, «Знакомы» — люди облачных кристаллов, «Убраны: N». Строка открывает
// страницу человека. Ищет служба: имя, «Имя у меня» и «О себе» всех; в группе 200 строк, дальше «Показать ещё».
// Список работает без связи: он читает только свою базу. «Не встречались: N» (визитки, чей id здесь никому не
// принадлежит) с «Очистить»; «Получать» стоит и без них, пока есть сервер с визитками или приём выключен: иначе его
// не включить. При двух серверах с визитками — «Передавать визитки между кристаллами» · «Включить» (net-13).
// Передача выключена, пока её не включили.
import { Button } from "@heroui/react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { Check } from "../../ui/Check";
import { Unfold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { useDebounced } from "../write/Suggest";
import { clearNotMet, crystalsOf, nameOf, PAGE, PEOPLE, type PersonRow, people, peopleSettings } from "./api";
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

/** «Показать ещё» while the group has more people than rows. */
function More({ shown, all, onPress }: { shown: number; all: number; onPress: () => void }) {
  const { t } = useTranslation();
  if (all <= shown) return null;
  return (
    <Button size="sm" variant="ghost" onPress={onPress}>
      {t("records.more")}
    </Button>
  );
}

export default function People() {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const asked = useDebounced(q.trim(), 250);
  // the former rows stay until the answer comes: the field keeps its place and the focus
  const list = useQuery({ ...people.list(asked, limit), placeholderData: keepPreviousData });
  const [showRemoved, setShowRemoved] = useState(false);
  const [showStrangers, setShowStrangers] = useState(false);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: PEOPLE });
  const more = () => setLimit((n) => n + PAGE);
  if (!list.data)
    return list.isError ? (
      <RegionState state="error" message={t("people.failed")} retry={() => void list.refetch()} />
    ) : null;

  const met = list.data.met;
  const removed = list.data.removed_rows ?? [];
  const strangers = list.data.not_met ?? [];
  const strangerCount = list.data.not_met_count ?? 0;
  const nobody = !met.length && !list.data.removed && !strangerCount;
  // while a search is typed, asked or answered, the rows say nothing about how many people there are
  const searching = q.trim() !== "" || asked !== "" || list.isPlaceholderData;
  const empty = nobody && !searching;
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
          onChange={(e) => {
            setQ(e.target.value);
            setLimit(PAGE);
          }}
        />
      )}
      {empty && <p className="people__empty">{t("people.nobody")}</p>}
      {nobody && asked !== "" && !list.isPlaceholderData && (
        <p className="people__empty">{t("palette.none")}</p>
      )}
      {met.length > 0 && (
        <section aria-label={t("people.met")}>
          <h3 className="people__group">{t("people.met")}</h3>
          {met.map((r) => (
            <Row key={r.who} row={r} />
          ))}
          <More shown={met.length} all={list.data.met_count} onPress={more} />
        </section>
      )}
      {(strangerCount > 0 || (list.data.servers ?? 0) >= 1 || list.data.get === false) && (
        <section aria-label={t("people.not_met")}>
          <div className="people__groupbar">
            {strangerCount > 0 ? (
              <Button
                size="sm"
                variant="ghost"
                onPress={() => setShowStrangers((v) => !v)}
                aria-expanded={showStrangers}
              >
                {t("people.not_met_n", { count: strangerCount })}
              </Button>
            ) : (
              <span className="people__muted">{t("people.not_met")}</span>
            )}
            {/* it removes all of them, so it does not stand beside the number of a search */}
            {strangerCount > 0 && !searching && (
              <Button size="sm" variant="ghost" onPress={() => void clearNotMet().then(refresh)}>
                {t("people.clear")}
              </Button>
            )}
            <Check
              checked={list.data.get !== false}
              onChange={(on) => void peopleSettings({ get: on }).then(refresh)}
            >
              {t("people.get")}
            </Check>
          </div>
          <Unfold open={showStrangers}>
            {strangers.map((r) => (
              <Row key={r.who} row={r} />
            ))}
            <More shown={strangers.length} all={strangerCount} onPress={more} />
          </Unfold>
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
          <Unfold open={showRemoved}>
            {removed.map((r) => (
              <Row key={r.who} row={r} />
            ))}
            <More shown={removed.length} all={list.data.removed} onPress={more} />
          </Unfold>
        </section>
      )}
    </div>
  );
}
