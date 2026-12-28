import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { formatSize } from "../../ui/format";
import { enqueue, failed, remark } from "../write/submitQueue";
import { jobUndo } from "./jobUndo";
import { askRowsAgain } from "./useDocuments";

export type CareLine = components["schemas"]["CareLine"];
export type CareJob = components["schemas"]["CareJob"];
export type Offer = NonNullable<CareJob["result"]["offers"]>[number];
type Work = () => Promise<components["schemas"]["DocJob"]>;

export const look = async () => data(await api.POST("/documents/care/look"));

/** Only poll the counters while jobs run. A completed step refreshes rows and care together. */
export function useCare(enabled: boolean) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const [offers, setOffers] = useState<Offer[]>([]);
  const [pending, setPending] = useState<string[]>([]);
  const [looked, setLooked] = useState(false);
  const [finding, setFinding] = useState<{ found: number; total: number }>();
  const [watch, setWatch] = useState<string[]>([]);
  const view = useQuery({
    queryKey: ["documents", "care"],
    queryFn: async () => data(await api.GET("/documents/care")),
    enabled,
  });
  const start = useMutation({
    mutationFn: (work: Work) => work(),
    onSuccess: (job) => {
      setWatch((ids) => [...new Set([...ids, job.id])]);
      void client.invalidateQueries({ queryKey: ["care-jobs"] });
    },
    onError: (e) => {
      failed(errorText(e, t("region.offline")));
      void view.refetch();
    },
  });
  const checked = useRef(false);
  const { mutate } = start;
  useEffect(() => {
    if (!enabled || !view.data) return;
    if (view.data.due && !checked.current) {
      checked.current = true;
      mutate(look);
    }
    const ids = view.data.jobs.filter((job) => job.state === "running").map((job) => job.id);
    if (ids.length) setWatch((old) => [...new Set([...old, ...ids])]);
    const search = view.data.jobs.find((job) => job.kind === "care_find" && job.state === "done");
    if (search) {
      setLooked(true);
      setOffers(search.result.offers ?? []);
    }
  }, [enabled, view.data, mutate]);
  const status = useQuery({
    queryKey: ["care-jobs", ...watch],
    queryFn: async () => data(await api.GET("/documents/care/jobs")),
    enabled: enabled && watch.length > 0,
    refetchInterval: 1000,
    gcTime: 0,
  });
  const told = useRef(new Set<string>());
  useEffect(() => {
    if (!status.data || !watch.length) return;
    const running = status.data.jobs.filter((job) => job.state === "running").map((job) => job.id);
    if (watch.every((id) => running.includes(id))) return;
    for (const job of status.data.jobs) {
      if (!watch.includes(job.id) || running.includes(job.id) || told.current.has(job.id)) continue;
      told.current.add(job.id);
      if (job.state === "stopped") remark(t("docs.care.stopped"));
      else if (job.state === "failed" || job.failed) failed(t("error.partly"));
      else if (job.kind === "care_find") {
        const { found = 0, left = 0, bound = 0, offers = [] } = job.result;
        setLooked(true);
        setOffers(offers);
        if (found && left) setFinding({ found, total: found + left });
        else if (!offers.length && (found || bound)) {
          const text = bound ? t("docs.care.bound", { count: bound }) : t("docs.care.found");
          jobUndo(job.id, text, t, client);
        }
      } else if (job.kind === "care_keep" && job.done) jobUndo(job.id, t("docs.page.kept"), t, client);
      else if (job.kind === "care_cards" && job.done)
        jobUndo(job.id, t("docs.care.made", { count: job.done }), t, client);
      else if (job.kind === "care_scans") remark(t("docs.care.read", { count: job.done }));
      else if (job.kind === "care_extra")
        remark(t("docs.care.freed", { size: formatSize(job.result.bytes, i18n.language) }));
    }
    setWatch(running);
    void askRowsAgain(client);
  }, [status.data, watch, client, t, i18n.language]);
  useEffect(() => {
    if (!finding) return;
    const timer = setTimeout(() => setFinding(undefined), 2000);
    return () => clearTimeout(timer);
  }, [finding]);
  const decline = useMutation({
    mutationFn: async (id: string) => data(await api.POST("/documents/find/apply", { body: { no: [id] } })),
    onSuccess: (_, id) => {
      setOffers((all) => all.filter((o) => o.id !== id));
      void askRowsAgain(client);
    },
    onError: (e) => failed(errorText(e, t("region.offline"))),
  });
  const accept = (id: string) => {
    const text = t("docs.care.found");
    const release = () => setPending((all) => all.filter((key) => key !== id));
    setPending((all) => [...all, id]);
    enqueue({
      label: text,
      what: text,
      toast: text,
      button: t("write.undo"),
      kind: "",
      about: [],
      body: { proposals: [], links: [] },
      run: async (keepalive) => {
        data(await api.POST("/documents/find/apply", { body: { ids: [id] }, keepalive }));
        setOffers((all) => all.filter((o) => o.id !== id));
        await askRowsAgain(client);
        release();
      },
      onUndo: release,
      onIssues: release,
    });
  };
  const jobs = (status.data ?? view.data)?.jobs ?? [];
  return {
    view,
    jobs: jobs.filter((j) => j.state === "running"),
    start: mutate,
    busy: start.isPending,
    stop: (id: string) =>
      mutate(async () => data(await api.POST("/documents/jobs/{id}/stop", { params: { path: { id } } }))),
    offer: offers.find((o) => !pending.includes(o.id)),
    pending: pending.length,
    accept,
    decline: decline.mutate,
    looked,
    finding,
    dismiss: () => setFinding(undefined),
  };
}
