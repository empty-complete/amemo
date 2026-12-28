import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import "./i18n/load";
import "./news.css";

export function Back({ from }: { from?: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  return (
    <Link
      className="news-line news-back"
      to="/news"
      onClick={(e) => {
        if (!from || !router.history.canGoBack() || e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        router.history.back();
      }}
    >
      <Icon name="arrow" size={14} /> {t("nav.news")}
    </Link>
  );
}

export function Word({
  label,
  busy,
  onClick,
  className = "news-word",
  name,
  keys,
}: {
  label: string;
  busy?: boolean;
  onClick: (el: HTMLElement) => void;
  className?: string;
  name?: string;
  keys?: string;
}) {
  return (
    <button
      type="button"
      className={className}
      aria-label={name ?? label}
      aria-keyshortcuts={keys}
      aria-busy={busy || undefined}
      onClick={(e) => onClick(e.currentTarget)}
    >
      {busy ? <span className="news-wheel" /> : label}
    </button>
  );
}

export function More({ n, onClick }: { n: number; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="news-line" onClick={onClick}>
      {t("news.more", { n })} <Icon name="down" size={14} />
    </button>
  );
}

export function Loading({ count = 3 }: { count?: number }) {
  const [visible, set] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => set(true), 300);
    return () => clearTimeout(timer);
  }, []);
  return visible ? (
    <div aria-busy="true">
      {["a", "b", "c", "d", "e"].slice(0, count).map((id) => (
        <div className="need-loading" key={id} />
      ))}
    </div>
  ) : null;
}

export function Failed({ retry }: { retry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="news-empty" role="alert">
      {t("news.load")}
      <button type="button" className="news-btn" onClick={retry}>
        {t("news.retry")}
      </button>
    </div>
  );
}
