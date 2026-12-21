// Два места панели, которые заполняет ветка анимации: знак Каталиста и индикатор ожидания. Меняйте только этот файл.
import { useIsMutating } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type AvatarState, CatalystAvatar as Face } from "../../ui/motion/CatalystAvatar";
import { ThinkingMark, type ThinkingWhat } from "../../ui/motion/ThinkingMark";

const SLEEP_AFTER = 10 * 60_000;

/** Знак Каталиста: в заголовке панели (size="header") и рядом с его ответами (size="message"). Сейчас — значок
 * кристалла, неподвижный, цвета текста; собственный кристалл Каталиста заменит компонент `Face`. В заголовке
 * у знака есть состояние: работает (идёт запрос), спит (долго без дела), иначе смотрит. */
export function CatalystAvatar({ size }: { size: "header" | "message" }) {
  const working = useIsMutating({ mutationKey: ["keeper-work"] }) > 0;
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    setAsleep(false);
    if (size !== "header" || working) return;
    const timer = window.setTimeout(() => setAsleep(true), SLEEP_AFTER);
    return () => clearTimeout(timer);
  }, [size, working]);
  const state: AvatarState =
    size === "message" ? "default" : working ? "working" : asleep ? "sleeping" : "default";
  return <Face size={size === "header" ? 32 : 24} state={state} />;
}

/** Состояние сферы ожидания по тому, что Каталист делает сейчас. */
const ORB: Record<string, ThinkingWhat> = {
  searching: "searching",
  statistics: "solving",
  organizing: "connecting",
  answering: "composing",
};

/** Ожидание ответа (кадр Д-04): знак Каталиста «работает» и сфера `thinking-orbs` на месте будущего ответа.
 * Что он делает, сказано текстом для вспомогательных технологий; при «Эффекты: выключены» текст виден. */
export function WaitingIndicator({ stage }: { stage?: string | null }) {
  const { t } = useTranslation();
  const known = stage && ["searching", "statistics", "organizing", "answering"].includes(stage);
  return (
    <div className="chat-a fx-reply--waiting chat-waiting">
      <Face size={24} state="working" />
      <ThinkingMark
        what={(stage && ORB[stage]) || "composing"}
        label={known ? t(`chat.activity.${stage}`) : t("chat.thinking")}
      />
    </div>
  );
}
