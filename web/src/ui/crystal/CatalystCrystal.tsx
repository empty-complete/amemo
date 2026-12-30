// Каталист — публичный компонент. Интерфейс: `state` (без него — из данных приложения), `size` в px, `level`
// — громкость голоса 0…1 («слушает»: глаза растут), `dot` — кружок у фигуры, `still` — значок, который стоит,
// `decorative` — внутри подписанной кнопки. Рисунок владельца контуром в цвете текста; что меняется в каждом
// состоянии — look.ts и начало docs/superpowers/specs/2026-12-14-amemo-catalyst-crystal-design.md.
import { type CSSProperties, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useHeld } from "../motion/useHeld";
import { useBlink } from "./blink";
import { CrystalGlyph } from "./CrystalGlyph";
import { useCrystalMotion, useCrystalStill, useWindowVisible } from "./effects";
import { type Dot, dotPx, floatPx, LOOKS, tierOf } from "./look";
import { useCrystalDot } from "./signals";
import type { CrystalState } from "./state";
import { HALF, useTurn } from "./turn";
import { useCatalystCrystalState } from "./useCatalystCrystalState";
import "./crystal.css";

export type CatalystCrystalProps = {
  /** Состояние; без него кристалл сам следит за Каталистом. */
  state?: CrystalState;
  /** Размер рамки в px: 16–24 значок и строка состояния, 32–40 заголовок и сообщения, 128 пустой разговор. */
  size?: number;
  /** Громкость голоса («слушает») 0…1. */
  level?: number;
  /** Кружок; без него фигура, которая сама следит за Каталистом, показывает общий (signals.ts). */
  dot?: Dot | null;
  /** Значок в списке, в меню и в левой панели: поза есть, движения нет. */
  still?: boolean;
  /** Угол неподвижного кадра, градусы (страница для снимков). */
  angle?: number;
  /** Внутри подписанной кнопки (строка состояния): состояние говорит кнопка, у кристалла нет своей подсказки.
   * */
  decorative?: boolean;
};

export function CatalystCrystal(props: CatalystCrystalProps) {
  return props.state ? <CrystalView {...props} state={props.state} /> : <CrystalLive {...props} />;
}

function CrystalLive(props: CatalystCrystalProps) {
  const live = useCatalystCrystalState();
  const dot = useCrystalDot();
  return (
    <CrystalView {...props} state={live.state} level={props.level ?? live.level} dot={props.dot ?? dot} />
  );
}

function CrystalView({
  state,
  size = 32,
  level = 0,
  dot,
  still: icon,
  angle,
  decorative,
}: CatalystCrystalProps & { state: CrystalState }) {
  const { t } = useTranslation();
  const effects = useCrystalMotion();
  const motion = icon ? "off" : effects;
  const visible = useWindowVisible();
  const still = useCrystalStill();
  const look = LOOKS[state];
  const tier = tierOf(size);
  const root = useRef<HTMLSpanElement>(null);
  const line = useRef<SVGPathElement>(null);
  useTurn(root, line, {
    moves: motion === "all" && still == null && angle == null,
    speed: look.turn,
    rests: state === "idle",
    quick: state === "error",
  });
  useBlink(root, motion !== "off" && still == null && look.blinks);
  const drawn = angle ?? (motion === "all" && still != null ? (look.turn * still) % HALF : 0);
  // кружок уходит в своём цвете
  const kind = useHeld(dot, !!dot);
  const label = t("crystal.label", { state: t(`crystal.state.${state}`) });
  // без движения и глаза не меняются с голосом: постоянная громкость
  const voice = motion === "off" ? 0.5 : Math.max(0, Math.min(1, level));
  // состояние словами: для чтения с экрана и в подсказке; внутри подписанной кнопки его говорит кнопка
  const a11y = decorative
    ? ({ "aria-hidden": true } as const)
    : ({ role: "img", "aria-label": label, "data-tip": label } as const);
  const style = {
    "--cr-size": `${size}px`,
    "--cr-up": `${floatPx(size)}px`,
    "--cr-dot": `${dotPx(size)}px`,
    "--cr-level": voice,
    "--cr-t": still ?? 0,
  } as CSSProperties;
  return (
    <span
      ref={root}
      className="cr"
      data-catalyst=""
      {...a11y}
      data-state={state}
      data-eyes={look.eyes}
      data-tier={tier}
      data-motion={motion}
      data-dot={dot || undefined}
      data-turned={drawn ? "" : undefined}
      data-hidden={visible ? undefined : ""}
      data-still={still != null ? "" : undefined}
      style={style}
    >
      <CrystalGlyph size={size} tier={tier} happy={look.eyes === "happy"} angle={drawn} line={line} />
      <span className="cr__dot" data-kind={kind || undefined} />
    </span>
  );
}
