import "./dialogue-i18n/CatalystTexts";
import { Button } from "@heroui/react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type Ref,
  Suspense,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText, LocalError } from "../../api/errors";
import type { Preview } from "../../api/queries/ontology";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { useCrystalAttention } from "../../ui/crystal/signals";
import { usd } from "../../ui/format";
import { langOf } from "../../ui/lang";
import { OntologyImpact } from "../crystals/OntologyImpact";
import { TeamBuilder } from "../keeper/TeamEntry";
import { Composer, type ComposerHandle } from "./Composer";
import { ContextChips } from "./ContextChips";
import { commandHints } from "./commands";
import {
  attachLaunch,
  bindNewThread,
  contextPayload,
  draft,
  draftKey,
  type Entry,
  freezeContext,
  mergePinned,
  pendingLaunch,
  previewEntries,
  subscribe,
  updateDraft,
  visible,
  writeDraft,
} from "./context";
import { findMentions, mentionAt } from "./mentions";
import { ResearchOffer } from "./ResearchOffer";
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

export function DialogueComposer({
  owner,
  thread,
  onThread,
  onLegacy,
  legacyReady,
  composerRef,
  threadsKey,
  contextOnly = false,
}: {
  owner: string;
  thread: string | null;
  onThread: (id: string) => void;
  onLegacy?: (text: string) => void;
  legacyReady: boolean;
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
  const entries = state.entries ?? live;
  const qc = useQueryClient();
  const [teamCommand, setTeamCommand] = useState<string | null>(null);
  const [caret, setCaret] = useState(0);
  const token = mentionAt(state.text.slice(0, caret));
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
  const [revisionMode, setRevisionMode] = useState<"incremental" | "full">("incremental");
  const [offer, setOffer] = useState<{
    key: string;
    value: RevisionOffer;
  } | null>(null);
  const revision = revisionCommand(state.text);
  const session = useCatalystSession();
  const revisionKey = JSON.stringify([key, state.text, entries, revisionMode, i18n.language]);
  const activeOffer = offer?.key === revisionKey ? offer.value : null;
  const send = useMutation({
    // a Catalyst request: the crystal thinks while it is sent, then follows the job it queued
    mutationKey: ["keeper-work", "dialogue", owner],
    mutationFn: async (confirmed: boolean) => {
      const text = state.text.trim();
      if (/^\/team(?:\s|$)/.test(text)) {
        setTeamCommand(text.slice(5).trim());
        updateDraft(key, { text: "" });
        return;
      }
      if (revision && !confirmed) {
        let selection:
          | components["schemas"]["RevisionPreviewRequest"]
          | { prior: string; mode: "full" }
          | null;
        if (text.startsWith("/")) {
          selection = revisionRequest(text, entries, revisionMode, langOf(i18n.language));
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
        const value = data(await api.POST("/catalyst/revision/preview", { body: selection }));
        setOffer({ key: revisionKey, value });
        return;
      }
      // /ontology in plain words: one ontologist run for the crystal; a built-in name or JSON is previewed here
      let ontologyWords: { crystal: string; message: string } | null = null;
      if (/^\/ontology(?:\s|$)/.test(text)) {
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
      if (confirmed && (!revision || !activeOffer)) throw new LocalError(t("dialogue.revision_scope"));
      const context = ontologyWords
        ? {
            scope: { crystals: [ontologyWords.crystal], atoms: null },
            message: ontologyWords.message,
            sources: [],
            ui_language: langOf(i18n.language),
          }
        : revision && activeOffer
          ? {
              message: "/deep_revision",
              scope: activeOffer.scope,
              sources: [],
              report: activeOffer.report,
              confirm: true,
            }
          : { ...contextPayload(text, entries), ui_language: langOf(i18n.language) };
      const command = /^\/([a-z][a-z0-9_]*)(?:\s|$)/.exec(text)?.[1];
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
      const intent = revision
        ? "deep_revision"
        : (command ?? (role?.kind === "mention" ? role.id : pair || sources.size > 1 ? "compare" : "chat"));
      const fp = JSON.stringify([thread, intent, context]);
      if (request.current?.fp !== fp) request.current = { fp, id: crypto.randomUUID() };
      const result = data(
        await api.POST("/catalyst/dialogue", {
          body: { intent, thread, context, client_key: request.current.id },
        }),
      );
      setOffer(null);
      const remaining = entries.filter((e) => e.pinned);
      if (draft(key).text === state.text)
        updateDraft(key, {
          text: "",
          explicitEmpty: false,
          scoped: !!remaining.length,
          entries: remaining.length ? remaining : null,
        });
      if (!thread) {
        bindNewThread(owner, result.thread);
        onThread(result.thread);
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: threadsKey }),
        qc.invalidateQueries({ queryKey: ["dialogue-history", owner, result.thread] }),
      ]);
    },
  });
  // the estimate waits for the person to start or cancel the revision; once it is sent it no longer does
  useCrystalAttention(!!activeOffer && !send.isPending);
  const lastKey = useRef(key);
  const resetSend = send.reset,
    resetPick = pick.reset;
  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    setTeamCommand(null);
    setCaret(0);
    resetPick();
    resetSend();
  }, [key, resetPick, resetSend]);
  const scoped =
    revision || state.scoped || entries.length > 0 || /^\/[a-z][a-z0-9_]*(?:\s|$)/.test(state.text);
  // a job runs only while the desktop app is open: said before a start. «/team» and a half-typed command
  // start nothing, «/research» says it in its own offer
  const asleep =
    scoped &&
    session === false &&
    !commandHints(state.text).length &&
    !/^\/(team|research|literature_review)(?:\s|$)/.test(state.text);
  const preview =
    send.data &&
    send.data.key === key &&
    send.data.text === state.text.trim() &&
    send.data.entries === entries
      ? send.data
      : null;
  const err = send.error ?? pick.error;
  if (
    contextOnly &&
    !state.scoped &&
    !entries.length &&
    !state.text &&
    !pending &&
    !preview &&
    teamCommand === null
  )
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
          visible={state.scoped || !!entries.length}
          entries={entries}
          change={(next) => updateDraft(key, { scoped: true, explicitEmpty: !next.length, entries: next })}
          refresh={() => updateDraft(key, { scoped: true, entries: mergePinned(entries, live) })}
        />
        {token && (
          <div className="chat-chips">
            {suggestions.data?.pages
              .flatMap((p) => p.items)
              .map((item) => {
                // a built-in role without a name of the person's own: its name in the language of the screen
                const label =
                  token.kind === "role" && item.label === item.id
                    ? t(`search.writerRole.${item.id}`, { defaultValue: item.label })
                    : item.label;
                return (
                  <button
                    type="button"
                    className="chat-chip"
                    key={item.id}
                    onClick={() => pick.mutate({ ...item, label })}
                  >
                    {label}
                  </button>
                );
              })}
            {suggestions.hasNextPage && (
              <button type="button" onClick={() => void suggestions.fetchNextPage()}>
                {t("dialogue.more")}
              </button>
            )}
          </div>
        )}
        {commandHints(state.text).length > 0 && (
          <ul className="chat-chips" aria-label={t("dialogue.commands.title")}>
            {commandHints(state.text).map((name) => (
              <li key={name}>
                <button
                  type="button"
                  className="chat-chip"
                  onClick={() => {
                    writeDraft(owner, key, `/${name} `);
                    field.current?.focus();
                  }}
                >
                  <strong>/{name}</strong> · {t(`dialogue.commands.${name}`)}
                </button>
              </li>
            ))}
          </ul>
        )}
        {/^\/(research|literature_review)(?:\s|$)/.test(state.text) && (
          <ResearchOffer
            key={JSON.stringify([key, entries, state.text])}
            thread={thread}
            topic={state.text.replace(/^\/\w+\s*/, "")}
            context={contextPayload(state.text, entries)}
            onStart={(id) => {
              updateDraft(key, { text: "", entries: null });
              onThread(id);
              void qc.invalidateQueries({ queryKey: threadsKey });
            }}
          />
        )}
        {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
        {preview && (
          <div>
            <strong>
              {t("ontology.title")} · {preview.label}
            </strong>
            <OntologyImpact preview={preview.impact} />
            <p className="muted">{t("dialogue.ontology_preview")}</p>
          </div>
        )}
        {teamCommand !== null && (
          <Suspense fallback={null}>
            <TeamBuilder
              key={key + teamCommand}
              scope={[owner]}
              initial={teamCommand}
              onClose={() => setTeamCommand(null)}
            />
          </Suspense>
        )}
        {asleep && <p className="muted chat-note">{t("dialogue.no_session")}</p>}
        {revision && (
          <fieldset className="cat-ui">
            <legend>{t("dialogue.revision_title")}</legend>
            <Check
              checked={revisionMode === "full" || !state.text.trim().startsWith("/")}
              onChange={(on) => setRevisionMode(on ? "full" : "incremental")}
            >
              {t("dialogue.revision_full_check")}
            </Check>
            {activeOffer && (
              <div className="cat-finding__buttons">
                <p>{activeOffer.crystal_names.join(", ")}</p>
                <p>
                  {t("dialogue.revision_estimate", {
                    atoms: activeOffer.atoms,
                    crystals: activeOffer.scope.crystals.length,
                    calls: activeOffer.max_calls,
                    cost: usd(activeOffer.max_cost, i18n.language),
                  })}
                </p>
                {activeOffer.days ? <p>{t("dialogue.revision_days", { count: activeOffer.days })}</p> : null}
                <p className="muted">{t("dialogue.revision_reads")}</p>
                <Button size="sm" isDisabled={send.isPending} onPress={() => send.mutate(true)}>
                  {t("dialogue.revision_start")}
                </Button>
                <Button size="sm" variant="ghost" isDisabled={send.isPending} onPress={() => setOffer(null)}>
                  {t("chat.cancel")}
                </Button>
              </div>
            )}
          </fieldset>
        )}
      </div>
      <Composer
        ref={field}
        value={state.text}
        onChange={(value) => writeDraft(owner, key, value)}
        onCaret={setCaret}
        onSend={() => {
          if (/^\/(research|literature_review)(?:\s|$)/.test(state.text)) return;
          if (scoped) send.mutate(false);
          else if (onLegacy) {
            onLegacy(state.text);
            updateDraft(key, { text: "", entries: null });
          }
        }}
        canSend={
          !/^\/(research|literature_review)(?:\s|$)/.test(state.text) &&
          (scoped
            ? (revision || entries.length > 0 || /^\/team(?:\s|$)/.test(state.text)) &&
              !send.isPending &&
              !pick.isPending
            : legacyReady)
        }
      />
    </>
  );
}

export type DialogueJob = components["schemas"]["CatalystJob"];
