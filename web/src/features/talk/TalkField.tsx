// The question: the field of «Запись» (field/FieldRow) with its files. Its words outlive the panel; they are never wiped
// by anything but the arrow, and when nothing can go a line under them says why.
import { useQuery } from "@tanstack/react-query";
import { type Ref, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch, auth } from "../../api/auth";
import { errorText, problemFromResponse } from "../../api/errors";
import { IconButton } from "../../ui/IconButton";
import {
  draft,
  draftKey,
  type Launch,
  type Mention,
  pendingLaunch,
  recordsOf,
  selectedOf,
  spendSelected,
  subscribe,
  takeLaunch,
  updateDraft,
} from "../chat/context";
import { type Chip, checked } from "../chat/files";
import { findMentions, mentionAt } from "../chat/mentions";
import { FieldRow } from "../field/FieldRow";
import { pastedFiles, sends, useEnterKey } from "../field/keys";
import { useFieldSpeech } from "../field/useFieldSpeech";
import { AddFiles } from "../write/CaptureFiles";
import { type Option, useDebounced, useSuggest } from "../write/Suggest";
import { remark } from "../write/submitQueue";
import { useAutoGrow } from "../write/useAutoGrow";
import { FieldFiles } from "./Files";
import { addFiles, dropFile, refuse, SEEN, takeFiles, useFiles, useRefused } from "./sent";
import { coarse } from "./tools";
import { hourOf } from "./when";

export const LONGEST = 4000;

/** Why a question cannot go now, and the deed that belongs to it: the end of what he does or waits for, or the way to
 * the talk he answers in. */
export type Held = { why: "answers" | "limit" | "other"; until?: string; press?: () => void };
export type Question = {
  text: string;
  files?: readonly Chip[];
  seen: readonly string[];
  selected?: string;
  write: boolean;
  named: readonly Mention[];
};
export type FieldHandle = { focus: () => void };

/** Files of the library another page has given to the question. */
async function fetchFile({ object, version, name }: Launch["files"][number]) {
  const id = encodeURIComponent(object);
  const answer = await apiFetch(`${location.origin}/api/v1/objects/${id}/versions/${version}/content`);
  if (!answer.ok) throw await problemFromResponse(answer);
  const bytes = await answer.blob();
  return new File([bytes], name ?? object, { type: bytes.type });
}

const none: Option[] = [];

export function TalkField({
  person,
  thread,
  pictures,
  first,
  last,
  held,
  stop,
  send,
  ref,
}: {
  person: string;
  thread: string | null;
  /** The model reads pictures. */
  pictures: boolean;
  /** The base is empty and so is the talk: what is told here is a record. */
  first: boolean;
  /** My question before this one, for ↑. */
  last?: string;
  held: Held | null;
  /** What the round button ends while the field is empty. quiet: nothing runs, it only waits. */
  stop?: { quiet?: boolean; press: () => void };
  /** False — it was not taken, and stays in the field. */
  send: (question: Question) => boolean;
  ref?: Ref<FieldHandle>;
}) {
  const { t, i18n } = useTranslation();
  const field = useRef<HTMLTextAreaElement>(null);
  const key = draftKey(person, thread);
  const { text, named } = useSyncExternalStore(subscribe, () => draft(key));
  const chips = checked(useFiles(key), pictures);
  const refused = useRefused(key) && !!held && !!text.trim();
  const hint = useEnterKey();
  const able = !auth.token();
  const focus = () => {
    if (!coarse()) field.current?.focus({ preventScroll: true });
  };
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus({ preventScroll: true }) }), []);
  useAutoGrow(field, text, 1, 6);

  // he is ready: the arrow says so by itself
  const waits = !!held;
  useEffect(() => {
    if (!waits) refuse(key, false);
  }, [waits, key]);

  const pending = useSyncExternalStore(subscribe, () => pendingLaunch(person));
  const offline = t("region.offline");
  useEffect(() => {
    if (!pending) return;
    const files = takeLaunch(person, key);
    if (!coarse()) field.current?.focus({ preventScroll: true });
    for (const file of files)
      fetchFile(file).then(
        (got) => addFiles(key, [got]),
        (error) => remark(errorText(error, offline), true),
      );
  }, [pending, person, key, offline]);

  const over = text.length - LONGEST;
  const ready = !held && !!text.trim() && over <= 0 && !chips.some((chip) => chip.checking);
  const submit = () => {
    if (held && text.trim()) refuse(key, true);
    if (!ready) return;
    const files = chips.filter((chip) => !chip.problem);
    const seen = recordsOf(person, { text, named }, SEEN);
    const write = first && !text.includes("?");
    const selected = selectedOf(person, LONGEST);
    if (send({ text: text.trim(), files: files.length ? files : undefined, seen, selected, write, named })) {
      if (selected) spendSelected(person);
      takeFiles(key, files);
      updateDraft(key, { text: "", named: [] });
    } else refuse(key, true);
    focus();
  };
  const edit = (next: string) => updateDraft(key, { text: next });
  const speech = useFieldSpeech(field, text, edit, submit, key);

  // «[[», «@», «#», «&»: names come as they do in every text of the program
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState<{ start: number; label: string }>();
  const at = mentionAt(text.slice(0, caret));
  const done = !!at && at.start === picked?.start && at.q.startsWith(picked.label);
  const word = done ? null : at;
  const asked = useDebounced(word ? JSON.stringify([word.kind, word.q]) : "");
  const found = useQuery({
    queryKey: ["talk-mentions", person, asked],
    queryFn: () => {
      const [kind, q] = JSON.parse(asked) as [string, string];
      return findMentions(kind, q, 0);
    },
    enabled: !!asked && !!word,
    retry: false,
  });
  const options = word && asked === JSON.stringify([word.kind, word.q]) ? (found.data?.items ?? none) : none;
  const suggest = useSuggest(options, word?.start ?? null, ({ id, label }) => {
    if (!word) return;
    const said = word.prefix === "[[" ? `[[${label}]] ` : `${word.prefix}${label} `;
    const before = text.slice(0, word.start) + said;
    const about = word.kind === "atom" || word.kind === "object" ? `atm:${id}` : null;
    updateDraft(key, {
      text: before + text.slice(caret),
      ...(about ? { named: [...named, { ref: about, label }] } : {}),
    });
    setPicked({ start: word.start, label });
    setCaret(before.length);
    requestAnimationFrame(() => field.current?.setSelectionRange(before.length, before.length));
  });

  const line =
    refused &&
    held &&
    (held.why === "other" ? (
      <span>
        {t("talk.busy_other")}{" "}
        {held.press ? (
          <button type="button" className="talk__to" onClick={held.press}>
            {t("talk.other_talk")}
          </button>
        ) : (
          t("talk.other_talk")
        )}
      </span>
    ) : (
      <>
        <span>
          {held.until
            ? t("talk.busy_limit", { time: hourOf(held.until, i18n.language) })
            : t("talk.busy")}
        </span>
        {held.press && (
          <IconButton
            className="tic"
            icon="stop"
            label={t("talk.stop")}
            placement="top"
            onPress={held.press}
          />
        )}
      </>
    ));
  const name = t(first ? "talk.thought" : "talk.field");
  return (
    <form
      className="field-card chat-compose"
      onSubmit={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.defaultPrevented) return;
        const typing = e.target === field.current;
        const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
        const lastChip = chips.at(-1);
        if (typing && suggest.onKey(e)) {
          e.stopPropagation();
          return;
        }
        if (e.key === "Escape") {
          if (!speech.escape()) return;
        } else if (typing && sends(e.nativeEvent, hint)) {
          if (!e.repeat) speech.send();
        } else if (typing && plain && !text && e.key === "ArrowUp" && last) edit(last);
        else if (typing && plain && !text && !e.repeat && e.key === "Backspace" && lastChip)
          dropFile(key, lastChip.id);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <FieldFiles
        files={chips}
        remove={(id) => {
          dropFile(key, id);
          focus();
        }}
      />
      <textarea
        ref={field}
        rows={1}
        aria-label={name}
        placeholder={speech.recording ? t("talk.speak") : name}
        value={text}
        readOnly={speech.phase === "transcribing"}
        enterKeyHint={hint}
        {...suggest.fieldProps}
        onPaste={(e) => {
          const files = pastedFiles(e.clipboardData);
          if (!able || !files.length) return;
          e.preventDefault();
          addFiles(key, files, true);
        }}
        onChange={(e) => {
          edit(e.target.value);
          setCaret(e.target.selectionStart);
          suggest.reopen();
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
      />
      {suggest.list}
      {(over > 0 || line) && (
        <p className="talk__why" data-bad={over > 0 || undefined} role="alert">
          {over > 0 ? <span>{t("talk.over", { n: over })}</span> : line}
        </p>
      )}
      <FieldRow
        add={
          able && (
            <AddFiles
              label={t("chat.file.attach")}
              disabled={false}
              onAdd={(files) => {
                addFiles(key, files);
                focus();
              }}
            />
          )
        }
        speech={speech}
        label={t("chat.send")}
        ready={ready}
        sending={false}
        stop={
          stop && !text.trim()
            ? {
                label: t("talk.stop"),
                quiet: stop.quiet,
                press: () => {
                  stop.press();
                  focus();
                },
              }
            : undefined
        }
        onRefuse={submit}
      />
    </form>
  );
}
