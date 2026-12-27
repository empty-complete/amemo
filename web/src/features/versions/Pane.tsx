// The right side of the screen «Версии»: the chosen dot, what it differs in from the version it is compared with
// (the service compares and gives readable values; here only words are marked), and at most two actions that the
// service allows at this dot. Merging is a step in the same pane; sending opens the publish dialog.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type KeyboardEvent, type RefObject, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import {
  refreshVersions,
  type VersionActionResult,
  type VersionGraph,
  type VersionNode,
  type VersionUndo,
  versionsApi,
  versionsQ,
} from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { arriveOwn } from "../record/arrival";
import { RecordText } from "../record/RecordText";
import { DiffFields } from "../review/DiffFields";
import { type FieldChange, fieldDiff, fromServiceChanges } from "../review/diff";
import { OutgoingFields } from "../team/Outgoing";
import { afterOwnSaves, landOwnSaves } from "../write/afterOwnSaves";
import { useSubmit } from "../write/useSubmit";
import { Exposure, needsExposure } from "./Exposure";
import { legacyN } from "./legacy";
import { MergeStep } from "./MergeStep";
import { SendVersion } from "./SendVersion";
import { Who } from "./Who";
import { lineName, nodeName, shortDate, versionError } from "./words";

type View = components["schemas"]["RecordView"];
type Can = VersionNode["can"][number];

/** What the chosen dot can be compared with: my current one, the revision before, the shared one, the other heads. */
export function againstOptions(graph: VersionGraph, node: VersionNode) {
  const own = graph.versions.find((l) => l.kind === "own");
  const out: { key: string; id: string; line?: string }[] = [];
  if (own && own.head !== node.id) out.push({ key: "mine", id: own.head });
  const before = node.parents[0];
  if (before && !out.some((o) => o.id === before)) out.push({ key: "before", id: before });
  const shared = graph.nodes.find((n) => n.shared && n.id !== node.id);
  if (shared && !out.some((o) => o.id === shared.id)) out.push({ key: "shared", id: shared.id });
  // a cloud version that is no longer here (no record, gone) is not offered; branch lines stay
  const here = (l: (typeof graph.versions)[number]) =>
    !(l.kind === "cloud" && (!l.ref || l.state === "gone"));
  for (const l of graph.versions)
    if (l.kind !== "own" && here(l) && l.head !== node.id && !out.some((o) => o.id === l.head))
      out.push({ key: `head:${l.id}`, id: l.head, line: l.id });
  return out;
}

export function Pane({
  recordRef,
  view,
  graph,
  node,
  legacy,
  narrow,
  headingRef,
  initialStep,
  base,
  onBack,
  onMoved,
}: {
  recordRef: string;
  view: View;
  graph: VersionGraph;
  node: VersionNode;
  legacy: boolean;
  narrow: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  initialStep?: "merge";
  /** The merge step opened from the send window compares from the taken text. */
  base?: "taken";
  onBack: () => void;
  /** An action was done: its sentence, its undo, and the dot it made (the new current one) to choose. */
  onMoved: (done?: { text: string; undo?: VersionUndo; id?: string }) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const submit = useSubmit();
  const line = graph.versions.find((l) => l.id === node.line);
  const own = graph.versions.find((l) => l.kind === "own");
  const cloud = graph.versions.find((l) => l.kind === "cloud");
  const options = againstOptions(graph, node);
  const [against, setAgainst] = useState(options[0]?.key ?? "");
  const pick = options.find((o) => o.key === against) ?? options[0];
  const [step, setStep] = useState<null | { kind: "merge" } | { kind: "proposal"; item: string }>(
    initialStep === "merge" ? { kind: "merge" } : null,
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);

  // the service compares; the old history (legacy) compares the two texts here
  const cmp = useQuery({
    ...versionsQ.compare(recordRef, pick?.id ?? "", node.id),
    enabled: !legacy && !!pick && node.has_text,
  });
  const nFrom = pick ? legacyN(pick.id) : null;
  const nTo = legacyN(node.id);
  const a = useQuery({ ...q.recordAt(view.ref, nFrom ?? 1), enabled: legacy && nFrom != null });
  const b = useQuery({ ...q.recordAt(view.ref, nTo ?? 1), enabled: legacy && nTo != null });
  const changes: FieldChange[] | undefined = legacy
    ? a.data && b.data
      ? fieldDiff(a.data.payload as Record<string, unknown>, b.data.payload as Record<string, unknown>)
      : undefined
    : cmp.data
      ? cmp.data.same
        ? []
        : fromServiceChanges(cmp.data.changes)
      : undefined;
  const loading = legacy ? a.isPending || b.isPending : cmp.isPending;
  const error = legacy ? (a.error ?? b.error) : cmp.error;

  const name = nodeName(t, node, line);
  // a branch belongs to the cloud line of its crystal (with two cloud crystals, not the first one)
  const cloudOf = (l = line) =>
    l?.kind === "cloud"
      ? l
      : l?.kind === "branch"
        ? (graph.versions.find((x) => x.kind === "cloud" && x.crystal?.id === l.crystal?.id) ?? l)
        : cloud;
  const ownRef = own?.ref ?? recordRef;
  const proposalRef = (line?.kind !== "own" ? line?.ref : null) ?? cloudOf()?.ref ?? recordRef;
  // my version goes to the crystal of the other version of the record
  const otherCrystal = view.versions?.other?.crystal?.id;
  const sendTo =
    (otherCrystal
      ? graph.versions.find((x) => x.kind === "cloud" && x.crystal?.id === otherCrystal)
      : null) ?? cloud;
  const offline = (line?.kind === "branch" ? line : cloudOf())?.connection === "offline";

  const done = (r: VersionActionResult, text: string, undo?: VersionUndo) => {
    refreshVersions(qc, ownRef);
    const mine = r.changeset_id ? { changeset: r.changeset_id } : r.answer ? { answer: r.answer } : undefined;
    onMoved({ text, undo: undo ?? mine, id: r.revision_id ?? undefined });
  };
  const act = async (run: () => Promise<VersionActionResult>, text: string, undo?: VersionUndo) => {
    setBusy(true);
    setFailure("");
    try {
      done(await run(), text, undo);
    } catch (e) {
      setFailure(versionError(e, t));
      refreshVersions(qc, ownRef);
    } finally {
      setBusy(false);
    }
  };
  // «Вернуть»: an older accepted revision of a cloud record becomes its current one (submit with restore_revision)
  const restore = () => {
    const ref = line?.ref;
    if (!ref) return;
    setBusy(true);
    setFailure("");
    void Promise.all([afterOwnSaves(qc, ref), qc.fetchQuery(q.recordAt(ref, node.n))])
      .then(([cur, old]) =>
        submit(
          {
            proposals: [
              {
                target: cur.target,
                payload: old.payload as never,
                record_id: ref.replace(/^(atm|ent):/, ""),
                base_revision: cur.revision,
                restore_revision: node.n,
              },
            ],
            reason: t("record.restored", { n: node.n }),
          },
          {
            label: ref,
            what: t("record.restored", { n: node.n }),
            kind: "revert",
            about: [],
            onDone: () => {
              refreshVersions(qc, ref);
              onMoved({ text: t("versions.done.restore") });
            },
            onIssues: (_, message) => setFailure(message),
          },
        ),
      )
      .catch((e) => setFailure(versionError(e, t)))
      .finally(() => setBusy(false));
  };
  const take = () => {
    const n = legacyN(node.id);
    if (legacy && n != null) {
      // the old history: «Взять эту» is the restore of a revision, a new revision with the undo window
      setBusy(true);
      void Promise.all([afterOwnSaves(qc, view.ref), qc.fetchQuery(q.recordAt(view.ref, n))])
        .then(([cur, old]) =>
          submit(
            {
              proposals: [
                {
                  target: cur.target,
                  payload: old.payload as never,
                  record_id: view.ref.replace(/^(atm|ent):/, ""),
                  base_revision: cur.revision,
                  restore_revision: n,
                },
              ],
              reason: t("record.restored", { n }),
            },
            {
              label: view.ref,
              what: t("record.restored", { n }),
              kind: "revert",
              about: [],
              onDone: () => onMoved({ text: t("versions.done.take") }),
              onIssues: (_, message) => setFailure(message),
            },
          ),
        )
        .catch((e) => setFailure(versionError(e, t)))
        .finally(() => setBusy(false));
      return;
    }
    if (!own) return;
    void act(async () => {
      let head = own.head;
      // my save that waited has just made another head: the taken text goes over that one
      if (await landOwnSaves(ownRef)) {
        const now = await qc.fetchQuery({ ...versionsQ.graph(ownRef), staleTime: 0 });
        head = now.versions.find((l) => l.kind === "own")?.head ?? head;
      }
      return versionsApi.take(ownRef, node.id, head);
    }, t("versions.done.take"));
  };
  const fromCloud = line?.kind !== "own";
  // the exposure of the crystal of the chosen dot; the opened record's only as a fallback (an own record)
  const exposes = line?.exposes ?? view.versions?.exposes;
  const [asked, setAsked] = useState<"take" | "own">("take");
  const keepOwn = () => {
    setBusy(true);
    void versionsApi
      .own(line?.ref ?? recordRef, node.id)
      .then((made) => {
        refreshVersions(qc, made.ref);
        // its page opens with the editor, and says there what the record became
        arriveOwn(
          made.ref,
          [
            made.kind_changed ? t("version.own_note") : "",
            made.status === "needs_review" ? t("version.own_review") : "",
          ]
            .filter(Boolean)
            .join(" "),
        );
        navigate({ to: "/atom/$ref", params: { ref: made.ref }, search: {} as never });
      })
      .catch((e) => setFailure(versionError(e, t)))
      .finally(() => setBusy(false));
  };
  const run = (c: Can) => {
    switch (c) {
      case "take":
        if (fromCloud && needsExposure(exposes)) {
          setAsked("take");
          setAsking(true);
        } else take();
        return;
      case "merge":
        // at a suggestion: somebody wrote in the crystal after it began, its own merge is looked at
        setStep(node.proposal ? { kind: "proposal", item: node.proposal } : { kind: "merge" });
        return;
      case "own":
        if (needsExposure(exposes)) {
          setAsked("own");
          setAsking(true);
        } else keepOwn();
        return;
      case "send":
        setSending(true);
        return;
      case "restore":
        restore();
        return;
      case "accept":
        if (node.proposal) setStep({ kind: "proposal", item: node.proposal });
        return;
      case "branch":
      case "withdraw":
        if (node.proposal) {
          const item = node.proposal;
          void act(
            () => versionsApi.answer(proposalRef, item, c),
            t(`versions.done.${c}`),
            c === "branch" ? { declined: { ref: proposalRef, item } } : undefined,
          );
        }
        return;
    }
  };
  const needsNet = (c: Can) =>
    ["send", "accept", "branch", "withdraw", "restore"].includes(c) || (c === "merge" && !!node.proposal);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && !step) {
      e.preventDefault();
      onBack();
    }
  };

  const heading = (
    <h2 ref={headingRef} tabIndex={-1} className="vpane__h">
      {name} · <Who who={node.who} />, {shortDate(node.at, lang, true)}
      {node.sign && (
        <span className="vpane__sign">
          {" · "}
          {t(`versions.sign.${node.sign.state}`, {
            date: node.sign.date ? shortDate(node.sign.date, lang, true) : "",
          })}
        </span>
      )}
    </h2>
  );

  return (
    <section className="vpane__in" aria-label={name} onKeyDown={onKey}>
      {narrow && (
        <button type="button" className="linkbtn vpane__back" onClick={onBack}>
          <Icon name="back" size={14} />
          {t("versions.to_list")}
        </button>
      )}
      {step ? (
        <MergeStep
          aim={
            step.kind === "merge"
              ? { kind: "merge", recordRef: ownRef, other: node.id, otherName: lineName(t, line), base }
              : { kind: "proposal", recordRef: proposalRef, item: step.item, otherName: lineName(t, line) }
          }
          crystal={cloudOf()?.crystal?.name ?? ""}
          onCancel={() => setStep(null)}
          onDone={(r, what) => {
            setStep(null);
            const accepted = what !== "merge" && r.changeset_id ? { accepted: r.changeset_id } : undefined;
            done(r, t(`versions.done.${what}`), accepted);
          }}
        />
      ) : (
        <>
          {heading}
          {node.has_text && line?.kind !== "branch" && (
            <WholeText recordRef={line?.ref ?? ownRef} n={node.n} open={!pick} />
          )}
          {!node.has_text ? (
            <p className="muted">{t("versions.no_text")}</p>
          ) : !pick ? (
            <p className="muted">{t("versions.is_current")}</p>
          ) : (
            <>
              <div className="vpane__with">
                <span className="vpane__key" aria-hidden="true">
                  {t("versions.compare_with")}
                </span>
                <Select label={t("versions.compare_with")} look="pill" value={pick.key} onChange={setAgainst}>
                  {options.map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.line
                        ? t("versions.against.head", {
                            line: lineName(
                              t,
                              graph.versions.find((l) => l.id === o.line),
                            ),
                          })
                        : t(`versions.against.${o.key}`)}
                    </option>
                  ))}
                </Select>
              </div>
              {loading ? (
                <RegionState state="loading" />
              ) : error || !changes ? (
                <RegionState
                  state="error"
                  message={versionError(error, t)}
                  retry={() => {
                    void cmp.refetch();
                    void a.refetch();
                    void b.refetch();
                  }}
                />
              ) : changes.length ? (
                <DiffFields changes={changes} />
              ) : (
                <p className="muted">{t("versions.same")}</p>
              )}
              <span role="status" className="sr-only">
                {changes ? t("versions.differences", { count: changes.length }) : ""}
              </span>
            </>
          )}
          {asking ? (
            <Exposure
              exposes={exposes}
              crystal={line?.crystal?.name ?? cloudOf()?.crystal?.name ?? ""}
              busy={busy}
              onCancel={() => setAsking(false)}
              onOk={() => {
                setAsking(false);
                if (asked === "own") keepOwn();
                else take();
              }}
            />
          ) : (
            node.can.length > 0 && (
              <div className="vpane__acts">
                {/* the two main actions, then «Вернуть» as a third ghost button whenever the service offers it */}
                {[
                  ...node.can.filter((c) => c !== "restore").slice(0, 2),
                  ...node.can.filter((c) => c === "restore"),
                ].map((c, i) => (
                  <Button
                    key={c}
                    size="sm"
                    variant={i === 0 ? "secondary" : "ghost"}
                    isPending={busy && i === 0}
                    isDisabled={busy || (offline && needsNet(c))}
                    onPress={() => run(c)}
                  >
                    {t(`versions.act.${c}`)}
                  </Button>
                ))}
              </div>
            )
          )}
          {offline && node.can.some(needsNet) && (
            <p className="muted vpane__note">{t("versions.error.needs_connection")}</p>
          )}
          {line?.can.includes("different") && line.state === "unknown" && node.current && (
            <div className="vpane__acts">
              <Button
                size="sm"
                variant="ghost"
                isDisabled={busy}
                onPress={() =>
                  line.crystal &&
                  void act(
                    () => versionsApi.different(ownRef, line.crystal?.id ?? ""),
                    t("versions.done.different"),
                  )
                }
              >
                {t("versions.act.different")}
              </Button>
            </div>
          )}
        </>
      )}
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      {sending && sendTo?.crystal && (
        <SendVersion
          recordRef={ownRef}
          crystal={sendTo.crystal}
          // the head of my line as the graph reads it now: after an edit elsewhere the dot of the pane is old
          head={own?.head ?? node.id}
          onClose={() => setSending(false)}
          // places both changed: the merge step with the cloud head, then sending
          onMerge={() =>
            navigate({
              to: "/atom/$ref",
              params: { ref: recordRef },
              search: { view: "versions", at: sendTo.head, step: "merge", base: "taken" } as never,
            })
          }
          onDone={(text) => onMoved({ text })}
        />
      )}
    </section>
  );
}

/** The whole text of the dot, read on demand: a quoted revision can be read as it was, drawn as on the record page. */
export function WholeText({ recordRef, n, open }: { recordRef: string; n: number; open: boolean }) {
  const { t } = useTranslation();
  const [shown, setShown] = useState(open);
  const at = useQuery({ ...q.recordAt(recordRef, n), enabled: shown });
  const payload = (at.data?.payload ?? {}) as Record<string, unknown>;
  // the text is drawn, not listed: every field but the text stands with its name around it
  const { label, summary_plain, body, description, ...rest } = payload;
  return (
    <Fold summary={t("versions.whole")} defaultOpen={open} onOpenChange={(o) => o && setShown(true)}>
      {at.isPending ? (
        <RegionState state="loading" />
      ) : at.isError ? (
        <RegionState state="error" message={versionError(at.error, t)} retry={() => at.refetch()} />
      ) : (
        <div className="vwhole">
          <OutgoingFields body={{ label, summary_plain }} />
          <RecordText payload={payload} pictures={{ id: recordRef, kept: true }} />
          <OutgoingFields body={rest} />
        </div>
      )}
    </Fold>
  );
}
