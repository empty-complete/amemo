// Люди из облачных кристаллов. Служба ищет во всех трёх группах сразу.
import { Button } from "@heroui/react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "../../ui/Check";
import { Unfold } from "../../ui/Fold";
import { RegionState } from "../../ui/RegionState";
import { PageHead } from "../settings/PageHead";
import { Fault, GrayRows, Group, Item, None } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { useDebounced } from "../write/Suggest";
import {
  clearNotMet,
  crystalsOf,
  nameOf,
  PAGE,
  PEOPLE,
  type PersonRow,
  people,
  peopleSettings,
  restore,
} from "./api";
import { PassFace } from "./lazy";
import { personPage } from "./store";
import "./i18n/load";
import "./people.css";

function Rows({ rows }: { rows: PersonRow[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [failed, setFailed] = useState("");
  const bringBack = async (who: string) => {
    setFailed("");
    try {
      await restore(who);
      await qc.invalidateQueries({ queryKey: PEOPLE });
    } catch {
      setFailed(who);
    }
  };
  return (
    <ul className="setlist">
      {rows.map((r) => {
        const first = crystalsOf(r.met.slice(0, 2));
        const count = r.met.length - 2;
        const names = count > 0 ? t("people.more", { first, count }) : first;
        return (
          <Item
            key={r.who}
            mark={<PassFace id={r.portrait} />}
            name={nameOf(r)}
            note={r.about || undefined}
            info={r.num && r.num > 1 ? t("people.alike") : undefined}
            tone="warning"
            state={names && t("people.common", { names })}
            onOpen={() => personPage.open(r.who)}
            action={
              r.removed && (
                <Button size="sm" variant="outline" onPress={() => void bringBack(r.who)}>
                  {t("people.return")}
                </Button>
              )
            }
          >
            {failed === r.who && <Fault role="alert">{t("people.failed")}</Fault>}
          </Item>
        );
      })}
    </ul>
  );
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
    ) : (
      <GrayRows />
    );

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
      <PageHead lead={t("people.lead")} />
      {(searching || list.data.met_count + list.data.removed + strangerCount > 20) && (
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
      {empty && (
        <>
          <None>{t("people.nobody")}</None>
          <Button size="sm" variant="outline" onPress={() => settingsWindow.open("storage")}>
            {t("people.crystals")}
          </Button>
        </>
      )}
      {nobody && asked !== "" && !list.isPlaceholderData && (
        <None>{t("people.no_hits")}</None>
      )}
      {met.length > 0 && (
        <section aria-label={t("people.met")}>
          <Group>
            <Rows rows={met} />
          </Group>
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
                isDisabled={searching}
                aria-expanded={searching || showStrangers}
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
          <Unfold open={searching || showStrangers}>
            <Rows rows={strangers} />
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
            isDisabled={searching}
            aria-expanded={searching || showRemoved}
          >
            {t("people.removed_n", { count: list.data.removed })}
          </Button>
          <Unfold open={searching || showRemoved}>
            <Rows rows={removed} />
            <More shown={removed.length} all={list.data.removed} onPress={more} />
          </Unfold>
        </section>
      )}
    </div>
  );
}
