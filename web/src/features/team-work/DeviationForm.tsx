// Форма отклонения (спецификация 2026-12-14-amemo-team-screens-design, раздел 2): «Было», «Не прошло», «Решили»,
// «К чему относится». Пока нет «было», «не прошло» и «решили» — «Запомнить» недоступна и под кнопкой одна фраза,
// чего не хватает. «Было» текстом — запись вида «заметка» в том же пакете, которую отклонение заменяет (план,
// отступление 2). Название — из первой фразы «Решили», его можно исправить.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { issueText } from "../../api/issues";
import { q } from "../../api/queries";
import { IconButton } from "../../ui/IconButton";
import { type LangString, pickText, typedString } from "../../ui/lang";
import { useCrystal } from "../crystals/choice";
import { recordPath } from "../records/RecordList";
import { useRemoteOf, writeGate } from "../team/state";
import type { LinkProposal, Proposal } from "../write/proposal";
import { useAutoGrow } from "../write/useAutoGrow";
import { useSubmit } from "../write/useSubmit";
import { useAllowedKinds } from "./allowed";
import { takeOver } from "./handoff";
import "./parts.css";
import "./team-work.css";

type Picked = { ref: string; label: string } | null;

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

/** Пакет отклонения: запись вида deviation, связь supersedes к «было» (или к новой заметке с текстом «было»). */
export function deviationBatch(
  v: DeviationInput,
  lang: string,
  /** Кристалл записи «было»: отклонение пишется туда же, иначе сервер откажет (cross_crystal). */
  crystal?: string | null,
): { proposals: Proposal[]; links: LinkProposal[]; crystal?: string } {
  const text = (s: string): LangString => typedString(s.trim(), lang);
  const wasRef = v.was?.ref ?? WAS;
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
  if (!v.was) {
    proposals.unshift({
      target: "atom",
      record_id: null,
      payload: {
        ref: WAS,
        kind: "note",
        label: text(firstSentence(v.wasText)),
        summary_plain: text(firstSentence(v.wasText, 200)),
        body: text(v.wasText),
        basis: "author",
      },
    });
  }
  return {
    proposals,
    links: [{ rel: "supersedes", src: SELF, dst: wasRef }],
    ...(v.was && crystal ? { crystal } : {}),
  };
}

/** Выбор записи: поле поиска с выпадающим списком (combobox: стрелки, Enter, Esc). Выбранная запись — output с тем
 * же id: подпись поля остаётся на ней. */
function RecordPick({
  id,
  value,
  onChange,
  search,
  invalid,
  describedBy,
}: {
  id: string;
  value: Picked;
  onChange: (p: Picked) => void;
  search: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const found = useQuery({ ...q.pick("atom", text.trim()), enabled: text.trim().length > 1 });
  if (value)
    return (
      <div className="tw-form__picked">
        <output className="tw-form__chip" id={id} aria-describedby={describedBy}>
          {value.label || value.ref}
          <IconButton icon="cross" label={t("teamwork.deviation.clear")} onPress={() => onChange(null)} />
        </output>
      </div>
    );
  const items = found.data?.items ?? [];
  const open = text.trim().length > 1 && found.isSuccess;
  const list = `${id}-list`;
  const pick = (x: { ref: string; label: string }) => {
    onChange({ ref: x.ref, label: x.label });
    setText("");
  };
  return (
    <div className="tw-form__field">
      <input
        id={id}
        className="fld"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open && items.length > 0}
        aria-controls={list}
        aria-activedescendant={open && items[active] ? `${list}-${active}` : undefined}
        aria-describedby={describedBy}
        placeholder={search}
        aria-invalid={invalid || undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (!open || !items.length) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive((n) => (n + step + items.length) % items.length);
          } else if (e.key === "Enter" && items[active]) {
            e.preventDefault();
            pick(items[active]);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            setText("");
          }
        }}
      />
      {open && (
        <div className="tw-form__options" id={list} role="listbox" aria-label={search}>
          {items.length ? (
            items.map((x, n) => (
              <div
                key={x.ref}
                id={`${list}-${n}`}
                role="option"
                tabIndex={-1}
                aria-selected={n === active}
                data-active={n === active || undefined}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(x)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") pick(x);
                }}
              >
                {x.label}
              </div>
            ))
          ) : (
            <p className="tw-form__help">{t("teamwork.deviation.nothing_found")}</p>
          )}
        </div>
      )}
    </div>
  );
}

function Area({
  id,
  value,
  onChange,
  help,
  placeholder,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  help: string;
  placeholder?: string;
  invalid?: boolean;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(area, value, 3, 12);
  return (
    <>
      <textarea
        ref={area}
        id={id}
        className="tw-form__area"
        value={value}
        placeholder={placeholder}
        aria-describedby={`${id}-help`}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="tw-form__help" id={`${id}-help`}>
        {help}
      </span>
    </>
  );
}

/** Отказ проверки приходит после окна отмены, когда человек уже ушёл: форма открывается снова с тем же текстом. */
let rejected: { was?: string; input: DeviationInput; text: boolean; issues: string[] } | null = null;

/** /new?kind=deviation[&was=<ref>] — форма отклонения. */
export function DeviationForm({ was: wasRef, about: aboutRef }: { was?: string; about?: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const submit = useSubmit();
  const base = useId();
  const source = useQuery({ ...q.record(wasRef ?? ""), enabled: !!wasRef });
  const [back0] = useState(() => (rejected && rejected.was === wasRef ? rejected : null));
  useEffect(() => {
    if (rejected && rejected === back0) rejected = null;
  }, [back0]);
  const [v, setV] = useState<DeviationInput>(
    () =>
      back0?.input ?? {
        was: null,
        wasText: "",
        failed: takeOver() ?? "",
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
  const [tried, setTried] = useState(false);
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
  const set = (patch: Partial<DeviationInput>) => setV((x) => ({ ...x, ...patch }));
  // «было» текстом пишется заметкой: без разрешённой заметки — только выбор записи
  const allowedKinds = useAllowedKinds();
  const noteAllowed = !allowedKinds || allowedKinds.includes("note");
  // кристалл «было»: отклонение пишется в него, а не в выбранный переключателем
  const wasRecord = useQuery({ ...q.record(v.was?.ref ?? ""), enabled: !!v.was });
  const wasCrystal = wasRecord.data?.crystal?.id ?? null;
  const waiting = !!v.was && !wasRecord.data;
  const title = labelEdited ? v.label : firstSentence(v.decided);
  // «было» не загрузилось (запись удалена, нет связи): сказать и дать выбрать заново, а не молчать на «Запомнить»
  const wasFailed = wasRecord.isError || (source.isError && !v.was && !v.wasText.trim());
  // «было» из кристалла, куда писать нельзя (читатель, отозванная связь): отклонение туда не запишется
  const wasGate = writeGate(useRemoteOf(wasCrystal).remote).create;
  // «было» текстом пишется с отклонением в кристалл переключателя: туда тоже должно быть можно писать, иначе отказ
  // пришёл бы только после окна отмены, когда человек уже ушёл со страницы
  const { id: here } = useCrystal();
  const hereGate = writeGate(useRemoteOf(here).remote).create;
  const lack = wasFailed
    ? "was_failed"
    : v.was && wasRecord.data && wasGate
      ? "was_readonly"
      : !v.was && textMode && hereGate
        ? "here_readonly"
        : missing({ ...v, label: title });
  const back = () => void navigate(wasRef ? recordPath(wasRef) : { to: "/" });
  const save = () => {
    setTried(true);
    if (lack || waiting || sending.current) return;
    // два быстрых Enter до смены страницы не ставят в очередь два пакета
    sending.current = true;
    const batch = deviationBatch({ ...v, label: title }, lang, wasCrystal);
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
        sending.current = false;
        rejected = {
          was: wasRef,
          input: { ...v, label: labelEdited ? v.label : "" },
          text: textMode,
          issues: list.length ? list.map((x) => issueText(x)) : [message],
        };
        void navigate({ to: "/new", search: { kind: "deviation", was: wasRef } as never });
      },
    });
    back();
  };
  const id = (x: string) => `${base}-${x}`;
  // поле, которого не хватает, отмечено, когда форму уже начали заполнять
  const touched = tried || !!(v.was || v.wasText.trim() || v.failed.trim() || v.decided.trim());
  const bad = (x: string) => touched && lack === x;
  return (
    <form
      className="tw-form"
      aria-labelledby={id("title")}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h1 id={id("title")} className="title">
        {t("teamwork.deviation.title")}
      </h1>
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
        <label htmlFor={id("was")}>{t("teamwork.deviation.was")}</label>
        {textMode ? (
          <Area
            id={id("was")}
            value={v.wasText}
            onChange={(x) => set({ wasText: x })}
            help={t("teamwork.deviation.was_help")}
            placeholder={t("teamwork.deviation.was_text_placeholder")}
            invalid={bad("was")}
          />
        ) : (
          <>
            <RecordPick
              id={id("was")}
              value={v.was}
              onChange={(p) => set({ was: p, ...(p && !v.about ? { about: p } : {}) })}
              search={t("teamwork.deviation.was_search")}
              invalid={bad("was")}
              describedBy={`${id("was")}-help`}
            />
            <span className="tw-form__help" id={`${id("was")}-help`}>
              {t("teamwork.deviation.was_help")}
            </span>
          </>
        )}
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
      <div className="tw-form__field">
        <label htmlFor={id("failed")}>{t("teamwork.deviation.failed")}</label>
        <Area
          id={id("failed")}
          value={v.failed}
          onChange={(x) => set({ failed: x })}
          help={t("teamwork.deviation.failed_help")}
          invalid={bad("failed")}
        />
      </div>
      <div className="tw-form__field">
        <label htmlFor={id("decided")}>{t("teamwork.deviation.decided")}</label>
        <Area
          id={id("decided")}
          value={v.decided}
          onChange={(x) => set({ decided: x })}
          help={t("teamwork.deviation.decided_help")}
          invalid={bad("decided")}
        />
      </div>
      <div className="tw-form__field">
        <label htmlFor={id("about")}>{t("teamwork.deviation.about")}</label>
        <RecordPick
          id={id("about")}
          value={v.about}
          onChange={(p) => set({ about: p })}
          search={t("teamwork.deviation.about_search")}
          invalid={bad("about")}
          describedBy={`${id("about")}-help`}
        />
        <span className="tw-form__help" id={`${id("about")}-help`}>
          {t("teamwork.deviation.about_help")}
        </span>
      </div>
      <div className="tw-form__field">
        <label htmlFor={id("label")}>{t("teamwork.deviation.label")}</label>
        <input
          id={id("label")}
          className="fld"
          value={title}
          maxLength={200}
          aria-describedby={`${id("label")}-help`}
          onChange={(e) => {
            setLabelEdited(true);
            set({ label: e.target.value });
          }}
        />
        <span className="tw-form__help" id={`${id("label")}-help`}>
          {t("teamwork.deviation.label_help")}
        </span>
      </div>
      <div className="tw-form__foot">
        {/* недоступна, но в порядке Tab: с клавиатуры слышно, чего не хватает (aria-describedby и живая строка) */}
        <Button
          type="submit"
          className="tw-form__save"
          aria-disabled={lack ? true : undefined}
          aria-describedby={lack ? id("lack") : undefined}
        >
          {t("teamwork.deviation.save")}
        </Button>
        <Button variant="ghost" onPress={back}>
          {t("teamwork.deviation.cancel")}
        </Button>
        <span className="tw-form__missing" id={id("lack")} role="status" aria-live="polite">
          {lack ? t(`teamwork.deviation.missing.${lack}`) : ""}
        </span>
      </div>
    </form>
  );
}
