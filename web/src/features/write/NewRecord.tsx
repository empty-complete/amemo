import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useCanGoBack, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { lazy, Suspense, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { type LangString, useText } from "../../ui/lang";
import { RegionState } from "../../ui/RegionState";
import { useCrystal } from "../crystals/choice";
import { recordPath } from "../records/RecordLinks";
import { draftKey, draftsBeside, hasText, loadDraft, ownDraftKey, saveBeside, saveDraft } from "./drafts";
import type { FieldIssues } from "./proposal";

/** Замечания проверки, пришедшие после окна отмены: человек уже ушёл со страницы — вернём его в /new с ними. Лежат
 * по ключу черновика, пока его не отправят снова или не бросят; n — номер отказа: с ним редактор открывается заново. */
const refusals = new Map<string, { n: number; issues: FieldIssues | null }>();
const watchers = new Set<() => void>();
const watch = (fn: () => void) => {
  watchers.add(fn);
  return () => watchers.delete(fn);
};
function refuse(key: string, issues: FieldIssues | null) {
  const was = refusals.get(key);
  if (!issues && !was?.issues) return;
  refusals.set(key, { n: (was?.n ?? 0) + (issues ? 1 : 0), issues });
  for (const fn of watchers) fn();
}

import { newNoteFolder } from "../../app/shell/folderTree";
import { usePlaceAbout } from "../team-work/allowed";
import { deviationStartFrom, handOver, keepForms } from "../team-work/handoff";
import { emptyDraft, NEW_REF } from "./proposal";
import { RecordEditor } from "./RecordEditor";
import "../record/record.css";

const DeviationForm = lazy(() =>
  import("../team-work/DeviationForm").then((m) => ({ default: m.DeviationForm })),
);

/** Хлебные крошки новой заметки, как в Obsidian: папка, куда она ляжет, и «Новая заметка». */
function NewCrumbs({
  folder,
  crystal,
  place,
}: {
  folder: string;
  crystal: string | null;
  /** Кристалл, куда ляжет запись; один на всю базу не называется. */
  place?: string;
}) {
  const { t } = useTranslation();
  const parts = folder ? folder.split("/") : [];
  return (
    <div className="note__bar">
      <nav className="crumbs" aria-label={t("edit.new_where")}>
        {place && (
          <>
            <CrystalLabel name={place} />
            <span aria-hidden="true"> / </span>
          </>
        )}
        {parts.length ? (
          parts.map((name, i) => (
            <span key={parts.slice(0, i + 1).join("/")}>
              {i > 0 && <span aria-hidden="true"> / </span>}
              <Link
                to="/records"
                search={{ folder: parts.slice(0, i + 1).join("/"), crystal: crystal ?? undefined } as never}
              >
                {name}
              </Link>
            </span>
          ))
        ) : (
          <span className="muted">{t("folders.unfiled")}</span>
        )}
        <span aria-hidden="true"> / </span>
        <span aria-current="page">{t("edit.new_title")}</span>
      </nav>
    </div>
  );
}

/** /new — тот же экран записи, открытый в правке: «О чём» из места, вид — из адреса или заметка (разд. 5.9). */
export function NewRecord({
  about: subject,
  kind,
  related: linkTarget,
  issue,
  folder,
  was,
  answers,
  draft,
}: {
  about?: string;
  kind?: string;
  related?: string;
  issue?: string;
  /** Папка из меню дерева: путь или «-» — корень. */
  folder?: string;
  /** Черновик со своим ключом: «В запись» (lit-19) или второй текст того же места. */
  draft?: string;
  /** Отклонение: что было (страница записи, «Записать отклонение»). */
  was?: string;
  /** Вопрос, на который отвечает новое решение. */
  answers?: string;
}) {
  if (kind === "deviation")
    return (
      <article className="note note--new">
        <Suspense fallback={<RegionState state="loading" />}>
          <DeviationForm was={was} about={subject} />
        </Suspense>
      </article>
    );
  return (
    <GenericNew
      about={subject}
      kind={kind}
      related={linkTarget}
      issue={issue}
      folder={folder}
      answers={answers}
      draft={draft}
    />
  );
}

function GenericNew({
  about: subject,
  kind,
  related: linkTarget,
  issue,
  folder,
  answers,
  draft: ownId,
}: {
  about?: string;
  kind?: string;
  related?: string;
  issue?: string;
  folder?: string;
  answers?: string;
  draft?: string;
}) {
  const { t } = useTranslation();
  const { text } = useText();
  const navigate = useNavigate();
  const router = useRouter();
  const fromMap = useLocation({ select: (location) => location.state.fromMapCard });
  const canGoBack = useCanGoBack();
  // «о чём» — любая запись: объект — атом предустановленного вида (objects-as-atoms)
  const about = subject;
  const related = linkTarget;
  // the record this one is begun at: a question to answer, a record to write beside, the one it is about
  const from = answers ?? related ?? about;
  const plain = draftKey("new", from ?? null);
  // обычный черновик места пуст — берём отложенный рядом с ним: больше его нигде не видно
  const own = useMemo(
    () => ownId ?? (hasText(loadDraft(plain)) ? undefined : draftsBeside(plain)[0]?.id),
    [ownId, plain],
  );
  const key = own ? ownDraftKey(own) : plain;
  const refusal = useSyncExternalStore(watch, () => refusals.get(key));
  const aboutRec = useQuery({ ...q.record(about ?? ""), enabled: !!about });
  // a node of the map may still wait to be written («@…»): the service does not know it
  const stored = !!from && !from.startsWith("@");
  const begun = useQuery({ ...q.record(from ?? ""), enabled: stored });
  const { writeId, inbox, main, crystals } = useCrystal();
  // the new record goes into the crystal of that one; an answer always (its link stays inside one crystal). The kind
  // it opens with decides, not one chosen later: the crystal in the crumbs does not change under the text
  const opens = useMemo(() => kind ?? loadDraft(key)?.kind ?? "note", [kind, key]);
  const place = usePlaceAbout(begun.data?.crystal?.id);
  const writeTo = answers ? begun.data?.crystal?.id : place(opens)?.id;
  const crystal = writeTo || writeId || inbox?.id;
  // the editor stays while the forms of the crystal, known a moment later, are asked
  const templates = useQuery({ ...q.templates("atom", crystal), placeholderData: keepPreviousData });
  if ((about && aboutRec.isPending) || (stored && begun.isPending) || templates.isPending)
    return <RegionState state="loading" />;
  const saved = loadDraft(key);
  // a text of its own is found again by its place (draftsBeside)
  const initial = saved ?? { ...emptyDraft(kind ?? "note"), ...(own && { beside: plain }) };
  if (kind) initial.kind = kind;
  const tpl = templates.data?.find((x) => x.code === initial.kind);
  const aboutKey = tpl?.form.find((f) => f.path === "about")?.key;
  const subjects = aboutKey && initial.values[aboutKey];
  if (related?.startsWith("atm:") && aboutKey && Array.isArray(subjects) && subjects.includes(related)) {
    initial.values[aboutKey] = subjects.filter((ref) => ref !== related);
  }
  if (about && aboutKey && !initial.values[aboutKey]) initial.values[aboutKey] = [about];
  if (answers && !initial.links?.answers?.includes(answers))
    initial.links = { ...initial.links, answers: [...(initial.links?.answers ?? []), answers] };
  const aboutLabel = text((aboutRec.data?.payload as { label?: LangString } | undefined)?.label) || undefined;
  const questionLabel =
    (answers && text((begun.data?.payload as { label?: LangString } | undefined)?.label)) || undefined;
  const back = () => {
    if (!loadDraft(key)) refuse(key, null); // черновик брошен — замечания к нему больше не нужны
    if (fromMap && canGoBack) return router.history.back();
    const ref = answers ?? about ?? related;
    return ref ? navigate(recordPath(ref)) : navigate({ to: "/" });
  };
  return (
    <article className="note note--new" aria-label={t("edit.new_title")}>
      <NewCrumbs
        folder={folder === undefined ? newNoteFolder() : folder === "-" ? "" : folder}
        crystal={writeTo ?? writeId}
        place={crystals.length > 1 ? crystals.find((c) => c.id === (crystal ?? main?.id))?.name : undefined}
      />
      <RecordEditor
        crystal={crystal}
        key={`${key}:${refusal?.n ?? 0}`}
        initial={initial}
        labels={{
          ...(about && aboutLabel ? { [about]: aboutLabel } : {}),
          ...(answers && questionLabel ? { [answers]: questionLabel } : {}),
        }}
        draftKey={key}
        writeTo={writeTo}
        extraLinks={related ? [{ src: NEW_REF, dst: related, rel: "see_also" }] : []}
        folder={folder === undefined ? undefined : folder === "-" ? "" : folder}
        issues={refusal?.issues ?? (issue ? { fields: {}, sources: {}, other: [issue] } : null)}
        refused={!!refusal?.issues}
        onKind={(code, draft) => {
          if (code !== "deviation") return false;
          const start = deviationStartFrom({ related, about, draft });
          handOver(start.failed);
          const search = { kind: "deviation", was: start.was, about: start.about };
          void navigate({ to: "/new", search: writeTo ? { ...search, crystal: writeTo } : search });
          return true;
        }}
        onQueued={() => {
          refuse(key, null);
          back();
        }}
        onCancel={back}
        onRejected={(d, issues, newer) => {
          // под этим ключом уже набрано другое: оно остаётся, а отказанный текст открывается под своим
          const id = newer ? saveBeside(plain, d) : own;
          if (!newer) saveDraft(key, d);
          refuse(id ? ownDraftKey(id) : plain, issues);
          keepForms();
          // человек уже на другой странице: запись возвращается для того же кристалла
          navigate({
            to: "/new",
            search: { crystal, about, related, kind: d.kind, folder, answers, draft: id },
          });
        }}
      />
    </article>
  );
}
