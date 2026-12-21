// «Войти» / «Разрешить»: страница Tailscale открывается в браузере. Приложение для Windows может не суметь открыть
// браузер (новое окно там не открывается, а window.open с noopener не говорит об отказе), поэтому после нажатия
// рядом видна сама ссылка с кнопкой копирования: человек не застревает на шаге.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";

/** opened — ссылка, которую человек уже пытался открыть (тогда показывается запасной путь). */
export function useOpenLink() {
  const [opened, setOpened] = useState<string | null>(null);
  const open = (url: string) => {
    window.open(url, "_blank", "noopener,noreferrer");
    setOpened(url);
  };
  return { opened, open };
}

export function LinkFallback({ url }: { url: string | null }) {
  const { t } = useTranslation();
  const { copy, message } = useCopy(t("connections.copy_failed"));
  if (!url) return null;
  return (
    <div className="cloud-set__fallback">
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
