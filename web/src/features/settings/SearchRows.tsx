import { Button } from "@heroui/react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { announce } from "./Message";
import { Gray, Item, Row, Switch } from "./Row";
import { intoView } from "./turn";
import { useDocumentSettings } from "./useDocumentSettings";
import "./i18n/load";

const MB = (bytes: number) => Math.round(bytes / 1048576);

export function SearchResult(result: { way: string; open: () => void }) {
  return <SearchRows result={result} />;
}

/** The switch and the download share a row. A download is only offered while the search is on. */
export function SearchRows({
  shown,
  result,
}: {
  shown?: boolean;
  result?: { way: string; open: () => void };
}) {
  const { t } = useTranslation();
  const { view, save, download } = useDocumentSettings();
  const s = view.data?.search;
  const name = t("docset.search");
  const got = s?.download;
  const busy = got && (got.state === "downloading" || got.state === "preparing");
  const followed = useRef(false);
  useEffect(() => {
    if (busy) followed.current = true;
    else if (followed.current || download.isSuccess) {
      if (s?.on && s.state === "works" && got?.state === "done") {
        announce({ text: t("docset.search_ready") });
        followed.current = false;
        download.reset();
      }
    }
  }, [busy, download, got, s, t]);
  const needs =
    s && !s.locked && s.state === "unavailable" && (s.why === "no_model" || s.why === "other_model");
  const why = save.error ?? download.error ?? view.error;
  const problem = why
    ? errorText(why, t("region.offline"))
    : got?.state === "failed" && needs
      ? t("docset.model_failed")
      : s?.state === "unavailable" && !needs && !busy
        ? t("docset.search_cannot", { why: t(`docset.why.${s.why ?? "failed"}`) })
        : "";
  const toggle = s && !busy && !needs && (
    <Switch
      label={name}
      checked={s.on}
      disabled={s.locked || save.isPending}
      onChange={(on) => save.mutate({ semantic: on })}
    />
  );
  if (result)
    return (
      <Item
        name={name}
        state={result.way}
        action={toggle}
        fault={toggle && problem}
        onOpen={toggle ? undefined : result.open}
      />
    );
  const hint = s?.locked
    ? t("docset.env")
    : !busy && s?.state === "loading"
      ? s.missing
        ? t("docset.search_left", { count: s.missing })
        : t("docset.search_preparing")
      : "";
  return (
    <Row
      ref={shown ? intoView : undefined}
      label={name}
      info={t("docset.search_info")}
      value={needs && !busy ? t("docset.model_size", { mb: got?.total ? MB(got.total) : 250 }) : undefined}
      fault={problem}
      hint={hint}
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
      ) : needs ? (
        <Button size="sm" variant="outline" isPending={download.isPending} onPress={() => download.mutate()}>
          {t(problem ? "region.retry" : "docset.model_download")}
        </Button>
      ) : toggle ? (
        toggle
      ) : view.error ? (
        <Button size="sm" variant="outline" onPress={() => void view.refetch()}>
          {t("region.retry")}
        </Button>
      ) : (
        <Gray of="switch" />
      )}
    </Row>
  );
}
