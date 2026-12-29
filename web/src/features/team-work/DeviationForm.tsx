// The form of a deviation (specification 2026-12-14-amemo-team-screens-design, part 2): the title as in any record,
// then «Было», «Что не так», «Решили», «К чему относится». It is the editor of a new record of this kind: its text
// lies in the draft of the page from the first letter, and ends as any other (write/land.ts). While something is
// lacking, «Готово» sends nothing: one line under the first empty field says what, and the cursor is in it.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { Field, type Wrong } from "../../ui/Field";
import { type LangString, pickText } from "../../ui/lang";
import { useRemoteOf, writeGate } from "../team/state";
import {
  draftMark,
  dropDraft,
  hasText,
  holdKey,
  holdSignIn,
  loadDraft,
  onTexts,
  saveDraft,
} from "../write/drafts";
import { HAND } from "../write/hands";
import { landText, leadTo, tellHeld } from "../write/land";
import type { Draft } from "../write/proposal";
import type { EditorSession, Ending } from "../write/RecordEditor";
import { notSaved, onlyPressed, type Session, setAside, touch } from "../write/session";
import { failed } from "../write/submitQueue";
import { longTitle } from "../write/title";
import { useAutoGrow } from "../write/useAutoGrow";
import { useAllowedKinds } from "./allowed";
import { type Deviation, firstSentence, inputOf, isFile, missing, nameOf, noDeviation } from "./deviation";
import { RecordPick } from "./RecordPick";
import "./parts.css";
import "./team-work.css";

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
      className="fld"
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function DeviationForm({
  initial,
  draftKey: key,
  was: wasRef,
  about: aboutRef,
  home,
  session: page,
  under,
  onQueued,
  onCancel,
}: {
  initial: Draft;
  draftKey: string;
  /** The record or the file it was begun at. */
  was?: string;
  about?: string;
  /** Where it goes when «Было» does not name its crystal. */
  home: string | null;
  session: EditorSession;
  /** The grey line. */
  under: ReactNode;
  onQueued: () => void;
  onCancel: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(initial);
  const latest = useRef(d);
  const v = d.deviation ?? noDeviation();
  const { was, wasText } = inputOf(d);
  const put = (patch: Partial<Deviation>, more: Partial<Draft> = {}) => {
    const now = latest.current;
    const next: Draft = { ...now, ...more, deviation: { ...(now.deviation ?? noDeviation()), ...patch } };
    latest.current = next;
    setD(next);
    return next;
  };
  const putNow = useRef(put);
  putNow.current = put;

  // «было» со страницы записи или файла подставлено; «к чему относится» — её «о чём», иначе она сама
  const source = useQuery({ ...q.record(wasRef ?? ""), enabled: !!wasRef && !isFile(wasRef) });
  const sourceFile = useQuery({ ...q.object((wasRef ?? "").slice(4)), enabled: isFile(wasRef) });
  const aboutSource = useQuery({ ...q.record(aboutRef ?? ""), enabled: !!aboutRef && !wasRef });
  useEffect(() => {
    const rec = aboutSource.data;
    if (!rec) return;
    const label = pickText((rec.payload as { label?: LangString }).label, lang) || rec.ref;
    putNow.current({ about: latest.current.deviation?.about ?? { ref: rec.ref, label } });
  }, [aboutSource.data, lang]);
  useEffect(() => {
    const rec = source.data;
    if (!rec) return;
    const label = pickText((rec.payload as { label?: LangString }).label, lang) || rec.ref;
    const about = rec.about?.[0];
    const now = latest.current.deviation;
    putNow.current({
      was: now?.was ?? { ref: rec.ref, label },
      about: now?.about ?? (about ? { ref: about.ref, label: about.label } : { ref: rec.ref, label }),
    });
  }, [source.data, lang]);
  useEffect(() => {
    const file = sourceFile.data;
    if (!file || !wasRef) return;
    const label = file.original_name ?? file.url ?? wasRef;
    putNow.current({ was: latest.current.deviation?.was ?? { ref: wasRef, label } });
  }, [sourceFile.data, wasRef]);

  // «было» текстом пишется заметкой: без разрешённой заметки — только выбор записи
  const allowedKinds = useAllowedKinds();
  const noteAllowed = !allowedKinds || allowedKinds.includes("note");
  // кристалл «было»: отклонение пишется в него, а не в выбранный переключателем
  const wasRecord = useQuery({ ...q.record(was?.ref ?? ""), enabled: !!was && !isFile(was.ref) });
  const wasCrystal = wasRecord.data?.crystal?.id ?? null;
  const target = wasCrystal ?? home;
  const { crystal, remote } = useRemoteOf(target);
  const server = !!useQuery(q.session()).data?.role;
  // others see the crystal of «Было», whatever they see of the one a new record goes to
  const seen = wasCrystal ? server || !!remote : page.seen;
  const title = v.named ? d.label : firstSentence(v.decided);

  // «было» не загрузилось (запись удалена, нет связи): сказать и дать выбрать заново, а не молчать на «Готово»
  const wasFailed = wasRecord.isError || ((source.isError || sourceFile.isError) && !was && !wasText.trim());
  // «было» из кристалла, куда писать нельзя (читатель, отозванная связь): отклонение туда не запишется
  const gate = writeGate(remote).create;
  const blocked = wasFailed
    ? "was_failed"
    : was && wasRecord.data && gate
      ? "was_readonly"
      : (isFile(was?.ref) || v.text) && gate
        ? "here_readonly"
        : null;
  const lack = blocked ?? missing({ ...inputOf(d), label: title });
  // the press that found something lacking: the line stands until that is no longer lacking
  const [asked, setAsked] = useState<{ lack: string; wrong: Wrong } | null>(() => {
    const { state, why, issues } = initial.session ?? {};
    const first = state === "refused" && !issues && missing(inputOf(initial));
    return first && why ? { lack: first, wrong: { text: why } } : null;
  });
  // what no typing repairs is said at once, before the person has written the rest
  const before = useMemo(
    () => (blocked ? { text: t(`teamwork.deviation.missing.${blocked}`), quiet: true } : null),
    [blocked, t],
  );
  const wrong = asked && asked.lack === lack ? asked.wrong : before;
  const at = (...fields: string[]) => (lack && fields.includes(lack) ? wrong : null);
  const issues = initial.session?.issues;
  const other = [...(issues?.other ?? []), ...Object.values(issues?.fields ?? {})];
  const said = (text?: string) => (text ? { text, quiet: true } : null);

  const typing = useRef<Session | undefined>(initial.session);
  const letters = useRef(false);
  const keep = (text: Draft, now: Partial<Session> = {}) => {
    const there = loadDraft(key)?.session;
    // another window typed under this address too: its text goes aside, not away
    if (there && there.id !== typing.current?.id) setAside(key, draftMark(key), "other");
    typing.current = { ...touch(typing.current, { ...page.of, crystal: target }), ...now };
    saveDraft(key, { ...text, session: typing.current });
  };
  const type = (...typed: Parameters<typeof put>) => {
    letters.current = true;
    keep(put(...typed));
  };

  const ended = useRef(false);
  const onScreen = useRef(true);
  const end = (how: Ending): boolean => {
    if (ended.current) return true;
    if (how === "press" && lack) {
      setAsked({ lack, wrong: { text: t(`teamwork.deviation.missing.${lack}`) } });
      return true;
    }
    ended.current = true;
    if (how === "taken") return true;
    const close = (shown: boolean) => {
      if (onScreen.current) (shown ? onQueued : onCancel)();
      return true;
    };
    const text = latest.current;
    if (!hasText(text)) {
      dropDraft(key);
      return close(false);
    }
    const there = loadDraft(key);
    // only looked at: what lay here before stays as it was
    if (!letters.current && there && how === "leave" && onlyPressed(there)) return close(false);
    if (lack) {
      // left before it was whole: it waits in «Черновики» with what it lacks
      const why = t(`teamwork.deviation.missing.${lack}`);
      keep(text, { state: "refused", why });
      failed(notSaved(nameOf(text), why), leadTo(key));
      return close(false);
    }
    const held = how === "leave" && seen;
    keep(text, { state: held ? "held" : "ended" });
    close(true);
    if (!held) void landText(qc, key, { name: seen ? crystal?.name : undefined });
    else if (!onScreen.current) tellHeld(key);
    return true;
  };
  const endNow = useRef(end);
  endNow.current = end;
  const { end: ends, stays, rests } = page;
  useEffect(() => {
    onScreen.current = true;
    ends.current = (how) => endNow.current(how);
    return () => {
      onScreen.current = false;
      ends.current = null;
      // not at once: StrictMode puts the same form back in this very step
      queueMicrotask(() => {
        if (!onScreen.current && !stays.current && !rests.current) endNow.current("leave");
      });
    };
  }, [ends, stays, rests]);
  // the text was taken up in another window: it goes on there
  const elsewhere = useRef(() => {});
  elsewhere.current = () => {
    const there = ended.current ? null : loadDraft(key)?.session;
    if (!there?.hand || there.hand === HAND || there.id !== typing.current?.id) return;
    ended.current = true;
    onCancel();
  };
  useEffect(() => onTexts(() => elsewhere.current()), []);
  // a lost sign-in does not cover what is typed here, and «Черновики» does not call it unsaved
  useEffect(() => holdSignIn(() => letters.current && !ended.current), []);
  useEffect(() => holdKey(key), [key]);
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const from = e.target instanceof Element ? e.target : null;
      if (from?.closest('[role="dialog"], [role="alertdialog"]')) return;
      // typed in the talk or in a panel: it is not meant for this form
      const whole = form.current?.closest("article") ?? form.current;
      if (from && whole && !whole.contains(from) && !from.contains(whole)) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        endNow.current("press");
      } else if (e.key === "Escape" && !e.defaultPrevented) {
        if (document.querySelector("[data-rac][role=dialog], .palette, .tw-form__options")) return;
        e.preventDefault();
        endNow.current("leave");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div ref={form}>
      {/* until it is written it follows «Решили» */}
      <textarea
        className="title title--edit"
        data-long={longTitle(title)}
        rows={1}
        aria-label={t("edit.title")}
        aria-invalid={issues?.label ? true : undefined}
        placeholder={t("edit.title_ph")}
        value={title}
        maxLength={200}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.metaKey || e.ctrlKey) return;
          e.preventDefault();
          form.current?.querySelector<HTMLElement>(".tw-form :is(input, textarea)")?.focus();
        }}
        onChange={(e) => type({ named: true }, { label: e.target.value.replace(/\n+/g, " ") })}
      />
      {issues?.label && (
        <p className="fielderr" role="alert">
          {issues.label}
        </p>
      )}
      {under}
      <section className="tw-form" aria-label={t("teamwork.deviation.title")}>
        {other.length > 0 && (
          <p className="fielderr" role="alert">
            {other.join(" ")}
          </p>
        )}
        <div className="tw-form__field">
          <Field
            label={t("teamwork.deviation.was")}
            wrong={at("was", "was_failed", "was_readonly", "here_readonly")}
          >
            {(input) =>
              v.text ? (
                <Area
                  {...input}
                  value={v.wasText}
                  onChange={(x) => type({ wasText: x })}
                  placeholder={t("teamwork.deviation.was_text_placeholder")}
                />
              ) : (
                <RecordPick
                  id={input.id}
                  invalid={input["aria-invalid"]}
                  describedBy={input["aria-describedby"]}
                  value={v.was}
                  onChange={(x) => type({ was: x, ...(x && !v.about && !isFile(x.ref) ? { about: x } : {}) })}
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
              onPress={() => type({ text: v.text ? undefined : true })}
            >
              {v.text ? t("teamwork.deviation.was_pick") : t("teamwork.deviation.was_text")}
            </Button>
          )}
        </div>
        <Field label={t("teamwork.deviation.failed")} wrong={at("failed") ?? said(issues?.body)}>
          {(input) => (
            <Area
              {...input}
              value={d.body}
              onChange={(x) => type({}, { body: x })}
              placeholder={t("teamwork.deviation.failed_help")}
            />
          )}
        </Field>
        <Field label={t("teamwork.deviation.decided")} wrong={at("decided")}>
          {(input) => (
            <Area
              {...input}
              value={v.decided}
              onChange={(x) => type({ decided: x })}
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
              onChange={(x) => type({ about: x })}
              search={t("teamwork.deviation.about_search")}
            />
          )}
        </Field>
      </section>
    </div>
  );
}
