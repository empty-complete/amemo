import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { contentUrl, q } from "../../api/queries";
import { AuthedImg } from "../../ui/FileLink";
import { Icon } from "../../ui/icons";
import { useDocumentNames } from "../source/documentNames";
import { TextFragment } from "../source/TextFragment";
import type { Place } from "./kinds";
import { ShortName } from "./ShortName";
import "../source/source.css";

const PdfPage = lazy(() => import("../source/PdfPage"));

// Only an open document needs to watch the switch from beside the sheet to covering it (news.css).
const coversSheet = () => window.matchMedia("(width < 44rem)");
const watch = (change: () => void) => {
  const media = coversSheet();
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
};
const idle = () => () => {};
export const useDocumentFooter = (open: boolean) =>
  useSyncExternalStore(open ? watch : idle, () => open && coversSheet().matches);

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
  const word = name.length > 16 ? name.split(" ", 1)[0] : name;
  const short = word && word !== name ? `${word.replace(/[.…]+$/u, "")}…` : name;
  const page = place.page && (place.page > 1 || (file.data?.pages ?? 0) > 1) ? place.page : null;
  const number = page ? t("news.page", { n: page }) : "";
  return (
    <button
      type="button"
      className="news-cite"
      data-brief={brief || undefined}
      data-tip=""
      data-whole={name}
      onClick={(e) => onOpen(place, e.currentTarget)}
    >
      {/* Only the short form has a comma. A reader gets the full name and the same page. */}
      <span data-name="">{brief && number ? `${name}, ${number}` : name}</span>
      <span className="news-short" aria-hidden="true">
        <ShortName name={short} comma={!!number} />
      </span>
      {number && (
        <span className="news-page-number" aria-hidden={brief || undefined}>
          {number}
        </span>
      )}
      <Icon name="chev" size={14} />
    </button>
  );
}

export function Document({
  place,
  close,
  footer,
}: {
  place: Place;
  close: () => void;
  footer?: { question: string; error: string; actions: ReactNode };
}) {
  const { t } = useTranslation();
  const { id, name, file } = usePlace(place);
  const [page, set] = useState(place.page ?? 1);
  const n = place.version ?? file.data?.versions.at(-1)?.n ?? 1;
  const total = file.data?.pages ?? 0;
  const pdf = file.data?.media_type === "application/pdf";
  const navigate = useNavigate();
  const x = useRef<HTMLButtonElement>(null);
  const full = !!footer;
  // Keep the focus in the document if the focused footer disappears or the sheet is covered.
  const first = useRef(true);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (first.current || active === document.body || (full && !x.current?.closest("aside")?.contains(active)))
      x.current?.focus({ preventScroll: true });
    first.current = false;
  }, [full]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [close]);
  // A retry must not ask TextFragment to mark and scroll to the same quote again.
  const quotes = useMemo(
    () => (place.quote && page === (place.page ?? 1) ? [place.quote] : []),
    [place.quote, place.page, page],
  );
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
      {footer && (
        <footer>
          <strong>{footer.question}</strong>
          {footer.error && (
            <span className="need-error" role="alert">
              {footer.error}
            </span>
          )}
          {footer.actions}
        </footer>
      )}
    </aside>
  );
}
