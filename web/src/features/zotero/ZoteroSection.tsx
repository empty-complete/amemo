// The local settings answer independently of Zotero. Only an enabled manager is polled.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Group, Row } from "../settings/Row";
import { say } from "../write/submitQueue";
import { Collections } from "./Collections";
import { type Choice, SETTINGS, STATE, type View } from "./view";
import { lineOfCode, lineOfFailure } from "./ZoteroState";
import "./i18n/load";
import "./zotero.css";

const PASSING = ["closed", "silent", "forbidden"];
type Change = Choice | { enabled: boolean; whole?: boolean } | { notes: boolean };

export function ZoteroSection({ children }: { children?: ReactNode }) {
  const { t, i18n } = useTranslation();
  const [changed, setChanged] = useState(false);
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: SETTINGS,
    queryFn: async () => data(await api.GET("/zotero")),
    // while the reading runs, its count comes once a second
    refetchInterval: (query) => (query.state.data?.job?.state === "running" ? 1_000 : false),
  });
  const zotero = useQuery({
    queryKey: STATE,
    // check=1: the section is open and switched on; the service asks Zotero
    queryFn: async () => data(await api.GET("/zotero", { params: { query: { check: "1" } } })).zotero ?? null,
    enabled: !!view.data?.enabled,
    staleTime: 0,
    retry: false,
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      return !state || PASSING.includes(state) ? 5_000 : false;
    },
  });
  const set = async (fresh: View) => {
    // an answer about the settings that is still on its way is older than this one
    await qc.cancelQueries({ queryKey: SETTINGS });
    qc.setQueryData<View>(SETTINGS, fresh);
    if (fresh.job?.state !== "running") void qc.invalidateQueries({ queryKey: ["documents"] });
  };
  // the switch, a tick, «Выделения из PDF»: one place for them, so the last refusal is the one that is said, and one
  // after another, so an older answer never comes after a newer one
  const save = useMutation({
    scope: { id: "zotero-settings" },
    mutationFn: async (change: Change) =>
      !("enabled" in change) && ("whole" in change || "groups" in change)
        ? data(await api.POST("/zotero/pick", { body: change }))
        : data(await api.PUT("/zotero", { body: change })),
    onSuccess: async (fresh, change) => {
      await set(fresh);
      if (!("enabled" in change)) setChanged(true);
    },
  });
  const read = useMutation({
    mutationFn: async () => data(await api.POST("/zotero/read", { params: { query: { files: "1" } } })),
    onSuccess: async (fresh) => {
      setChanged(false);
      await set(fresh);
    },
    // the refusal may be about Zotero itself: closed a moment ago
    onError: () => void qc.invalidateQueries({ queryKey: STATE }),
  });
  const stop = useMutation({
    mutationFn: async (id: string) =>
      data(await api.POST("/documents/jobs/{id}/stop", { params: { path: { id } } })),
    onSuccess: () => void view.refetch(),
  });
  const ready = zotero.data?.state === "ready";
  const { reset } = read;
  useEffect(() => {
    if (ready) reset();
  }, [ready, reset]);
  const job = view.data?.job;
  const finished = job && job.state !== "running" ? job.id : null;
  useEffect(() => {
    if (finished) {
      void qc.invalidateQueries({ queryKey: STATE });
      void qc.invalidateQueries({ queryKey: ["documents"] });
    }
  }, [finished, qc]);
  const v = view.data;
  if (!v)
    return view.error ? (
      <RegionState
        state="error"
        message={errorText(view.error, t("region.offline"))}
        retry={() => void view.refetch()}
      />
    ) : (
      <RegionState state="loading" />
    );
  const asked = save.isPending ? save.variables : null;
  const turning = asked && "enabled" in asked ? asked.enabled : null;
  const own = asked && "picked" in asked ? { ...v, ...asked } : v;
  const groups =
    asked && "groups" in asked
      ? asked.groups.map((library) => ({ library, enabled: true, read_at: null }))
      : v.groups;
  const shown = { ...own, groups, notes: asked && "notes" in asked ? asked.notes : v.notes };
  const enabled = v.groups.filter((g) => g.enabled);
  const nothing = !v.whole && !v.picked.length && !enabled.length;
  const before = v.read_at ?? enabled.find((g) => g.read_at)?.read_at;
  const running = job?.state === "running";
  const refused = read.error instanceof ApiError ? lineOfCode(read.error.code) : null;
  const failed = job?.state === "failed" ? lineOfFailure(job.result?.error) : null;
  const line = (ready ? null : zotero.data?.state) ?? refused ?? failed;
  const error = stop.error ?? read.error ?? zotero.error;
  const problem =
    line === "other_zotero"
      ? t("zotero.send.other")
      : line === "unread"
        ? t("zotero.unread")
        : line && line !== "ready"
          ? t(`zotero.problem.${line}`)
          : error && errorText(error, t("region.offline"));
  const why = line && ["forbidden", "silent", "version", "wsl"].includes(line) && t(`zotero.why.${line}`);
  const retry = !!problem || job?.state === "stopped" || !!job?.failed || !!job?.result?.notes_failed;
  const count = before ? (v.count ?? job?.done) : zotero.data?.count;
  const when = (at: string) => {
    const day = new Date(at);
    const now = new Date();
    if (day.toDateString() === now.toDateString()) return t("zotero.today");
    now.setDate(now.getDate() - 1);
    if (day.toDateString() === now.toDateString()) return t("zotero.yesterday");
    return day.toLocaleDateString(i18n.language);
  };
  const status = () => {
    if (running)
      return (
        <span className="zotero__count">
          <progress value={job.total ? job.done + job.failed : undefined} max={job.total || undefined} />
          {job.total ? t("zotero.progress", { done: job.done + job.failed, total: job.total }) : job.done}
        </span>
      );
    if (line === "closed") return problem;
    if (problem) return;
    if (!ready) return t("zotero.looking");
    if (nothing) return t("zotero.pick");
    if (changed && before) return t("zotero.different");
    if (job?.failed) return t("zotero.seen", { done: job.done, total: job.done + job.failed });
    const text = count != null ? t("zotero.count", { count }) : t("zotero.ready");
    return before ? [text, when(before)].join(", ") : text;
  };
  const open = line === "closed" || line === "forbidden";
  const action = () => {
    if (running) stop.mutate(job.id);
    else if (open) window.location.href = "zotero://select/library";
    else if (line === "version") window.open("https://www.zotero.org/download/", "_blank", "noopener");
    else if (!ready) void zotero.refetch();
    else read.mutate();
  };
  const button = () => {
    if (running) return t("zotero.stop");
    if (open) return t("zotero.open_app");
    if (line === "version") return t("zotero.download");
    if (retry) return t("zotero.retry");
    return before ? t("zotero.do.refresh") : t("zotero.do.read");
  };
  const wrong = save.error ?? view.error;
  return (
    <>
      <Group>
        <Row
          label={t("zotero.manager")}
          info={t("zotero.readonly")}
          fault={wrong && errorText(wrong, t("region.offline"))}
        >
          <Select
            label={t("zotero.manager")}
            value={(turning ?? v.enabled) ? "zotero" : ""}
            disabled={save.isPending || running}
            onChange={(id) => {
              if (id) {
                const fresh = !before && !v.picked.length && !enabled.length;
                save.mutate(fresh ? { enabled: true, whole: true } : { enabled: true });
              } else {
                save.mutate(
                  { enabled: false },
                  {
                    onSuccess: () =>
                      say("zotero", t("zotero.stay"), t("write.undo"), () => save.mutate({ enabled: true })),
                  },
                );
              }
            }}
          >
            <option value="zotero">Zotero</option>
            <option value="">{t("zotero.none")}</option>
          </Select>
        </Row>
        {v.enabled && (
          <Row
            label={t("zotero.status")}
            value={status()}
            fault={line !== "closed" && problem}
            why={why}
            hint={job?.result?.notes_failed && t("zotero.no_highlights")}
          >
            <Button
              size="sm"
              variant={ready && !running && (!before || changed) ? "primary" : "outline"}
              isPending={read.isPending || stop.isPending}
              isDisabled={save.isPending || (!running && (!ready ? !problem : nothing))}
              onPress={action}
            >
              {button()}
            </Button>
          </Row>
        )}
        {!v.enabled && children}
      </Group>
      {v.enabled && (
        <Collections
          view={shown}
          ready={ready}
          busy={running || read.isPending}
          onPick={(choice) => save.mutate(choice)}
          onNotes={(notes) => save.mutate({ notes })}
        >
          {children}
        </Collections>
      )}
    </>
  );
}
