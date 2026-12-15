// «Проекты» под списком кристаллов: репозитории, чей .amemo.toml просит писать записи агентов в кристалл.
// Доверить, отклонить или отозвать может только человек в этом окне (служба проверяет его сессию): команда в
// терминале не отличит человека от модели с оболочкой.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { type ProjectDecision, projectApi } from "../../api/queries/crystals";
import { Icon } from "../../ui/icons";

export function ProjectsBlock() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const when = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const list = useQuery(q.projects());
  const decide = useMutation({
    mutationFn: projectApi.decide,
    onSettled: () => qc.invalidateQueries({ queryKey: ["projects"] }),
  });
  const projects = list.data?.projects ?? [];
  if (!projects.length) return null;
  const act = (p: (typeof projects)[number], decision: ProjectDecision) =>
    decide.mutate({ root: p.root, crystal: p.crystal, decision });
  return (
    <section className="crystals-set__projects" aria-labelledby="projects-title">
      <h3 id="projects-title" className="crystals-set__subhead">
        {t("crystals.projects_title")}
      </h3>
      <p className="crystals-set__intro">{t("crystals.projects_intro")}</p>
      <ul className="crylist" aria-label={t("crystals.projects_title")}>
        {projects.map((p) => (
          <li key={`${p.root} ${p.crystal}`} className="cryrow__item">
            <div className="cryrow">
              <span className="cryrow__main projrow">
                <Icon name={p.state === "pending" ? "shield" : "check"} />
                {/* путь целиком, с переносами: папку-двойника отличают по началу пути, а не по концу */}
                <span className="projrow__text">
                  <span className="projrow__path">{p.root}</span>
                  <span className="projrow__meta">
                    {p.crystal_name ?? p.crystal}
                    {" · "}
                    {p.state === "pending"
                      ? t("crystals.project_asked", { when: when(p.requested_at) })
                      : t("crystals.project_trusted", { when: when(p.decided_at ?? p.requested_at) })}
                  </span>
                </span>
              </span>
              <span className="cryrow__acts">
                {p.state === "pending" ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={decide.isPending}
                      onPress={() => act(p, "trust")}
                    >
                      {t("crystals.project_trust")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={decide.isPending}
                      onPress={() => act(p, "decline")}
                    >
                      {t("crystals.project_decline")}
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={decide.isPending}
                    onPress={() => act(p, "withdraw")}
                  >
                    {t("crystals.project_withdraw")}
                  </Button>
                )}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {decide.isError && (
        <p className="cryrow__error" role="alert">
          {errorText(decide.error, t("region.offline"))}
        </p>
      )}
    </section>
  );
}
