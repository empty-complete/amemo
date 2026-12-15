// Два места панели, которые заполняет ветка анимации (feat/motion): знак Каталиста и индикатор ожидания.
// Здесь они нарочно простые: знака нет, ожидание — строка состояния. Меняйте только этот файл.
import { useTranslation } from "react-i18next";

/** Знак Каталиста: в заголовке панели (size="header") и рядом с его ответами (size="message"). Пока пусто. */
export function CatalystAvatar(_: { size: "header" | "message" }) {
  return null;
}

/** Ожидание ответа: что Каталист делает сейчас (stage — состояние из /chat/agents), иначе «работает». */
export function WaitingIndicator({ stage }: { stage?: string | null }) {
  const { t } = useTranslation();
  const known = stage && ["searching", "statistics", "organizing"].includes(stage);
  return (
    <p className="chat-waiting" role="status">
      {known ? t(`chat.activity.${stage}`) : t("chat.thinking")}
    </p>
  );
}
