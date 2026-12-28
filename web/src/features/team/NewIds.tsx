// «Новые id» of the administrator (net-6; spec 2026-12-24-amemo-person-keys-design, «Команда, администратор»): the
// first id of a member waits quietly and is accepted by itself in a few days; another id of a member with an accepted
// one waits for «Принять» or «Отклонить». «Отклонить» closes the access of that computer.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TeamApi, TeamIds, TeamPlace } from "../../api/queries/teamSection";
import { told } from "../news/state";
import { Confirm } from "./Confirm";
import "./i18n/load";

type Row = TeamIds["waiting"][number];

export function NewIds({ api, place }: { api: TeamApi; place: TeamPlace }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ["team", place.kind === "server" ? "server" : place.crystal, "ids"];
  const ids = useQuery({ queryKey: key, queryFn: api.ids, retry: false });
  const [declining, setDeclining] = useState<Row | null>(null);
  const [busy, setBusy] = useState("");
  // an older server has no /team/ids: no block, not a refusal
  const rows = ids.data?.waiting ?? [];
  if (rows.length === 0) return null;
  const decide = async (row: Row, accept: boolean) => {
    setBusy(row.id);
    try {
      qc.setQueryData(key, await api.decideId(row.uid, row.id, accept));
      told(qc, "new_id", `${row.uid}:${row.id}`, accept);
    } finally {
      setBusy("");
    }
  };
  return (
    <section className="teamsec__part" aria-label={t("team.ids.title")}>
      <h4 className="teamsec__head">{t("team.ids.title")}</h4>
      <ul className="teamsec__devices">
        {rows.map((row) => (
          <li
            key={`${row.uid}:${row.id}`}
            data-need={`${row.uid}:${row.id}`}
            tabIndex={-1}
            className="teamrow teamrow--sub"
          >
            <span className="teamrow__main">
              <span className="teamrow__name">
                {row.first
                  ? t("team.ids.first", { name: row.name ?? "", id: row.shown, count: row.days ?? 0 })
                  : [row.name ?? "", row.shown, row.computer].filter(Boolean).join(" · ")}
              </span>
              {row.stolen && <span className="teamrow__meta">{t("team.ids.stolen")}</span>}
            </span>
            <span className="cryrow__acts">
              <Button size="sm" isPending={busy === row.id} onPress={() => void decide(row, true)}>
                {t("team.ids.accept")}
              </Button>
              {!row.first && (
                <Button size="sm" variant="ghost" onPress={() => setDeclining(row)}>
                  {t("team.ids.decline")}
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {declining && (
        <Confirm
          title={t("team.ids.decline")}
          text={t("team.ids.decline_line", { name: declining.computer ?? declining.name ?? "" })}
          action={t("team.ids.decline")}
          onClose={() => setDeclining(null)}
          run={() => decide(declining, false)}
        />
      )}
    </section>
  );
}
