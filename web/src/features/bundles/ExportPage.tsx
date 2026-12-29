// The same selection is counted and exported. A full crystal copy has no selection and includes its history.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveFile } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { LIVE, q } from "../../api/queries";
import type { components } from "../../api/schema";
import { ChipField, type ChipGroup } from "../../ui/ChipField";
import { DayField } from "../../ui/DayField";
import { isDay } from "../../ui/day";
import { agentName } from "../../ui/format";
import { Leaving } from "../../ui/Leaving";
import { pickText } from "../../ui/lang";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import type { Crystal } from "../crystals/choice";
import { useKindVocab } from "../crystals/kindVocab";
import { writerChoice, writerId } from "../records/listRows";
import { PERIODS, periodStart, useRecordCounts } from "../records/useFilterOptions";
import { Fault, Group, Item, Row, Switch, Waiting } from "../settings/Row";
import "./i18n/load";
import "./transfer.css";

type Selection = components["schemas"]["Selection"];
type Omission = { ref: string; label: string; why: string };
type Summary = {
  left?: Omission[];
  missing_names?: string[];
  missing_files?: number;
  counts?: Record<string, number>;
};
type Output = { name: string; left: Omission[]; total: number };

function What({ value, set }: { value: string[]; set: (v: string[]) => void }) {
  const { t, i18n } = useTranslation();
  const [text, search] = useState("");
  const names = useKindVocab();
  const filters = useRecordCounts({ by: "kind,tag,author,project" }, text);
  const writers = filters.items("author").filter((r) => writerId(writerChoice(r.id)));
  const groups: ChipGroup[] = [
    {
      id: "kind",
      title: t("settings.s_kinds"),
      options: filters.items("kind").map(({ id, n }) => ({
        id: "kind/" + id,
        text: pickText(names.data?.find((k) => k.code === id)?.label, i18n.language) || id,
        count: n,
      })),
    },
    {
      id: "tag",
      title: t("tags.title"),
      options: filters.items("tag").map(({ id, n }) => ({ id: "tag/" + id, text: "#" + id, count: n })),
    },
    {
      id: "project",
      title: t("bundles.project"),
      options: filters
        .items("project")
        .filter((r) => !value.some((v) => v.startsWith("project/")) || value.includes("project/" + r.id))
        .map(({ id, name, n }) => ({ id: "project/" + id, text: name || id, count: n })),
    },
    ...["person", "agent"].map((group) => ({
      id: group,
      title: t(group === "person" ? "settings.s_people" : "transfer.agents"),
      options: writers
        .filter((r) => r.id.startsWith("person:") === (group === "person"))
        .map(({ id, name, n }) => ({
          id: "author/" + id,
          text: name || agentName(id, i18n.language),
          count: n,
        })),
    })),
  ];
  return (
    <ChipField
      label={t("transfer.what")}
      groups={groups}
      allLabel={t("transfer.all")}
      value={value}
      onChange={set}
      onSearch={search}
      loading={filters.waiting || filters.requests.some((r) => r.isFetching)}
      error={filters.requests.some((r) => r.isError)}
      onRetry={() => filters.requests.forEach((r) => void r.refetch())}
    />
  );
}

function useExport() {
  const { t, i18n } = useTranslation();
  const current = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Output | null>(null);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(false);
  useEffect(() => () => current.current?.abort(), []);
  const clear = () => {
    setError("");
    setResult(null);
    setDetails(false);
  };
  const run = async (
    selection: Selection,
    as: string,
    files: boolean,
    { crystal, title }: { crystal?: Crystal; title?: string } = {},
  ) => {
    if (current.current) return;
    clear();
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;
    setBusy(true);
    try {
      const reading = as === "read";
      const out = data(
        await api.POST("/bundles/export", {
          signal,
          body: {
            selection,
            ...(crystal ? { crystal: crystal.id } : { leave_out: true }),
            format: as === "obsidian" ? "markdown" : "bundle",
            lang: i18n.language.startsWith("en") ? "en" : "ru",
            with_files: files,
            with_packs: as === "amemo",
            anthology: reading,
            ...(reading && title?.trim() ? { title: title.trim() } : {}),
          },
        }),
      );
      const summary = out.summary as Summary;
      const html = reading && !files;
      const name = crystal
        ? crystal.name.replace(/[^\p{L}\p{N} _.-]/gu, "_") + ".zip"
        : "amemo-" + out.id + (html ? ".html" : ".zip");
      const url = html ? out.report : out.download;
      if (!url) throw new Error();
      if (signal.aborted || !(await saveFile(url, name, { signal }, true))) return;
      const left = [
        ...(summary.left ?? []),
        ...(summary.missing_names ?? []).map((label) => ({ ref: label, label, why: "file" })),
      ];
      const missing = summary.missing_files ?? summary.missing_names?.length ?? 0;
      const versions = summary.counts?.left_out ?? 0;
      if (versions) left.push({ ref: "versions", label: String(versions), why: "version" });
      const total = (summary.left?.length ?? 0) + missing + versions;
      setResult({ name, left, total });
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof ApiError && e.code === "bundle_blocked" && Array.isArray(e.extra.records)) {
        const left = e.extra.records as Omission[];
        setResult({ name: "", left, total: left.length });
      }
      setError(errorText(e, t("region.offline")));
    } finally {
      current.current = null;
      setBusy(false);
    }
  };
  const status = (
    <>
      {error && <Fault role="alert">{error}</Fault>}
      {result?.name && <span role="status">{t("transfer.saved", { name: result.name })}</span>}
      {!!result?.total && (
        <Row label={t("transfer.omissions", { count: result.total })}>
          <Button size="sm" variant="outline" onPress={() => setDetails(true)}>
            {t("transfer.show")}
          </Button>
        </Row>
      )}
      <Leaving>
        {details && result && (
          <Window title={t("transfer.omissions", { count: result.total })} onOpenChange={setDetails}>
            <ul className="setlist">
              {result.left.map((r) => (
                <Item key={r.why + r.ref} name={r.label} state={t("transfer.why_" + r.why)} />
              ))}
            </ul>
            <WindowFoot>
              <Button size="sm" onPress={() => setDetails(false)}>
                {t("window.close")}
              </Button>
            </WindowFoot>
          </Window>
        )}
      </Leaving>
    </>
  );
  return { busy, run, clear, status, error, stop: () => current.current?.abort() };
}

export function CrystalExport({ crystal }: { crystal: Crystal }) {
  const { t } = useTranslation();
  const build = useExport();
  return (
    <>
      <Row label={t("transfer.whole")} info={t("transfer.whole_info")} tone="warning">
        <Button
          size="sm"
          variant="outline"
          onPress={() => (build.busy ? build.stop() : void build.run({}, "amemo", true, { crystal }))}
        >
          {t(build.busy ? "transfer.stop" : "transfer.export")}
        </Button>
      </Row>
      {build.status}
    </>
  );
}

const initial = {
  what: [] as string[],
  source: "",
  period: "",
  date: "",
  as: "amemo",
  files: false,
  outdated: false,
  private: false,
};

export default function ExportPage() {
  const { t, i18n } = useTranslation();
  const list = useQuery(q.crystals());
  const build = useExport();
  const [fields, setFields] = useState(initial);
  const [title, setTitle] = useState("");
  const { what, source, period, date, as, files } = fields;
  const set = (next: Partial<typeof initial>) => {
    if (build.busy) return;
    build.clear();
    setFields({ ...fields, outdated: false, private: false, ...next });
  };
  const values = (prefix: string) =>
    what.filter((id) => id.startsWith(prefix)).map((id) => id.slice(prefix.length));
  const valid = period !== "date" || (!!date && isDay(date));
  const selection: Selection = {
    kinds: values("kind/"),
    tags: values("tag/"),
    project: values("project/")[0],
    authors: values("author/").map(writerChoice),
    crystals: source ? [source] : [],
    since: valid ? periodStart(period === "date" ? date : period)?.toISOString() : undefined,
    statuses: fields.outdated ? [...LIVE, "superseded", "deprecated"] : LIVE,
    include_private: fields.private,
  };
  const body = { selection, anthology: as === "read" };
  const count = useQuery({
    queryKey: ["bundles", "count", body],
    queryFn: async ({ signal }) => data(await api.POST("/bundles/count", { body, signal })),
    enabled: valid,
    retry: false,
  });
  const result = valid ? count.data : undefined;
  const omissions = [
    result?.outdated && t("transfer.old", { count: result.outdated }),
    result?.private && t("transfer.private", { count: result.private }),
  ].filter(Boolean);
  return (
    <div className="transfer">
      <fieldset disabled={build.busy} className="transfer__fields">
        <Group>
          <Row label={t("transfer.what")}>
            <What value={what} set={(v) => set({ what: v })} />
          </Row>
          <Row label={t("transfer.from")}>
            <Select label={t("transfer.from")} value={source} onChange={(v) => set({ source: v })}>
              <option value="">{t("transfer.everywhere")}</option>
              {list.data?.crystals.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Row>
          <Row label={t("transfer.period")}>
            <Select label={t("transfer.period")} value={period} onChange={(v) => set({ period: v })}>
              {["", ...PERIODS, "date"].map((p) => (
                <option key={p} value={p}>
                  {t("transfer." + (p || "any"))}
                </option>
              ))}
            </Select>
          </Row>
          {period === "date" && (
            <Row label={t("transfer.date")}>
              <DayField
                label={t("transfer.date")}
                hint={t("edit.day_form")}
                value={date}
                onChange={(v) => set({ date: v })}
              />
            </Row>
          )}
          <Row label={t("transfer.purpose")}>
            <Select label={t("transfer.purpose")} value={as} onChange={(v) => set({ as: v })}>
              <option value="amemo">amemo</option>
              <option value="obsidian">Obsidian</option>
              <option value="read">{t("transfer.read")}</option>
            </Select>
          </Row>
          {as === "read" && (
            <Row label={t("bundles.anthology_title")}>
              <input
                className="fld"
                aria-label={t("bundles.anthology_title")}
                placeholder={t("transfer.default_title")}
                value={title}
                onChange={(e) => {
                  build.clear();
                  setTitle(e.target.value);
                }}
              />
            </Row>
          )}
          <Row label={t("transfer.files")}>
            <Switch label={t("transfer.files")} checked={files} onChange={(v) => set({ files: v })} />
          </Row>
        </Group>
      </fieldset>
      {build.status}
      <div className="transfer__foot">
        {build.busy ? (
          <>
            <Waiting>
              {t("transfer.working")} {result?.records.toLocaleString(i18n.language)}
            </Waiting>
            <Button size="sm" variant="outline" onPress={build.stop}>
              {t("transfer.stop")}
            </Button>
          </>
        ) : count.isError ? (
          <>
            <Fault role="alert">{errorText(count.error, t("region.offline"))}</Fault>
            <Button size="sm" variant="outline" onPress={() => void count.refetch()}>
              {t("region.retry")}
            </Button>
          </>
        ) : (
          <>
            {!!omissions.length && (
              <>
                <span>{t("transfer.excluded", { list: omissions.join(", ") })}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() =>
                    set({
                      outdated: fields.outdated || !!result?.outdated,
                      private: fields.private || !!result?.private,
                    })
                  }
                >
                  {t("transfer.include")}
                </Button>
              </>
            )}
            {(fields.outdated || fields.private) && (
              <Button size="sm" variant="ghost" onPress={() => set({})}>
                {t("transfer.exclude")}
              </Button>
            )}
            {result?.records === 0 ? (
              <>
                <span>{t("transfer.empty")}</span>
                <Button size="sm" variant="outline" onPress={() => set(initial)}>
                  {t("transfer.reset")}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                isDisabled={!result?.records || count.isFetching}
                onPress={() => void build.run(selection, as, files, { title })}
              >
                {build.error
                  ? t("region.retry")
                  : t("transfer.build", { n: result?.records.toLocaleString(i18n.language) ?? "…" })}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
