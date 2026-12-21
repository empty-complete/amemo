// «Проекты» под списком кристаллов: репозитории, чей .amemo.toml просит писать записи агентов в кристалл.
// Доверить, отклонить или отозвать может только человек в этом окне (служба проверяет его сессию): команда в
// терминале не отличит человека от модели с оболочкой. Человек своей локальной службы здесь же привязывает папку к
// кристаллу (как amemo project bind: файл .amemo.toml в корне git, доверие сразу) и отвязывает её (файл этого
// кристалла удаляется, доверие снимается).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { type ProjectDecision, projectApi } from "../../api/queries/crystals";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { canPickFolder, pickFolder } from "../../ui/pickFolder";
import { type Crystal, sortCrystals, useCrystal } from "../crystals/choice";
// strings of the identity and project rows: a small bundle of the lazy settings chunk
import "./i18n/load";

type Project = { root: string; crystal: string };

/** Crystals the person writes to: a connected team crystal read-only or cut off is not offered. */
const writable = (c: Crystal) =>
  !c.remote || (c.remote.role !== "reader" && c.remote.state !== "revoked" && c.remote.state !== "detached");

export function ProjectsBlock() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const when = (iso: string) =>
    new Date(iso).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  const session = useQuery(q.session());
  const local = !!session.data?.local;
  const list = useQuery(q.projects());
  const refresh = () => qc.invalidateQueries({ queryKey: ["projects"] });
  const decide = useMutation({ mutationFn: projectApi.decide, onSettled: refresh });
  const unbind = useMutation({ mutationFn: projectApi.unbind, onSettled: refresh });
  const [binding, setBinding] = useState(false);
  const [leaving, setLeaving] = useState<Project | null>(null);
  const [status, setStatus] = useState("");
  const projects = list.data?.projects ?? [];
  if (!projects.length && !local) return null;
  const act = (p: (typeof projects)[number], decision: ProjectDecision) =>
    decide.mutate({ root: p.root, crystal: p.crystal, decision });
  const failure = decide.error ?? unbind.error;
  return (
    <section className="crystals-set__projects" aria-labelledby="projects-title">
      <h3 id="projects-title" className="crystals-set__subhead">
        {t("crystals.projects_title")}
      </h3>
      <p className="crystals-set__intro">{t("crystals.projects_intro")}</p>
      {projects.length > 0 && (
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
                  {local && (
                    <IconButton
                      icon="unlink"
                      label={t("crystals.project_unbind")}
                      isDisabled={unbind.isPending}
                      onPress={() => {
                        setStatus("");
                        setLeaving({ root: p.root, crystal: p.crystal });
                      }}
                    />
                  )}
                </span>
              </div>
              {leaving?.root === p.root && leaving.crystal === p.crystal && (
                <div className="projbind__confirm" role="alert">
                  <p>{t("crystals.project_unbind_confirm")}</p>
                  <span className="settings__buttons">
                    <Button
                      size="sm"
                      variant="danger"
                      isPending={unbind.isPending}
                      onPress={() =>
                        unbind.mutate(leaving, {
                          onSuccess: (r) => {
                            setLeaving(null);
                            setStatus(
                              t(r.removed ? "crystals.project_unbound" : "crystals.project_untrusted"),
                            );
                          },
                        })
                      }
                    >
                      {t("crystals.project_unbind")}
                    </Button>
                    <Button size="sm" variant="ghost" onPress={() => setLeaving(null)}>
                      {t("crystals.project_cancel")}
                    </Button>
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {failure && (
        <p className="cryrow__error" role="alert">
          {errorText(failure, t("region.offline"))}
        </p>
      )}
      <p role="status" className="crystals-set__intro projbind__status">
        {status}
      </p>
      {local &&
        (binding ? (
          <BindForm
            onDone={(text) => {
              setBinding(false);
              setStatus(text);
              void refresh();
            }}
            onCancel={() => setBinding(false)}
          />
        ) : (
          <div className="crystals-set__actions">
            <Button
              size="sm"
              variant="ghost"
              onPress={() => {
                setStatus("");
                setBinding(true);
              }}
            >
              <Icon name="link" />
              {t("crystals.project_bind")}
            </Button>
          </div>
        ))}
    </section>
  );
}

/** A folder of this computer and the crystal its agents write to; a folder bound to another crystal is replaced
 * only after the person says so. */
function BindForm({ onDone, onCancel }: { onDone: (status: string) => void; onCancel: () => void }) {
  const { t, i18n } = useTranslation();
  const { crystals, crystal, main } = useCrystal();
  const offered = sortCrystals(crystals.filter(writable), i18n.language);
  const [path, setPath] = useState("");
  const [target, setTarget] = useState(() => (crystal && writable(crystal) ? crystal.id : (main?.id ?? "")));
  const [replace, setReplace] = useState(false);
  const bind = useMutation({
    mutationFn: projectApi.bind,
    onSuccess: (r) => onDone(t("crystals.project_bound", { name: r.crystal_name })),
    onError: (e) => setReplace(e instanceof ApiError && e.code === "binding_exists"),
  });
  const chosen = target || offered[0]?.id || "";
  const send = (force: boolean) => bind.mutate({ path: path.trim(), crystal: chosen, force });
  return (
    <form
      className="projbind"
      aria-label={t("crystals.project_bind")}
      onSubmit={(e) => {
        e.preventDefault();
        if (path.trim() && chosen) send(false);
      }}
    >
      <label className="projbind__field">
        <span>{t("crystals.project_folder")}</span>
        <span className="projbind__path">
          <input
            className="fld"
            value={path}
            spellCheck={false}
            autoComplete="off"
            placeholder={t("crystals.project_folder_placeholder")}
            onChange={(e) => {
              setPath(e.target.value);
              setReplace(false);
              bind.reset();
            }}
          />
          {canPickFolder() && (
            <IconButton
              icon="folder"
              label={t("crystals.project_folder_browse")}
              onPress={async () => {
                const picked = await pickFolder(path).catch(() => null);
                if (!picked) return;
                setPath(picked);
                setReplace(false);
                bind.reset();
              }}
            />
          )}
        </span>
      </label>
      <label className="projbind__field">
        <span>{t("crystals.project_crystal")}</span>
        <select
          className="fld"
          value={chosen}
          onChange={(e) => {
            setTarget(e.target.value);
            setReplace(false);
            bind.reset();
          }}
        >
          {offered.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {bind.error &&
        (replace ? (
          <p className="projbind__confirm" role="alert">
            {t("crystals.project_exists")}
          </p>
        ) : (
          <p className="cryrow__error" role="alert">
            {errorText(bind.error, t("region.offline"))}
          </p>
        ))}
      <p className="crystals-set__intro">{t("crystals.project_bind_hint")}</p>
      <span className="settings__buttons">
        {replace ? (
          <Button size="sm" isPending={bind.isPending} onPress={() => send(true)}>
            {t("crystals.project_replace")}
          </Button>
        ) : (
          <Button type="submit" size="sm" isDisabled={!path.trim() || !chosen} isPending={bind.isPending}>
            {t("crystals.project_bind_do")}
          </Button>
        )}
        <Button size="sm" variant="ghost" onPress={onCancel}>
          {t("crystals.project_cancel")}
        </Button>
      </span>
    </form>
  );
}
