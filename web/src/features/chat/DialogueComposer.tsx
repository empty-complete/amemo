import "./dialogue-i18n/CatalystTexts";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { type Ref, useEffect, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, LocalError } from "../../api/errors";
import type { Preview } from "../../api/queries/ontology";
import type { components } from "../../api/schema";
import { langOf } from "../../ui/lang";
import { OntologyImpact } from "../crystals/OntologyImpact";
import { CATALYST_TEAM, settingsWindow } from "../settings/store";
import { Composer, type ComposerHandle } from "./Composer";
import { ContextChips } from "./ContextChips";
import { chatError } from "./chatError";
import { commandHints } from "./commands";
import {
  attachLaunch,
  bindNewThread,
  contextPayload,
  draft,
  draftKey,
  type Entry,
  freezeContext,
  pendingLaunch,
  pendingWords,
  previewEntries,
  renewed,
  researched,
  subscribe,
  takeWords,
  updateDraft,
  visible,
  writeDraft,
} from "./context";
import { type ChatFiles, refusal } from "./files";
import { messageTitle } from "./jobState";
import { findMentions, mentionAt } from "./mentions";
import { type ResearchHandle, ResearchOffer } from "./ResearchOffer";
import { RevisionStart } from "./RevisionStart";
import { followJob } from "./results";
import { type RevisionOffer, revisionCommand, revisionRequest } from "./revision";
import { useCatalystSession } from "./session";

/** The JSON request of «/ontology &crystal {…}»; null for any other text (it is answered with a sentence). */
function ontologyRequest(raw: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The question typed after /research or /literature_review. */
const asked = (text: string) => text.replace(/^\/\w+\s*/, "");

type Selection =
  | components["schemas"]["RevisionPreviewRequest"]
  | { prior: string; mode: RevisionOffer["mode"] };
const revisionOffer = async (body: Selection) => data(await api.POST("/catalyst/revision/preview", { body }));

export function DialogueComposer({
  owner,
  thread,
  onThread,
  onLegacy,
  legacyReady,
  files,
  legacySending = false,
  composerRef,
  threadsKey,
  contextOnly = false,
}: {
  owner: string;
  thread: string | null;
  onThread: (id: string) => void;
  onLegacy?: (text: string) => void;
  legacyReady: boolean;
  files?: ChatFiles;
  legacySending?: boolean;
  contextOnly?: boolean;
  composerRef?: Ref<ComposerHandle>;
  threadsKey: unknown[];
}) {
  const { t, i18n } = useTranslation();
  // своя ссылка на поле: после выбора команды из подсказки фокус возвращается в поле (список подсказок исчезает)
  const field = useRef<ComposerHandle>(null);
  useImperativeHandle(composerRef, () => ({ focus: () => field.current?.focus() }), []);
  const key = draftKey(owner, thread);
  const state = useSyncExternalStore(subscribe, () => draft(key));
  const live = useSyncExternalStore(subscribe, () => visible(owner));
  const pending = useSyncExternalStore(subscribe, () => pendingLaunch(owner));
  useEffect(() => {
    if (pending) attachLaunch(owner, key);
  }, [owner, key, pending]);
  const words = useSyncExternalStore(subscribe, () => pendingWords(owner));
  useEffect(() => {
    if (words === undefined) return;
    takeWords(owner, key);
    field.current?.focus();
  }, [owner, key, words]);
  const entries = state.entries ?? live;
  const qc = useQueryClient();
  const [caret, setCaret] = useState(0);
  const atCaret = mentionAt(state.text.slice(0, caret));
  const picked =
    atCaret &&
    entries.some((e) => e.kind === "mention" && e.type === atCaret.kind && atCaret.q === `${e.label} `);
  const token = picked ? null : atCaret;
  const filterId = (type: string) =>
    entries.flatMap((e) => (e.kind === "mention" && e.type === type ? [e.id] : [])).at(-1);
  const crystalFilter = filterId("crystal"),
    tagFilter = filterId("tag");
  const suggestions = useInfiniteQuery({
    queryKey: ["dialogue-mentions", owner, token?.kind, token?.q, crystalFilter, tagFilter],
    enabled: !!token,
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      findMentions(token?.kind ?? "", token?.q ?? "", pageParam, crystalFilter, tagFilter),
    getNextPageParam: (last) => last.next ?? undefined,
    retry: false,
  });
  const choices = suggestions.data?.pages
    .flatMap((p) => p.items)
    .map((item) => {
      // a built-in role without a name of the person's own: its name in the language of the screen
      const label =
        token?.kind === "role" && item.label === item.id
          ? t(`search.writerRole.${item.id}`, { defaultValue: item.label })
          : item.label;
      return { ...item, label };
    });
  const first = token ? choices?.[0] : undefined;
  const pick = useMutation({
    mutationFn: async (item: { id: string; label: string }) => {
      if (!token) return;
      const patch: Entry[] = [{ kind: "mention", type: token.kind, ...item }];
      if (token.kind === "atom" || token.kind === "object") {
        const preview = data(
          await api.POST("/catalyst/dialogue/context", {
            body: { atoms: [item.id], language: langOf(i18n.language) },
          }),
        );
        patch.push(...previewEntries(preview));
      }
      const prefix =
        state.text.slice(0, token.start) + token.prefix + item.label + (token.prefix === "[[" ? "]] " : " ");
      if (draft(key).text !== state.text) return;
      updateDraft(key, {
        text: prefix + state.text.slice(caret),
        scoped: true,
        entries: [...freezeContext(entries), ...patch],
      });
      setCaret(0);
    },
  });
  const request = useRef<{ fp: string; id: string } | null>(null);
  // the check of the base the person is asked about, with what it was asked for
  const [check, setCheck] = useState<{ selection: Selection; offer: RevisionOffer } | null>(null);
  const revision = revisionCommand(state.text);
  // /team is a page of the settings, nothing is asked in the talk
  const team = /^\/team(?:\s|$)/.test(state.text);
  const openTeam = () => {
    settingsWindow.open(CATALYST_TEAM);
    updateDraft(key, { text: "" });
  };
  // /research and /literature_review: a card filled in from the typed words; the arrow presses its button
  const research = /^\/(research|literature_review)(?:\s|$)/.exec(state.text)?.[1];
  const researchCard = useRef<ResearchHandle>(null);
  const read = research ? researched(entries) : entries;
  const session = useCatalystSession();
  /** A request is queued: the draft it was made of is used up, a new thread is bound, and the lists are read again. */
  const started = async (id: string, used: string) => {
    if (draft(key).text === used)
      updateDraft(key, { text: "", explicitEmpty: false, scoped: false, entries: null });
    if (!thread) {
      bindNewThread(owner, id);
      onThread(id);
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: threadsKey }),
      qc.invalidateQueries({ queryKey: ["dialogue-history", owner, id] }),
    ]);
  };
  const send = useMutation({
    // a Catalyst request: the crystal thinks while it is sent, then follows the job it queued
    mutationKey: ["keeper-work", "dialogue", owner],
    mutationFn: async (ids?: string[]) => {
      const text = state.text.trim();
      if (revision) {
        let selection: Selection | null;
        if (text.startsWith("/")) {
          selection = revisionRequest(text, entries, "incremental", langOf(i18n.language));
        } else {
          const history = thread
            ? data(await api.GET("/catalyst/dialogue/threads/{thread}", { params: { path: { thread } } }))
            : null;
          const prior = history?.items
            .slice()
            .reverse()
            .find((item) => item.job.report)?.job.report;
          selection = prior ? { prior, mode: "full" } : null;
        }
        if (!selection || (state.explicitEmpty && !entries.length))
          throw new LocalError(t("dialogue.revision_scope"));
        setCheck({ selection, offer: await revisionOffer(selection) });
        // the question stands in a card now, the field is free; the chips go with the start
        if (draft(key).text === state.text) updateDraft(key, { text: "" });
        return;
      }
      // /ontology in plain words: one ontologist run for the crystal; a built-in name or JSON is previewed here
      let ontologyWords: { crystal: string; message: string } | null = null;
      const command = /^\/([a-z][a-z0-9_]*)(?:\s|$)/.exec(text)?.[1];
      if (command === "ontology") {
        const crystals = entries.filter((e) => e.kind === "mention" && e.type === "crystal");
        const crystal = crystals[0];
        if (
          crystals.length !== 1 ||
          crystal?.kind !== "mention" ||
          entries.some((e) => e.kind !== "mention" || e.type !== "crystal")
        )
          throw new LocalError(t("dialogue.crystal_only"));
        const raw = text
          .slice("/ontology".length)
          .replace("&" + crystal.label, "")
          .trim();
        if (raw && !["core", "research", "project"].includes(raw) && !raw.startsWith("{")) {
          ontologyWords = { crystal: crystal.id, message: raw };
        } else {
          const request = ["core", "research", "project"].includes(raw)
            ? { builtin: raw }
            : ontologyRequest(raw);
          if (!request) throw new LocalError(t("dialogue.ontology_request"));
          const { preview } = data(
            await api.POST("/catalyst/dialogue/preview", {
              body: { command: "ontology", crystal: crystal.id, request },
            }),
          );
          return { key, text, entries, impact: preview as Preview, label: crystal.label };
        }
      }
      const context = ontologyWords
        ? {
            scope: { crystals: [ontologyWords.crystal], atoms: null },
            message: ontologyWords.message,
            sources: [],
            ui_language: langOf(i18n.language),
          }
        : {
            ...contextPayload(text, await renewed(entries, langOf(i18n.language))),
            ...(ids?.length ? { files: ids } : {}),
            ui_language: langOf(i18n.language),
          };
      const role = entries.find(
        (e) =>
          e.kind === "mention" &&
          e.type === "role" &&
          !["catalyst", "dialectician", "reviewer"].includes(e.id),
      );
      // a mention of a role of the pair runs the pair, as /compare does
      const pair = entries.some(
        (e) => e.kind === "mention" && e.type === "role" && ["dialectician", "reviewer"].includes(e.id),
      );
      // one source: one model answers; two specialists compare two or more sources
      const sources = new Set(
        entries.flatMap((e) =>
          e.kind === "source" ? [e.source.atom] : e.kind === "document" ? [`${e.object}:${e.version}`] : [],
        ),
      );
      const intent =
        command ?? (role?.kind === "mention" ? role.id : pair || sources.size > 1 ? "compare" : "chat");
      const fp = JSON.stringify([thread, intent, context]);
      if (ids?.length && files) request.current = { fp, id: files.clientKey([thread, intent, context]) };
      else if (request.current?.fp !== fp) request.current = { fp, id: crypto.randomUUID() };
      const result = data(
        await api.POST("/catalyst/dialogue", {
          body: { intent, thread, context, client_key: request.current.id },
        }),
      );
      followJob(owner, result, messageTitle(t, text));
      await started(result.thread, state.text);
    },
  });
  const lastKey = useRef(key);
  const resetSend = send.reset,
    resetPick = pick.reset;
  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    setCheck(null);
    setCaret(0);
    resetPick();
    resetSend();
  }, [key, resetPick, resetSend]);
  const scoped =
    revision || state.scoped || entries.length > 0 || /^\/[a-z][a-z0-9_]*(?:\s|$)/.test(state.text);
  const command =
    !!revision ||
    /^\/(?!compare(?:\s|$))/.test(state.text) ||
    entries.some(
      (e) =>
        e.kind === "mention" && e.type === "role" && !["catalyst", "dialectician", "reviewer"].includes(e.id),
    );
  const chips = files?.chips.map((chip) => ({
    ...chip,
    problem: refusal(chip, !!scoped, files.pictures, command),
  }));
  // a job runs only while the desktop app is open: said before a start. «/team» and a half-typed command
  // start nothing, «/research» and «/deep_revision» say it in their own cards
  const asleep =
    scoped && session === false && !commandHints(state.text).length && !revision && !research && !team;
  const preview =
    send.data &&
    send.data.key === key &&
    send.data.text === state.text.trim() &&
    send.data.entries === entries
      ? send.data
      : null;
  const err = (files?.failure?.scoped ? files.failure.error : null) ?? send.error ?? pick.error;
  const onChip = err instanceof ApiError && !!err.code && chips?.some((chip) => chip.problem === err.code);
  if (contextOnly && !state.scoped && !entries.length && !state.text && !pending && !preview && !check)
    return (
      <button type="button" className="chat-textbtn" onClick={() => updateDraft(key, { scoped: true })}>
        {t("dialogue.start")}
      </button>
    );
  return (
    <>
      {/* everything that stands above the field scrolls on its own: the field and its buttons stay in sight */}
      <div className="chat-preview">
        <ContextChips
          visible={research ? read.length > 0 : state.scoped || !!entries.length}
          entries={read}
          change={(next) => {
            const kept = [...entries.filter((e) => !read.includes(e)), ...next];
            updateDraft(key, { scoped: true, explicitEmpty: !kept.length, entries: kept });
          }}
        />
        {token && (
          <div className="chat-chips">
            {choices?.map((item) => (
              <button type="button" className="chat-chip" key={item.id} onClick={() => pick.mutate(item)}>
                {item.label}
              </button>
            ))}
            {suggestions.hasNextPage && (
              <button type="button" onClick={() => void suggestions.fetchNextPage()}>
                {t("dialogue.more")}
              </button>
            )}
          </div>
        )}
        {commandHints(state.text).length > 0 && (
          <ul className="chat-menu" aria-label={t("dialogue.commands.title")}>
            {commandHints(state.text).map((name) => (
              <li key={name}>
                <button
                  type="button"
                  className="chat-menu__item"
                  onClick={() => {
                    if (name === "team") return openTeam();
                    writeDraft(owner, key, `/${name} `);
                    field.current?.focus();
                  }}
                >
                  <span>{t(`dialogue.commands.${name}`)}</span> <code>/{name}</code>
                </button>
              </li>
            ))}
          </ul>
        )}
        {research && (
          <ResearchOffer
            key={key}
            ref={researchCard}
            action={research === "research" ? "develop" : "literature_review"}
            thread={thread}
            topic={asked(state.text)}
            onTopic={(text) => writeDraft(owner, key, `/${research} ${text}`)}
            read={read}
            onStart={(id, topic) => void started(id, asked(state.text) === topic ? state.text : "")}
          />
        )}
        {!!err && !onChip && <p role="alert">{chatError(err)}</p>}
        {preview && (
          <div>
            <strong>
              {t("ontology.title")} · {preview.label}
            </strong>
            <OntologyImpact preview={preview.impact} />
            <p className="muted">{t("dialogue.ontology_preview")}</p>
          </div>
        )}
        {asleep && <p className="muted chat-note">{t("dialogue.no_session")}</p>}
        {check && (
          <RevisionStart
            key={check.offer.report}
            owner={owner}
            thread={thread}
            first={check.offer}
            again={(mode) => revisionOffer({ ...check.selection, mode })}
            onStart={(id) => {
              setCheck(null);
              void started(id, "");
            }}
            onCancel={() => setCheck(null)}
          />
        )}
      </div>
      <Composer
        ref={field}
        value={files?.pending ? "" : state.text}
        resumeKey={key}
        files={files}
        chips={chips}
        sending={!!files?.pending || send.isPending || legacySending}
        onPick={first ? () => !pick.isPending && pick.mutate(first) : undefined}
        onChange={(value) => writeDraft(owner, key, value)}
        onCaret={setCaret}
        onSend={() => {
          if (team) openTeam();
          else if (research) researchCard.current?.find();
          else if (scoped && files?.chips.length) {
            void files.send(state.text, true, (ids) => send.mutateAsync(ids));
          } else if (scoped) send.mutate(undefined);
          else onLegacy?.(state.text);
        }}
        canSend={
          team ||
          !!research ||
          (scoped ? (revision || entries.length > 0) && !send.isPending && !pick.isPending : legacyReady)
        }
      />
    </>
  );
}

export type DialogueJob = components["schemas"]["CatalystJob"];
