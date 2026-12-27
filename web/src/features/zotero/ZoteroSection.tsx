// The Zotero section of the settings (literature design 9.1–9.3, chapter 12; plan part lit-34a). Zotero is
// optional: the switch is off, and while it is off the page asks the service nothing about Zotero and the service
// asks Zotero nothing. Turned on, the section shows one line about Zotero, the collections, the groups and
// «Прочитать», which makes cards of the picked items in the background. A library read before gets «Обновить» on
// the same address: what is new and changed, then what went; the line «Новых: 12 · Изменено: 3 · Ушло: 2» is the
// result, without «Ушло» when Zotero's list of keys was not whole.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { RegionState } from "../../ui/RegionState";
import { Row, Switch } from "../settings/Row";
import { Collections } from "./Collections";
import { SendDialog } from "./SendDialog";
import { type Choice, keepLine, type View } from "./view";
import { lineOfCode, lineOfFailure, ZoteroState } from "./ZoteroState";
import "./i18n/load";
import "./zotero.css";

const KEY = ["zotero"];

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
  return parts.join(" · ");
}

export function ZoteroSection() {
  const { t } = useTranslation();
  const [sending, setSending] = useState(false);
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: KEY,
    // check=1: the section is open; the service asks Zotero only when the switch is on
    queryFn: async () => data(await api.GET("/zotero", { params: { query: { check: "1" } } })),
    // while the reading runs, its count comes once a second
    refetchInterval: (query) => (query.state.data?.job?.state === "running" ? 1_000 : false),
  });
  const set = (fresh: View) => {
    qc.setQueryData<View>(KEY, (old) => keepLine(old, fresh));
    if (fresh.job?.state !== "running") void qc.invalidateQueries({ queryKey: ["documents"] });
  };
  const toggle = useMutation({
    mutationFn: async (enabled: boolean) => data(await api.PUT("/zotero", { body: { enabled } })),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const pick = useMutation({
    mutationFn: async (body: Choice) => data(await api.POST("/zotero/pick", { body })),
    onSuccess: set,
  });
  // «Заметки и выделения» (lit-36): only remembered; Zotero is asked by the next «Прочитать»
  const notes = useMutation({
    mutationFn: async (on: boolean) => data(await api.PUT("/zotero", { body: { notes: on } })),
    onSuccess: set,
  });
  const read = useMutation({
    mutationFn: async () => data(await api.POST("/zotero/read")),
    onSuccess: set,
  });
  // lit-35: the files of the attachments, one a step; the count, «Стоп» and «Продолжить» are on the page «Документы»
  const files = useMutation({
    mutationFn: async () => data(await api.POST("/zotero/read-files")),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["doc-jobs"] }),
  });
  if (view.error)
    return (
      <RegionState
        state="error"
        message={errorText(view.error, t("region.offline"))}
        retry={() => void view.refetch()}
      />
    );
  const v = view.data;
  if (!v) return <RegionState state="loading" />;
  const job = v.job;
  const running = job?.state === "running" || read.isPending;
  const refused = read.error instanceof ApiError ? lineOfCode(read.error.code) : null;
  const failed = job?.state === "failed" ? lineOfFailure(job.result?.error) : null;
  // what stands in the way now is said before the failure of an earlier reading
  const now = v.zotero?.state === "ready" ? null : v.zotero?.state;
  const line = refused ?? now ?? failed;
  const groups = v.groups.filter((g) => g.enabled);
  const nothing = !v.whole && v.picked.length === 0 && groups.length === 0;
  const readBefore = v.read_at !== null || groups.some((g) => g.read_at !== null);
  return (
    <div className="zotero">
      {/* the section is already called «Zotero»: the row says what the switch does, the switch keeps the name */}
      <Row label={t("zotero.enable")}>
        <Switch
          label={t("zotero.title")}
          checked={v.enabled}
          disabled={toggle.isPending}
          onChange={(on) => toggle.mutate(on)}
        />
      </Row>
      {v.enabled && (
        <>
          <ZoteroState line={line} />
          {v.zotero?.state === "ready" && (
            <Collections
              whole={v.whole}
              picked={v.picked}
              groups={groups.map((g) => g.library)}
              notes={v.notes}
              onPick={(choice) => pick.mutate(choice)}
              onNotes={(on) => notes.mutate(on)}
            />
          )}
          <div className="zotero__actions">
            <Button
              size="sm"
              variant="secondary"
              isDisabled={nothing || running || v.zotero?.state !== "ready"}
              isPending={running}
              onPress={() => read.mutate()}
            >
              {readBefore ? t("zotero.do.refresh") : t("zotero.do.read")}
            </Button>
            {readBefore && (
              <Button
                size="sm"
                variant="ghost"
                isDisabled={running || files.isPending || v.zotero?.state !== "ready"}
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
                isDisabled={running || v.zotero?.state !== "ready"}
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
          {sending && <SendDialog onClose={() => setSending(false)} />}
        </>
      )}
    </div>
  );
}
