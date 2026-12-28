import { useQuery } from "@tanstack/react-query";
import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { contentUrl, q } from "../../api/queries";
import { Icon } from "../../ui/icons";
import { TextFragment } from "../source/TextFragment";
import type { Place } from "./kinds";
import "../source/source.css";

const PdfPage = lazy(() => import("../source/PdfPage"));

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
  const name = place.title || place.object;
  const short = name.length > 16 && name.includes(" ") ? `${name.split(" ")[0]}…` : name;
  const file = useQuery(q.object(place.object));
  const page = place.page && (place.page > 1 || (file.data?.pages ?? 0) > 1) ? place.page : null;
  const suffix = page ? `, ${t("news.page", { n: page })}` : "";
  return (
    <button
      type="button"
      className="news-cite"
      data-brief={brief || undefined}
      aria-label={name + suffix}
      data-tip=""
      data-whole={name}
      onClick={(e) => onOpen(place, e.currentTarget)}
    >
      <span data-name="">{name}</span>
      <span className="news-short">{short}</span>
      {suffix}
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
  const file = useQuery(q.object(place.object));
  const [page, set] = useState(place.page ?? 1);
  const n = place.version ?? file.data?.versions.at(-1)?.n ?? 1;
  const total = file.data?.pages ?? 0;
  const x = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    x.current?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [close]);
  const quotes = place.quote && page === (place.page ?? 1) ? [place.quote] : [];
  return (
    <aside className="news-document" aria-label={place.title ?? place.object}>
      <header>
        <strong data-tip="">{place.title}</strong>
        <button type="button" ref={x} aria-label={t("news.close")} onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      {total > 1 && (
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
      <div className="news-paper">
        {file.data?.media_type === "application/pdf" ? (
          <Suspense fallback={null}>
            <PdfPage url={contentUrl(place.object, n)} page={page} quotes={quotes} />
          </Suspense>
        ) : (
          <TextFragment id={place.object} version={n} page={page} quotes={quotes} />
        )}
      </div>
      {children && <footer>{children}</footer>}
    </aside>
  );
}
