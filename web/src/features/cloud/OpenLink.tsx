// «Войти» / «Разрешить»: страница Tailscale открывается в браузере. В браузере window.open с noopener не говорит
// об отказе, поэтому после нажатия рядом видна сама ссылка с кнопкой копирования: человек не застревает на шаге.
// Приложение для Windows открывает ссылку само (open_link) и показывает запасной путь, только если браузер не открылся.
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { desktop, openLink } from "../../ui/desktop";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";
import "./cloud.css";

/** Открыть страницу; tell получает ссылку для запасного пути или null, пока он не нужен. */
function openPage(url: string, tell: (url: string | null) => void) {
  if (desktop()) {
    tell(null);
    void openLink(url).catch(() => tell(url));
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
  tell(url);
}

/** opened — ссылка, которую человек уже пытался открыть (тогда показывается запасной путь). */
export function useOpenLink() {
  const [opened, setOpened] = useState<string | null>(null);
  return { opened, open: (url: string) => openPage(url, setOpened) };
}

// Страница чата (Claude, ChatGPT) — одна на мастер и «Облачные чаты»: «Добавить в Claude» на последнем шаге закрывает
// мастер, и запасной путь показывает уже раздел, даже если об отказе браузера стало известно позже.
let tried: string | null = null;
const subs = new Set<() => void>();
const setTried = (url: string | null) => {
  tried = url;
  for (const f of subs) f();
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** Как useOpenLink, но ссылка переживает закрытие мастера; forget — чат подключают без этой страницы. */
export function useChatPage() {
  const opened = useSyncExternalStore(subscribe, () => tried);
  return { opened, open: (url: string) => openPage(url, setTried), forget: () => setTried(null) };
}

export function LinkFallback({ url }: { url: string | null }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("connections.copy_failed"));
  // the region is there before the press, so the link that appears in it is announced (R8)
  if (!url) return <div className="cloud-set__fallback" aria-live="polite" />;
  return (
    <div className="cloud-set__fallback" aria-live="polite">
      <small className="muted">{t("cloud.link_fallback")}</small>
      <div className="cloud-set__line">
        <code className="cloud-set__url">{url}</code>
        <IconButton
          icon="copy"
          label={t("cloud.copy_link")}
          onPress={() => void copy(url, t("connections.copied"))}
        />
        <span aria-live="polite" className="muted">
          {message}
        </span>
      </div>
    </div>
  );
}
