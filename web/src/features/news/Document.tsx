import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { contentUrl, q } from "../../api/queries";
import { AuthedImg } from "../../ui/FileLink";
import { Icon } from "../../ui/icons";
import { useDocumentNames } from "../source/documentNames";
import { TextFragment } from "../source/TextFragment";
import type { Place } from "./kinds";
import "../source/source.css";

const PdfPage = lazy(() => import("../source/PdfPage"));

function usePlace(place: Place) {
  const id = place.object.replace(/^obj:/, "");
  const source = { object: id, object_name: place.title ?? undefined };
  const name = useDocumentNames([source])(source);
  const file = useQuery(q.object(id));
  return { id, name, file };
}

export function Citation({
  place,
  onOpen,
  brief,
}: {
  place: Place;
  onOpen: (place: Place, button: HTMLElement) => void;
  brief?: boolean;
}) {
  const { t } = useTranslation();
  const { name, file } = usePlace(place);
  const short = name.length > 16 && name.includes(" ") ? `${name.split(" ")[0]}…` : name;
  const page = place.page && (place.page > 1 || (file.data?.pages ?? 0) > 1) ? place.page : null;
  const suffix = page ? `, ${t("news.page", { n: page })}` : "";
  return (
    <button
      type="button"
      className="news-cite"
      aria-label={brief ? undefined : name + suffix}
      data-brief={brief || undefined}
      data-tip=""
      data-whole={name}
      onClick={(e) => onOpen(place, e.currentTarget)}
    >
      {/* the short name is only for the eye: a screen reader hears the whole one, with its page */}
      <span data-name="">{brief ? name + suffix : name}</span>
      <span className="news-short" aria-hidden="true">
        {short}
      </span>
      {suffix && (
        <span className="news-page-number" aria-hidden={brief || undefined}>
          {suffix}
        </span>
      )}
      <Icon name="chev" size={14} />
    </button>
  );
}

export function Document({
  place,
  close,
  children,
}: {
  place: Place;
  close: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const { id, name, file } = usePlace(place);
  const [page, set] = useState(place.page ?? 1);
  const n = place.version ?? file.data?.versions.at(-1)?.n ?? 1;
  const total = file.data?.pages ?? 0;
  const pdf = file.data?.media_type === "application/pdf";
  const navigate = useNavigate();
  const x = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    x.current?.focus();
  }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [close]);
  const quotes = place.quote && page === (place.page ?? 1) ? [place.quote] : [];
  return (
    <aside className="news-document" aria-label={name}>
      <header>
        <strong data-tip="">{name}</strong>
        <button type="button" ref={x} aria-label={t("news.close")} onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      {!pdf && total > 1 && (
        <div className="news-pager">
          {t("news.pages", { n: page, total })}
          <button
            type="button"
            disabled={page <= 1}
            aria-label={t("news.prev")}
            onClick={() => set(page - 1)}
          >
            <Icon name="arrow" />
          </button>
          <button
            type="button"
            disabled={page >= total}
            aria-label={t("news.nextPage")}
            onClick={() => set(page + 1)}
          >
            <Icon name="chev" />
          </button>
        </div>
      )}
      <div className="news-paper" data-single={total === 1 || undefined}>
        {file.isPending ? null : file.isError ? (
          <blockquote>{place.quote}</blockquote>
        ) : pdf ? (
          <Suspense fallback={null}>
            <PdfPage
              url={contentUrl(id, n)}
              page={page}
              quotes={quotes}
              onOpen={() => void navigate({ to: "/object/$id", params: { id } })}
            />
          </Suspense>
        ) : file.data.media_type?.startsWith("image/") ? (
          <AuthedImg className="objimg" src={contentUrl(id, n)} alt={name} />
        ) : (
          <TextFragment id={id} version={n} page={page} quotes={quotes} />
        )}
      </div>
      {children && <footer>{children}</footer>}
    </aside>
  );
}
