// «Проекты» под списком кристаллов: репозитории, чей .amemo.toml просит писать записи агентов в кристалл.
// Доверить, отклонить или отозвать может только человек в этом окне (служба проверяет его сессию): команда в
// терминале не отличит человека от модели с оболочкой. Человек своей локальной службы здесь же привязывает папку к
// кристаллу (как amemo project bind: файл .amemo.toml в корне git, доверие сразу) и отвязывает её (файл этого
// кристалла удаляется, доверие снимается).
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { type ProjectDecision, projectApi } from "../../api/queries/crystals";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { useFolderPicker } from "../../ui/pickFolder";
import { Window, WindowFoot } from "../../ui/Window";
import { Guard, useLoss } from "../connections/Guard";
import { announce } from "./Message";
import { PageHead } from "./PageHead";
import { Fault, Item, Row } from "./Row";
import "./i18n/load";

type Project = { root: string; crystal: string };

/** Only an actual removal can be reversed without changing anything else in the folder. */
const UNBOUND = {
  removed: "crystals.project_unbound",
  absent: "crystals.project_unbound",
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
  const unbind = useMutation({
    mutationFn: projectApi.unbind,
    onSettled: refresh,
    onSuccess: ({ file }, { root, crystal }) => {
      const undo = file === "removed";
      announce({
        text: t(UNBOUND[file], { folder: root.split(/[\\/]/).pop() || root }),
        error: file === "other" || file === "unreadable",
        button: undo ? t("storage.undo") : undefined,
        press: undo
          ? () => {
              // No force: a binding made in the meantime must stay.
              void projectApi
                .bind({ path: root, crystal })
                .catch((e) => announce({ text: bindError(e, t, t("region.offline")), error: true }))
                .finally(refresh);
            }
          : undefined,
      });
    },
  });
  const [binding, setBinding] = useState(false);
  const [trusted, setTrusted] = useState<Project | null>(null);
  const [status, say] = useState("");
  const opener = useRef<HTMLButtonElement>(null);
  const projects = (list.data?.projects ?? []).filter((p) =>
    of ? p.crystal === of && p.state === "trusted" : p.state === "pending",
  );
  const clear = () => {
    decide.reset();
    unbind.reset();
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
  const detach = (p: Project) => {
    clear();
    unbind.mutate({ root: p.root, crystal: p.crystal });
  };
  const failure = decide.error ?? unbind.error ?? list.error;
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
  const rows = (
    <>
      {projects.length > 0 ? (
        <>
          {of && <PageHead>{add}</PageHead>}
          <MovingRows
            className={of ? "setlist" : "setlist setlist--requests"}
            aria-label={t("crystals.projects_title")}
            order={shortOrder(projects, (p) => `${p.root} ${p.crystal}`)}
          >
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
                      onPress={() => detach(p)}
                    >
                      {t("crystals.project_unbind")}
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" onPress={() => act(p, "withdraw")}>
                      {t("crystals.project_withdraw")}
                    </Button>
                  )
                }
              />
            ))}
          </MovingRows>
        </>
      ) : of && !list.isPending && !failure ? (
        <Row label={t("storage.empty_folders")} long>
          {add}
        </Row>
      ) : null}
      {failure && <Fault role="alert">{errorText(failure, t("region.offline"))}</Fault>}
      {status && (
        <Row label={<span role="status">{status}</span>} long>
          {trusted && (
            <Button size="sm" variant="ghost" onPress={() => act(trusted, "withdraw")}>
              {t("storage.undo")}
            </Button>
          )}
        </Row>
      )}
      <Leaving>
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
      </Leaving>
    </>
  );
  if (!of) return rows;
  return (
    <section className="crystals-set__projects" aria-label={t("crystals.projects_title")}>
      {rows}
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
  const errorId = useId();
  const [path, setPath] = useState("");
  const loss = useLoss(!!path, onCancel);
  const picker = useFolderPicker();
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (picker.failed) field.current?.focus();
  }, [picker.failed]);
  const bind = useMutation({
    mutationFn: projectApi.bind,
    onSuccess: (r) => onDone(t("crystals.project_bound", { name: r.crystal_name })),
  });
  const e = bind.error;
  const replace = e instanceof ApiError && ["binding_invalid", "binding_exists"].includes(e.code ?? "");
  const why =
    e instanceof ApiError && e.code === "binding_invalid"
      ? t("crystals.project_invalid")
      : replace && e instanceof ApiError
        ? t("crystals.project_exists", { name: String(e.extra.bound_to ?? "?") })
        : e && bindError(e, t, t("region.offline"));
  const edited = (value: string) => {
    setPath(value);
    bind.reset();
  };
  const typed = !picker.available || picker.failed;
  const valid = /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path.trim());
  const problem = why || (path && !valid && t("storage.full_path"));
  return (
    <Window
      title={t("storage.folder_window")}
      busy={bind.isPending}
      onOpenChange={(open) => !open && loss.close()}
    >
      <form
        aria-label={t("storage.folder_window")}
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !bind.isPending && !loss.asking)
            bind.mutate({ path: path.trim(), crystal, force: replace });
        }}
      >
        <div className="setdraft" inert={loss.asking}>
          <Row
            label={t("storage.folder_label")}
            info={t("storage.folder_info")}
            value={!typed && path ? path : undefined}
            hint={picker.failed && t("crystals.project_folder_typed")}
          >
            {typed ? (
              <>
                <input
                  ref={field}
                  className="fld"
                  aria-label={t("storage.folder_label")}
                  aria-invalid={!!problem}
                  aria-describedby={problem ? errorId : undefined}
                  value={path}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={bind.isPending}
                  placeholder={t("crystals.project_folder_placeholder")}
                  onChange={(event) => edited(event.target.value)}
                />
                {problem && (
                  <span id={errorId} className="fielderr" role="alert">
                    {problem}
                  </span>
                )}
              </>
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
          {!typed && problem && <Fault role="alert">{problem}</Fault>}
        </div>
        <WindowFoot>
          {loss.asking ? (
            <Guard text={t("storage.lose_text")} back={loss.back} onClose={onCancel} />
          ) : (
            <>
              <Button size="sm" variant="ghost" isDisabled={bind.isPending} onPress={loss.close}>
                {t("crystals.project_cancel")}
              </Button>
              <Button type="submit" size="sm" isDisabled={!valid} isPending={bind.isPending}>
                {t(replace ? "crystals.project_replace" : "crystals.project_bind_do")}
              </Button>
            </>
          )}
        </WindowFoot>
      </form>
    </Window>
  );
}
