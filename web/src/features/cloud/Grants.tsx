// «Доступ выдан»: подключённые чаты. Права меняются здесь же, без нового входа: писать или только читать, какие
// кристаллы; служба читает их при каждом обращении чата, поэтому смена действует сразу.
import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Fold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { Switch } from "../settings/Row";
import {
  type CloudCrystal,
  type CloudGrant,
  changeGrant,
  chatName,
  cloudGrants,
  type GrantRights,
  revokeGrant,
} from "./api";
import { ChatClaims, ChatTitle, CrystalChecks } from "./parts";

export function Grants({
  items,
  crystals,
  person,
}: {
  items: CloudGrant[];
  crystals: CloudCrystal[];
  person: boolean;
}) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <section className="cloud-set__group" aria-label={t("cloud.granted")}>
      <h3 className="cloud-set__name">{t("cloud.granted")}</h3>
      <ul className="cloud-list">
        {items.map((g) => (
          <GrantRow key={g.id} grant={g} crystals={crystals} person={person} />
        ))}
      </ul>
    </section>
  );
}

function GrantRow({
  grant,
  crystals,
  person,
}: {
  grant: CloudGrant;
  crystals: CloudCrystal[];
  person: boolean;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const settle = () => {
    void client.invalidateQueries({ queryKey: ["cloud-access"] });
    void client.invalidateQueries({ queryKey: ["connections"] }); // the row of the program names the rights too
  };
  const revoke = useMutation({ mutationFn: () => revokeGrant(grant.id), onSettled: settle });
  const change = useMutation({
    mutationFn: (to: GrantRights) => changeGrant(grant.id, to),
    onSuccess: (now) =>
      client.setQueryData(cloudGrants.queryKey, (was) => was?.map((g) => (g.id === now.id ? now : g))),
    onSettled: settle,
  });
  // the press shows at once; while it is being saved another press waits (the control keeps its focus)
  const g: CloudGrant = change.isPending ? { ...grant, ...change.variables } : grant;
  const send = (to: GrantRights) => {
    if (!change.isPending) change.mutate(to);
  };
  // a crystal retired since then stays in the grant and names nothing: only the active ones are shown and sent
  const given = crystals.filter((c) => g.crystals.includes(c.id)).map((c) => c.id);
  const everything = crystals.map((c) => c.id);
  const day = (iso: string) => new Date(iso).toLocaleDateString(i18n.language);
  const error = change.error ?? revoke.error;
  return (
    <li className="cloud-item">
      <span className="cloud-item__main">
        <ChatTitle who={g} />
        <small className="muted">
          <ChatClaims who={g} />
          {t("cloud.since", { day: day(g.created_at) })} ·{" "}
          {g.last_used_at ? t("cloud.used", { day: day(g.last_used_at) }) : t("cloud.never_used")}
        </small>
      </span>
      <IconButton
        icon="trash"
        label={t("cloud.revoke")}
        isDisabled={!person || revoke.isPending}
        onPress={() => revoke.mutate()}
      />
      <div className="cloud-set__row cloud-item__wide">
        <span>
          <span className="cloud-set__name">{t("cloud.scope_write")}</span>
          {!g.write && <small className="muted">{t("cloud.only_reads")}</small>}
        </span>
        <Switch
          label={`${t("cloud.scope_write")}: ${chatName(g.redirect_host)}`}
          checked={g.write}
          disabled={!person}
          onChange={(write) => send({ write })}
        />
      </div>
      {crystals.length > 0 && (
        <div className="cloud-item__wide cloud-item__given">
          <Fold
            level={4}
            summary={
              given.length === crystals.length
                ? t("cloud.crystals_all")
                : t("cloud.crystals_some", { given: given.length, all: crystals.length })
            }
          >
            <CrystalChecks
              crystals={crystals}
              chosen={given}
              disabled={!person}
              keepOne
              onChange={(id, on) =>
                send({ crystals: everything.filter((c) => (c === id ? on : given.includes(c))) })
              }
            />
          </Fold>
          {given.length < crystals.length && (
            <Button
              size="sm"
              variant="outline"
              isDisabled={!person}
              onPress={() => send({ write: true, crystals: everything })}
            >
              {t("cloud.allow_all")}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p className="cloud-item__wide" role="alert">
          {errorText(error, t("cloud.offline"))}
        </p>
      )}
    </li>
  );
}
