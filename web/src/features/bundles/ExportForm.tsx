import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../api/auth";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { LIVE } from "../../api/queries";
import { FileLink } from "../../ui/FileLink";
import { Icon } from "../../ui/icons";
import { Window, WindowFoot } from "../../ui/Window";
import { Fault, Group } from "../settings/Row";
import { ExportOptions } from "./ExportOptions";
import { bundleWarnings } from "./warnings";
import "../documents/i18n/load";
import "../write/write.css";
import "./bundles.css";

type Result = {
  id: string;
  summary: { format?: string; counts?: Record<string, number>; warnings?: string[]; missing_files?: number };
  download: string;
  report: string | null;
};

/** Отчёт подборки — в окне приложения, а не в новом окне (в приложении его нет): HTML службы без скриптов,
 * в изолированной рамке. */
function ReportButton({ href }: { href: string }) {
  const { t } = useTranslation();
  const [html, setHtml] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const open = async () => {
    setErr(null);
    const r = await apiFetch(href).catch((e: Error) => e);
    if (r instanceof Error || !r.ok) return setErr(t("bundles.report_failed"));
    // скрипты отчёта и так не исполнялись (служба отдаёт его с CSP sandbox): убираем, чтобы рамка не ругалась
    const doc = new DOMParser().parseFromString(await r.text(), "text/html");
    for (const el of doc.querySelectorAll("script")) el.remove();
    setHtml(`<!doctype html>${doc.documentElement.outerHTML}`);
  };
  return (
    <>
      <Button variant="ghost" onPress={() => void open()}>
        <Icon name="external" />
        {t("bundles.report")}
      </Button>
      {err && (
        <span className="fielderr" role="alert">
          {err}
        </span>
      )}
      <Window
        title={t("bundles.report_title")}
        isOpen={html != null}
        onOpenChange={(o) => !o && setHtml(null)}
        className="modal modal--page"
      >
        {/* biome-ignore lint/a11y/useIframeTitle: the accessible label avoids a browser tooltip */}
        <iframe
          className="report__frame"
          aria-label={t("bundles.report_title")}
          sandbox=""
          srcDoc={html ?? ""}
        />
      </Window>
    </>
  );
}

/** Обе точки входа передают выбранные записи. Пустой список служба поняла бы как «все». */
export function ExportForm({ refs, onBuilt }: { refs: string[]; onBuilt?: () => void }) {
  const { t, i18n } = useTranslation();
  const [purpose, setPurpose] = useState("amemo");
  const [withFiles, setWithFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<Result | null>(null);
  const anthology = purpose === "read";
  const build = async () => {
    if (busy || !refs.length) return;
    setBusy(true);
    setErr(null);
    try {
      const result = data(
        await api.POST("/bundles/export", {
          body: {
            selection: { refs, statuses: [...LIVE, "superseded", "deprecated", "rejected"] },
            with_files: withFiles,
            with_packs: purpose === "amemo",
            anthology,
            format: purpose === "obsidian" ? "markdown" : "bundle",
            lang: i18n.language.startsWith("en") ? "en" : "ru",
          },
        }),
      );
      setRes(result as Result);
      onBuilt?.();
    } catch (e) {
      setErr(
        anthology && e instanceof ApiError && e.code === "bundle_empty"
          ? t("bundles.anthology_hint")
          : errorText(e, t("region.offline")),
      );
    } finally {
      setBusy(false);
    }
  };

  if (res) {
    const c = res.summary.counts ?? {};
    return (
      <section className="bdone" aria-labelledby="bdone-title">
        <h2 id="bdone-title">
          <Icon name="check" /> {t("bundles.done")}
        </h2>
        <p>
          {res.summary.format === "amemo.notes-md/1"
            ? t("bundles.md_counts", { notes: (c.notes ?? 0) + (c.objects ?? 0), files: c.files ?? 0 })
            : t("bundles.counts", {
                atoms: c.atoms ?? 0,
                links: c.links ?? 0,
                objects: c.objects ?? 0,
              })}
        </p>
        {!!res.summary.missing_files && (
          <p className="muted">{t("docs_cloud.missing", { count: res.summary.missing_files })}</p>
        )}
        {!!res.summary.warnings?.length && (
          <>
            <h3>{t("bundles.warnings")}</h3>
            <ul className="issues">
              {bundleWarnings(t, res.summary.warnings).map((w) => (
                <li key={w}>
                  <span className="status" data-tone="wait">
                    <Icon name="warn" />
                  </span>
                  {w}
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="editor__foot">
          <FileLink className="pillbtn" href={res.download} download={`amemo-${res.id}.zip`}>
            {t("bundles.download")}
          </FileLink>
          {res.report && <ReportButton href={res.report} />}
          <Button variant="ghost" onPress={() => setRes(null)}>
            {t("bundles.again")}
          </Button>
        </div>
      </section>
    );
  }

  const n = refs.length.toLocaleString(i18n.language);
  return (
    <>
      <Group>
        <ExportOptions
          purpose={purpose}
          files={withFiles}
          onPurpose={setPurpose}
          onFiles={setWithFiles}
          disabled={busy}
        />
      </Group>
      {err && <Fault role="alert">{err}</Fault>}
      <WindowFoot>
        <Button
          className="bdownload"
          size="sm"
          isPending={busy}
          isDisabled={!refs.length}
          onPress={() => void build()}
        >
          {t("transfer.download", { n })}
        </Button>
      </WindowFoot>
    </>
  );
}
