// Два места панели, которые заполняет ветка анимации (feat/motion): знак Каталиста и индикатор ожидания.
// Знак — кристалл Каталиста (ui/crystal); ожидание — строка состояния. Меняйте только этот файл.
import { useTranslation } from "react-i18next";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { CrystalEnv } from "../../ui/crystal/effects";

/** Знак Каталиста: в заголовке панели — живой кристалл 32 px с состоянием; рядом с ответами — неподвижный 28 px,
 * чтобы длинная переписка не шевелилась. */
export function CatalystAvatar({ size }: { size: "header" | "message" }) {
  if (size === "header") return <CatalystCrystal size={32} />;
  return (
    <CrystalEnv.Provider value={{ motion: "off" }}>
      <CatalystCrystal state="idle" size={28} decorative />
    </CrystalEnv.Provider>
  );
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
