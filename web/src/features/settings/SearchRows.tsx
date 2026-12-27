import { Button } from "@heroui/react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Row, Switch } from "./Row";
import { intoView } from "./turn";
import { useDocumentSettings } from "./useDocumentSettings";
import "./i18n/load";

/** Байты — в мегабайтах для строки «Скачано 120 из 250 МБ». */
const MB = (bytes: number | undefined) => Math.round((bytes ?? 0) / 1048576);

const bad = (text: string) => (
  <span className="fielderr" role="alert">
    {text}
  </span>
);

/** «Поиск по смыслу»: переключатель и, когда модели нет, строка «Модель поиска». Работает или выключен — слов нет:
 * это говорит сам переключатель. shown — человек пришёл за этой строкой. */
export function SearchRows({ shown }: { shown?: boolean }) {
  const { t } = useTranslation();
  const { view, save, download } = useDocumentSettings();
  const s = view.data?.search;
  const ref = shown ? intoView : undefined;
  const name = t("docset.search");
  if (!s)
    return (
      <Row
        ref={ref}
        label={name}
        hint={view.error ? bad(errorText(view.error, t("region.offline"))) : undefined}
      >
        {view.error && (
          <Button size="sm" variant="outline" onPress={() => void view.refetch()}>
            {t("region.retry")}
          </Button>
        )}
      </Row>
    );
  // настоящее состояние, а не «включается» навсегда (C13, C16)
  const state =
    s.state === "loading"
      ? s.missing
        ? t("docset.search_left", { count: s.missing })
        : t("docset.search_preparing")
      : s.state === "unavailable"
        ? t("docset.search_cannot", { why: t(`docset.why.${s.why ?? "failed"}`) })
        : "";
  const hint: ReactNode = save.error
    ? bad(errorText(save.error, t("region.offline")))
    : [s.locked && t("docset.env"), state].filter(Boolean).join(" · ");
  const got = s.download;
  const busy = !!got && (got.state === "downloading" || got.state === "preparing");
  const fetchable =
    !s.locked && s.state === "unavailable" && (s.why === "no_model" || s.why === "other_model");
  const failed = download.isError
    ? errorText(download.error, t("region.offline"))
    : got?.state === "failed"
      ? t("docset.model_failed")
      : "";
  return (
    <>
      <Row ref={ref} label={name} info={t("docset.search_info")} hint={hint}>
        <Switch
          label={name}
          checked={s.on}
          disabled={s.locked || save.isPending}
          onChange={(on) => save.mutate({ semantic: on })}
        />
      </Row>
      {(fetchable || busy || got?.state === "failed") && (
        <Row
          label={t("docset.model")}
          hint={busy ? undefined : failed ? bad(failed) : t("docset.model_size", { mb: MB(got?.total) })}
        >
          {busy && got ? (
            <span className="docset__progress">
              <progress
                aria-label={t("docset.model")}
                max={got.total || 1}
                value={got.state === "preparing" ? got.total : got.bytes}
              />
              <span className="muted" role="status">
                {got.state === "preparing"
                  ? t("docset.search_preparing")
                  : t("docset.model_progress", { done: MB(got.bytes), total: MB(got.total) })}
              </span>
            </span>
          ) : (
            <Button
              size="sm"
              variant="outline"
              isPending={download.isPending}
              onPress={() => download.mutate()}
            >
              {t(failed ? "region.retry" : "docset.model_download")}
            </Button>
          )}
        </Row>
      )}
    </>
  );
}
