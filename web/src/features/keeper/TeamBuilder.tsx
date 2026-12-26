import { Button, Tabs } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Fold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { SpecialistEditor } from "./SpecialistEditor";
import { StylePicker } from "./StylePicker";
import { TeamHistory } from "./TeamHistory";
import type { Change } from "./teamTypes";
import "./team-i18n/load";
import "./catalyst-ui.css";

export function TeamBuilder({
  scope,
  initial = "",
  onClose,
}: {
  scope: unknown[];
  initial?: string;
  /** A close icon in the head (the chat's team command); without it the editor has no close of its own. */
  onClose?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = ["catalyst-team", ...scope];
  const query = useQuery({ queryKey: key, queryFn: async () => data(await api.GET("/catalyst/team")) });
  const [tab, go] = useState(
    initial.startsWith("style")
      ? "style"
      : initial.startsWith("role")
        ? "role"
        : initial === "git" || initial === "reset"
          ? "git"
          : "style",
  );
  const [offer, setOffer] = useState<components["schemas"]["TeamPreview"] | null>(null);
  const preview = useMutation({
    mutationFn: async (change: Change) =>
      data(
        await api.POST("/catalyst/team/preview", {
          body: { generation: query.data?.generation ?? -1, ...change },
        }),
      ),
    onSuccess: setOffer,
  });
  const apply = useMutation({
    mutationFn: async (p: components["schemas"]["TeamPreview"]) =>
      data(
        await api.POST("/catalyst/team/apply", {
          body: { id: p.id, fingerprint: p.fingerprint, confirm: true },
        }),
      ),
    onSuccess: async (next) => {
      qc.setQueryData(key, next);
      setOffer(null);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["catalyst-team"] }),
        qc.invalidateQueries({ queryKey: ["dialogue-mentions"] }),
      ]);
    },
  });
  const team = query.data;
  // a role by its own name: the alias, the word of a built-in role or its name, never the code
  const roleName = (id: string) => {
    const r = team?.roles.find((x) => x.id === id);
    if (!r) return id;
    return r.alias || (r.builtin ? t(`teamBuilder.role_${r.id}`) : r.name);
  };
  const error = query.error || preview.error || apply.error;
  const review = (change: Change) => {
    apply.reset();
    preview.mutate(change);
  };
  return (
    <section className="team-builder cat-ui cat-card" aria-label={t("teamBuilder.title")}>
      <div className="team-builder__head">
        <h4>{t("teamBuilder.title")}</h4>
        {onClose && <IconButton icon="cross" label={t("teamBuilder.close")} onPress={onClose} />}
      </div>
      {error && (
        <p role="alert">
          {errorText(error, t("chat.offline"))}{" "}
          <Button
            size="sm"
            variant="outline"
            onPress={() => {
              setOffer(null);
              apply.reset();
              preview.reset();
              void query.refetch();
            }}
          >
            {t("teamBuilder.reload")}
          </Button>
        </p>
      )}
      {!team ? (
        <p role="status">{t("chat.loading")}</p>
      ) : offer ? (
        <>
          <h4>{t("teamBuilder.confirm_title")}</h4>
          {/* what will be done: the past-tense reason_* words are for the history */}
          <p>
            {t(`teamBuilder.offer_${offer.action ?? "other"}`, {
              defaultValue: t("teamBuilder.offer_other"),
            })}
          </p>
          {offer.matches.length > 0 && (
            <p>
              {t("teamBuilder.matches")} {offer.matches.map(roleName).join(", ")}
            </p>
          )}
          {/* what will be written, for whoever wants to read it: files and raw values under «Подробнее» */}
          <Fold summary={t("teamBuilder.details")} level={4}>
            {offer.control && <pre>{JSON.stringify(offer.control, null, 2)}</pre>}
            {offer.remote && <pre>{JSON.stringify(offer.remote, null, 2)}</pre>}
            {offer.temporary && <pre>{JSON.stringify(offer.temporary, null, 2)}</pre>}
            {!!Object.keys(offer.local).length && <pre>{JSON.stringify(offer.local, null, 2)}</pre>}
            {Object.entries(offer.files).map(([name, value]) => (
              <div key={name} className="team-builder__file">
                <strong>{name}</strong>
                {offer.before[name] !== value && offer.before[name] && (
                  <Fold summary={t("teamBuilder.before")} level={4}>
                    <pre>{offer.before[name]}</pre>
                  </Fold>
                )}
                <pre>{value}</pre>
              </div>
            ))}
          </Fold>
          <div className="cat-finding__buttons">
            <Button size="sm" isDisabled={apply.isPending} onPress={() => apply.mutate(offer)}>
              {t("teamBuilder.confirm")}
            </Button>
            <Button size="sm" variant="ghost" isDisabled={apply.isPending} onPress={() => setOffer(null)}>
              {t("teamBuilder.cancel")}
            </Button>
          </div>
        </>
      ) : (
        <Tabs
          className="team-builder__tabs"
          selectedKey={tab}
          onSelectionChange={(k) => go(String(k))}
          isDisabled={preview.isPending}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("teamBuilder.title")}>
              {["style", "role", "git"].map((k) => (
                <Tabs.Tab key={k} id={k}>
                  {t(`teamBuilder.tab_${k}`)}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
          <Tabs.Panel id="style">
            <StylePicker
              key={team.generation}
              team={team}
              review={review}
              initial={initial.replace(/^style\s*/, "")}
            />
          </Tabs.Panel>
          <Tabs.Panel id="role">
            <SpecialistEditor
              key={team.generation}
              team={team}
              review={review}
              initial={initial.replace(/^role\s*/, "")}
            />
          </Tabs.Panel>
          <Tabs.Panel id="git">
            <TeamHistory team={team} review={review} />
          </Tabs.Panel>
        </Tabs>
      )}
    </section>
  );
}
