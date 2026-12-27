// «Доступ выдан»: приложения, которых пустили, и ключи. Права стоят в окне «Кристаллы» каждого — в том же списке, что
// у Каталиста и у программ. Служба читает их при каждом обращении, поэтому смена действует сразу, без нового входа.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { AppMenu } from "../rights/AppMenu";
import { grantOf, useSetsRights } from "../rights/rights";
import { useSeen } from "../rights/useSeen";
import { appName, type CloudGrant, revokeGrant } from "./api";
import { ChatLine, ChatTitle } from "./parts";

export function Grants({ items, person }: { items: CloudGrant[]; person: boolean }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <section className="cloud-set__group" aria-label={t("cloud.granted")}>
      <h3 className="cloud-set__name">{t("cloud.granted")}</h3>
      <ul className="cloud-list">
        {items.map((g) => (
          <GrantRow key={g.id} grant={g} person={person} />
        ))}
      </ul>
    </section>
  );
}

function GrantRow({ grant: g, person }: { grant: CloudGrant; person: boolean }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const sets = useSetsRights();
  const seen = useSeen();
  const revoke = useMutation({
    mutationFn: () => revokeGrant(g.id),
    onSettled: () => {
      // the row of the program and the agents of a crystal name the access too
      for (const key of ["cloud-access", "connections", "rights-agents"])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  const day = (iso: string) => new Date(iso).toLocaleDateString(i18n.language);
  const who = grantOf(g.id);
  return (
    <li className="cloud-item">
      <span className="cloud-item__main">
        <ChatTitle who={g} />
        <small className="muted">
          <ChatLine
            who={g}
            rest={[
              t("cloud.since", { day: day(g.created_at) }),
              g.last_used_at ? t("cloud.used", { day: day(g.last_used_at) }) : t("cloud.never_used"),
              ...(seen(who) ?? []),
            ]}
          />
        </small>
      </span>
      <AppMenu
        name={appName(g)}
        who={sets ? who : undefined}
        leave={{ label: t("cloud.revoke"), run: () => revoke.mutate() }}
        isDisabled={!person || revoke.isPending}
      />
      {revoke.error && (
        <p className="cloud-item__wide" role="alert">
          {errorText(revoke.error, t("cloud.offline"))}
        </p>
      )}
    </li>
  );
}
