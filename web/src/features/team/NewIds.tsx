// «Новый номер» of the administrator (net-6; spec 2026-12-24-amemo-person-keys-design, «Команда, администратор»): the
// first id of a member waits quietly and is accepted by itself in a few days; another id of a member with an accepted
// one waits for «Принять» or «Отказать». Refusing closes every access tied to that member's new number.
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
            const who = row.name || row.computer;
            return (
              <ul key={key} className="setlist teamask" data-need={key} tabIndex={-1}>
                <Item
                  name={who || row.shown}
                  state={who && [row.shown, row.name && row.computer].filter(Boolean).join(" · ")}
                  action={
                    <>
                      {!row.first && (
                        <Button size="sm" variant="outline" onPress={() => setDeclining(row)}>
                          {t("team.ids.decline")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        isPending={busy === row.id}
                        onPress={() => void decide(row, true)}
                      >
                        {t("team.ids.accept")}
                      </Button>
                    </>
                  }
                >
                  {(row.first || row.stolen) && (
                    <p className="teamdlg__note">
                      {row.first ? t("team.ids.first", { count: row.days ?? 0 }) : t("team.ids.stolen")}
                    </p>
                  )}
                </Item>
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
            title={t("team.ids.decline_title", {
              name: declining.name || declining.computer || declining.shown,
            })}
            text={[t("team.ids.decline_line", { number: declining.shown }), t("team.ids.decline_issued")]}
            action={t("team.ids.decline")}
            onClose={() => setDeclining(null)}
            run={() => decide(declining, false)}
          />
        )}
      </Leaving>
    </>
  );
}
