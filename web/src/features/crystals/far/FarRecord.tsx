// A record of a crystal kept in brief (net-9, spec «Кристаллы», «Кратко»): read only, from the server, its page
// kept here. The strip says where the text comes from; «Сохранить у себя» takes it into a personal crystal and names
// first what cannot go with it.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { saveFile } from "../../../api/auth";
import { ApiError, errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";
import { usePageName } from "../../../app/tabs/names";
import { dayText } from "../../../ui/format";
import { Icon } from "../../../ui/icons";
import { type LangString, pickText } from "../../../ui/lang";
import { RegionState } from "../../../ui/RegionState";
import { drawTitle, wikiRef } from "../../../ui/textMarks";
import { summaryOf } from "../../../ui/textOf";
import { arriveOwn } from "../../record/arrival";
import { type Content, RecordContent } from "../../record/Content";
import { Frame } from "../../record/Frame";
import { RecordText } from "../../record/RecordText";
import { wikiTarget } from "../../record/ref";
import { placeText } from "../../source/SourcePanel";
import { Exposure, needsExposure } from "../../versions/Exposure";
import { longTitle } from "../../write/title";
import { farApi } from "./api";
import "./i18n/load";
import "../../record/record.css";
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

/** A source of the page: its file by digest while the server holds it (a server before it was named gives none). */
type Cited = {
  key: string;
  name: string;
  digest: string | null;
  quote: string;
  selectors: unknown[];
  page: unknown;
};

function text(
  page: Record<string, unknown> | null | undefined,
  lang: string,
): {
  label: string;
  summary: string;
  content: Content | null;
  tags: string[];
  sources: Cited[];
  files: { digest: string; label: string }[];
} {
  const payload = (page?.payload ?? {}) as Record<string, unknown>;
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  return {
    label: pickText(payload.label as LangString | string | null | undefined, lang),
    // a note keeps its title in summary_plain too: it is shown once, as the heading
    summary: summaryOf(payload, lang),
    content: (payload.content as Content | null | undefined) ?? null,
    tags: Array.isArray(payload.tags) ? payload.tags.filter((t): t is string => typeof t === "string") : [],
    sources: list(page?.sources)
      .map((s) => ({
        key: JSON.stringify([s.object, s.object_version, s.selectors, s.quote]),
        name: typeof s.object_name === "string" ? s.object_name : "",
        digest: typeof s.digest === "string" ? s.digest : null,
        quote: typeof s.quote === "string" ? s.quote : "",
        selectors: Array.isArray(s.selectors) ? s.selectors : [],
        page: s.page,
      }))
      .filter((s) => s.name || s.quote),
    files: list(page?.attachments)
      .filter((a) => typeof a.digest === "string")
      .map((a) => ({ digest: String(a.digest), label: String(a.label ?? a.digest) })),
  };
}

/** A file of the server, asked by the click and not kept here. */
const fileUrl = (crystal: string, digest: string) =>
  `/api/v1/crystals/${crystal}/far/objects/${encodeURIComponent(digest)}`;

/** A press takes the file through «Сохранить как»: a refusal of the server and no connection stand beside it, which a
 * plain download of the browser would not say. */
function FarFile({ crystal, digest, name }: { crystal: string; digest: string; name: string }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState("");
  const href = fileUrl(crystal, digest);
  const save = async () => {
    setFailed("");
    try {
      await saveFile(href, name, {}, true);
    } catch (e) {
      setFailed(errorText(e, t("region.offline")));
    }
  };
  return (
    <>
      <a
        className="golink"
        href={href}
        download={name}
        onClick={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Icon name="file" size={14} />
        <span>{name}</span>
        <Icon name="chev" size={14} />
      </a>
      {failed && (
        <span className="fielderr" role="alert">
          {failed}
        </span>
      )}
    </>
  );
}

function SourceLine({ crystal, source }: { crystal: string; source: Cited }) {
  const { t } = useTranslation();
  const found = typeof source.page === "number" ? t("source.page_file", { n: source.page }) : "";
  const place = placeText(source.selectors, t) || found;
  return (
    <div className="rec__source">
      {source.quote && <blockquote className="rec__quote">«{source.quote}»</blockquote>}
      {(source.name || place) && (
        <div className="rec__from">
          {source.digest && source.name ? (
            <FarFile crystal={crystal} digest={source.digest} name={source.name} />
          ) : (
            source.name && (
              <span className="golink">
                <Icon name="file" size={14} />
                <span>{source.name}</span>
              </span>
            )
          )}
          {place && <span className="muted">{place}</span>}
        </div>
      )}
    </div>
  );
}

export function FarRecord({ crystal, wire }: { crystal: string; wire: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const shown = useQuery({
    queryKey: ["far-record", crystal, wire],
    queryFn: () => farApi.record(crystal, wire),
    // «Обновить» alone asks the server again: a save of another record makes everything else stale, not this
    staleTime: "static",
    retry: false,
  });
  const [leftOut, setLeftOut] = useState<{
    links: number;
    sources: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // a link by address stays in this crystal: its record is on the same server, not here
  const target = useCallback(
    (to: string) => {
      const ref = wikiRef(to);
      if (!ref) return wikiTarget(to);
      return { to: "/far/$crystal/$wire" as const, params: { crystal, wire: ref.slice(4) } };
    },
    [crystal],
  );
  const rec = shown.data;
  const body = text(rec?.page as Record<string, unknown> | null, i18n.language.slice(0, 2));
  usePageName(body.label, "cloud", shown.error);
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
  const date = rec.opened_at ? dayText(rec.opened_at, i18n.language) : null;
  const strip = farStrip(rec);
  const take = async (sure: boolean) => {
    setBusy(true);
    setFailed(null);
    setAsking(false);
    try {
      const made = await farApi.own(crystal, wire, sure);
      setLeftOut(null);
      qc.setQueryData<Shown>(["far-record", crystal, wire], (old) => old && { ...old, own: made.ref });
      arriveOwn(made.ref); // its editor opens with it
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
  const origin = t("far.crystal", { name: rec.crystal.name });
  const link = (
    <Link to="/crystal/$id" params={{ id: crystal }}>
      {origin}
    </Link>
  );
  return (
    <Frame
      of={`${crystal}/${wire}`}
      name={body.label}
      called={body.label || origin}
      tools={
        <Button size="sm" variant="ghost" isPending={shown.isFetching} onPress={() => void shown.refetch()}>
          {t("far.refresh")}
        </Button>
      }
    >
      <div className="far">
        <h1 className="rec__title" data-long={longTitle(body.label || origin)}>
          {body.label ? drawTitle(body.label) : link}
        </h1>
        {(body.label || strip) && (
          <header className="rec__meta far__head">
            {body.label && <span className="meta__part meta__place">{link}</span>}
            {strip && (
              <span className="meta__part far__strip" role="status">
                {t(strip, { date: date ?? "" })}
              </span>
            )}
          </header>
        )}
        {rec.page ? (
          <>
            <div className="rec__text">
              {body.summary && (
                <div className="prose rec__lead">
                  <p>{body.summary}</p>
                </div>
              )}
              <RecordText
                payload={rec.page.payload}
                target={target}
                pictures={{ id: `${crystal}/${wire}` }}
              />
              <RecordContent content={body.content} />
            </div>
            {(body.sources.length > 0 || body.files.length > 0) && (
              <div className="rec__sources">
                {body.sources.length > 0 && (
                  <section aria-label={t("record.sources")}>
                    {body.sources.map((source) => (
                      <SourceLine key={source.key} crystal={crystal} source={source} />
                    ))}
                  </section>
                )}
                {body.files.length > 0 && (
                  <section aria-label={t("record.attachments")}>
                    {body.files.map((f) => (
                      <div className="rec__from" key={f.digest}>
                        <FarFile crystal={crystal} digest={f.digest} name={f.label} />
                      </div>
                    ))}
                  </section>
                )}
              </div>
            )}
            {body.tags.length > 0 && (
              <p className="far__tags">{body.tags.map((tag) => `#${tag}`).join(" ")}</p>
            )}
            <div className="far__actions">
              {rec.own ? (
                <Link to="/atom/$ref" params={{ ref: rec.own }}>
                  {t("far.open_mine")}
                </Link>
              ) : leftOut ? (
                <div className="far__leftout" role="alertdialog" aria-label={t("far.own")}>
                  <p>{t("far.left_out", leftOut)}</p>
                  <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => setLeftOut(null)}>
                    {t("far.cancel")}
                  </Button>
                  <Button size="sm" isPending={busy} onPress={() => void take(true)}>
                    {t("far.save")}
                  </Button>
                </div>
              ) : asking ? (
                // the text goes into the main personal crystal: a chat or the Catalyst that reads it is named first
                <Exposure
                  exposes={rec.exposes}
                  crystal={rec.crystal.name}
                  busy={busy}
                  onOk={() => void take(false)}
                  onCancel={() => setAsking(false)}
                />
              ) : (
                <Button
                  size="sm"
                  isPending={busy}
                  onPress={() => (needsExposure(rec.exposes) ? setAsking(true) : void take(false))}
                >
                  {t("far.own")}
                </Button>
              )}
              {failed && <p role="alert">{failed}</p>}
            </div>
          </>
        ) : (
          <p className="far__strip">{rec.state === "closed" ? t("far.closed") : t("far.no_link")}</p>
        )}
      </div>
    </Frame>
  );
}
