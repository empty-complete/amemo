import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { issueText } from "../../api/issues";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { kindChoice } from "../records/kindChoice";
import { kindLabel } from "../records/RecordList";
import "./kind.css";
import { Fold } from "../../ui/Fold";
import { Select } from "../../ui/Select";
import { useKindVocab } from "../crystals/kindVocab";
import { landOwnSaves, readRecord } from "../write/afterOwnSaves";

type S = components["schemas"];
type KindState = S["KindState"];
type Proposal = S["EnrichProposal"];

const KNOWN = new Set([
  "forbidden",
  "read_only",
  "stale_revision",
  "template_unmet",
  "atom_inactive",
  "proposal_closed",
]);

/** A title the keeper proposed (enrichment op clarify with field label): only the owner accepts or declines it. */
export const isTitleProposal = (p: Proposal) =>
  p.op === "clarify" && (p.body as { field?: unknown }).field === "label";

export const kindQuery = (ref: string) => ({
  queryKey: ["kind", ref],
  queryFn: async () => data(await api.GET("/records/{ref}/kind", { params: { path: { ref } } })),
});

export const proposalsQuery = (ref: string, enabled: boolean) => ({
  queryKey: ["enrichment", ref],
  queryFn: async () =>
    data(await api.GET("/enrichment/proposals", { params: { query: { atom: ref } } })).items,
  enabled,
});

/** «Kind» on the record card (spec «Периодическая таблица»): whether the owner pinned the kind, the owner's
 * change and pin, the history of kind changes and the machine suggestions about this atom with their outcome. The
 * kind itself stands in the properties at the top, not here a second time. Machine batches are applied only by the
 * runner after independent review; here the owner may only withdraw a pending one. blocked: no change now, as with the
 * pencil of the page. */
export function KindWidget({ recordRef, blocked }: { recordRef: string; blocked?: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const state = useQuery(kindQuery(recordRef));
  const vocab = useKindVocab(useQuery(q.record(recordRef)).data?.crystal?.id);
  const owner = !!state.data?.can_change;
  const suggestions = useQuery(proposalsQuery(recordRef, owner));
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  if (!state.data) return null;
  const s = state.data;
  const label = (code: string) => kindLabel(vocab.data, code, lang);
  const fail = (err: unknown) =>
    err instanceof ApiError && err.code && KNOWN.has(err.code)
      ? t(`kind.err.${err.code}`)
      : errorText(err, t("region.offline"));
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["kind", recordRef] });
    qc.invalidateQueries({ queryKey: ["enrichment", recordRef] });
    qc.invalidateQueries({ queryKey: ["record", recordRef] });
  };
  const act = async (run: () => Promise<unknown>) => {
    setError("");
    try {
      await run();
      refresh();
    } catch (e) {
      setError(fail(e));
    }
  };
  const pin = () =>
    act(async () =>
      data(await api.POST("/records/{ref}/kind/pin", { params: { path: { ref: recordRef } }, body: {} })),
    );
  const unpin = () =>
    act(async () =>
      data(await api.POST("/records/{ref}/kind/unpin", { params: { path: { ref: recordRef } }, body: {} })),
    );
  const withdraw = (p: Proposal) =>
    act(async () =>
      data(
        await api.POST("/enrichment/proposals/{id}/withdraw", { params: { path: { id: p.id } }, body: {} }),
      ),
    );
  // a pending proposed title waits under the record's title (TitleProposal); decided ones stay in this history
  const items = (suggestions.data ?? []).filter((p) => !(p.state === "pending" && isTitleProposal(p)));
  if (!owner && !s.pin && !s.history.length) return null;
  return (
    <section className="widget" aria-label={t("kind.title")}>
      {s.pin && <p className="kind__now muted">{t("kind.pinned")}</p>}
      {owner && (
        <div className="kind__actions">
          <Button size="sm" variant="secondary" isDisabled={blocked} onPress={() => setOpen(true)}>
            {t("kind.change")}
          </Button>
          {s.pin ? (
            <Button size="sm" variant="ghost" isDisabled={blocked} onPress={unpin}>
              {t("kind.unpin")}
            </Button>
          ) : (
            <Button size="sm" variant="ghost" isDisabled={blocked} onPress={pin}>
              {t("kind.pin")}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="kind__error">
          {error}
        </p>
      )}
      {s.history.length > 0 && (
        <Fold className="kind__history" summary={t("kind.history")}>
          <ol aria-label={t("kind.history")}>
            {s.history.map((e) => (
              <li key={`${e.at}-${e.action}`}>
                {t(`kind.event.${e.action}`, { before: label(e.before), after: label(e.after) })}{" "}
                <span className="muted">
                  {e.agent.startsWith("person:") ? t("kind.by_owner") : t("kind.by_agents")} ·{" "}
                  {formatDate(e.at, lang)}
                </span>
                {e.reason && <q className="kind__reason">{e.reason}</q>}
              </li>
            ))}
          </ol>
        </Fold>
      )}
      {owner && items.length > 0 && (
        <div className="kind__suggestions">
          <h3>{t("kind.suggestions")}</h3>
          <ul aria-label={t("kind.suggestions")}>
            {items.map((p) => (
              <Suggestion key={p.id} p={p} label={label} onWithdraw={() => withdraw(p)} />
            ))}
          </ul>
        </div>
      )}
      {open && (
        <ChangeKind
          state={s}
          kinds={(vocab.data ?? []).map((v) => v.code)}
          label={(c) => kindChoice(vocab.data, c, lang)}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            refresh();
          }}
          fail={fail}
        />
      )}
    </section>
  );
}

function Suggestion({
  p,
  label,
  onWithdraw,
}: {
  p: Proposal;
  label: (c: string) => string;
  onWithdraw: () => void;
}) {
  const { t } = useTranslation();
  const body = p.body as {
    items?: { atom: string; kind: string; before: string }[];
    parts?: { quote: string }[];
    name?: string;
    variants?: string[];
  };
  const chosen = (p.result as { label?: string } | null)?.label;
  const what = isTitleProposal(p)
    ? t("kind.op.title", { title: chosen ?? (body.variants ?? []).join(" / ") })
    : p.op === "clarify"
      ? t("kind.op.clarify")
      : p.op === "classify"
        ? t("kind.op.classify", {
            kinds: (body.items ?? []).map((i) => `${label(i.before)} → ${label(i.kind)}`).join(", "),
          })
        : p.op === "split"
          ? t("kind.op.split", { count: body.parts?.length ?? 0 })
          : t("kind.op.group", { name: body.name ?? "" });
  const reason = p.pending_reason
    ? t(`kind.why.${p.pending_reason}`, { defaultValue: p.pending_reason })
    : "";
  return (
    <li>
      <span>{what}</span>{" "}
      <span className={`kind__state kind__state--${p.state}`}>{t(`kind.state.${p.state}`)}</span>
      {reason && <span className="muted"> · {reason}</span>}
      {p.review?.reviewer_model && (
        <span className="muted">
          {" "}
          · {t("kind.checked_by", { proposer: p.proposer_model ?? "?", reviewer: p.review.reviewer_model })}
        </span>
      )}
      {p.state === "pending" && (
        <Button size="sm" variant="ghost" onPress={onWithdraw}>
          {t("kind.withdraw")}
        </Button>
      )}
    </li>
  );
}

function ChangeKind({
  state,
  kinds,
  label,
  onClose,
  onDone,
  fail,
}: {
  state: KindState;
  kinds: string[];
  label: (c: string) => string;
  onClose: () => void;
  onDone: () => void;
  fail: (e: unknown) => string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [kind, setKind] = useState(state.kind);
  const [error, setError] = useState("");
  const [issues, setIssues] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setError("");
    setIssues([]);
    setBusy(true);
    try {
      // a save of one's own that waited has just made a revision: the kind goes over that one
      const landed = await landOwnSaves(state.ref);
      const revision = landed ? (await readRecord(qc, state.ref)).revision : state.revision;
      data(
        await api.PUT("/records/{ref}/kind", {
          params: { path: { ref: state.ref } },
          body: { kind, revision },
        }),
      );
      onDone();
    } catch (e) {
      setError(fail(e));
      setIssues(e instanceof ApiError ? e.issues.map(issueText) : []);
    } finally {
      setBusy(false);
    }
  };
  const title = t("kind.change_title");
  return (
    <ModalOverlay isOpen onOpenChange={(o) => !o && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal kind-modal">
        <Dialog className="modal__in" aria-label={title}>
          <Heading slot="title">{title}</Heading>
          <p className="muted">{t("kind.change_keeps")}</p>
          <div className="kind__field">
            <span aria-hidden="true">{t("kind.field")}</span>
            <Select label={t("kind.field")} value={kind} onChange={(v) => setKind(v)}>
              {kinds.map((c) => (
                <option key={c} value={c}>
                  {label(c)}
                </option>
              ))}
            </Select>
          </div>
          {error && (
            <div role="alert" className="kind__error">
              <p>{error}</p>
              {issues.length > 0 && (
                <ul>
                  {issues.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="editor__foot">
            <Button className="pillbtn" variant="ghost" onPress={onClose}>
              {t("kind.cancel")}
            </Button>
            <Button className="pillbtn" isDisabled={busy || kind === state.kind} onPress={save}>
              {t("kind.save")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
