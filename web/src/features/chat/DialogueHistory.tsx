import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { useCrystalAttention } from "../../ui/crystal/signals";
import { langOf } from "../../ui/lang";
import { BrowserPanel, type Citation } from "./BrowserPanel";
import { launchContext, type Source } from "./context";
import type { DialogueJob } from "./DialogueComposer";
import { stateText } from "./jobState";
import { ResearchOffer } from "./ResearchOffer";
import { ResourceDecision, stepName } from "./ResourceDecision";
import { RevisionReport } from "./RevisionReport";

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
function Sources({ items }: { items: Source[] }) {
  return (
    <ul>
      {items.map((src) => (
        <li key={JSON.stringify(src)}>
          <Link
            className="chat-source"
            to="/atom/$ref"
            params={{ ref: "atm:" + src.atom }}
            search={{ revision: src.number }}
          >
            <q>{src.quote}</q> · v{src.number} [{src.start}, {src.end})
          </Link>
        </li>
      ))}
    </ul>
  );
}
function FindingCard({
  job,
  thread,
  item,
  index,
  refresh,
}: {
  job: string;
  thread: string;
  item: Finding;
  index: number;
  refresh: () => void;
}) {
  const { t } = useTranslation();
  const [offer, setOffer] = useState<components["schemas"]["DialogueOffer"] | null>(null);
  const [text, setText] = useState(item.claim);
  const [source, setSource] = useState(0);
  const [receipt, setReceipt] = useState<string | null>(null);
  const preview = useMutation({
    mutationFn: async (mode: "edit" | "create") =>
      data(
        await api.POST("/catalyst/dialogue/{job}/proposal", {
          params: { path: { job } },
          body: { mode, finding: index, source, text },
        }),
      ),
    onSuccess: setOffer,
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
  return (
    <section>
      <p>{item.claim}</p>
      <p>
        {item.kind} · {item.action}
      </p>
      <p>{item.alternative}</p>
      <p>{item.limitations}</p>
      <p>{item.unverified ? t("dialogue.insufficient") : item.status}</p>
      <Sources items={item.evidence} />
      {item.citations && <BrowserPanel items={item.citations} />}
      {!item.unverified && !item.research && (
        <ResearchOffer thread={thread} topic={item.claim} finding={{ job, index }} onStart={refresh} />
      )}
      {!item.unverified && !receipt && (
        <details>
          <summary>{t("dialogue.actions")}</summary>
          <textarea
            aria-label={t("dialogue.new_text")}
            value={text}
            onChange={(e) => {
              setOffer(null);
              setText(e.target.value);
            }}
          />
          <select
            aria-label={t("dialogue.source")}
            value={source}
            onChange={(e) => {
              setOffer(null);
              setSource(Number(e.target.value));
            }}
          >
            {item.evidence.map((s, i) => (
              <option key={JSON.stringify(s)} value={i}>
                {s.quote}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={item.research || preview.isPending || item.evidence[source]?.field !== "body"}
            onClick={() => preview.mutate("edit")}
          >
            {t("dialogue.edit")}
          </button>
          <button type="button" disabled={preview.isPending} onClick={() => preview.mutate("create")}>
            {t("dialogue.create")}
          </button>
          {offer && (
            <div>
              <p>
                {offer.kind} · {offer.destination}
              </p>
              {offer.author && (
                <p>
                  {offer.author.role} · {offer.author.model}
                </p>
              )}
              <ul>
                {offer.dependencies.map((ref) => (
                  <li key={ref}>{ref}</li>
                ))}
              </ul>
              <del>{offer.before}</del>
              <ins>{offer.after}</ins>
              <button type="button" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
                {t("dialogue.confirm")}
              </button>
            </div>
          )}
          {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
        </details>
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

export function Result({ job, thread, refresh }: { job: DialogueJob; thread: string; refresh: () => void }) {
  const { t } = useTranslation();
  const reviewed = job.steps.find(
    (s) => s.state === "completed" && (s.role === "reviewer" || s.step === "open"),
  );
  const last =
    reviewed ??
    job.steps.find((s) => s.state === "completed" && (s.role === "dialectician" || s.step === "specialist"));
  const result = last?.result as { findings?: Finding[]; sources?: Source[] } | undefined;
  return (
    <>
      <p role="status">{stateText(t, job.state, job.proposal)}</p>
      {job.ended && <p>{t(`error.code.${job.ended}`)}</p>}
      {last && <p>{stepName(t, last)}</p>}
      {refusals(job).map(({ shown, done }) => {
        if (done) {
          // the step was tried again and finished: one quiet note
          const same =
            done.connection.client === shown.connection.client && done.connection.id === shown.connection.id;
          return (
            <p key={shown.attempt_id} className="muted">
              {stepName(t, shown)} · {t(same ? "dialogue.attempt_repeated" : "dialogue.attempt_replaced")}
            </p>
          );
        }
        // once a key was offered or chosen in this job, the advice to connect a key is left out
        const short =
          (job.switch || job.offered || job.ended === "key_budget") &&
          t(`dialogue.refused.${shown.reason}`, { defaultValue: "" });
        return (
          <p key={shown.attempt_id}>
            {stepName(t, shown)} ·{" "}
            {shown.reason === "browser_isolation_unavailable"
              ? t("research.isolation")
              : short || t(`error.code.${shown.reason}`, { defaultValue: shown.reason ?? "" })}
          </p>
        );
      })}
      {job.steps
        .filter((s) => s.step === "literature" && s.state === "completed")
        .map((s) => (
          <BrowserPanel
            key={s.attempt_id}
            items={(s.result as { bibliography?: Citation[] })?.bibliography ?? []}
          />
        ))}
      {result?.sources && <Sources items={result.sources} />}
      {result?.findings?.map((item, i) => (
        <FindingCard
          key={JSON.stringify([i, item])}
          item={reviewed ? item : { ...item, unverified: true }}
          index={i}
          job={job.id}
          thread={thread}
          refresh={refresh}
        />
      ))}
      <ResourceDecision job={job} refresh={refresh} />
    </>
  );
}
// only these jobs have an answer to stand below
const ANSWERED = ["completed", "partial"];

export function DialogueHistory({
  owner,
  thread,
  onItems,
}: {
  owner: string;
  thread: string | null;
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
        result.sources.map((source) => ({ kind: "source", source })),
      ),
  });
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
  const count = thread ? (history.data?.items.length ?? null) : 0;
  useEffect(() => onItems?.(count), [onItems, count]);
  if (history.error) return <p role="alert">{errorText(history.error, t("chat.offline"))}</p>;
  return (
    <>
      {history.data?.items.map((item) => (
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
              <p className="chat-q">{item.message}</p>
              {item.job.report ? (
                <RevisionReport
                  id={item.job.report}
                  owner={owner}
                  renderResearch={({ report, topic, claim }) => (
                    <ResearchOffer
                      key={report + topic}
                      thread={thread}
                      topic={claim}
                      finding={{ report, topic }}
                      onStart={() => void history.refetch()}
                    />
                  )}
                />
              ) : (
                <Result job={item.job} thread={thread ?? ""} refresh={() => void history.refetch()} />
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
