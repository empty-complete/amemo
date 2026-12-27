// Форма отклонения (спецификация 2026-12-14-amemo-team-screens-design, раздел 2): «Было», «Не прошло», «Решили»,
// «К чему относится». Пока нет «было», «не прошло» и «решили», «Запомнить» ничего не отправляет: под первым пустым
// полем одна строка, чего не хватает, и курсор в нём. «Было» текстом — запись вида «заметка» в том же пакете,
// которую отклонение заменяет (план, отступление 2). Название — из первой фразы «Решили», его можно исправить.
import { Button } from "@heroui/react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { issueText } from "../../api/issues";
import { q } from "../../api/queries";
import { Field, type Wrong } from "../../ui/Field";
import { type LangString, pickText, typedString } from "../../ui/lang";
import { useCrystal } from "../crystals/choice";
import { recordPath } from "../records/RecordList";
import { useRemoteOf, writeGate } from "../team/state";
import type { LinkProposal, Proposal } from "../write/proposal";
import { useAutoGrow } from "../write/useAutoGrow";
import { useSubmit } from "../write/useSubmit";
import { useAllowedKinds } from "./allowed";
import { holdForm, keepForms, takeOver } from "./handoff";
import { type Picked, RecordPick } from "./RecordPick";
import "./parts.css";
import "./team-work.css";

const SELF = "@x";
const WAS = "@was";
const TITLE_MAX = 80;

/** Первая фраза текста, не длиннее max знаков (по слову). */
export function firstSentence(text: string, max = TITLE_MAX): string {
  const line = text.trim().split(/\n/)[0] ?? "";
  const sentence = (line.match(/^.*?[.!?…](?=\s|$)/)?.[0] ?? line).replace(/[.!?…]+$/, "").trim();
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 20)).trim()}…`;
}

export type DeviationInput = {
  was: Picked;
  wasText: string;
  failed: string;
  decided: string;
  about: Picked;
  label: string;
};

/** Чего не хватает: первое пустое из обязательных; null — можно запомнить. */
export function missing(v: DeviationInput): "was" | "failed" | "decided" | "about" | null {
  if (!v.was && !v.wasText.trim()) return "was";
  if (!v.failed.trim()) return "failed";
  if (!v.decided.trim()) return "decided";
  if (!v.about && !v.wasText.trim()) return "about";
  return null;
}

/** Пакет отклонения: запись вида deviation, связь supersedes к «было» (к новой заметке с текстом «было» или к записи «документ» файла). */
export function deviationBatch(
  v: DeviationInput,
  lang: string,
  /** Кристалл записи «было»: отклонение пишется туда же, иначе сервер откажет (cross_crystal). */
  crystal?: string | null,
  /** «Было» — файл (документ, чертёж): его версия. Связь идёт только между записями, поэтому файл стоит за записью
   * вида «документ» с одним названием, а supersedes указывает на неё. */
  file?: { version: number; digest?: string | null } | null,
  /** Живая запись «документ» этого файла в кристалле пакета: один файл — одна запись, новая не пишется. */
  existing?: string | null,
): { proposals: Proposal[]; links: LinkProposal[]; crystal?: string } {
  const text = (s: string): LangString => typedString(s.trim(), lang);
  const fromFile = !!v.was?.ref.startsWith("obj:");
  const wasRef = v.was && !fromFile ? v.was.ref : fromFile && existing ? existing : WAS;
  const about = v.about?.ref ?? wasRef;
  const title = v.label.trim() || firstSentence(v.decided);
  const deviation: Proposal = {
    target: "atom",
    record_id: null,
    payload: {
      ref: SELF,
      kind: "deviation",
      label: text(title),
      summary_plain: text(firstSentence(v.failed, 200) || title),
      body: text(v.failed),
      description: text(v.decided),
      about: [about],
      basis: "author",
    },
  };
  const proposals: Proposal[] = [deviation];
  if (fromFile && v.was && !existing) {
    // a document is an object kind: a label and the file as its source, no page or quote asked; it is never
    // superseded, so «Было» stays the file's record
    proposals.unshift({
      target: "atom",
      record_id: null,
      payload: {
        ref: WAS,
        kind: "document",
        label: text(firstSentence(v.was.label)),
        sources: [
          {
            object: v.was.ref,
            ...(file ? { object_version: file.version } : {}),
            ...(file?.digest ? { digest: file.digest } : {}),
          },
        ],
      },
    });
  } else if (!v.was) {
    const said = v.wasText.trim();
    proposals.unshift({
      target: "atom",
      record_id: null,
      payload: {
        ref: WAS,
        kind: "note",
        label: text(firstSentence(said)),
        summary_plain: text(firstSentence(said, 200)),
        body: text(said),
        basis: "author",
      },
    });
  }
  return {
    proposals,
    links: [{ rel: "supersedes", src: SELF, dst: wasRef }],
    ...(v.was && !fromFile && crystal ? { crystal } : {}),
  };
}

function Area({
  value,
  onChange,
  placeholder,
  ...input
}: {
  id: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(area, value, 3, 12);
  return (
    <textarea
      ref={area}
      {...input}
      className="fld tw-form__area"
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** Отказ проверки приходит после окна отмены, когда человек уже ушёл: форма открывается снова с тем же текстом. В
 * открытой форме к этому времени может быть набрано другое — оно ждёт следующего открытия под отказанным. По «было». */
type Kept = { input: DeviationInput; text: boolean; issues: string[] };
const kept = new Map<string, Kept[]>();
/** Номер отказа по «было»: с ним открытая форма собирается заново. */
const refusals = new Map<string, number>();
const watchers = new Set<() => void>();
const watch = (fn: () => void) => {
  watchers.add(fn);
  return () => watchers.delete(fn);
};
const keep = (place: string, form: Kept) => kept.set(place, [...(kept.get(place) ?? []), form]);
function refuse(place: string, form: Kept) {
  keepForms();
  keep(place, form);
  refusals.set(place, (refusals.get(place) ?? 0) + 1);
  for (const fn of watchers) fn();
}

/** /new?kind=deviation[&was=<ref>] — форма отклонения. */
export function DeviationForm(p: { was?: string; about?: string }) {
  const place = p.was ?? "";
  const n = useSyncExternalStore(watch, () => refusals.get(place) ?? 0);
  return <Form key={`${place}:${n}`} {...p} />;
}

function Form({ was: wasRef, about: aboutRef }: { was?: string; about?: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const submit = useSubmit();
  const heading = useId();
  // «было» — запись или файл (документ, чертёж): файл открывается по obj:
  const isFile = (ref?: string | null) => !!ref?.startsWith("obj:");
  const source = useQuery({ ...q.record(wasRef ?? ""), enabled: !!wasRef && !isFile(wasRef) });
  const sourceFile = useQuery({ ...q.object((wasRef ?? "").slice(4)), enabled: isFile(wasRef) });
  const place = wasRef ?? "";
  // текст из общей формы открывается первым, отложенный ждёт дальше
  const [start] = useState(() => {
    const failed = takeOver();
    return { failed, back: failed ? undefined : kept.get(place)?.at(-1) };
  });
  const back0 = start.back;
  useEffect(() => {
    if (back0) kept.set(place, kept.get(place)?.filter((x) => x !== back0) ?? []);
  }, [place, back0]);
  const [v, setV] = useState<DeviationInput>(
    () =>
      back0?.input ?? {
        was: null,
        wasText: "",
        failed: start.failed ?? "",
        decided: "",
        about: null,
        label: "",
      },
  );
  // «к чему относится» из общей формы (её «о чём»)
  const aboutSource = useQuery({ ...q.record(aboutRef ?? ""), enabled: !!aboutRef && !wasRef });
  useEffect(() => {
    const rec = aboutSource.data;
    if (!rec) return;
    const label = pickText((rec.payload as { label?: LangString }).label, lang) || rec.ref;
    setV((x) => ({ ...x, about: x.about ?? { ref: rec.ref, label } }));
  }, [aboutSource.data, lang]);
  const [textMode, setTextMode] = useState(back0?.text ?? false);
  const [labelEdited, setLabelEdited] = useState(!!back0?.input.label);
  const [issues, setIssues] = useState<string[]>(back0?.issues ?? []);
  // the press that found something lacking: the line stands until that is no longer lacking
  const [asked, setAsked] = useState<{ lack: string; wrong: Wrong } | null>(null);
  const sending = useRef(false);
  // «было» со страницы записи: подставлено; «к чему относится» — её «о чём», иначе она сама
  useEffect(() => {
    const rec = source.data;
    if (!rec) return;
    const label = pickText((rec.payload as { label?: LangString }).label, lang) || rec.ref;
    const about = rec.about?.[0];
    setV((x) => ({
      ...x,
      was: x.was ?? { ref: rec.ref, label },
      about: x.about ?? (about ? { ref: about.ref, label: about.label } : { ref: rec.ref, label }),
    }));
  }, [source.data, lang]);
  useEffect(() => {
    const file = sourceFile.data;
    if (!file || !wasRef) return;
    setV((x) => ({ ...x, was: x.was ?? { ref: wasRef, label: file.original_name ?? file.url ?? wasRef } }));
  }, [sourceFile.data, wasRef]);
  const set = (patch: Partial<DeviationInput>) => setV((x) => ({ ...x, ...patch }));
  // «было» текстом пишется заметкой: без разрешённой заметки — только выбор записи
  const allowedKinds = useAllowedKinds();
  const noteAllowed = !allowedKinds || allowedKinds.includes("note");
  // кристалл «было»: отклонение пишется в него, а не в выбранный переключателем
  const wasRecord = useQuery({ ...q.record(v.was?.ref ?? ""), enabled: !!v.was && !isFile(v.was.ref) });
  const wasCrystal = wasRecord.data?.crystal?.id ?? null;
  // «было» — файл: его последняя версия — источник записи «документ»
  // read afresh on open: a deviation from this file a minute ago may have made its «документ» record
  const wasFile = useQuery({
    ...q.object((v.was?.ref ?? "").slice(4)),
    enabled: isFile(v.was?.ref),
    staleTime: 0,
  });
  // the crystal the batch of a file goes to (useSubmit: the switcher's, else «Входящие»): a live «документ» of this
  // file there is reused, so one file stays one record
  const { id: here, writeId, inbox, main } = useCrystal();
  const target = writeId ?? inbox?.id ?? main?.id ?? null;
  const fileDocs = [
    ...new Set(
      (wasFile.data?.cited_by ?? []).filter((c) => c.record.kind === "document").map((c) => c.record.ref),
    ),
  ].slice(0, 8);
  const docViews = useQueries({ queries: fileDocs.map((ref) => q.record(ref)) });
  const existing =
    docViews
      .map((d) => d.data)
      .find(
        (d) => d && d.crystal?.id === target && !["deprecated", "superseded", "rejected"].includes(d.status),
      )?.ref ?? null;
  const waiting =
    !!v.was &&
    (isFile(v.was.ref)
      ? !wasFile.data || wasFile.isFetching || docViews.some((d) => d.isPending)
      : !wasRecord.data);
  const title = labelEdited ? v.label : firstSentence(v.decided);
  // «было» не загрузилось (запись удалена, нет связи): сказать и дать выбрать заново, а не молчать на «Запомнить»
  const wasFailed =
    wasRecord.isError || ((source.isError || sourceFile.isError) && !v.was && !v.wasText.trim());
  // «было» из кристалла, куда писать нельзя (читатель, отозванная связь): отклонение туда не запишется
  const wasGate = writeGate(useRemoteOf(wasCrystal).remote).create;
  // «было» текстом пишется с отклонением в кристалл переключателя: туда тоже должно быть можно писать, иначе отказ
  // пришёл бы только после окна отмены, когда человек уже ушёл со страницы
  const hereGate = writeGate(useRemoteOf(here).remote).create;
  const blocked = wasFailed
    ? "was_failed"
    : v.was && wasRecord.data && wasGate
      ? "was_readonly"
      : (isFile(v.was?.ref) || (!v.was && textMode)) && hereGate
        ? "here_readonly"
        : null;
  const lack = blocked ?? missing({ ...v, label: title });
  // what no typing repairs is said at once, before the person has written the rest
  const said = useMemo(
    () => (blocked ? { text: t(`teamwork.deviation.missing.${blocked}`), quiet: true } : null),
    [blocked, t],
  );
  const wrong = asked && asked.lack === lack ? asked.wrong : said;
  const at = (...fields: string[]) => (lack && fields.includes(lack) ? wrong : null);
  const back = () => void navigate(wasRef ? recordPath(wasRef) : { to: "/" });
  const save = () => {
    if (lack) setAsked({ lack, wrong: { text: t(`teamwork.deviation.missing.${lack}`) } });
    if (lack || waiting || sending.current) return;
    // два быстрых Enter до смены страницы не ставят в очередь два пакета
    sending.current = true;
    const last = wasFile.data?.versions.at(-1);
    const batch = deviationBatch(
      { ...v, label: title },
      lang,
      wasCrystal,
      last ? { version: last.n, digest: last.digest } : null,
      existing,
    );
    setIssues([]);
    submit(batch, {
      label: title,
      what: t("teamwork.news.event.deviation").toLowerCase(),
      kind: "deviation",
      about: [v.about?.ref ?? v.was?.ref ?? ""].filter((x) => x.startsWith("atm:")),
      onDone: (r) => {
        const made = (r?.records ?? []) as { ref?: string }[];
        const ref = made[batch.proposals.length - 1]?.ref;
        if (ref) void navigate(recordPath(ref));
      },
      onIssues: (list, message) => {
        refuse(place, {
          input: { ...v, label: labelEdited ? v.label : "" },
          text: textMode,
          issues: list.length ? list.map((x) => issueText(x)) : [message],
        });
        sending.current = false;
        // the person is on another page by now: the form comes back for the crystal it was written for
        void navigate({ to: "/new", search: { crystal: target, kind: "deviation", was: wasRef } as never });
      },
    });
    back();
  };
  // «было», подставленное со страницы записи или файла, — ещё не заполнение
  const prefilled = !!wasRef && v.was?.ref === wasRef;
  const filled = !!((v.was && !prefilled) || v.wasText.trim() || v.failed.trim() || v.decided.trim());
  // чужой отказ уведёт со страницы или соберёт форму заново: набранное откладывается, один раз
  const hold = useRef(() => {});
  hold.current = () => {
    if (!filled || sending.current) return;
    sending.current = true;
    keep(place, { input: { ...v, label: labelEdited ? v.label : "" }, text: textMode, issues });
  };
  useEffect(() => holdForm(() => hold.current()), []);
  return (
    <form
      className="tw-form"
      aria-labelledby={heading}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="page-head">
        <h1 id={heading}>{t("teamwork.deviation.title")}</h1>
      </div>
      {issues.length > 0 && (
        <div className="tw-form__error" role="alert">
          <p>{t("teamwork.deviation.rejected")}</p>
          <ul>
            {issues.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="tw-form__field">
        <Field
          label={t("teamwork.deviation.was")}
          wrong={at("was", "was_failed", "was_readonly", "here_readonly")}
        >
          {(input) =>
            textMode ? (
              <Area
                {...input}
                value={v.wasText}
                onChange={(x) => set({ wasText: x })}
                placeholder={t("teamwork.deviation.was_text_placeholder")}
              />
            ) : (
              <RecordPick
                id={input.id}
                invalid={input["aria-invalid"]}
                describedBy={input["aria-describedby"]}
                value={v.was}
                onChange={(p) => set({ was: p, ...(p && !v.about && !isFile(p.ref) ? { about: p } : {}) })}
                search={t("teamwork.deviation.was_search")}
                documents
              />
            )
          }
        </Field>
        {!wasRef && noteAllowed && (
          <Button
            size="sm"
            variant="ghost"
            className="tw-form__switch"
            onPress={() => {
              setTextMode((m) => !m);
              set({ was: null, wasText: "" });
            }}
          >
            {textMode ? t("teamwork.deviation.was_pick") : t("teamwork.deviation.was_text")}
          </Button>
        )}
      </div>
      <Field label={t("teamwork.deviation.failed")} wrong={at("failed")}>
        {(input) => (
          <Area
            {...input}
            value={v.failed}
            onChange={(x) => set({ failed: x })}
            placeholder={t("teamwork.deviation.failed_help")}
          />
        )}
      </Field>
      <Field label={t("teamwork.deviation.decided")} wrong={at("decided")}>
        {(input) => (
          <Area
            {...input}
            value={v.decided}
            onChange={(x) => set({ decided: x })}
            placeholder={t("teamwork.deviation.decided_help")}
          />
        )}
      </Field>
      <Field label={t("teamwork.deviation.about")} wrong={at("about")}>
        {(input) => (
          <RecordPick
            id={input.id}
            invalid={input["aria-invalid"]}
            describedBy={input["aria-describedby"]}
            value={v.about}
            onChange={(p) => set({ about: p })}
            search={t("teamwork.deviation.about_search")}
          />
        )}
      </Field>
      <Field label={t("teamwork.deviation.label")}>
        {(input) => (
          <input
            {...input}
            className="fld"
            value={title}
            maxLength={200}
            onChange={(e) => {
              setLabelEdited(true);
              set({ label: e.target.value });
            }}
          />
        )}
      </Field>
      <div className="tw-form__foot">
        <Button type="submit">{t("teamwork.deviation.save")}</Button>
        <Button variant="ghost" onPress={back}>
          {t("teamwork.deviation.cancel")}
        </Button>
      </div>
    </form>
  );
}
