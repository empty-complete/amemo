// «Новые id» of the administrator (net-6; spec 2026-12-24-amemo-person-keys-design, «Команда, администратор»): the
// first id of a member waits quietly and is accepted by itself in a few days; another id of a member with an accepted
// one waits for «Принять» or «Отклонить». «Отклонить» closes the access of that computer.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TeamApi, TeamIds, TeamPlace } from "../../api/queries/teamSection";
import { Leaving } from "../../ui/Leaving";
import { told } from "../news/state";
import { Group, Item } from "../settings/Row";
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
  const decide = async (row: Row, accept: boolean) => {
    setBusy(row.id);
    try {
      qc.setQueryData(key, await api.decideId(row.uid, row.id, accept));
      told(qc, "new_id", `${row.uid}:${row.id}`, accept);
    } finally {
      setBusy("");
    }
  };
  const section =
    rows.length > 0 ? (
      <section className="teamsec__part" aria-label={t("team.ids.title")}>
        <Group title={t("team.ids.title")}>
          {rows.map((row) => {
            const key = `${row.uid}:${row.id}`;
            return (
              <ul key={key} className="setlist" data-need={key} tabIndex={-1}>
                <Item
                  name={
                    row.first
                      ? t("team.ids.first", { name: row.name ?? "", id: row.shown, count: row.days ?? 0 })
                      : [row.name ?? "", row.shown, row.computer].filter(Boolean).join(" · ")
                  }
                  state={row.stolen && t("team.ids.stolen")}
                  action={
                    <>
                      {!row.first && (
                        <Button size="sm" variant="ghost" onPress={() => setDeclining(row)}>
                          {t("team.ids.decline")}
                        </Button>
                      )}
                      <Button size="sm" isPending={busy === row.id} onPress={() => void decide(row, true)}>
                        {t("team.ids.accept")}
                      </Button>
                    </>
                  }
                />
              </ul>
            );
          })}
        </Group>
      </section>
    ) : null;
  return (
    <>
      {section}
      <Leaving>
        {section && declining && (
          <Confirm
            title={t("team.ids.decline")}
            text={t("team.ids.decline_line", { name: declining.computer ?? declining.name ?? "" })}
            action={t("team.ids.decline")}
            onClose={() => setDeclining(null)}
            run={() => decide(declining, false)}
          />
        )}
      </Leaving>
    </>
  );
}
