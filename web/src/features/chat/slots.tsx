// Два места панели, которые заполняет ветка анимации: знак Каталиста и индикатор ожидания. Меняйте только этот файл.
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { useCrystalMotion } from "../../ui/crystal/effects";
import { DONE_MS } from "../../ui/crystal/state";
import {
  type AvatarState,
  CatalystAvatar as Face,
} from "../../ui/motion/CatalystAvatar";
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
    size === "message"
      ? "default"
      : working
        ? "working"
        : asleep
          ? "sleeping"
          : "default";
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
  const known =
    stage &&
    ["searching", "statistics", "organizing", "answering"].includes(stage);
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

/** Большой кристалл Каталиста: пустой чат и «не подключён» (спецификация кристалла, «Где стоит»). Следит за
 * Каталистом сам; не подключён — спит. Полный кристалл на экране один: пока сцена обхода показывает свой кристалл
 * (обход и его «готово» после), этот уступает, но держит место — чат не прыгает. При «Эффекты: выключены» у сцены
 * обхода кристалла нет, и этот остаётся. */
export function CatalystHero({
  withPass = false,
  size = "full",
}: {
  withPass?: boolean;
  size?: "full" | "small";
}) {
  const motion = useCrystalMotion();
  // reads the pass scene's own answer from the cache and never asks the service itself: the scene and the pass
  // status already poll it, and a mount here (each new or emptied chat) must not add a request during a pass
  const pass = useQuery({ ...q.maintenanceProgress(), enabled: false });
  const running = !!pass.data?.running;
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running) setEndedAt(Date.now());
    was.current = running;
  }, [running]);
  const [, setNow] = useState(0);
  useEffect(() => {
    if (endedAt == null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), DONE_MS + 20);
    return () => clearTimeout(timer);
  }, [endedAt]);
  const passShows =
    running || (endedAt != null && Date.now() - endedAt < DONE_MS);
  // only where the pass scene is on screen (the chat); the not-connected screen has none, so its crystal stays
  const aside = withPass && passShows && motion !== "off";
  return (
    <div className="chat-hero" data-aside={aside || undefined} data-size={size}>
      {aside ? (
        <span className="chat-hero__room" aria-hidden="true" />
      ) : (
        <CatalystCrystal size={size === "small" ? 48 : 128} />
      )}
    </div>
  );
}
