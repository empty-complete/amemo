// The file and the destination together identify a preview. An answer for the previous pair cannot enable Add.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../api/auth";
import { api, data, langHeaders } from "../../api/client";
import { ApiError, errorText, problemFromResponse } from "../../api/errors";
import { type MigrationKind, migrationApi } from "../../api/queries/migrations";
import type { components } from "../../api/schema";
import { FileButton } from "../../ui/FileButton";
import { agentName, formatDate } from "../../ui/format";
import { Radios } from "../../ui/Radios";
import { Select } from "../../ui/Select";
import { sortCrystals, useCrystal } from "../crystals/choice";
import { Fault, Group, None, Row, Waiting } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { bundleWarnings } from "./warnings";
import "./i18n/load";
import "./transfer.css";

const Migration = lazy(() => import("../crystals/MigrationFlow").then((m) => ({ default: m.MigrationFlow })));

type Upload = {
  upload_id: string;
  report: {
    ok: boolean;
    format: string;
    agent?: string;
    created_at?: string;
    damaged?: string[];
  };
};
type Imported = components["schemas"]["Imported"];
// Bundles count actions, Markdown counts notes.
function counts(report?: Imported) {
  const c = (report?.counts ?? {}) as Record<string, number>;
  return {
    added: c.created ?? c.new ?? 0,
    same: c.unchanged ?? c.same ?? 0,
    changes: c.changed ?? 0,
    pending: c.pending ?? 0,
    skipped: c.skipped ?? 0,
    other: (c.links ?? 0) + (c.objects ?? 0) + (c.kinds ?? 0),
  };
}

async function inspect(file: File, signal: AbortSignal): Promise<Upload> {
  const body = new FormData();
  body.append("file", file);
  const response = await apiFetch(location.origin + "/api/v1/bundles/inspect", {
    method: "POST",
    headers: langHeaders(),
    body,
    signal,
  });
  if (!response.ok) throw await problemFromResponse(response);
  return response.json();
}

export default function ImportPage() {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<{ file: File; key: number } | null>(null);
  const choose = (file?: File) => {
    if (file) setPicked((old) => ({ file, key: (old?.key ?? 0) + 1 }));
  };
  if (picked)
    return <Preview key={picked.key} file={picked.file} choose={choose} reset={() => setPicked(null)} />;
  return (
    <section
      className="transfer__drop"
      aria-label={t("transfer.drop")}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        choose(event.dataTransfer.files[0]);
      }}
    >
      <span>{t("transfer.drop")}</span>
      <small>amemo, Obsidian, Notion, Evernote</small>
      <Pick choose={choose} />
    </section>
  );
}

function Pick({ choose, other }: { choose: (file?: File) => void; other?: boolean }) {
  const { t } = useTranslation();
  return (
    <FileButton accept={[".zip", ".md", ".enex"]} onFiles={([file]) => choose(file)}>
      {t(other ? "transfer.other" : "transfer.pick")}
    </FileButton>
  );
}

function Preview({ file, choose, reset }: { file: File; choose: (file?: File) => void; reset: () => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const switcher = useCrystal();
  const crystals = sortCrystals(
    switcher.crystals.filter((c) => !c.remote && c.purpose !== "catalyst"),
    i18n.language,
  );
  const [trust, setTrust] = useState<"keep" | "review">("keep");
  const [target, setTarget] = useState<string>();
  const crystal = crystals.find((c) => c.id === (target ?? switcher.id)) ?? (target ? null : switcher.main);
  const [moving, setMoving] = useState(false);
  const id = useId();
  const check = useQuery({
    queryKey: ["import", id],
    queryFn: ({ signal }) => inspect(file, signal),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const upload = check.data;
  const report = upload?.report;
  const format = report?.format;
  const source: MigrationKind | undefined =
    format === "enex"
      ? "evernote"
      : format === "parts"
        ? "notion"
        : format === "markdown" && /\.zip$/i.test(file.name)
          ? "obsidian"
          : undefined;
  const bad = report && (!report.ok || format === "ontology");
  const body = { crystal: crystal?.id, trust, upload_id: upload?.upload_id ?? "" };
  const trial = useQuery({
    queryKey: ["import-preview", body],
    enabled: !!upload && !!crystal && !source && !bad,
    queryFn: async ({ signal }) =>
      data(await api.POST("/bundles/import", { body: { ...body, dry_run: true }, signal })),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const migration = useQuery({
    queryKey: ["import-migration", upload?.upload_id, source],
    enabled: !!upload && !!source && !bad,
    queryFn: () => migrationApi.inspect(source ?? "obsidian", { upload_id: body.upload_id }),
    retry: false,
    staleTime: Infinity,
  });
  const put = useMutation({
    mutationFn: async () => {
      if (!trial.data || !crystal) throw new Error();
      const result = data(await api.POST("/bundles/import", { body: { ...body, dry_run: false } }));
      return { result, crystal };
    },
    onSuccess: () => {
      const keys = ["records", "folders", "needs", "base", "changes", "graph", "crystals", "tags", "bundles"];
      for (const k of keys) void qc.invalidateQueries({ queryKey: [k] });
    },
  });
  if (moving && source && migration.data)
    return (
      <Suspense fallback={<Waiting>{t("transfer.checking")}</Waiting>}>
        <Migration
          initial={{
            picked: { kind: source, label: file.name, source: { upload_id: body.upload_id }, zip: true },
            preview: migration.data,
          }}
          onExit={reset}
        />
      </Suspense>
    );
  const error = check.error ?? trial.error ?? migration.error ?? put.error;
  const retry = () => {
    if (check.error) void check.refetch();
    else if (migration.error) void migration.refetch();
    else if (trial.error) void trial.refetch();
    else put.mutate();
  };
  const waiting = check.isFetching || trial.isFetching || migration.isFetching;
  const plan = counts(trial.data);
  const { added, changes, pending, same } = plan;
  const blocked = trial.data?.complete === false || !!trial.data?.collisions?.length;
  const records = added + changes + pending;
  const known = trial.data && !blocked && !records && !plan.other && !plan.skipped && same > 0;
  const done = put.data;
  const result = counts(done?.result);
  const warnings = trial.data?.warnings ?? [];
  const addedLine = done && t("transfer.added", { count: result.added, name: done.crystal.name });
  const fresh = done ? (done.result.warnings ?? []).filter((w) => !warnings.includes(w)) : warnings;
  const notes = bundleWarnings(t, fresh);
  const damaged = report?.damaged?.length
    ? t("transfer.damaged_parts", { list: report.damaged.join(", ") })
    : t("transfer.damaged");
  const origin = [
    typeof report?.agent === "string" && agentName(report.agent, i18n.language),
    report?.created_at && Number.isFinite(Date.parse(report.created_at))
      ? formatDate(report.created_at, i18n.language, true)
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="transfer">
      {done ? (
        <Group>
          <div className="bdone">
            <Row long label={result.added ? addedLine : done.crystal.name}>
              <Link
                to="/records"
                search={{ crystal: done.crystal.id } as never}
                onClick={() => settingsWindow.close()}
              >
                {t("transfer.open")}
              </Link>
            </Row>
          </div>
          {!!result.changes && <Row label={t("transfer.changed")} value={result.changes} />}
          {!!result.pending && <Row label={t("transfer.pending")} value={result.pending} />}
          {!!result.skipped && <Row label={t("transfer.skipped")} value={result.skipped} />}
          <Row label={t("transfer.another")}>
            <Pick choose={choose} />
          </Row>
        </Group>
      ) : (
        <Group>
          <Row
            label={t("transfer.file")}
            value={file.name}
            fault={
              bad
                ? format === "ontology"
                  ? t("bundles.ontology_template")
                  : damaged
                : check.error instanceof ApiError && check.error.status === 422
                  ? t("transfer.unsupported")
                  : undefined
            }
          >
            {!waiting && !put.isPending && <Pick choose={choose} other />}
          </Row>
          {waiting ? (
            <Waiting>{t("transfer.checking")}</Waiting>
          ) : source && migration.data ? (
            <Row
              label={{ obsidian: "Obsidian", evernote: "Evernote", notion: "Notion" }[source]}
              value={migration.data.counts.atoms || undefined}
            >
              <Button size="sm" onPress={() => setMoving(true)}>
                {t("transfer.move")}
              </Button>
            </Row>
          ) : trial.data ? (
            <>
              {!!added && <Row label={t("transfer.new")} value={added} />}
              {!!same && <Row label={t("transfer.same")} value={same} />}
              {!!changes && <Row label={t("transfer.changed")} value={changes} />}
              {!!pending && <Row label={t("transfer.pending")} value={pending} />}
              {!records && !!plan.other && <Row label={t("transfer.other_items")} value={plan.other} />}
              {!!plan.skipped && <Row label={t("transfer.skipped")} value={plan.skipped} />}
              {!!trial.data.collisions?.length && (
                <Row label={t("bundles.collisions")} value={trial.data.collisions.length} />
              )}
            </>
          ) : null}
          {upload && !source && !bad && format !== "markdown" && (
            <>
              {origin && <None>{origin}</None>}
              <Row label={t("bundles.trust")}>
                <Radios
                  label={t("bundles.trust")}
                  value={trust}
                  onChange={(v) => {
                    put.reset();
                    setTrust(v);
                  }}
                  options={(["keep", "review"] as const).map((v) => ({
                    value: v,
                    label: t(`bundles.trust_${v}`),
                    disabled: put.isPending,
                  }))}
                />
              </Row>
            </>
          )}
          {upload && !source && !bad && (
            <Row label={t("transfer.into")} fault={target && !crystal && t("transfer.gone")}>
              <Select
                label={t("transfer.into")}
                value={crystal?.id ?? ""}
                disabled={put.isPending}
                onChange={(v) => {
                  put.reset();
                  setTarget(v);
                }}
              >
                {!crystal && (
                  <option value="" disabled>
                    {t("transfer.choose")}
                  </option>
                )}
                {crystals.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Row>
          )}
        </Group>
      )}
      {notes.map((line) => (
        <None key={line}>{line}</None>
      ))}
      {!done && (
        <div className="transfer__foot">
          <Button size="sm" variant="outline" onPress={reset} isDisabled={put.isPending}>
            {t(known ? "transfer.done" : "transfer.cancel")}
          </Button>
          {error && !(check.error instanceof ApiError && check.error.status === 422) ? (
            <>
              <Fault role="alert">{errorText(error, t("region.offline"))}</Fault>
              <Button size="sm" variant="outline" onPress={retry}>
                {t("region.retry")}
              </Button>
            </>
          ) : trial.data && !waiting ? (
            blocked ? (
              <Fault role="alert">{t("transfer.cannot_add")}</Fault>
            ) : records || plan.other ? (
              <Button size="sm" isPending={put.isPending} onPress={() => put.mutate()}>
                {records ? t("transfer.add", { n: records }) : t("transfer.add_other")}
              </Button>
            ) : (
              <None>{known ? t("transfer.known", { count: same }) : t("transfer.empty")}</None>
            )
          ) : null}
        </div>
      )}
    </div>
  );
}
