import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { SpecialistEditor } from "./SpecialistEditor";
import { StylePicker } from "./StylePicker";
import { TeamHistory } from "./TeamHistory";
import type { Change } from "./teamTypes";
import "../chat/dialogue-i18n/CatalystTexts";
import "./team-i18n/load";
import "./catalyst-ui.css";

export function TeamBuilder({ scope, initial = "" }: { scope: unknown[]; initial?: string }) {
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
  const error = query.error || preview.error || apply.error;
  const review = (change: Change) => {
    apply.reset();
    preview.mutate(change);
  };
  return (
    <section className="team-builder cat-ui cat-card" aria-label={t("teamBuilder.title")}>
      {error && (
        <p role="alert">
          {errorText(error, t("chat.offline"))}{" "}
          <button
            type="button"
            onClick={() => {
              setOffer(null);
              apply.reset();
              preview.reset();
              void query.refetch();
            }}
          >
            {t("teamBuilder.reload")}
          </button>
        </p>
      )}
      {!team ? (
        <p role="status">{t("chat.loading")}</p>
      ) : offer ? (
        <>
          <h4>{t("teamBuilder.confirm_title")}</h4>
          <p>{offer.summary}</p>
          {offer.matches.length > 0 && (
            <p>
              {t("teamBuilder.matches")} {offer.matches.join(", ")}
            </p>
          )}
          {offer.control && <pre>{JSON.stringify(offer.control, null, 2)}</pre>}
          {offer.remote && <pre>{JSON.stringify(offer.remote, null, 2)}</pre>}
          {offer.temporary && <pre>{JSON.stringify(offer.temporary, null, 2)}</pre>}
          {!!Object.keys(offer.local).length && <pre>{JSON.stringify(offer.local, null, 2)}</pre>}
          {Object.entries(offer.files).map(([name, value]) => (
            <details key={name} open>
              <summary>{name}</summary>
              {offer.before[name] !== value && (
                <details>
                  <summary>{t("teamBuilder.before")}</summary>
                  <pre>{offer.before[name]}</pre>
                </details>
              )}
              <pre>{value}</pre>
            </details>
          ))}
          <button type="button" disabled={apply.isPending} onClick={() => apply.mutate(offer)}>
            {t("teamBuilder.confirm")}
          </button>
          <button type="button" disabled={apply.isPending} onClick={() => setOffer(null)}>
            {t("teamBuilder.cancel")}
          </button>
        </>
      ) : (
        <fieldset disabled={preview.isPending}>
          <legend>{t("teamBuilder.title")}</legend>
          {["style", "role", "git"].map((k) => (
            <button type="button" key={k} aria-pressed={tab === k} onClick={() => go(k)}>
              {t(`teamBuilder.tab_${k}`)}
            </button>
          ))}
          {tab === "style" && (
            <StylePicker
              key={team.generation}
              team={team}
              review={review}
              initial={initial.replace(/^style\s*/, "")}
            />
          )}
          {tab === "role" && (
            <SpecialistEditor
              key={team.generation}
              team={team}
              review={review}
              initial={initial.replace(/^role\s*/, "")}
            />
          )}
          {tab === "git" && <TeamHistory team={team} review={review} />}
        </fieldset>
      )}
    </section>
  );
}
