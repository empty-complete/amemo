// A task only exists while there is something to do. File requests belong to News.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { Deed } from "../../ui/ChoiceBar";
import { formatSize } from "../../ui/format";
import { InfoTip } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { More } from "../../ui/More";
import { inDesktop, pickFiles } from "../../ui/pickFiles";
import { recalled } from "../../ui/remember";
import { Window, WindowFoot } from "../../ui/Window";
import { Waiting } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { useDocumentSettings } from "../settings/useDocumentSettings";
import { failed, remark } from "../write/submitQueue";
import { ReadFault } from "./ReadFault";
import { type CareJob, type CareLine, look, type useCare } from "./useCare";
import { allRows, askRowsAgain, type DocumentFilter } from "./useDocuments";

const focusCancel = (el: HTMLButtonElement | null) => el?.focus();
const Questions = lazy(() => import("./DocumentQuestions"));
type CareState = ReturnType<typeof useCare>;
type Code = CareLine["code"];
const task: Partial<Record<Code, CareJob["kind"]>> = {
  no_place: "care_find",
  not_found: "care_find",
  zotero_trash: "care_keep",
  no_card: "care_cards",
  scans: "care_scans",
  extra: "care_extra",
};

export function Care({
  care,
  show,
  working,
}: {
  care: CareState;
  show: (code: DocumentFilter) => void;
  working: boolean;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [confirm, setConfirm] = useState<CareLine>();
  const [deleting, setDeleting] = useState<CareLine>();
  const [question, setQuestion] = useState<"duplicates" | "changed">();
  const [path, setPath] = useState<string>();
  const { view } = useDocumentSettings();
  const { start, finding, offer, jobs, looked } = care;
  const save = useMutation({
    mutationFn: async () => data(await api.POST("/documents/held/save", { body: {} })),
    onSuccess: () => remark(t("docs.care.found")),
    onError: (e) => failed(errorText(e, t("region.offline"))),
    onSettled: () => void askRowsAgain(client),
  });
  const result = care.view.data;
  const last = useQuery({
    queryKey: ["documents", "last-missing"],
    queryFn: async () => (await allRows("not_found", "")).rows[0]?.label ?? null,
    enabled: looked && result?.lines.some((line) => line.code === "not_found" && line.count === 1),
  });
  if (care.view.error) return <ReadFault error={care.view.error} retry={() => void care.view.refetch()} />;
  if (!result) return null;
  const lines = result.lines
    .map((l) => (l.code === "not_found" ? { ...l, count: l.count - care.pending } : l))
    .filter((l) => l.count > 0 && l.code !== "requests");
  const check = jobs.find((j) => j.kind === "care_look");
  const other = jobs.filter((j) => j.kind !== "care_look");
  const todo = lines.filter((line) => !other.some((j) => j.kind === task[line.code]));
  const hidden = todo.length + other.length > 2 ? Math.max(0, todo.length - (other.length ? 0 : 1)) : 0;
  const shown = expanded ? todo : todo.slice(0, todo.length - hidden);
  const quiet = !working && !care.busy && !care.pending && !jobs.length && !result.due && !lines.length;
  const language = view.data?.ocr;
  const needsLanguage =
    language && (language.mode === "none" || !language.languages.some((l) => language.installed.includes(l)));
  const find = (body: { ticket?: string; paths?: string[] }) =>
    start(async () => data(await api.POST("/documents/care/find", { body })));
  const folder = async () => {
    if (!inDesktop()) return setPath(recalled("docs-folder"));
    try {
      const ticket = await pickFiles("folder");
      if (ticket) find({ ticket });
    } catch (e) {
      failed(errorText(e, t("docs.old_app")));
    }
  };
  const button = (label: string, press: () => void, primary = false) => (
    <Button size="sm" variant={primary ? "primary" : "outline"} isDisabled={care.busy} onPress={press}>
      {label}
    </Button>
  );
  const action = (line: CareLine) => {
    const keep = async () => data(await api.POST("/documents/care/keep"));
    const cards = async () => data(await api.POST("/documents/care/cards"));
    const scan = async () => data(await api.POST("/documents/care/scans", { body: {} }));
    switch (line.code) {
      case "zotero_trash":
        return button(t("docs.file.do.keep"), () => start(keep));
      case "not_found":
        return looked
          ? button(t("docs.held.do.pick"), folder)
          : button(t("docs.file.do.find"), () => find({}));
      case "no_place":
        return button(t("docs.held.do.pick"), folder);
      case "changed":
        return button(t("docs.care.see"), () => setQuestion("changed"));
      case "duplicates":
        return button(t("docs.care.see"), () => setQuestion("duplicates"));
      case "no_card":
        return button(t("docs.do.create"), () => start(cards));
      case "scans":
        return needsLanguage
          ? button(t("docs.care.language"), () => settingsWindow.open("documents/scans"))
          : button(t("docs.care.ocr"), () => start(scan));
      case "extra":
        return button(t("docs.do.remove"), () => setConfirm(line));
    }
  };
  const deeds = (line: CareLine) => {
    const code = line.code;
    const items: Deed[] = [];
    if (
      code === "not_found" ||
      code === "no_place" ||
      code === "zotero_trash" ||
      code === "no_card" ||
      code === "scans"
    )
      items.push({ id: "show", label: t("docs.care.show"), run: () => show(code) });
    if (code === "no_place")
      items.push(
        { id: "save", label: t("docs.care.save"), run: () => save.mutate() },
        { id: "delete", label: t("docs.care.delete"), run: () => setDeleting(line) },
      );
    return items;
  };
  const clean = () => {
    const body = { copies: confirm?.copies ?? 0, texts: confirm?.texts ?? 0 };
    setConfirm(undefined);
    start(async () => data(await api.POST("/documents/care/extra", { body })));
  };
  return (
    <div className="docs-care">
      {check ? (
        <Waiting>{t("docs.care.checking")}</Waiting>
      ) : result.partial ? (
        <div className="docs-task">
          <span className="docs-task__label">
            {t("docs.care.partial")} <InfoTip>{t("docs.care.partial_info")}</InfoTip>
          </span>
          {button(t("docs.jobs.do.continue"), () => start(look))}
        </div>
      ) : quiet && result.checked_at ? (
        <span className="docs-ok muted">
          <Icon name="check" />
          {t("docs.care.clear")} ·{" "}
          {t("docs.care.checked", {
            time: new Date(result.checked_at).toLocaleTimeString(i18n.language, {
              hour: "2-digit",
              minute: "2-digit",
            }),
          })}
        </span>
      ) : null}
      {other.map((job) => (
        <div className="docs-task" key={job.id} role="status">
          <span className="docs-progress">
            {t(`docs.care.${job.kind}`)}
            <progress
              aria-label={t(`docs.care.${job.kind}`)}
              value={job.total ? job.done : undefined}
              max={job.total || undefined}
            />
            {job.total ? t("docs.care.progress", { done: job.done, total: job.total }) : job.done}
          </span>
          {button(t("docs.care.stop"), () => care.stop(job.id))}
        </div>
      ))}
      {shown.map((line) => {
        const { code, count } = line;
        const menu = deeds(line);
        if (code === "extra" && confirm)
          return (
            <div className="docs-task" key={code}>
              <span>
                <span className="docs-task__label docs-task__label--clean">
                  {confirm.copies
                    ? t(confirm.texts ? "docs.care.clean" : "docs.care.copies", { count: confirm.copies })
                    : t("docs.care.texts")}
                  {!!confirm.protected && (
                    <InfoTip>{t("docs.care.protected", { count: confirm.protected })}</InfoTip>
                  )}
                </span>
                <small>{t("docs.care.stay_files")}</small>
              </span>
              <Button size="sm" variant="outline" ref={focusCancel} onPress={() => setConfirm(undefined)}>
                {t("docs.page.cancel")}
              </Button>
              {button(t("docs.do.remove"), clean, true)}
            </div>
          );
        if (code === "not_found" && finding)
          return (
            <div className="docs-task" key={code}>
              <span>
                {t("docs.find.found", finding)}
                <small>{t("docs.care.again")}</small>
              </span>
              {button(t("docs.page.done"), care.dismiss)}
            </div>
          );
        if (code === "not_found" && offer)
          return (
            <div className="docs-task" key={offer.id}>
              <span>
                <span className="docs-offer">
                  <b data-tip="">{offer.label}</b>{" "}
                  <span>
                    {t("docs.care.same")}
                    <InfoTip>{t("docs.care.info.same")}</InfoTip>
                  </span>
                </span>
                <small>{offer.name}</small>
              </span>
              {button(t("docs.care.no"), () => care.decline(offer.id))}
              {button(t("docs.care.yes"), () => care.accept(offer.id), true)}
            </div>
          );
        const info = code === "scans" && needsLanguage ? "language" : code;
        return (
          <div className="docs-task" key={code}>
            <span>
              <span className="docs-task__label">
                {t(`docs.care.${code}`, { count, size: formatSize(line.bytes, i18n.language) })}
                {code !== "changed" && (
                  <InfoTip tone={code === "zotero_trash" ? "warning" : undefined}>
                    {t(`docs.care.info.${info}`)}
                  </InfoTip>
                )}
              </span>
              {code === "not_found" && looked && count === 1 && <small>{last.data}</small>}
            </span>
            {action(line)}
            {menu.length > 0 && <More deeds={menu} />}
          </div>
        );
      })}
      {hidden > 0 && (
        <Button size="sm" variant="ghost" aria-expanded={expanded} onPress={() => setExpanded(!expanded)}>
          {expanded ? t("docs.care.less") : t("docs.care.more", { count: hidden })}
          <Icon name={expanded ? "down" : "chev"} />
        </Button>
      )}
      <Leaving>
        {deleting ? (
          <DeleteHeld line={deleting} close={() => setDeleting(undefined)} />
        ) : question ? (
          <Suspense fallback={null}>
            <Questions kind={question} close={() => setQuestion(undefined)} />
          </Suspense>
        ) : path !== undefined ? (
          <Window title={t("docs.held.do.pick")} onOpenChange={(open) => !open && setPath(undefined)}>
            <input
              className="fld"
              aria-label={t("docs.path")}
              value={path}
              onChange={(e) => setPath(e.target.value)}
            />
            <WindowFoot>
              <Button
                size="sm"
                isDisabled={!path.trim()}
                onPress={() => {
                  find({ paths: [path.trim()] });
                  setPath(undefined);
                }}
              >
                {t("docs.file.do.find")}
              </Button>
            </WindowFoot>
          </Window>
        ) : null}
      </Leaving>
    </div>
  );
}

export function DeleteHeld({ line, close }: { line: CareLine; close: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const files = line.files ?? [];
  const allowed = files.filter((f) => !f.cited);
  const cited = files.length - allowed.length;
  const remove = useMutation({
    mutationFn: async () => {
      for (const { digest } of allowed)
        data(await api.DELETE("/documents/held/{digest}", { params: { path: { digest } } }));
    },
    onSettled: () => {
      close();
      void askRowsAgain(client);
    },
    onError: (e) => failed(errorText(e, t("region.offline"))),
  });
  return (
    <Window
      role="alertdialog"
      title={
        allowed.length
          ? t("docs.care.forever", { count: allowed.length })
          : t("docs.care.stay", { count: cited })
      }
      isDismissable={!remove.isPending}
      onOpenChange={(open) => !open && close()}
    >
      {allowed.length > 0 && (
        <>
          <ul className="docs-delete">
            {allowed.map((f) => (
              <li key={f.digest}>{f.name}</li>
            ))}
          </ul>
          <p>{t("docs.care.only")}</p>
          {cited > 0 && <p>{t("docs.care.stay", { count: cited })}</p>}
        </>
      )}
      <WindowFoot>
        <Button size="sm" variant="outline" isDisabled={remove.isPending} onPress={close}>
          {t(allowed.length ? "docs.page.cancel" : "docs.page.done")}
        </Button>
        {allowed.length > 0 && (
          <Button size="sm" variant="danger" isPending={remove.isPending} onPress={() => remove.mutate()}>
            {t("docs.held.do.remove")}
          </Button>
        )}
      </WindowFoot>
    </Window>
  );
}
