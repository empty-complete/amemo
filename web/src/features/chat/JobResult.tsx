import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText, problemTitle } from "../../api/errors";
import type { components } from "../../api/schema";
import { useCrystalAttention } from "../../ui/crystal/signals";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import { Body } from "../record/Body";
import { wikiTarget } from "../record/ref";
import { Bubble } from "../talk/Bubble";
import "../talk/i18n/load";
import { type Row, spoken } from "../talk/rows";
import { wrote } from "../talk/sent";
import { remark } from "../write/submitQueue";
import { BrowserPanel, type Citation } from "./BrowserPanel";
import { Acts, Card, Choice } from "./Card";
import { chatError } from "./chatError";
import type { Source } from "./context";
import { ANSWERED, asks, type DialogueJob, jobLimit, stateText } from "./jobState";
import { type OntologyAnswer, OntologyProposal } from "./OntologyProposal";
import { type Researched, ResearchFinding } from "./ResearchOffer";
import { ResourceDecision } from "./ResourceDecision";
import { RevisionReport } from "./RevisionReport";

type Finding = {
  research?: boolean;
  citations?: Citation[];
  kind: string;
  claim: string;
  confirmed?: boolean;
  alternative: string;
  limitations: string;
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
type Offer = components["schemas"]["DialogueOffer"];
type Saved = NonNullable<DialogueJob["writes"]>[number];

function FindingCard({
  job,
  thread,
  item,
  index,
  refresh,
  saving = true,
  written,
  files,
  again,
}: {
  job: string;
  thread: string;
  item: Finding;
  index: number;
  refresh: () => void;
  /** Only a reviewed finding may be saved. */
  saving?: boolean;
  written?: Saved;
  files?: ReactNode;
  again?: ReactNode;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const box = useRef<HTMLElement>(null);
  const onward = useRef<string | null>(null);
  const [edit, setEdit] = useState<Offer | null>(null);
  // Show the receipt at once. A new answer from the service takes precedence over it.
  const [local, setLocal] = useState<{ before: Saved | undefined; now: Saved }>();
  const saved = local && local.before === written ? local.now : written;
  const sources = item.evidence.flatMap((src, i) => (src.field === "body" ? [i] : []));
  const [source, setSource] = useState(sources[0] ?? 0);
  const params = { path: { job } };
  const proposal = async (mode: "create" | "edit", from: number) =>
    data(
      await api.POST("/catalyst/dialogue/{job}/proposal", {
        params,
        body: { mode, finding: index, source: from, text: item.claim },
      }),
    );
  const change = useMutation({
    mutationFn: (from: number) => proposal("edit", from),
    onSuccess: (offer, from) => {
      if (!edit) onward.current = ".cat-choice button";
      setSource(from);
      setEdit(offer);
    },
    onError: () => {
      onward.current = edit ? ".uisel button" : ".cat-edit";
    },
  });
  const confirm = async ({ id, fingerprint }: Pick<Offer, "id" | "fingerprint">) =>
    data(
      await api.POST("/catalyst/dialogue/{job}/confirm", {
        params,
        body: { id, fingerprint, confirm: true },
      }),
    );
  const save = useMutation({
    mutationFn: async (): Promise<Saved> => {
      const offer = edit ?? (await proposal("create", 0));
      if (!edit && (offer.before || offer.after !== item.claim))
        throw new ApiError(409, problemTitle("proposal_changed", 409), undefined, "proposal_changed");
      const receipt = await confirm(offer);
      return {
        ...receipt,
        id: offer.id,
        fingerprint: offer.fingerprint,
        finding: index,
        mode: edit ? "edit" : "create",
        name: offer.destination_name ?? "",
        gone: false,
      };
    },
    onSuccess: (receipt) => {
      onward.current = ".tnote__foot button";
      setLocal({ before: written, now: receipt });
      setEdit(null);
      wrote(qc);
      refresh();
    },
    onError: () => {
      onward.current = edit ? ".cat-choice button" : ".cat-save";
    },
  });
  const undo = useMutation({
    mutationFn: async (id: string) => {
      const params = { path: { id } };
      if (saved?.gone && saved.mode === "create") {
        await confirm(saved);
        return { gone: false };
      }
      if (saved?.gone) {
        const r = data(await api.POST("/changesets/{id}/revert/undo", { params }));
        return r.undone ? { gone: false } : null;
      }
      const r = data(await api.POST("/changesets/{id}/revert", { params, body: {} }));
      return r.retired.length || r.restored.length || r.declined.length
        ? { gone: true, ...(saved?.mode === "edit" && !r.undoable ? { changeset: undefined } : {}) }
        : null;
    },
    onSuccess: (next) => {
      if (next && saved) setLocal({ before: written, now: { ...saved, ...next } });
      wrote(qc);
      refresh();
    },
    onSettled: () => {
      onward.current = ".tnote__foot button";
    },
  });
  useCrystalAttention(!!edit);
  const busy = save.isPending || change.isPending || undo.isPending;
  useLayoutEffect(() => {
    if (!onward.current || busy) return;
    const target = box.current?.querySelector<HTMLElement>(onward.current);
    onward.current = null;
    const active = document.activeElement;
    if (!active || active === document.body || box.current?.contains(active)) {
      (target ?? box.current?.querySelector<HTMLElement>(".tnote__ok > a"))?.focus({ preventScroll: true });
    }
  });
  const changed =
    undo.data === null ||
    (undo.error instanceof ApiError &&
      (undo.error.code === "changed_since" || (saved?.gone && undo.error.code === "selection_changed")));
  const error = changed ? null : (undo.error ?? change.error ?? save.error);
  const unsaved = !edit && (!saved || (saved.mode === "edit" && saved.gone));
  const canSave = unsaved && saving && !item.unverified && !!(item.evidence.length || item.citations?.length);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(spoken(item.claim));
      remark(t("talk.copied"), true);
    } catch {
      remark(t("talk.copy_failed"), true);
    }
  };
  return (
    <section ref={box} className="cat-finding">
      <Body text={item.claim} target={wikiTarget} />
      {!item.confirmed && <p className="muted">{t("dialogue.not_confirmed")}</p>}
      {item.alternative && <p className="muted">{item.alternative}</p>}
      {item.limitations && <p className="muted">{item.limitations}</p>}
      <Sources items={item.evidence} />
      {item.citations && item.citations.length > 0 && <BrowserPanel items={item.citations} />}
      {saved && !edit && (
        <div className="tnote__foot">
          <span className="tnote__ok" role="status">
            {saved.gone && saved.mode === "create" ? (
              <span>{t("talk.note.gone")}</span>
            ) : (
              <Link to="/atom/$ref" params={{ ref: "atm:" + saved.atom }}>
                {saved.gone
                  ? t("talk.cancelled")
                  : saved.name
                    ? t("talk.note.written_to", { name: saved.name })
                    : t("talk.note.written")}
              </Link>
            )}
            {!saved.gone && <Icon name="tick" />}
          </span>
          {saved.changeset && (
            <IconButton
              className="tic"
              icon="undo"
              placement="top"
              label={t(saved.gone ? "talk.note.back" : "talk.note.undo")}
              isDisabled={busy}
              onPress={() => {
                change.reset();
                save.reset();
                if (saved.changeset) undo.mutate(saved.changeset);
              }}
            />
          )}
        </div>
      )}
      {edit && (
        <Card
          label={t("dialogue.edit")}
          busy={busy}
          onNo={() => {
            onward.current = ".cat-acts .cat-edit";
            change.reset();
            save.reset();
            setEdit(null);
          }}
        >
          {sources.length > 1 && (
            <Select
              label={t("dialogue.source")}
              value={String(source)}
              disabled={busy}
              onChange={(v) => {
                save.reset();
                change.mutate(Number(v));
              }}
            >
              {sources.map((i) => (
                <option key={i} value={String(i)}>
                  {item.evidence[i]?.quote}
                </option>
              ))}
            </Select>
          )}
          <Body text={edit.after} was={edit.before} target={wikiTarget} />
          <Choice
            yes={t("dialogue.confirm")}
            busy={busy}
            onYes={() => {
              change.reset();
              save.mutate();
            }}
          />
        </Card>
      )}
      {files}
      <Acts>
        <IconButton icon="copy" label={t("talk.copy")} placement="top" onPress={copy} />
        {canSave && (
          <IconButton
            className="cat-save"
            icon="note"
            label={t("talk.note.yes")}
            placement="top"
            isDisabled={busy}
            onPress={() => {
              undo.reset();
              change.reset();
              save.mutate();
            }}
          />
        )}
        {again}
        {canSave && !item.research && sources.length > 0 && (
          <IconButton
            className="cat-edit"
            icon="pencil"
            label={t("dialogue.edit")}
            placement="top"
            isDisabled={busy}
            onPress={() => {
              undo.reset();
              save.reset();
              change.mutate(source);
            }}
          />
        )}
        {saving && !item.unverified && !item.research && (
          <ResearchFinding thread={thread} claim={item.claim} finding={{ job, index }} onStart={refresh} />
        )}
      </Acts>
      {error && <p role="alert">{errorText(error, t("chat.offline"))}</p>}
      {changed && (
        <p role="alert">
          {t(saved?.mode === "edit" || saved?.gone ? "error.code.record_changed" : "talk.note.page")}
        </p>
      )}
    </section>
  );
}
type JobStep = DialogueJob["steps"][number];

/** Only the last refusal of an unanswered step. An open proposal already says why. */
function refusals(job: DialogueJob): JobStep[] {
  if (job.proposal?.switch) return [];
  const last = new Map<string, JobStep>();
  for (const step of job.steps) {
    if (step.attempt > (last.get(step.step)?.attempt ?? 0)) last.set(step.step, step);
  }
  return [...last.values()].filter((step) => step.reason && step.state !== "completed");
}

/** The question of a finished job asked once more; `check`: the answer of one model goes to the two whose answer can
 *  be saved. */
function Again({
  job,
  check = false,
  icon,
  refresh,
}: {
  job: string;
  check?: boolean;
  icon?: boolean;
  refresh: () => void;
}) {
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
      {icon || check ? (
        <IconButton
          icon={check ? "note" : "refresh"}
          label={t(check ? "dialogue.check_save" : "talk.again")}
          placement="top"
          isPending={ask.isPending}
          onPress={() => ask.mutate()}
        />
      ) : (
        <Button size="sm" variant="outline" isPending={ask.isPending} onPress={() => ask.mutate()}>
          {t("chat.retry_send")}
        </Button>
      )}
      {ask.error && <p role="alert">{chatError(ask.error)}</p>}
    </>
  );
}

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
  row,
  job,
  thread,
  message = "",
  research,
  asked = false,
  refresh,
  onEdit,
}: {
  row?: Row;
  job: DialogueJob;
  thread: string;
  /** The words of the question. */
  message?: string;
  /** What a research was: it is asked again the same. */
  research?: Researched;
  /** This question stands below once more: it is not asked again from here. */
  asked?: boolean;
  refresh: () => void;
  /** The words about a schema that did not come out go back into the field. */
  onEdit?: () => void;
}) {
  const { t } = useTranslation();
  // Stopping a job can replace the whole card with a bubble. Its new state line takes the focus.
  const noAnswer = useRef<HTMLSpanElement>(null);
  const { reviewed, single, result } = answerOf(job);
  // the kinds of records in plain words: the ontologist's proposal in the wizard's preview
  const proposal = job.steps.find((s) => s.step === "ontologist" && s.state === "completed")?.result as
    | OntologyAnswer
    | undefined;
  const cited = result?.findings?.some((f) => f.citations?.length);
  const over = ANSWERED.includes(job.state);
  const empty = over && !proposal && !result?.findings?.length && !result?.sources?.length;
  // an answer speaks for itself, and a job that asks says so in its question: neither has a state line above it
  const state = empty || job.state === "completed" || asks(job) ? null : stateText(t, job.state);
  // once a key was offered or chosen in this job, the advice to connect a key is left out
  const advised = job.switch || job.offered || job.ended === "key_budget";
  const reasons = refusals(job).flatMap((shown) => {
    if (shown.reason === "provider_limit") return [jobLimit(t, job)];
    if (shown.reason?.startsWith("independence_")) return [t("dialogue.resource.switch_independent_review")];
    if (shown.reason === "browser_isolation_unavailable") return [t("research.isolation")];
    const short = advised && t(`dialogue.refused.${shown.reason}`, { defaultValue: "" });
    return [short || t(`error.code.${shown.reason}`, { defaultValue: t("chat.offline") })];
  });
  const files = (
    <>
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
                .join(" · ")}
            </p>
          ),
      )}
      {!!result?.cut && <p className="muted">{t("dialogue.records_cut", { count: result.cut })}</p>}
    </>
  );
  const body = (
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
          item={reviewed || single ? item : { ...item, unverified: true, confirmed: false }}
          saving={reviewed && over}
          written={job.writes?.find((w) => w.finding === i)}
          files={i === (result.findings?.length ?? 0) - 1 ? files : null}
          again={
            over && !asked && job.intent !== "research" && i === (result.findings?.length ?? 0) - 1 ? (
              <>
                {single && <Again job={job.id} check refresh={refresh} />}
                <Again job={job.id} icon refresh={refresh} />
              </>
            ) : null
          }
          index={i}
          job={job.id}
          thread={thread}
          refresh={refresh}
        />
      ))}
      {!result?.findings?.length && files}
      {/* Research still opens the card with the words that leave and the price. */}
      {(empty || (job.state === "failed" && !asked)) && (
        <Acts>
          {empty && (
            <span ref={noAnswer} role="status" className="cat-result__state">
              {t("talk.no_answer")}
            </span>
          )}
          {!asked &&
            (job.intent === "research" ? (
              <ResearchFinding
                thread={thread}
                claim={message}
                again={research && { ...research, job: job.id }}
                onStart={refresh}
              />
            ) : (
              <Again job={job.id} refresh={refresh} />
            ))}
        </Acts>
      )}
      <ResourceDecision job={job} refresh={refresh} after={() => noAnswer.current} />
    </>
  );
  return empty && row ? (
    <Bubble row={row} menu={false} wide={job.intent === "research"}>
      <div className="cat-ui cat-result">{body}</div>
    </Bubble>
  ) : (
    <article className="cat-ui cat-card cat-result">{body}</article>
  );
}

type Item = components["schemas"]["DialogueHistory"]["items"][number];

/** What came of one job of a talk: its report, or its answer. */
export default function JobResult({
  row,
  item,
  jobs,
  owner,
  thread,
  refresh,
  onEdit,
}: {
  row?: Row;
  item: Item;
  /** All the jobs of the talk, in their order. */
  jobs: readonly Item[];
  owner: string;
  thread: string;
  refresh: () => void;
  onEdit: () => void;
}) {
  const { t } = useTranslation();
  const { job } = item;
  const later = jobs.slice(jobs.indexOf(item) + 1);
  if (item.stale_atoms && !item.message) return <p className="muted">{t("dialogue.stale")}</p>;
  return (
    <>
      {job.report ? (
        <RevisionReport
          id={job.report}
          owner={owner}
          // the other checks of this talk, to compare with
          others={jobs.flatMap((one) =>
            one.job.report && one.created_at ? [{ id: one.job.report, created: one.created_at }] : [],
          )}
          onDeleted={refresh}
          renderResearch={({ report, topic, claim }) => (
            <ResearchFinding
              key={report + topic}
              thread={thread}
              claim={claim}
              finding={{ report, topic }}
              onStart={refresh}
            />
          )}
        />
      ) : (
        <Result
          row={row}
          job={job}
          thread={thread}
          message={item.message}
          research={item.research}
          asked={later.some((other) => other.again?.includes(job.id) && !dropped(other.job))}
          refresh={refresh}
          onEdit={onEdit}
        />
      )}
      {/* the answer stays: a person often edits a note because of it */}
      {item.stale_atoms && ANSWERED.includes(job.state) && (
        <p className="muted">{t("dialogue.stale_after")}</p>
      )}
    </>
  );
}
