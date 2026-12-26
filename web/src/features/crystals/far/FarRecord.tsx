// A record of a crystal kept in brief (net-9, spec «Кристаллы», «Кратко»): read only, from the server, its page
// kept here. The strip says where the text comes from; «Своя версия» takes it into a personal crystal and names
// first what cannot go with it.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";
import { RegionState } from "../../../ui/RegionState";
import { farApi } from "./api";
import "./i18n/load";
import "./far.css";

type Shown = components["schemas"]["FarRecord"];

/** The strip over the text (a key of «far»): none when it just came from the server. */
export function farStrip(rec: Shown): string | null {
  if (!rec.page) return null;
  if (rec.state === "gone") return "far.gone";
  if (rec.state === "closed") return "far.access_closed";
  if (rec.state === "no_connection") return "far.saved_offline";
  return null;
}

/** A text of a body: a string, or the slot of the language of a {ru, en} text. */
function plain(v: unknown, lang: string): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") {
    const slots = v as Record<string, unknown>;
    const got = [slots[lang], slots.ru, slots.en, ...Object.values(slots)].find((x) => typeof x === "string");
    return typeof got === "string" ? got : "";
  }
  return "";
}

function text(
  page: Record<string, unknown> | null | undefined,
  lang: string,
): { label: string; lines: string[]; tags: string[] } {
  const payload = (page?.payload ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => {
    const got = plain(v, lang);
    return got.trim() ? [got] : [];
  };
  return {
    label: plain(payload.label, lang),
    lines: [...str(payload.summary_plain), ...str(payload.description), ...str(payload.text)],
    tags: Array.isArray(payload.tags) ? payload.tags.filter((t): t is string => typeof t === "string") : [],
  };
}

export function FarRecord({ crystal, wire }: { crystal: string; wire: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const shown = useQuery({
    queryKey: ["far-record", crystal, wire],
    queryFn: () => farApi.record(crystal, wire),
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const [leftOut, setLeftOut] = useState<{
    links: number;
    sources: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const rec = shown.data;
  if (!rec)
    return shown.isError ? (
      <RegionState
        state="error"
        message={errorText(shown.error, t("far.no_link"))}
        retry={() => void shown.refetch()}
      />
    ) : (
      <RegionState state="loading" />
    );
  const date = rec.opened_at
    ? new Date(rec.opened_at).toLocaleDateString(i18n.language, {
        day: "numeric",
        month: "long",
      })
    : null;
  const strip = farStrip(rec);
  const body = text(rec.page as Record<string, unknown> | null, i18n.language.slice(0, 2));
  const take = async (sure: boolean) => {
    setBusy(true);
    setFailed(null);
    try {
      const made = await farApi.own(crystal, wire, sure);
      setLeftOut(null);
      await qc.invalidateQueries({ queryKey: ["far-record", crystal, wire] });
      void navigate({ to: "/atom/$ref", params: { ref: made.ref } });
    } catch (e) {
      if (e instanceof ApiError && e.code === "left_out")
        setLeftOut({
          links: Number(e.extra.links ?? 0),
          sources: Number(e.extra.sources ?? 0),
        });
      else setFailed(errorText(e, t("far.no_link")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className="far" aria-label={body.label || t("far.crystal", { name: rec.crystal.name })}>
      <header className="far__head">
        <Link to="/crystal/$id" params={{ id: crystal }} className="far__crystal">
          {t("far.crystal", { name: rec.crystal.name })}
        </Link>
        <Button size="sm" variant="ghost" isPending={shown.isFetching} onPress={() => void shown.refetch()}>
          {t("far.refresh")}
        </Button>
      </header>
      {strip && (
        <p className="far__strip" role="status">
          {t(strip, { date: date ?? "" })}
        </p>
      )}
      {rec.page ? (
        <>
          <h1>{body.label}</h1>
          {body.lines.map((line) => (
            <p key={line} className="far__text">
              {line}
            </p>
          ))}
          {body.tags.length > 0 && <p className="far__tags">{body.tags.map((tag) => `#${tag}`).join(" ")}</p>}
          <div className="far__actions">
            {rec.own ? (
              <Link to="/atom/$ref" params={{ ref: rec.own }}>
                {t("far.open_mine")}
              </Link>
            ) : leftOut ? (
              <div className="far__leftout" role="alertdialog" aria-label={t("far.own")}>
                <p>{t("far.left_out", leftOut)}</p>
                <Button size="sm" isPending={busy} onPress={() => void take(true)}>
                  {t("far.own")}
                </Button>
                <Button size="sm" variant="ghost" onPress={() => setLeftOut(null)}>
                  {t("far.cancel")}
                </Button>
              </div>
            ) : (
              <Button size="sm" isPending={busy} onPress={() => void take(false)}>
                {t("far.own")}
              </Button>
            )}
            {failed && <p role="alert">{failed}</p>}
          </div>
        </>
      ) : (
        <p className="far__strip">{rec.state === "closed" ? t("far.closed") : t("far.no_link")}</p>
      )}
    </article>
  );
}
