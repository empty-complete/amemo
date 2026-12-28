// «Проекты» под списком кристаллов: репозитории, чей .amemo.toml просит писать записи агентов в кристалл.
// Доверить, отклонить или отозвать может только человек в этом окне (служба проверяет его сессию): команда в
// терминале не отличит человека от модели с оболочкой. Человек своей локальной службы здесь же привязывает папку к
// кристаллу (как amemo project bind: файл .amemo.toml в корне git, доверие сразу) и отвязывает её (файл этого
// кристалла удаляется, доверие снимается).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { type ProjectDecision, projectApi } from "../../api/queries/crystals";
import { Icon } from "../../ui/icons";
import { useFolderPicker } from "../../ui/pickFolder";
import { Window, WindowFoot } from "../../ui/Window";
import { PageHead } from "./PageHead";
import { Fault, Group, Item, None, Row } from "./Row";
import "./i18n/load";

type Project = { root: string; crystal: string };

/** What became of .amemo.toml after «Отвязать»: the status line names it. */
const UNBOUND = {
  removed: "crystals.project_unbound",
  absent: "crystals.project_unbound_absent",
  other: "crystals.project_untrusted",
  unreadable: "crystals.project_untrusted_unreadable",
} as const;

/** The refusals of binding the person can act on, in their language; the others keep the service's words. */
function bindError(e: unknown, t: (k: string, o?: Record<string, unknown>) => string, offline: string) {
  if (e instanceof ApiError) {
    if (e.code === "folder_missing") return t("crystals.project_folder_missing");
    if (e.code === "not_a_repository") return t("crystals.project_not_git");
    if (e.code === "crystal_service") return t("crystals.project_service");
  }
  return errorText(e, offline);
}

export function ProjectsBlock({ of, readOnly }: { of?: string; readOnly?: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const local = useQuery(q.session()).data?.local;
  const list = useQuery(q.projects());
  const refresh = () => qc.invalidateQueries({ queryKey: ["projects"] });
  const decide = useMutation({ mutationFn: projectApi.decide, onSettled: refresh });
  const unbind = useMutation({ mutationFn: projectApi.unbind, onSettled: refresh });
  const restore = useMutation({ mutationFn: projectApi.bind, onSettled: refresh });
  const [binding, setBinding] = useState(false);
  const [leaving, setLeaving] = useState<Project | null>(null);
  const [trusted, setTrusted] = useState<Project | null>(null);
  const [removed, setRemoved] = useState<Project | null>(null);
  const [status, say] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const projects = (list.data?.projects ?? []).filter((p) =>
    of ? p.crystal === of && p.state === "trusted" : p.state === "pending",
  );
  const clear = () => {
    decide.reset();
    unbind.reset();
    restore.reset();
    setRemoved(null);
    setTrusted(null);
    say("");
  };
  const act = (p: Project & { crystal_name?: string | null }, decision: ProjectDecision) => {
    clear();
    decide.mutate(
      { root: p.root, crystal: p.crystal, decision },
      {
        onSuccess: () => {
          if (decision !== "trust") return;
          setTrusted(p);
          const folder = p.root.split(/[\\/]/).pop();
          say(t("storage.trusted", { folder, name: p.crystal_name ?? p.crystal }));
        },
      },
    );
  };
  const failure = decide.error ?? unbind.error ?? restore.error ?? list.error;
  const closeForm = (text?: string) => {
    setBinding(false);
    if (text) say(text);
    requestAnimationFrame(() => opener.current?.focus());
  };
  if (!of && !projects.length && !failure && !trusted) return null;
  const add = local && of && !readOnly && (
    <Button
      ref={opener}
      size="sm"
      variant="outline"
      onPress={() => {
        clear();
        setBinding(true);
      }}
    >
      {t(projects.length ? "storage.add" : "storage.bind")}
    </Button>
  );
  return (
    <section className="crystals-set__projects" aria-label={t("crystals.projects_title")}>
      {projects.length > 0 ? (
        <Group title={of ? undefined : t("storage.waiting")} short>
          <PageHead>{add}</PageHead>
          <ul className="setlist" aria-label={t("crystals.projects_title")}>
            {projects.map((p) => (
              <Item
                key={`${p.root} ${p.crystal}`}
                mark={<Icon name="folder" />}
                name={of ? p.root.split(/[\\/]/).pop() || p.root : p.root}
                state={of ? p.root : t("storage.folder_ask", { name: p.crystal_name ?? p.crystal })}
                action={
                  !of ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        isDisabled={decide.isPending}
                        onPress={() => act(p, "decline")}
                      >
                        {t("crystals.project_decline")}
                      </Button>
                      <Button size="sm" isDisabled={decide.isPending} onPress={() => act(p, "trust")}>
                        {t("storage.allow")}
                      </Button>
                    </>
                  ) : local ? (
                    <Button
                      size="sm"
                      variant="outline"
                      isDisabled={unbind.isPending}
                      onPress={() => {
                        clear();
                        setLeaving({ root: p.root, crystal: p.crystal });
                      }}
                    >
                      {t("crystals.project_unbind")}
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" onPress={() => act(p, "withdraw")}>
                      {t("crystals.project_withdraw")}
                    </Button>
                  )
                }
              >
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
                              if (r.file === "removed") setRemoved(leaving);
                              say(t(UNBOUND[r.file] ?? "crystals.project_unbound"));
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
              </Item>
            ))}
          </ul>
        </Group>
      ) : of && !list.isPending && !failure ? (
        <>
          <None>{t("storage.empty_folders")}</None>
          {add}
        </>
      ) : null}
      {failure && <Fault role="alert">{errorText(failure, t("region.offline"))}</Fault>}
      {status && <None>{status}</None>}
      {trusted && (
        <Button size="sm" variant="ghost" onPress={() => act(trusted, "withdraw")}>
          {t("storage.undo")}
        </Button>
      )}
      {removed && (
        <Button
          size="sm"
          variant="ghost"
          isPending={restore.isPending}
          onPress={() =>
            restore.mutate({ path: removed.root, crystal: removed.crystal }, { onSuccess: clear })
          }
        >
          {t("storage.undo")}
        </Button>
      )}
      {of && binding && (
        <BindForm
          crystal={of}
          onDone={(text) => {
            clear();
            closeForm(text);
            void refresh();
          }}
          onCancel={() => closeForm()}
        />
      )}
    </section>
  );
}

function BindForm({
  crystal,
  onDone,
  onCancel,
}: {
  crystal: string;
  onDone: (status: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const crystals = useQuery(q.crystals()).data?.crystals;
  const [path, setPath] = useState("");
  const picker = useFolderPicker();
  const bind = useMutation({
    mutationFn: projectApi.bind,
    onSuccess: (r) => onDone(t("crystals.project_bound", { name: r.crystal_name })),
  });
  const e = bind.error;
  const replace = e instanceof ApiError && ["binding_invalid", "binding_exists"].includes(e.code ?? "");
  const why = e instanceof ApiError && e.code === "binding_invalid"
    ? t("crystals.project_invalid")
    : replace && e instanceof ApiError
      ? t("crystals.project_exists", {
          name: String(e.extra.bound_to ?? "?"),
          target: crystals?.find((c) => c.id === crystal)?.name ?? "",
        })
      : e && bindError(e, t, t("region.offline"));
  const edited = (value: string) => {
    setPath(value);
    bind.reset();
  };
  const typed = !picker.available || picker.failed;
  const valid = /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path.trim());
  return (
    <Window
      title={t("storage.folder_window")}
      busy={bind.isPending}
      onOpenChange={(open) => !open && onCancel()}
    >
      <form
        aria-label={t("storage.folder_window")}
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !bind.isPending) bind.mutate({ path: path.trim(), crystal, force: replace });
        }}
      >
        <Group>
          <Row
            label={t("storage.folder_label")}
            info={t("storage.folder_info")}
            value={!typed && path ? path : undefined}
            fault={why || (path && !valid && t("storage.full_path"))}
            hint={picker.failed && t("crystals.project_folder_typed")}
          >
            {typed ? (
              <input
                className="fld"
                aria-label={t("storage.folder_label")}
                value={path}
                spellCheck={false}
                autoComplete="off"
                disabled={bind.isPending}
                // biome-ignore lint/a11y/noAutofocus: opened on the person's press
                autoFocus
                placeholder={t("crystals.project_folder_placeholder")}
                onChange={(event) => edited(event.target.value)}
              />
            ) : (
              <Button
                size="sm"
                variant="outline"
                isDisabled={picker.open || bind.isPending}
                onPress={async () => {
                  const picked = await picker.pick(path);
                  if (picked) edited(picked);
                }}
              >
                {t("storage.choose")}
              </Button>
            )}
          </Row>
        </Group>
        <WindowFoot>
          <Button size="sm" variant="ghost" isDisabled={bind.isPending} onPress={onCancel}>
            {t("crystals.project_cancel")}
          </Button>
          <Button type="submit" size="sm" isDisabled={!valid} isPending={bind.isPending}>
            {t(replace ? "crystals.project_replace" : "crystals.project_bind_do")}
          </Button>
        </WindowFoot>
      </form>
    </Window>
  );
}
