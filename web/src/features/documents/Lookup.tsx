// «В сети» (lit-28; spec 5.6): before the press a line per recipient says what leaves the computer, then one button
// «Искать». Nothing goes out before it. One card: one sure match is a ready reference line with «Верно» and «Не то»,
// otherwise up to three candidates and none is chosen. A set: a job with a count and «Стоп» in this window (the job
// bar opens it again by the job's id after a close or a restart), then one row with a tick per card, sure matches
// ticked, and one «Принять». A press outside does not close a running set or its answers. An answer never overwrites a field of a person:
// the service makes it a proposal of the card.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { type ReactNode, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { Icon } from "../../ui/icons";
import "./i18n/load";
import "./lookup.css";

type Result = components["schemas"]["LookupResult"];
type Results = components["schemas"]["LookupResults"];
type Plan = components["schemas"]["LookupPlan"];
type Recipient = Plan["recipients"][number];
type Pick = { card: string; candidate: number };

/** The line that names what leaves the computer: one card — its recipient; a set — the count per recipient. */
export function recipientLine(t: TFunction, r: Recipient, one: boolean): string {
  return one ? t(`docs.lookup.${r.to}`) : t(`docs.lookup.many_${r.to}`, { count: r.count });
}

function stateText(t: TFunction, err: unknown, r?: Result): string {
  if (r && r.state !== "found") return t(`docs.lookup.${r.state === "offline" ? "offline" : r.state}`);
  if (err instanceof ApiError && err.code === "lookup_busy") return t("docs.lookup.busy");
  if (err instanceof ApiError && err.code && err.code !== "lookup_offline") return err.title;
  return t("docs.lookup.offline");
}

/** Ticks a set starts with: the sure match of each card. */
function sure(results: Result[]): Pick[] {
  return results.flatMap((r) => {
    const i = r.candidates.findIndex((c) => c.sure);
    return i >= 0 ? [{ card: r.card, candidate: i }] : [];
  });
}

export function Lookup({
  cards,
  job: started,
  onClose,
}: {
  cards: string[];
  job?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const one = new Set(cards).size === 1;
  const [job, setJob] = useState<string | null>(started ?? null);
  const [picks, setPicks] = useState<Pick[] | null>(null);
  // cards of a set that are gone or whose write was refused: the window stays and names them (documents-pages-7)
  const [refused, setRefused] = useState<string[]>([]);
  const plan = useQuery({
    queryKey: ["lookup-plan", cards],
    queryFn: async () => data(await api.POST("/documents/lookup", { body: { cards } })) as Plan,
    enabled: job === null,
    // the line names what leaves: always asked anew, never an old answer of a card edited since
    staleTime: 0,
    gcTime: 0,
  });
  const search = useMutation({
    mutationFn: async () =>
      data(await api.POST("/documents/lookup", { body: { cards, search: true } })) as Results,
    onSuccess: (r) => {
      setJob(r.job.id);
      client.setQueryData(["lookup", r.job.id], r);
      void client.invalidateQueries({ queryKey: ["doc-jobs"] });
    },
  });
  const results = useQuery({
    queryKey: ["lookup", job],
    queryFn: async () => data(await api.POST("/documents/lookup", { body: { job: job ?? "" } })) as Results,
    enabled: job !== null,
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: (q) => (q.state.data?.job.state === "running" ? 1000 : false),
  });
  const stop = useMutation({
    mutationFn: async () =>
      data(await api.POST("/documents/jobs/{id}/stop", { params: { path: { id: job ?? "" } } })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["lookup", job] });
      void client.invalidateQueries({ queryKey: ["doc-jobs"] });
    },
  });
  const accept = useMutation({
    mutationFn: async (chosen: Pick[]) =>
      data(
        await api.POST("/documents/lookup/apply", {
          body: { job: job ?? "", picks: chosen, shown: results.data?.results.length ?? 0 },
        }),
      ),
    onSuccess: (r) => {
      // the open card reads its fields from ["record"] and its proposals from ["card-proposals"] (documents-pages-4);
      // an accepted set leaves the bar (documents-lookup-1)
      for (const key of [["documents"], ["document-card"], ["record"], ["card-proposals"], ["doc-jobs"]])
        void client.invalidateQueries({ queryKey: key });
      if (r.refused.length) {
        setRefused(r.refused);
        setPicks([]);
        void client.invalidateQueries({ queryKey: ["lookup", job] });
      } else {
        // the answers of this set are dealt with: opened again from the bar it is read anew, never from here
        onClose();
        client.removeQueries({ queryKey: ["lookup", job] });
      }
    },
  });
  // a set stopped by «Стоп» or a restart goes on from its window (documents-pages-3); what leaves was named at «Искать»
  const resume = useMutation({
    mutationFn: async () =>
      data(await api.POST("/documents/jobs/{id}/continue", { params: { path: { id: job ?? "" } } })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["lookup", job] });
      void client.invalidateQueries({ queryKey: ["doc-jobs"] });
    },
  });
  const got = results.data;
  const running = got?.job.state === "running";
  const list = got?.results ?? [];
  const chosen = picks ?? (running ? [] : sure(list));
  const toggle = (card: string, candidate: number, on: boolean) =>
    setPicks([...chosen.filter((p) => p.card !== card), ...(on ? [{ card, candidate }] : [])]);
  const lines = plan.data?.recipients ?? [];
  const failure = search.error ?? plan.error ?? results.error ?? accept.error ?? stop.error ?? resume.error;
  const single = one && list.length === 1 ? (list[0] ?? null) : null;
  const first = single?.candidates[0];
  const sureOne = single?.state === "found" && single.candidates.length === 1 && first?.sure === true;

  let body: ReactNode;
  if (!job) {
    body = (
      <>
        {lines.map((r) => (
          <p key={r.to} className="lookup__line">
            {recipientLine(t, r, one)}
          </p>
        ))}
        {plan.isSuccess && !lines.length && <p className="lookup__line">{t("docs.lookup.nothing")}</p>}
      </>
    );
  } else if (single) {
    const r = single;
    const hit = sureOne ? first : null;
    body =
      r.state !== "found" ? (
        <p className="lookup__line" role="status">
          {stateText(t, null, r)}
        </p>
      ) : hit ? (
        <Row line={hit.line} retracted={hit.retracted !== undefined} container={hit.as === "container"} />
      ) : (
        <ul className="lookup__list">
          {r.candidates.map((c, i) => (
            <li key={c.csl.DOI ? String(c.csl.DOI) : c.line}>
              <Check
                checked={chosen.some((p) => p.card === r.card && p.candidate === i)}
                onChange={(on) => toggle(r.card, i, on)}
                label={c.line}
              >
                <Row line={c.line} retracted={c.retracted !== undefined} container={c.as === "container"} />
              </Check>
            </li>
          ))}
        </ul>
      );
  } else {
    body = (
      <>
        {running && got && (
          <p className="lookup__line" role="status">
            {t("docs.lookup.asked", { done: got.job.done + got.job.failed, total: got.job.total ?? 0 })}
          </p>
        )}
        <ul className="lookup__list">
          {list.map((r) => {
            // candidates come best first: a sure match is the first one
            const c = r.state === "found" ? r.candidates[0] : undefined;
            return (
              <li key={r.card}>
                {c ? (
                  <Check
                    checked={chosen.some((p) => p.card === r.card)}
                    onChange={(on) => toggle(r.card, 0, on)}
                    label={c.line}
                  >
                    <Row
                      line={c.line}
                      retracted={c.retracted !== undefined}
                      container={c.as === "container"}
                    />
                    {refused.includes(r.card) && (
                      <span className="lookup__miss"> · {t("docs.lookup.refused_mark")}</span>
                    )}
                  </Check>
                ) : (
                  <span className="lookup__miss">
                    {Object.values(r.label)[0] ?? ""} · {stateText(t, null, r)}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </>
    );
  }

  return (
    <ModalOverlay
      isOpen
      isDismissable={!job || !!single}
      onOpenChange={(open) => !open && onClose()}
      className="modal-overlay"
    >
      <Modal className="modal lookup">
        <Dialog className="modal__in" aria-label={t("docs.lookup.do.look")}>
          <Heading slot="title">{t("docs.lookup.do.look")}</Heading>
          {body}
          {refused.length > 0 && (
            <p className="lookup__error" role="status">
              {t("docs.lookup.refused", { count: refused.length })}
            </p>
          )}
          {failure && (
            <p className="lookup__error" role="alert">
              {stateText(t, failure)}
            </p>
          )}
          <div className="lookup__actions">
            {!job ? (
              <Button
                size="sm"
                isDisabled={!lines.length || plan.isFetching}
                isPending={search.isPending}
                onPress={() => search.mutate()}
              >
                <Icon name="search" />
                {t("docs.lookup.do.search")}
              </Button>
            ) : sureOne ? (
              <>
                <Button size="sm" variant="ghost" onPress={onClose}>
                  {t("docs.lookup.do.wrong")}
                </Button>
                <Button
                  size="sm"
                  isPending={accept.isPending}
                  onPress={() => accept.mutate([{ card: single.card, candidate: 0 }])}
                >
                  <Icon name="check" />
                  {t("docs.lookup.do.right")}
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="ghost" onPress={onClose}>
                  {t("window.close")}
                </Button>
                {running && (
                  <Button size="sm" variant="ghost" isPending={stop.isPending} onPress={() => stop.mutate()}>
                    <Icon name="pause" />
                    {t("docs.jobs.do.stop")}
                  </Button>
                )}
                {got?.job.state === "stopped" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    isPending={resume.isPending}
                    onPress={() => resume.mutate()}
                  >
                    <Icon name="refresh" />
                    {t("docs.jobs.do.continue")}
                  </Button>
                )}
                <Button
                  size="sm"
                  isDisabled={running || !chosen.length}
                  isPending={accept.isPending}
                  onPress={() => accept.mutate(chosen)}
                >
                  <Icon name="check" />
                  {t("docs.lookup.do.accept")}
                </Button>
              </>
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

function Row({ line, retracted, container }: { line: string; retracted: boolean; container?: boolean }) {
  const { t } = useTranslation();
  return (
    <span className="lookup__ref">
      {line}
      {retracted && <span className="lookup__retracted">{t("docs.card.retracted")}</span>}
      {container && <span className="lookup__miss">{t("docs.lookup.container")}</span>}
    </span>
  );
}
