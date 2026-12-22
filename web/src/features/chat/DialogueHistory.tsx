import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { langOf } from "../../ui/lang";
import { BrowserPanel, type Citation } from "./BrowserPanel";
import { launchContext, type Source } from "./context";
import type { DialogueJob } from "./DialogueComposer";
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
      <p role="status">
        {t(job.proposal?.waiting ? "dialogue.states.waiting_subscription" : `dialogue.states.${job.state}`)}
      </p>
      {last?.label && <p>{last.label}</p>}
      {job.steps
        .filter((s) => s.reason)
        .map((s) => {
          // A refused attempt whose step was tried again: a quiet note, once per step. While the paid-key question
          // is open the refusal line is not shown (the question says why), so it cannot contradict it.
          const later = job.steps.filter(
            (d) =>
              d.step === s.step &&
              d.attempt > s.attempt &&
              (d.state === "completed" || d.state === "running"),
          );
          if (later.length || job.proposal?.switch) {
            const first = job.steps.find((d) => d.step === s.step && d.reason);
            const done = later.find((d) => d.state === "completed");
            if (first !== s || !done) return null;
            const same =
              done.connection.client === s.connection.client && done.connection.id === s.connection.id;
            return (
              <p key={s.attempt_id} className="muted">
                {stepName(t, s)} · {t(same ? "dialogue.attempt_repeated" : "dialogue.attempt_replaced")}
              </p>
            );
          }
          return (
            <p key={s.attempt_id}>
              {stepName(t, s)} ·{" "}
              {s.reason === "browser_isolation_unavailable"
                ? t("research.isolation")
                : t(`error.code.${s.reason}`, { defaultValue: s.reason })}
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
export function DialogueHistory({ owner, thread }: { owner: string; thread: string | null }) {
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
  if (history.error) return <p role="alert">{errorText(history.error, t("chat.offline"))}</p>;
  return (
    <>
      {history.data?.items.map((item) => (
        <li className="chat-turn" key={item.job.id}>
          {item.stale_atoms ? (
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
            </>
          )}
        </li>
      ))}
    </>
  );
}
