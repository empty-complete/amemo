import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { useCrystalAttention } from "../../ui/crystal/signals";
import { Fold } from "../../ui/Fold";
import { langOf } from "../../ui/lang";
import { Select } from "../../ui/Select";
import { Attachments } from "./Attachments";
import { BrowserPanel, type Citation } from "./BrowserPanel";
import { Acts, More } from "./Card";
import { chatError } from "./chatError";
import { draft, draftKey, launchContext, previewEntries, type Source, updateDraft } from "./context";
import type { DialogueJob } from "./DialogueComposer";
import { codeWord, messageTitle, stateText } from "./jobState";
import { type OntologyAnswer, OntologyProposal } from "./OntologyProposal";
import { type Researched, ResearchFinding } from "./ResearchOffer";
import { asks, ResourceDecision, stepName } from "./ResourceDecision";
import { RevisionReport } from "./RevisionReport";
import { followJob, openedJob } from "./results";

type Finding = {
  research?: boolean;
  citations?: Citation[];
  kind: string;
  claim: string;
  status: string;
  alternative: string;
  limitations: string;
  action: string;
  evidence: Source[];
  unverified: boolean;
};
/** Quotes of the records a finding rests on: each one a link to its record (no ids, no character ranges). */
function Sources({ items }: { items: Source[] }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return (
    <ul className="cat-finding__sources" aria-label={t("dialogue.finding_sources")}>
      {items.map((src) => (
        <li key={JSON.stringify(src)}>
          <Link
            className="chat-source"
            to="/atom/$ref"
            params={{ ref: "atm:" + src.atom }}
            search={{ revision: src.number }}
          >
            <q>{src.quote}</q>
          </Link>
        </li>
      ))}
    </ul>
  );
}
type RecordKind = NonNullable<components["schemas"]["DialogueOffer"]["record_kind"]>;

function FindingCard({
  job,
  thread,
  item,
  index,
  refresh,
  saving = true,
}: {
  job: string;
  thread: string;
  item: Finding;
  index: number;
  refresh: () => void;
  /** false: an answer of one model (a single step or one specialist), shown without saving */
  saving?: boolean;
}) {
  const { t } = useTranslation();
  const [offer, setOffer] = useState<components["schemas"]["DialogueOffer"] | null>(null);
  const [text, setText] = useState(item.claim);
  const [source, setSource] = useState(0);
  const [receipt, setReceipt] = useState<string | null>(null);
  const preview = useMutation({
    mutationFn: async ({
      mode,
      links,
      kind,
    }: {
      mode: "edit" | "create";
      links?: string[];
      kind?: RecordKind;
    }) =>
      data(
        await api.POST("/catalyst/dialogue/{job}/proposal", {
          params: { path: { job } },
          body: {
            mode,
            finding: index,
            source,
            text,
            ...(links ? { links } : {}),
            ...(kind ? { kind } : {}),
          },
        }),
      ),
    onSuccess: setOffer,
  });
  // a linked record left out: the offer is made again without it (the confirmation names that offer)
  const toggleLink = (ref: string, keep: boolean) => {
    if (!offer?.links) return;
    const kept = offer.links.filter((l) => (l.ref === ref ? keep : l.kept)).map((l) => l.ref);
    preview.mutate({ mode: offer.before ? "edit" : "create", links: kept, kind: offer.record_kind });
  };
  // a new record is a note or, where the crystal has the kind, a question: the offer is made again with it
  const chooseKind = (kind: RecordKind) =>
    preview.mutate({
      mode: "create",
      kind,
      links: offer?.links?.filter((l) => l.kept).map((l) => l.ref),
    });
  const confirm = useMutation({
    mutationFn: async () =>
      offer
        ? data(
            await api.POST("/catalyst/dialogue/{job}/confirm", {
              params: { path: { job } },
              body: { id: offer.id, fingerprint: offer.fingerprint, confirm: true },
            }),
          )
        : null,
    onSuccess: (r) => {
      if (r) setReceipt(r.atom);
      setOffer(null);
      refresh();
    },
  });
  const error = preview.error ?? confirm.error;
  // a previewed change waits for the person to confirm it
  useCrystalAttention(!!offer);
  // the conclusion and its state in one line: «Гипотеза · предварительно»
  const kind = codeWord(t, "finding_kind", item.kind);
  const status = item.unverified ? t("dialogue.insufficient") : codeWord(t, "finding_status", item.status);
  const action = codeWord(t, "finding_action", item.action);
  const offerKind = offer && t(`dialogue.job_kind.${offer.kind}`, { defaultValue: "" });
  return (
    <section className="cat-finding">
      <p className="cat-finding__claim">{item.claim}</p>
      {(kind || status) && <p className="cat-finding__state">{[kind, status].filter(Boolean).join(" · ")}</p>}
      {item.alternative && <p className="muted">{item.alternative}</p>}
      {item.limitations && <p className="muted">{item.limitations}</p>}
      {action && <p className="muted">{t("dialogue.finding_next", { action })}</p>}
      <Sources items={item.evidence} />
      {item.citations && item.citations.length > 0 && <BrowserPanel items={item.citations} />}
      {saving && !item.unverified && !item.research && (
        <Acts>
          <ResearchFinding thread={thread} claim={item.claim} finding={{ job, index }} onStart={refresh} />
        </Acts>
      )}
      {saving && !item.unverified && !receipt && (
        <Fold summary={t("dialogue.actions")} level={4} className="cat-finding__actions">
          <div className="cat-finding__form">
            <textarea
              className="fld"
              aria-label={t("dialogue.new_text")}
              value={text}
              onChange={(e) => {
                setOffer(null);
                setText(e.target.value);
              }}
            />
            {item.evidence.length > 1 && (
              <Select
                label={t("dialogue.source")}
                value={String(source)}
                onChange={(v) => {
                  setOffer(null);
                  setSource(Number(v));
                }}
              >
                {item.evidence.map((s, i) => (
                  <option key={JSON.stringify(s)} value={String(i)}>
                    {s.quote}
                  </option>
                ))}
              </Select>
            )}
            <Acts>
              <Button
                size="sm"
                variant="outline"
                isDisabled={item.research || preview.isPending || item.evidence[source]?.field !== "body"}
                onPress={() => preview.mutate({ mode: "edit" })}
              >
                {t("dialogue.edit")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                isDisabled={preview.isPending}
                onPress={() => preview.mutate({ mode: "create" })}
              >
                {t("dialogue.create")}
              </Button>
            </Acts>
            {offer && (
              <div className="cat-finding__offer">
                <p className="muted">
                  {[offerKind, offer.author && stepName(t, offer.author), offer.author?.model]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {offer.kinds && offer.kinds.length > 1 && (
                  <Select
                    label={t("dialogue.record_kind")}
                    value={offer.record_kind ?? "note"}
                    disabled={preview.isPending}
                    onChange={(v) => chooseKind(v as RecordKind)}
                  >
                    {offer.kinds.map((k) => (
                      <option key={k} value={k}>
                        {t(`dialogue.record_kinds.${k}`)}
                      </option>
                    ))}
                  </Select>
                )}
                {/* where the record goes: the crystal with its mark, as on the record cards */}
                {offer.destination_name && (
                  <p className="muted">
                    <CrystalLabel name={offer.destination_name} />
                  </p>
                )}
                {offer.links && offer.links.length > 0 && (
                  <ul className="cat-finding__links" aria-label={t("dialogue.finding_links")}>
                    {offer.links.map((link) => (
                      <li key={link.ref}>
                        <Check
                          checked={link.kept}
                          disabled={preview.isPending}
                          onChange={(keep) => toggleLink(link.ref, keep)}
                        >
                          {link.title || t("dialogue.record")}
                        </Check>
                      </li>
                    ))}
                  </ul>
                )}
                {offer.before && <del>{offer.before}</del>}
                <ins>{offer.after}</ins>
                <Acts>
                  <Button
                    size="sm"
                    isDisabled={confirm.isPending || preview.isPending}
                    onPress={() => confirm.mutate()}
                  >
                    {t("dialogue.confirm")}
                  </Button>
                </Acts>
              </div>
            )}
            {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
          </div>
        </Fold>
      )}
      {receipt && (
        <Link to="/atom/$ref" params={{ ref: "atm:" + receipt }}>
          {t("dialogue.saved")}
        </Link>
      )}
    </section>
  );
}
type JobStep = DialogueJob["steps"][number];

/** At most one line per step about its refusals: the last refused attempt, or a quiet note when a later attempt
 *  finished it. Nothing while a later attempt runs or while the key question (or the wait) is open: it says why. */
function refusals(job: DialogueJob): { shown: JobStep; done?: JobStep }[] {
  const out: { shown: JobStep; done?: JobStep }[] = [];
  for (const name of new Set(job.steps.filter((s) => s.reason).map((s) => s.step))) {
    const attempts = job.steps.filter((s) => s.step === name);
    const refused = attempts.filter((s) => s.reason);
    const [first] = refused;
    const lastRefused = refused.at(-1);
    if (!first || !lastRefused) continue;
    const later = attempts.filter((d) => d.attempt > lastRefused.attempt);
    const done = later.find((d) => d.state === "completed");
    if (done) out.push({ shown: first, done });
    else if (!later.some((d) => d.state === "running") && !job.proposal?.switch)
      out.push({ shown: lastRefused });
  }
  return out;
}

/** Who worked on the answer, and a step that came out only from another connection or attempt. Nothing for one model
 *  that answered at once: the question itself named it. */
function made(t: (key: string, o?: Record<string, unknown>) => string, job: DialogueJob) {
  const notes = new Map<string, string>();
  for (const { shown, done } of refusals(job)) {
    if (!done) continue;
    const same =
      done.connection.client === shown.connection.client && done.connection.id === shown.connection.id;
    notes.set(shown.step, t(same ? "dialogue.attempt_repeated" : "dialogue.attempt_replaced"));
  }
  const steps = job.steps.filter((s) => s.state === "completed");
  if (steps.length < 2 && !notes.size) return [];
  return [...new Set(steps.map((s) => [stepName(t, s), notes.get(s.step)].filter(Boolean).join(" · ")))];
}

/** The question of a finished job asked once more; `check`: the answer of one model goes to the two whose answer can
 *  be saved. */
function Again({ job, check = false, refresh }: { job: string; check?: boolean; refresh: () => void }) {
  const { t } = useTranslation();
  // a press repeated after a lost answer asks once
  const [key] = useState(() => crypto.randomUUID());
  const ask = useMutation({
    // a Catalyst request: the crystal thinks while it is sent, then follows the job it queued
    mutationKey: ["keeper-work", "dialogue"],
    mutationFn: async () =>
      data(
        await api.POST("/catalyst/dialogue/{job}/again", {
          params: { path: { job } },
          body: { client_key: key, check },
        }),
      ),
    onSuccess: refresh,
  });
  return (
    <>
      <Acts>
        <Button
          size="sm"
          variant={check ? "outline" : "primary"}
          isDisabled={ask.isPending}
          onPress={() => ask.mutate()}
        >
          {t(check ? "dialogue.check_save" : "chat.retry_send")}
        </Button>
      </Acts>
      {ask.error && <p role="alert">{chatError(ask.error)}</p>}
    </>
  );
}

// only these jobs have an answer
const ANSWERED = ["completed", "partial"];

type Answer = {
  findings?: Finding[];
  sources?: Source[];
  read?: { name: string; pages: number; total: number; cut?: boolean }[];
  cut?: number;
};

/** What a job answered: the answer its reviewer checked or the opened records (`reviewed`), else the last one there is.
 *  `single`: one model answered by itself, with its own checked quotes; it is not saved. */
function answerOf(job: DialogueJob) {
  const reviewed = job.steps.find(
    (s) => s.state === "completed" && (s.role === "reviewer" || s.step === "open"),
  );
  const last =
    reviewed ??
    job.steps.find(
      (s) =>
        s.state === "completed" &&
        (s.role === "dialectician" || s.step === "specialist" || s.step === "answer"),
    );
  const single = !reviewed && (last?.step === "answer" || last?.step === "specialist");
  return { reviewed: !!reviewed, single, result: last?.result as Answer | undefined };
}

/** Stopped before its answer was checked: such a job gives neither what was asked for nor a button to ask again. */
function dropped(job: DialogueJob) {
  const { reviewed, single, result } = answerOf(job);
  return (
    job.state === "cancelled" ||
    (job.state === "partial" && !reviewed && !single && !!result?.findings?.length)
  );
}

export function Result({
  job,
  thread,
  message = "",
  research,
  asked = false,
  refresh,
  onEdit,
}: {
  job: DialogueJob;
  thread: string;
  /** The words of the question. */
  message?: string;
  /** What a research was: it is asked again the same. */
  research?: Researched;
  /** This question stands below once more: it is not asked again from here. */
  asked?: boolean;
  refresh: () => void;
  /** The description of a schema that did not come out goes back into the field, for this crystal. */
  onEdit?: (crystal: string) => void;
}) {
  const { t } = useTranslation();
  const { reviewed, single, result } = answerOf(job);
  // /ontology in plain words: the ontologist's proposal in the wizard's preview
  const proposal = job.steps.find((s) => s.step === "ontologist" && s.state === "completed")?.result as
    | OntologyAnswer
    | undefined;
  const cited = result?.findings?.some((f) => f.citations?.length);
  const over = ANSWERED.includes(job.state);
  const empty = over && !proposal && !result?.findings?.length && !result?.sources?.length;
  // an answer speaks for itself, and a job that asks says so in its question: neither has a state line above it
  const state = empty
    ? t("dialogue.no_answer")
    : job.state === "completed" || asks(job)
      ? null
      : stateText(t, job.state, job.proposal);
  // once a key was offered or chosen in this job, the advice to connect a key is left out
  const advised = job.switch || job.offered || job.ended === "key_budget";
  const reasons = refusals(job).flatMap(({ shown, done }) => {
    if (done) return [];
    if (shown.reason === "browser_isolation_unavailable") return [t("research.isolation")];
    const short = advised && t(`dialogue.refused.${shown.reason}`, { defaultValue: "" });
    return [short || t(`error.code.${shown.reason}`, { defaultValue: t("chat.offline") })];
  });
  const steps = over ? made(t, job) : [];
  return (
    <>
      {state && (
        <p role="status" className="cat-result__state">
          {state}
        </p>
      )}
      {job.ended && <p>{t(`error.code.${job.ended}`)}</p>}
      {[...new Set(reasons)].map((reason) => (
        <p key={reason}>{reason}</p>
      ))}
      {/* the sources the browser read, once: inside the findings when they cite them, otherwise here */}
      {!cited &&
        job.steps
          .filter((s) => s.step === "literature" && s.state === "completed")
          .map((s) => (
            <BrowserPanel
              key={s.attempt_id}
              items={(s.result as { bibliography?: Citation[] })?.bibliography ?? []}
            />
          ))}
      {proposal && <OntologyProposal answer={proposal} onEdit={onEdit} />}
      {result?.sources && <Sources items={result.sources} />}
      {result?.findings?.map((item, i) => (
        <FindingCard
          key={JSON.stringify([i, item])}
          item={reviewed || single ? item : { ...item, unverified: true }}
          saving={!single}
          index={i}
          job={job.id}
          thread={thread}
          refresh={refresh}
        />
      ))}
      {/* each file read in part, cut inside a page or without text: its name and how much the model got */}
      {result?.read?.map(
        (r, i) =>
          (r.pages < r.total || r.total === 0 || r.cut) && (
            <p key={JSON.stringify([i, r])} className="muted">
              {[
                r.name,
                r.total === 0
                  ? t("source.verdict.no_text")
                  : r.pages < r.total
                    ? t("dialogue.pages_read", { read: r.pages, total: r.total })
                    : t("dialogue.pages_cut"),
              ]
                .filter(Boolean)
                .join(": ")}
            </p>
          ),
      )}
      {!!result?.cut && <p className="muted">{t("dialogue.records_cut", { count: result.cut })}</p>}
      {steps.length > 0 && (
        <More>
          {steps.map((step) => (
            <p key={step}>{step}</p>
          ))}
        </More>
      )}
      {/* research is asked again from its own card: the words that leave and the price stand in it */}
      {(empty || job.state === "failed") &&
        !asked &&
        (job.intent === "research" ? (
          <Acts>
            <ResearchFinding
              thread={thread}
              claim={message}
              again={research && { ...research, job: job.id }}
              onStart={refresh}
            />
          </Acts>
        ) : (
          <Again job={job.id} refresh={refresh} />
        ))}
      {/* the answer of one model is not saved: two others check it first */}
      {single && !asked && !!result?.findings?.length && <Again job={job.id} check refresh={refresh} />}
      <ResourceDecision job={job} refresh={refresh} />
    </>
  );
}

export function DialogueHistory({
  owner,
  thread,
  onItems,
  onEdit,
}: {
  owner: string;
  thread: string | null;
  /** Words of a question went back into the field: it takes the focus. */
  onEdit?: () => void;
  /** How many Catalyst requests this thread holds, once loaded (null while loading or without a thread). */
  onItems?: (count: number | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const refreshSources = useMutation({
    mutationFn: async (atoms: string[]) =>
      data(
        await api.POST("/catalyst/dialogue/context", { body: { atoms, language: langOf(i18n.language) } }),
      ),
    onSuccess: (result) =>
      launchContext(
        owner,
        previewEntries(result).map((entry) =>
          entry.kind === "source" ? { ...entry, wholeAtom: undefined } : entry,
        ),
      ),
  });
  const qc = useQueryClient();
  // the description of a schema stands in the field again with its crystal, before whatever is written there
  const editSchema = async (crystal: string, message: string) => {
    const list = await qc.fetchQuery(q.crystals()).catch(() => null);
    const label = list?.crystals.find((c) => c.id === crystal)?.name;
    const key = draftKey(owner, thread);
    const { text, entries } = draft(key);
    const again = ["/ontology", label && `&${label}`, message].filter(Boolean).join(" ");
    if (!text.startsWith(again)) {
      const kept = (entries ?? []).filter((e) => e.kind !== "mention" || e.id !== crystal);
      updateDraft(key, {
        text: [again, text].filter(Boolean).join("\n"),
        scoped: true,
        explicitEmpty: false,
        entries: label ? [...kept, { kind: "mention", type: "crystal", id: crystal, label }] : kept,
      });
    }
    // the field may be drawn only now
    setTimeout(() => onEdit?.(), 0);
  };
  const history = useQuery({
    queryKey: ["dialogue-history", owner, thread],
    enabled: !!thread,
    retry: false,
    gcTime: 0,
    queryFn: async () =>
      data(
        await api.POST("/catalyst/dialogue/threads/{thread}", {
          params: { path: { thread: thread ?? "" } },
          body: {},
        }),
      ),
    refetchInterval: (query) =>
      query.state.data?.items.some((i) => ["queued", "running"].includes(i.job.state)) ? 1000 : 5000,
  });
  useEffect(() => {
    if (!thread) return;
    for (const { job, message } of history.data?.items ?? []) {
      if (["queued", "running"].includes(job.state)) {
        followJob(owner, { id: job.id, thread }, messageTitle(t, message));
      } else if (ANSWERED.includes(job.state)) openedJob(job.id);
    }
  }, [history.data, thread, owner, t]);
  const count = thread ? (history.data?.items.length ?? null) : 0;
  useEffect(() => onItems?.(count), [onItems, count]);
  // a chat deleted meanwhile (another window): a plain sentence, the way out is «Новый чат» in the header
  if (history.error instanceof ApiError && history.error.code === "no_thread")
    return <li className="chat-note">{t("chat.errors.no_thread")}</li>;
  if (history.error) return <li role="alert">{errorText(history.error, t("chat.offline"))}</li>;
  return (
    <>
      {history.data?.items.map((item, i, items) => (
        <li className="chat-turn" key={item.job.id}>
          {item.stale_atoms && !item.message ? (
            <>
              <p>{t("dialogue.stale")}</p>
              <button type="button" onClick={() => refreshSources.mutate(item.stale_atoms ?? [])}>
                {t("dialogue.reselect")}
              </button>
              {refreshSources.error && (
                <p role="alert">{errorText(refreshSources.error, t("chat.offline"))}</p>
              )}
            </>
          ) : (
            <>
              <div className="chat-q">
                <Attachments files={item.files} />
                {messageTitle(t, item.message)}
              </div>
              {item.job.report ? (
                <RevisionReport
                  id={item.job.report}
                  owner={owner}
                  renderResearch={({ report, topic, claim }) => (
                    <ResearchFinding
                      key={report + topic}
                      thread={thread}
                      claim={claim}
                      finding={{ report, topic }}
                      onStart={() => void history.refetch()}
                    />
                  )}
                />
              ) : (
                <article className="cat-ui cat-card cat-result">
                  <Result
                    job={item.job}
                    thread={thread ?? ""}
                    message={item.message}
                    research={item.research}
                    asked={items
                      .slice(i + 1)
                      .some((later) => later.again?.includes(item.job.id) && !dropped(later.job))}
                    refresh={() => void history.refetch()}
                    onEdit={(crystal) => void editSchema(crystal, item.message)}
                  />
                </article>
              )}
              {/* the answer stays (a person often edits a note because of it), with one line below it; a job that
                  waits for a new selection shows only the button next to its reason and Stop */}
              {item.stale_atoms &&
                (ANSWERED.includes(item.job.state) ? (
                  <p className="muted">
                    {t("dialogue.stale_after")}{" "}
                    <button type="button" onClick={() => refreshSources.mutate(item.stale_atoms ?? [])}>
                      {t("dialogue.reselect")}
                    </button>
                  </p>
                ) : (
                  <button type="button" onClick={() => refreshSources.mutate(item.stale_atoms ?? [])}>
                    {t("dialogue.reselect")}
                  </button>
                ))}
              {item.stale_atoms && refreshSources.error && (
                <p role="alert">{errorText(refreshSources.error, t("chat.offline"))}</p>
              )}
            </>
          )}
        </li>
      ))}
    </>
  );
}
