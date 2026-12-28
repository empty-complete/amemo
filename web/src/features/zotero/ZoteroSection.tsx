// The Zotero section of the settings (literature design 9.1–9.3, chapter 12; plan part lit-34a). Zotero is
// optional: the switch is off, and while it is off the page asks the service nothing about Zotero and the service
// asks Zotero nothing. Turned on, the section shows one line about Zotero, the collections, the groups and
// «Прочитать», which makes cards of the picked items in the background. A library read before gets «Обновить» on
// the same address: what is new and changed, then what went; the line «Новых: 12 · Изменено: 3 · Ушло: 2» is the
// result, without «Ушло» when Zotero's list of keys was not whole. A press never ends in silence: the answer of the
// service is shown at once, a refusal is said under the switch, and while Zotero is asked the section says so.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { Leaving } from "../../ui/Leaving";
import { RegionState } from "../../ui/RegionState";
import { Row, Switch } from "../settings/Row";
import { Collections } from "./Collections";
import { SendDialog } from "./SendDialog";
import { type Choice, SETTINGS, STATE, type View } from "./view";
import { lineOfCode, lineOfFailure, ZoteroState } from "./ZoteroState";
import "./i18n/load";
import "./zotero.css";

/** What passes without a press here: Zotero is opened, wakes up or allows access; it is asked again by itself. */
const PASSING = ["closed", "silent", "forbidden"];

type Change = Choice | { enabled: boolean } | { notes: boolean };

type Result = NonNullable<NonNullable<View["job"]>["result"]>;

/** «Новых: 12 · Изменено: 3 · Ушло: 2»: the first reading says only «Новых»; «Ушло» only from a whole list. */
function result(r: Result, t: TFunction): string {
  const parts = [t("zotero.new", { count: r.new ?? 0 })];
  if (r.refresh) {
    parts.push(t("zotero.changed", { count: r.changed ?? 0 }));
    if (r.gone_known !== false) parts.push(t("zotero.gone", { count: r.gone ?? 0 }));
  }
  // items that gave no card are said, so none is missing in silence
  if (r.failed) parts.push(t("zotero.failed", { count: r.failed }));
  // asked for and not given: the cards are whole, the highlights did not come
  if (r.notes_failed) parts.push(t("zotero.no_highlights"));
  return parts.join(" · ");
}

export function ZoteroSection() {
  const { t } = useTranslation();
  const [sending, setSending] = useState(false);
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
      "whole" in change || "groups" in change
        ? data(await api.POST("/zotero/pick", { body: change }))
        : data(await api.PUT("/zotero", { body: change })),
    onSuccess: set,
  });
  const read = useMutation({
    mutationFn: async () => data(await api.POST("/zotero/read")),
    onSuccess: set,
    // the refusal may be about Zotero itself: closed a moment ago
    onError: () => void qc.invalidateQueries({ queryKey: STATE }),
  });
  // lit-35: the files of the attachments, one a step; the count, «Стоп» and «Продолжить» are on the page «Документы»
  const files = useMutation({
    mutationFn: async () => data(await api.POST("/zotero/read-files")),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["doc-jobs"] }),
  });
  const ready = zotero.data?.state === "ready";
  const { reset } = read;
  // Zotero answers again: what «Прочитать» was refused for is over
  useEffect(() => {
    if (ready) reset();
  }, [ready, reset]);
  const job = view.data?.job;
  const broken = job?.state === "failed" ? job.id : null;
  // a reading that broke off may mean that Zotero was closed under it
  useEffect(() => {
    if (broken) void qc.invalidateQueries({ queryKey: STATE });
  }, [broken, qc]);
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
  // what is being saved shows at once: a second quick tick adds to the first instead of taking it back
  const asked = save.isPending ? save.variables : null;
  const turning = asked && "enabled" in asked ? asked.enabled : null;
  const own = asked && "whole" in asked ? asked : v;
  const wrong = save.error ?? view.error;
  const running = job?.state === "running" || read.isPending;
  const refused = read.error instanceof ApiError ? lineOfCode(read.error.code) : null;
  const failed = job?.state === "failed" ? lineOfFailure(job.result?.error) : null;
  // what stands in the way now is said before the refusal of a press and the failure of an earlier reading
  const line = (ready ? null : zotero.data?.state) ?? refused ?? failed;
  const groups = v.groups.filter((g) => g.enabled);
  const nothing = !v.whole && v.picked.length === 0 && groups.length === 0;
  const readBefore = v.read_at !== null || groups.some((g) => g.read_at !== null);
  return (
    <div className="zotero">
      {/* the section is already called «Zotero»: the row says what the switch does, the switch keeps the name */}
      <Row label={t("zotero.enable")}>
        <Switch
          label={t("zotero.title")}
          checked={turning ?? v.enabled}
          disabled={turning !== null}
          onChange={(on) => save.mutate({ enabled: on })}
        />
      </Row>
      {wrong && (
        <p className="fielderr" role="alert">
          {errorText(wrong, t("region.offline"))}
        </p>
      )}
      {v.enabled && (
        <>
          {zotero.data ? (
            <ZoteroState line={line} />
          ) : (
            <p className="zotero__state" role="status">
              {zotero.error ? errorText(zotero.error, t("region.offline")) : t("zotero.looking")}
            </p>
          )}
          {ready && (
            <Collections
              whole={own.whole}
              picked={own.picked}
              groups={asked && "groups" in asked ? asked.groups : groups.map((g) => g.library)}
              notes={asked && "notes" in asked ? asked.notes : v.notes}
              onPick={(choice) => save.mutate(choice)}
              onNotes={(on) => save.mutate({ notes: on })}
            />
          )}
          <div className="zotero__actions">
            <Button
              size="sm"
              variant="secondary"
              isDisabled={nothing || running || !ready}
              isPending={running}
              onPress={() => read.mutate()}
            >
              {readBefore ? t("zotero.do.refresh") : t("zotero.do.read")}
            </Button>
            {readBefore && (
              <Button
                size="sm"
                variant="ghost"
                isDisabled={running || files.isPending || !ready}
                isPending={files.isPending}
                onPress={() => files.mutate()}
              >
                {t("zotero.do.read_files")}
              </Button>
            )}
            {v.read_at && (
              <Button
                size="sm"
                variant="ghost"
                isDisabled={running || !ready}
                onPress={() => setSending(true)}
              >
                {t("zotero.do.send")}
              </Button>
            )}
            {job?.state === "done" && job.result && (
              <span className="zotero__result" role="status">
                {result(job.result, t)}
              </span>
            )}
          </div>
          {read.error && !refused && (
            <p className="zotero__state">{errorText(read.error, t("region.offline"))}</p>
          )}
          {files.error && <p className="zotero__state">{errorText(files.error, t("region.offline"))}</p>}
          <Leaving>{sending && <SendDialog onClose={() => setSending(false)} />}</Leaving>
        </>
      )}
    </div>
  );
}
