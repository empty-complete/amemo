// «Войти» / «Разрешить»: страница Tailscale открывается в браузере. В браузере window.open с noopener не говорит
// об отказе, поэтому после нажатия рядом видна сама ссылка с кнопкой копирования: человек не застревает на шаге.
// Приложение для Windows открывает ссылку само (open_link) и показывает запасной путь, только если браузер не открылся.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { desktop, openLink } from "../../ui/desktop";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";
import "./cloud.css";

/** opened — ссылка, которую человек уже пытался открыть (тогда показывается запасной путь). */
export function useOpenLink() {
  const [opened, setOpened] = useState<string | null>(null);
  const open = (url: string) => {
    if (desktop()) {
      setOpened(null);
      void openLink(url).catch(() => setOpened(url));
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
    setOpened(url);
  };
  return { opened, open };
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
