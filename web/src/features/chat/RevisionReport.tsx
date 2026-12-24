import { Button } from "@heroui/react";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { CRYSTAL_JOBS } from "../../ui/crystal/jobs";
import { useCrystalAttention } from "../../ui/crystal/signals";
import { Fold } from "../../ui/Fold";
import { usd } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import { codeWord, stateText } from "./jobState";
import { ResourceDecision } from "./ResourceDecision";
import type { RevisionOffer } from "./revision";
import { useCatalystSession } from "./session";
import "../keeper/catalyst-ui.css";

type Finding = components["schemas"]["RevisionFinding"];

export type RenderResearch = (finding: {
  report: string;
  topic: string;
  claim: string;
}) => ReactNode;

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
      <Button
        size="sm"
        variant="ghost"
        className="cat-report__shown"
        onPress={() => decline.mutate(false)}
      >
        {t("dialogue.revision_show")}
      </Button>
    );
  // kind and state in one line, in words; a code without a word is not shown
  const kind = codeWord(t, "finding_kind", item.kind);
  const status = codeWord(t, "finding_status", item.status);
  const action = codeWord(t, "finding_action", item.action);
  const atoms = [...new Set(item.evidence.map((s) => "atm:" + s.atom))];
  return (
    <section className="cat-finding">
      <p className="cat-finding__claim">{item.claim}</p>
      {(kind || status) && (
        <p className="cat-finding__state">
          {[kind, status].filter(Boolean).join(" · ")}
        </p>
      )}
      {/* a structural finding names its kind only */}
      {item.alternative && <p className="muted">{item.alternative}</p>}
      {item.limitations && <p className="muted">{item.limitations}</p>}
      {action && (
        <p className="muted">{t("dialogue.finding_next", { action })}</p>
      )}
      {item.document_changed && (
        <p className="muted">
          <Icon
            name="refresh"
            aria-hidden
            style={{ display: "inline", verticalAlign: "-3px" }}
          />{" "}
          {t("dialogue.revision_document_changed")}
        </p>
      )}
      {!item.structural && item.primary_count > 0 && (
        <p className="muted">
          {t("dialogue.revision_primary", { count: item.primary_count })}
        </p>
      )}
      {(item.evidence.length > 0 || item.documents.length > 0) && (
        <ul className="cat-finding__sources">
          {/* the quote links to the record; versions and character ranges are not shown */}
          {item.evidence.map((s) => (
            <li key={JSON.stringify(s)}>
              <Link
                className="chat-source"
                to="/atom/$ref"
                params={{ ref: "atm:" + s.atom }}
                search={{ revision: s.number }}
              >
                <q>{s.quote}</q>
              </Link>
            </li>
          ))}
          {/* a duplicate group larger than the cited records */}
          {(item.members ?? 0) > item.evidence.length && (
            <li className="muted">
              {t("dialogue.revision_more", {
                count: (item.members ?? 0) - item.evidence.length,
              })}
            </li>
          )}
          {item.documents.map((d) => (
            <li key={d.id}>
              <Link
                className="chat-source"
                to="/object/$id"
                params={{ id: d.object }}
              >
                {d.page
                  ? t("dialogue.revision_document_page", { page: d.page })
                  : t("dialogue.revision_document")}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="cat-finding__buttons">
        {atoms.length > 0 && (
          // exactly the finding's records on the map, at depth 0, with the links between them
          <Link
            className="iconbtn"
            to="/"
            search={{ view: "map", atoms }}
            aria-label={t("dialogue.revision_graph")}
            title={t("dialogue.revision_graph")}
          >
            <Icon name="mapNodes" />
          </Link>
        )}
        <Button size="sm" variant="ghost" onPress={() => decline.mutate(true)}>
          {t("dialogue.revision_decline")}
        </Button>
      </div>
      {decline.error && (
        <p role="alert">{errorText(decline.error, t("chat.offline"))}</p>
      )}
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

const OPEN_STATES = [
  "queued",
  "running",
  "paused",
  "waiting_user",
  "waiting_budget",
];

export function RevisionReport({
  id,
  owner,
  others = [],
  onDeleted,
  renderResearch,
}: {
  id: string;
  owner: string;
  others?: { id: string; created: string }[];
  onDeleted?: () => void;
  renderResearch?: RenderResearch;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [against, setAgainst] = useState("");
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [offer, setOffer] = useState<RevisionOffer | null>(null);
  const [next, setNext] = useState("");
  const session = useCatalystSession();
  const policy = usePolicyVersion(owner);
  const report = useQuery({
    queryKey: ["revision-report", owner, id, against, policy],
    // while a changed policy is read, the same report stays on the page; another report never shows the old one
    placeholderData: (previous, query) =>
      query?.queryKey[2] === id && query.queryKey[3] === against
        ? previous
        : undefined,
    queryFn: async () =>
      data(
        await api.GET("/catalyst/reports/{id}", {
          params: { path: { id }, query: against ? { against } : {} },
        }),
      ),
    gcTime: 0,
    retry: false,
    // read again only while the job of the revision is open
    refetchInterval: (q) =>
      OPEN_STATES.includes(q.state.data?.job?.state ?? "") ? 5000 : false,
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
          body: {
            action: op,
            action_key: crypto.randomUUID(),
            expected_version: j.version,
          },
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
    mutationFn: async () =>
      data(
        await api.DELETE("/catalyst/reports/{id}", {
          params: { path: { id } },
        }),
      ),
    onSuccess: () => {
      refresh();
      onDeleted?.();
    },
  });
  const repeat = useMutation({
    mutationFn: async (mode: "incremental" | "full") =>
      data(
        await api.POST("/catalyst/revision/preview", {
          body: { prior: id, mode },
        }),
      ),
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
        others={
          report.data
            ? [{ id, created: report.data.created }, ...others]
            : others
        }
        onDeleted={onDeleted}
        renderResearch={renderResearch}
      />
    );
  if (report.error)
    return (
      <div className="cat-ui">
        <p role="alert">{errorText(report.error, t("chat.offline"))}</p>
        {against && (
          <Button size="sm" variant="outline" onPress={() => setAgainst("")}>
            {t("chat.back")}
          </Button>
        )}
      </div>
    );
  const r = report.data;
  if (!r) return null;
  const active = OPEN_STATES.includes(r.job.state);
  const error = action.error ?? remove.error ?? repeat.error ?? start.error;
  // the first two counters always; the others only when they are not zero, under «Подробнее»
  const more = COVERAGE.slice(2).filter((field) => r.coverage[field] > 0);
  const reasons = Object.entries(r.skip_reasons).filter(
    ([, count]) => count > 0,
  );
  const compare = others.filter((other) => other.id !== id);
  return (
    <article className="cat-ui cat-card cat-report">
      <h4>
        {t("dialogue.revision_title")}{" "}
        <time className="muted" dateTime={r.created}>
          {new Date(r.created).toLocaleString(i18n.language, {
            dateStyle: "medium",
            timeStyle: "short",
          })}
        </time>
      </h4>
      <p ref={stateLine} role="status" className="cat-result__state">
        {stateText(t, r.state, { waiting: r.waiting, switch: r.cause })} ·{" "}
        {t("dialogue.revision_" + r.mode)}
      </p>
      <p className="muted">
        {t(
          r.independent === false
            ? "dialogue.revision_method_same_model"
            : "dialogue.revision_method",
        )}
      </p>
      <dl>
        {COVERAGE.slice(0, 2).map((field) => (
          <div key={field}>
            <dt>{t("dialogue.coverage_" + field)}</dt>
            <dd>{r.coverage[field]}</dd>
          </div>
        ))}
      </dl>
      {(more.length > 0 || reasons.length > 0) && (
        <Fold
          summary={t("dialogue.revision_details")}
          level={4}
          className="cat-report__more"
        >
          <dl>
            {more.map((field) => (
              <div key={field}>
                <dt>{t("dialogue.coverage_" + field)}</dt>
                <dd>{r.coverage[field]}</dd>
              </div>
            ))}
            {reasons.map(([reason, count]) => (
              <div key={reason}>
                <dt>
                  {t("dialogue." + reason, {
                    defaultValue: t("dialogue.coverage_skipped"),
                  })}
                </dt>
                <dd>{count}</dd>
              </div>
            ))}
          </dl>
        </Fold>
      )}
      {r.stopped && (
        <p>
          {((r.job.switch || r.job.offered || r.job.ended === "key_budget") &&
            t(`dialogue.refused.${r.stopped}`, { defaultValue: "" })) ||
            t(`dialogue.codes.${r.stopped}`, {
              defaultValue: t("dialogue.states.failed"),
            })}
        </p>
      )}
      {r.ended && <p>{t(`dialogue.codes.${r.ended}`)}</p>}
      {r.coverage.pending > 0 && (
        <p className="muted">
          {t("dialogue.revision_pending_reason", {
            state: stateText(t, r.job.state, r.job.proposal),
          })}
        </p>
      )}
      {active && (
        <div className="cat-finding__buttons">
          {(r.job.state === "running" || r.job.state === "queued") && (
            <Button
              size="sm"
              variant="outline"
              onPress={() => action.mutate("pause")}
            >
              {t("dialogue.revision_pause")}
            </Button>
          )}
          {(r.job.state === "paused" || r.job.state === "waiting_budget") && (
            <Button
              size="sm"
              variant="outline"
              onPress={() => action.mutate("resume")}
            >
              {t("dialogue.revision_resume")}
            </Button>
          )}
          {/* a queued revision without the app's session: its question below has the Stop */}
          {r.job.state !== "waiting_user" &&
            !r.job.proposal &&
            !(r.job.state === "queued" && r.job.session === false) && (
              <Button
                size="sm"
                variant="ghost"
                onPress={() => action.mutate("cancel")}
              >
                {t("dialogue.revision_stop")}
              </Button>
            )}
          <ResourceDecision
            job={r.job}
            refresh={refresh}
            after={() => stateLine.current}
          />
        </div>
      )}
      {compare.length > 0 && (
        <Select
          label={t("dialogue.revision_compare")}
          value={against}
          onChange={setAgainst}
        >
          <option value="">{t("dialogue.revision_compare_none")}</option>
          {compare.map((other) => (
            <option key={other.id} value={other.id}>
              {new Date(other.created).toLocaleString(i18n.language, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </option>
          ))}
        </Select>
      )}
      {r.comparison?.map((c) => (
        <p key={c.topic}>
          <span className="muted">{t("dialogue.revision_" + c.change)}</span> ·{" "}
          {c.finding.claim}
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
        <div className="cat-finding__buttons">
          {offer ? (
            <>
              <p>{offer.crystal_names.join(", ")}</p>
              {session === false && (
                <p className="muted">{t("dialogue.no_session")}</p>
              )}
              <p>
                {t("dialogue.revision_estimate", {
                  atoms: offer.atoms,
                  crystals: offer.scope.crystals.length,
                  calls: offer.max_calls,
                  cost: usd(offer.max_cost, i18n.language),
                })}
              </p>
              {offer.days ? (
                <p>{t("dialogue.revision_days", { count: offer.days })}</p>
              ) : null}
              <Button
                size="sm"
                isDisabled={start.isPending}
                onPress={() => start.mutate()}
              >
                {t("dialogue.revision_start")}
              </Button>
              <Button size="sm" variant="ghost" onPress={() => setOffer(null)}>
                {t("chat.cancel")}
              </Button>
            </>
          ) : (
            (["incremental", "full"] as const).map((mode) => (
              <Button
                size="sm"
                variant="outline"
                key={mode}
                isDisabled={repeat.isPending}
                onPress={() => repeat.mutate(mode)}
              >
                {t("dialogue.repeat_" + mode)}
              </Button>
            ))
          )}
          {deleteConfirm ? (
            <>
              <Button
                size="sm"
                variant="danger"
                onPress={() => remove.mutate()}
              >
                {t("dialogue.revision_delete_confirm")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => setDeleteConfirm(false)}
              >
                {t("chat.cancel")}
              </Button>
            </>
          ) : (
            <IconButton
              icon="trash"
              label={t("dialogue.revision_delete")}
              onPress={() => setDeleteConfirm(true)}
            />
          )}
        </div>
      )}
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
    </article>
  );
}

const COVERAGE = [
  "atoms",
  "model",
  "structural",
  "reused",
  "skipped",
  "pending",
  "uncertain",
  "completed_checks",
] as const;

export function RevisionLibrary({
  owner,
  renderResearch,
}: {
  owner: string;
  renderResearch?: RenderResearch;
}) {
  const { t, i18n } = useTranslation();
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
      (q.state.data?.reports ?? []).some((r) => OPEN_STATES.includes(r.state))
        ? 5000
        : false,
    queryFn: async () => data(await api.GET("/catalyst/reports")),
  });
  return (
    <Fold
      summary={t("dialogue.revision_history")}
      level={4}
      open={open}
      onOpenChange={setOpen}
    >
      {open && !library.error && (
        <div className="cat-ui cat-reports">
          <ul>
            {library.data?.reports.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="cat-reports__row"
                  data-report={r.id}
                  aria-pressed={id === r.id}
                  onClick={() => setId(r.id)}
                >
                  <span>
                    {new Date(r.created).toLocaleString(i18n.language, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </span>
                  <span className="muted">
                    {stateText(t, r.state, {
                      waiting: r.waiting,
                      switch: r.cause,
                    })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {id && (
            <RevisionReport
              key={id}
              id={id}
              owner={owner}
              others={library.data?.reports}
              renderResearch={renderResearch}
              onDeleted={() => setId("")}
            />
          )}
        </div>
      )}
      {library.error && (
        <p role="alert">{errorText(library.error, t("chat.offline"))}</p>
      )}
    </Fold>
  );
}
