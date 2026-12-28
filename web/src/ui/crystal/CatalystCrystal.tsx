// Каталист — публичный компонент. Интерфейс: `state` (без него — из данных приложения), `size` в px, `level` —
// громкость голоса 0…1 («слушает»: глаза растут), `decorative` — внутри подписанной кнопки. Рисунок владельца
// контуром в цвете текста; движение — CSS (transform, opacity) и поворот граней (turn.ts). Решение 22 декабря 2026 —
// в начале docs/superpowers/specs/2026-12-14-amemo-catalyst-crystal-design.md.
import type { CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { CrystalGlyph } from "./CrystalGlyph";
import { useCrystalMotion, useCrystalStill, useWindowVisible } from "./effects";
import { blinkEase, floatUnits, HOP_S, LOOKS, strokes, tierOf } from "./look";
import type { CrystalState } from "./state";
import { HALF } from "./turn";
import { useCatalystCrystalState } from "./useCatalystCrystalState";
import "./crystal.css";

export type CatalystCrystalProps = {
  /** Состояние; без него кристалл сам следит за Каталистом. */
  state?: CrystalState;
  /** Размер рамки в px: 16–20 строка состояния, 24–32 шапка и сообщения, 96–160 пустой чат. */
  size?: number;
  /** Громкость голоса («слушает») 0…1. */
  level?: number;
  /** Внутри подписанной кнопки (строка состояния): состояние говорит кнопка, у кристалла нет своей подсказки. */
  decorative?: boolean;
};

export function CatalystCrystal(props: CatalystCrystalProps) {
  return props.state ? <CrystalView {...props} state={props.state} /> : <CrystalLive {...props} />;
}

function CrystalLive(props: CatalystCrystalProps) {
  const live = useCatalystCrystalState();
  return <CrystalView {...props} state={live.state} level={props.level ?? live.level} />;
}

const sec = (s: number) => `${s}s`;

function CrystalView({
  state,
  size = 32,
  level = 0,
  decorative,
}: CatalystCrystalProps & { state: CrystalState }) {
  const { t } = useTranslation();
  const motion = useCrystalMotion();
  const visible = useWindowVisible();
  const still = useCrystalStill();
  const look = LOOKS[state];
  const tier = tierOf(size);
  const stroke = strokes(size);
  // поворот — только «все» и живой кадр; иначе «думает» узнаётся по повёрнутой позе
  const turn = motion === "all" && still == null ? look.turn : 0;
  const drawn = still != null && look.turn ? (look.angle + (still * HALF) / look.turn) % HALF : look.angle;
  const angle = turn ? 0 : drawn;
  const label = t("crystal.label", { state: t(`crystal.state.${state}`) });
  // без движения и глаза не меняются с голосом: постоянная громкость
  const voice = motion === "off" ? 0.5 : Math.max(0, Math.min(1, level));
  // состояние словами: для чтения с экрана и в подсказке; внутри подписанной кнопки его говорит кнопка
  const a11y = decorative
    ? ({ "aria-hidden": true } as const)
    : ({ role: "img", "aria-label": label, "data-tip": label } as const);
  const style = {
    "--cr-size": `${size}px`,
    "--cr-tilt": `${look.tilt}deg`,
    "--cr-float": `${floatUnits(size)}px`,
    "--cr-level": voice,
    "--cr-blink": sec(look.blink),
    "--cr-blink-ease": blinkEase(look.blink),
    "--cr-glance": sec(look.glance),
    "--cr-nod": sec(look.nod),
    "--cr-pulse": sec(look.pulse),
    "--cr-breathe": sec(look.breathe),
    "--cr-floatT": sec(look.float),
    "--cr-hop": sec(HOP_S),
    "--cr-t": still ?? 0,
  } as CSSProperties;
  return (
    <span
      className="cr"
      data-catalyst=""
      {...a11y}
      data-state={state}
      data-eyes={look.eyes}
      data-dim={look.dim || undefined}
      data-tier={tier}
      data-motion={motion}
      data-turned={turn || angle ? "" : undefined}
      data-hidden={visible ? undefined : ""}
      data-still={still != null ? "" : undefined}
      style={style}
    >
      <CrystalGlyph
        tier={tier}
        edges={stroke.edges}
        eyes={stroke.eyes}
        happy={look.eyes === "happy"}
        angle={angle}
        turn={turn}
      />
    </span>
  );
}
