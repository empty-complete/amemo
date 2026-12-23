import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { CRYSTAL_JOBS } from "../../ui/crystal/jobs";
import { useCrystalAttention } from "../../ui/crystal/signals";
import { Icon } from "../../ui/icons";
import { stateText } from "./jobState";
import { ResourceDecision } from "./ResourceDecision";
import type { RevisionOffer } from "./revision";
import "../keeper/catalyst-ui.css";

type Finding = components["schemas"]["RevisionFinding"];

export type RenderResearch = (finding: { report: string; topic: string; claim: string }) => ReactNode;

function RevisionFinding({
  item,
  renderResearch,
  report,
  refresh,
}: {
  item: Finding;
  renderResearch?: RenderResearch;
  report: string;
  refresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  // the decline is kept with the report: it stays folded after a reload
  const decline = useMutation({
    mutationFn: async (declined: boolean) =>
      data(
        await api.POST("/catalyst/reports/{id}/declined", {
          params: { path: { id: report } },
          body: { topic: item.topic, declined },
        }),
      ),
    // pending until the report is read again, so the finding does not open for a moment
    onSettled: () => refresh(),
  });
  const declined = decline.isPending ? decline.variables : !!item.declined;
  if (declined)
    return (
      <button type="button" onClick={() => decline.mutate(false)}>
        {t("dialogue.revision_show")}
      </button>
    );
  return (
    <section>
      <p>{item.claim}</p>
      <p>
        {t(`dialogue.finding_kind.${item.kind}`, { defaultValue: item.kind.replaceAll("_", " ") })} ·{" "}
        {t(`dialogue.finding_status.${item.status}`, { defaultValue: item.status.replaceAll("_", " ") })}
      </p>
      {/* a structural finding names its kind only */}
      {item.alternative && <p>{item.alternative}</p>}
      {item.limitations && <p>{item.limitations}</p>}
      {item.action && <p>{item.action}</p>}
      {item.document_changed && (
        <p className="muted">
          <Icon name="refresh" aria-hidden style={{ display: "inline", verticalAlign: "-3px" }} />{" "}
          {t("dialogue.revision_document_changed")}
        </p>
      )}
      {!item.structural && <p>{t("dialogue.revision_primary", { count: item.primary_count })}</p>}
      <ul>
        {item.documents.map((d) => (
          <li key={d.id}>
            {d.object} · v{d.edition}
            {d.page && " · " + d.page}
          </li>
        ))}
      </ul>
      <ul>
        {item.evidence.map((s) => (
          <li key={JSON.stringify(s)}>
            <Link to="/atom/$ref" params={{ ref: "atm:" + s.atom }} search={{ revision: s.number }}>
              <q>{s.quote}</q> · v{s.number} [{s.start}, {s.end})
            </Link>
          </li>
        ))}
        {/* a duplicate group larger than the cited records */}
        {(item.members ?? 0) > item.evidence.length && (
          <li className="muted">
            {t("dialogue.revision_more", { count: (item.members ?? 0) - item.evidence.length })}
          </li>
        )}
      </ul>
      {item.evidence.length > 0 && (
        // exactly the finding's records on the map, at depth 0, with the links between them
        <Link
          to="/"
          search={{ view: "map", atoms: [...new Set(item.evidence.map((s) => "atm:" + s.atom))] }}
          aria-label={t("dialogue.revision_graph")}
          title={t("dialogue.revision_graph")}
        >
          <Icon name="mapNodes" />
        </Link>
      )}
      <button type="button" onClick={() => decline.mutate(true)}>
        {t("dialogue.revision_decline")}
      </button>
      {decline.error && <p role="alert">{errorText(decline.error, t("chat.offline"))}</p>}
      {!item.unverified &&
        !!item.evidence.length &&
        renderResearch?.({ report, topic: item.topic, claim: item.claim })}
    </section>
  );
}

/** The version of the owner's crystal policy, read every 5 s (one small read): a policy changed elsewhere (another
 *  tab, a device) makes the open report and the library read again at once, while an idle report itself is not
 *  read again. */
function usePolicyVersion(owner: string) {
  return useQuery({
    queryKey: ["catalyst-policy", "revision", owner],
    queryFn: async () => data(await api.GET("/catalyst/policy")),
    select: (p) => p.version,
    refetchInterval: 5000,
    gcTime: 0,
    retry: false,
  }).data;
}

const OPEN_STATES = ["queued", "running", "paused", "waiting_user", "waiting_budget"];

export function RevisionReport({
  id,
  owner,
  others = [],
  onDeleted,
  renderResearch,
}: {
  id: string;
  owner: string;
  others?: string[];
  onDeleted?: () => void;
  renderResearch?: RenderResearch;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [against, setAgainst] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [offer, setOffer] = useState<RevisionOffer | null>(null);
  const [next, setNext] = useState("");
  const policy = usePolicyVersion(owner);
  const report = useQuery({
    queryKey: ["revision-report", owner, id, against, policy],
    // while a changed policy is read, the same report stays on the page; another report never shows the old one
    placeholderData: (previous, query) =>
      query?.queryKey[2] === id && query.queryKey[3] === against ? previous : undefined,
    queryFn: async () =>
      data(
        await api.GET("/catalyst/reports/{id}", {
          params: { path: { id }, query: against ? { against } : {} },
        }),
      ),
    gcTime: 0,
    retry: false,
    // read again only while the job of the revision is open
    refetchInterval: (q) => (OPEN_STATES.includes(q.state.data?.job?.state ?? "") ? 5000 : false),
  });
  const refresh = () => {
    void report.refetch();
    void qc.invalidateQueries({ queryKey: ["revision-reports", owner] });
  };
  const action = useMutation({
    mutationFn: async (op: "pause" | "resume" | "cancel") => {
      const j = report.data?.job;
      if (!j) return;
      data(
        await api.POST("/catalyst/jobs/{id}/actions", {
          params: { path: { id: j.id } },
          body: { action: op, action_key: crypto.randomUUID(), expected_version: j.version },
        }),
      );
    },
    onSettled: () => {
      refresh();
      // pause, resume or stop: the crystal follows at once, not at its next poll
      void qc.invalidateQueries({ queryKey: [CRYSTAL_JOBS] });
    },
  });
  const remove = useMutation({
    mutationFn: async () => data(await api.DELETE("/catalyst/reports/{id}", { params: { path: { id } } })),
    onSuccess: () => {
      refresh();
      onDeleted?.();
    },
  });
  const repeat = useMutation({
    mutationFn: async (mode: "incremental" | "full") =>
      data(await api.POST("/catalyst/revision/preview", { body: { prior: id, mode } })),
    onSuccess: setOffer,
  });
  const start = useMutation({
    // a Catalyst request: the crystal thinks while it is sent, then follows the job it queued
    mutationKey: ["keeper-work", "dialogue", owner],
    mutationFn: async () => {
      if (!offer) return;
      data(
        await api.POST("/catalyst/dialogue", {
          body: {
            intent: "deep_revision",
            thread: null,
            client_key: offer.report,
            context: {
              message: "/deep_revision",
              scope: offer.scope,
              sources: [],
              confirm: true,
              report: offer.report,
            },
          },
        }),
      );
      setNext(offer.report);
      setOffer(null);
      refresh();
    },
  });
  // the estimate waits for the person to start or cancel the revision; once Start is pressed it no longer does
  useCrystalAttention(!!offer && !start.isPending);
  // an answer from the keyboard that takes the question away leaves the focus on the report's state line
  const stateLine = useRef<HTMLParagraphElement>(null);
  if (next)
    return (
      <RevisionReport
        key={next}
        id={next}
        owner={owner}
        others={[id, ...others]}
        onDeleted={onDeleted}
        renderResearch={renderResearch}
      />
    );
  if (report.error)
    return (
      <div className="cat-ui">
        <p role="alert">{errorText(report.error, t("chat.offline"))}</p>
        {against && (
          <button type="button" onClick={() => setAgainst("")}>
            {t("chat.back")}
          </button>
        )}
      </div>
    );
  const r = report.data;
  if (!r) return null;
  const active = OPEN_STATES.includes(r.job.state);
  const error = action.error ?? remove.error ?? repeat.error ?? start.error;
  return (
    <article className="cat-ui cat-card">
      <h4>
        {t("dialogue.revision_title")} · {new Date(r.created).toLocaleString()}
      </h4>
      <p ref={stateLine} role="status">
        {stateText(t, r.state, { waiting: r.waiting, switch: r.cause })} · {t("dialogue.revision_" + r.mode)}
      </p>
      <p>{t(r.independent === false ? "dialogue.revision_method_same_model" : "dialogue.revision_method")}</p>
      <dl>
        {Object.entries(r.coverage).map(([field, count]) => (
          <div key={field}>
            <dt>{t("dialogue.coverage_" + field)}</dt>
            <dd>{count}</dd>
          </div>
        ))}
      </dl>
      {Object.entries(r.skip_reasons).map(([reason, count]) => (
        <p key={reason}>
          {t("dialogue." + reason)} · {count}
        </p>
      ))}
      {r.stopped && (
        <p>
          {((r.job.switch || r.job.offered || r.job.ended === "key_budget") &&
            t(`dialogue.refused.${r.stopped}`, { defaultValue: "" })) ||
            t(`dialogue.codes.${r.stopped}`, { defaultValue: t("dialogue.states.failed") })}
        </p>
      )}
      {r.ended && <p>{t(`dialogue.codes.${r.ended}`)}</p>}
      {r.coverage.pending > 0 && (
        <p>
          {t("dialogue.revision_pending_reason", {
            state: stateText(t, r.job.state, r.job.proposal),
          })}
        </p>
      )}
      {active && (
        <div>
          {(r.job.state === "running" || r.job.state === "queued") && (
            <button type="button" onClick={() => action.mutate("pause")}>
              {t("dialogue.revision_pause")}
            </button>
          )}
          {(r.job.state === "paused" || r.job.state === "waiting_budget") && (
            <button type="button" onClick={() => action.mutate("resume")}>
              {t("dialogue.revision_resume")}
            </button>
          )}
          {r.job.state !== "waiting_user" && !r.job.proposal && (
            <button type="button" onClick={() => action.mutate("cancel")}>
              {t("dialogue.revision_stop")}
            </button>
          )}
          <ResourceDecision job={r.job} refresh={refresh} after={() => stateLine.current} />
        </div>
      )}
      {others.length > 0 && (
        <label>
          {t("dialogue.revision_compare")}
          <select value={against} onChange={(e) => setAgainst(e.target.value)}>
            <option value="">—</option>
            {others
              .filter((other) => other !== id)
              .map((other) => (
                <option key={other}>{other}</option>
              ))}
          </select>
        </label>
      )}
      {r.comparison?.map((c) => (
        <p key={c.topic}>
          {t("dialogue.revision_" + c.change)} · {c.finding.claim}
        </p>
      ))}
      {r.findings.map((item) => (
        <RevisionFinding
          key={item.topic}
          item={item}
          renderResearch={renderResearch}
          report={id}
          refresh={() => report.refetch()}
        />
      ))}
      {!active && (
        <div>
          {(["incremental", "full"] as const).map((mode) => (
            <button type="button" key={mode} disabled={repeat.isPending} onClick={() => repeat.mutate(mode)}>
              {t("dialogue.repeat_" + mode)}
            </button>
          ))}
          {offer && (
            <>
              <p>{offer.crystal_names.join(", ")}</p>
              <p>
                {t("dialogue.revision_estimate", {
                  atoms: offer.atoms,
                  crystals: offer.scope.crystals.length,
                  calls: offer.max_calls,
                  cost: offer.max_cost,
                })}
              </p>
              <button type="button" disabled={start.isPending} onClick={() => start.mutate()}>
                {t("dialogue.revision_start")}
              </button>
              <button type="button" onClick={() => setOffer(null)}>
                {t("chat.cancel")}
              </button>
            </>
          )}
          <button type="button" onClick={() => (deleteConfirm ? remove.mutate() : setDeleteConfirm(true))}>
            {t(deleteConfirm ? "chat.delete_confirm" : "chat.delete")}
          </button>
          {deleteConfirm && (
            <button type="button" onClick={() => setDeleteConfirm(false)}>
              {t("chat.cancel")}
            </button>
          )}
        </div>
      )}
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
    </article>
  );
}

export function RevisionLibrary({
  owner,
  renderResearch,
}: {
  owner: string;
  renderResearch?: RenderResearch;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const policy = usePolicyVersion(owner);
  const library = useQuery({
    queryKey: ["revision-reports", owner, policy],
    placeholderData: keepPreviousData,
    enabled: open,
    gcTime: 0,
    retry: false,
    refetchInterval: (q) =>
      (q.state.data?.reports ?? []).some((r) => OPEN_STATES.includes(r.state)) ? 5000 : false,
    queryFn: async () => data(await api.GET("/catalyst/reports")),
  });
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("dialogue.revision_history")}</summary>
      {open && !library.error && (
        <div className="cat-ui">
          <ul>
            {library.data?.reports.map((r) => (
              <li key={r.id}>
                <button type="button" data-report={r.id} onClick={() => setId(r.id)}>
                  {new Date(r.created).toLocaleString()} ·{" "}
                  {stateText(t, r.state, { waiting: r.waiting, switch: r.cause })}
                </button>
              </li>
            ))}
          </ul>
          {id && (
            <RevisionReport
              key={id}
              id={id}
              owner={owner}
              others={library.data?.reports.map((r) => r.id)}
              renderResearch={renderResearch}
              onDeleted={() => setId("")}
            />
          )}
        </div>
      )}
      {library.error && <p role="alert">{errorText(library.error, t("chat.offline"))}</p>}
    </details>
  );
}
