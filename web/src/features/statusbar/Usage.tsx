import { useState } from "react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { Swap } from "../../ui/motion/Swap";
import { ProviderMark } from "../../ui/ProviderMark";
import { settingsWindow } from "../settings/store";
import {
  fullest,
  LIMIT_WARNING,
  lastRead,
  type ProviderUsage,
  percent,
  untilReset,
  type useUsage,
  windowName,
  windowWords,
} from "./limits";
import { Meter, type Place, Row, SmallWindow } from "./SmallWindow";

export type Limits = ReturnType<typeof useUsage>;

function Mark({ provider: p }: { provider: ProviderUsage }) {
  return ["claude", "openai", "opencode"].includes(p.provider) ? (
    <ProviderMark id={p.provider} size={20} className="sbar__mark" />
  ) : (
    <span className="sbar__letter" aria-hidden="true">
      {p.name.slice(0, 1)}
    </span>
  );
}

function Summary({ p, tight }: { p: ProviderUsage; tight: boolean }) {
  const { t } = useTranslation();
  const top = fullest(p);
  const stale = p.state === "unavailable";
  const high = !stale && top.percent >= LIMIT_WARNING;
  const left = !stale && untilReset(t, top.resets_at);
  const model = p.windows.find((w) => w !== top && w.kind === "model" && w.scope);
  return (
    <span className="sbar__provider" data-stale={stale || undefined}>
      <Mark provider={p} />
      <Meter percent={top.percent} high={high} />
      <span data-high={high || undefined}>
        <Swap>{percent(top.percent)}</Swap>
      </span>
      {!tight && left && <span>{left}</span>}
      {!tight && model && (
        <>
          <span>·</span>
          <span data-high={(!stale && model.percent >= LIMIT_WARNING) || undefined}>
            {percent(model.percent)} {model.scope}
          </span>
        </>
      )}
    </span>
  );
}

export function Usage({ limits, place, width }: { limits: Limits; place: Place; width: number }) {
  const { t } = useTranslation();
  const { shown, slots, query, enabled, reading } = limits;
  if (!enabled) return null;
  const tiny = width <= 44;
  const max = tiny ? 2 : 3;
  const tight = width < 60 || (width < 80 && slots.length >= 3);
  if (!shown.length)
    return query.isPending || reading ? (
      <span className="sbar__reserve" aria-hidden="true" data-tight={tight || undefined} />
    ) : null;
  const few = (slots.length <= max ? slots : shown).slice(0, max);
  const extra = shown.length - max;
  const name = t("statusbar.limits");
  const words = shown.map((p) => {
    const stale = p.state === "unavailable";
    const list = p.windows.map((w) => windowWords(t, stale ? { ...w, resets_at: null } : w));
    if (stale) list.push(lastRead(t, p));
    return `${p.name}: ${list.join(". ")}`;
  });
  return (
    <SmallWindow
      place={place}
      part="usage"
      name={name}
      label={[name, ...words].join(". ")}
      tip={name}
      item={
        <>
          {few.map((p) =>
            p.windows.length ? (
              <Summary p={p} key={p.provider} tight={tight} />
            ) : (
              <span key={p.provider} className="sbar__reserve" data-tight={tight || undefined} />
            ),
          )}
          {extra > 0 && <span>+{extra}</span>}
        </>
      }
    >
      <UsageDetails limits={limits} close={() => place.show(null)} />
    </SmallWindow>
  );
}

export function UsageDetails({ limits, close }: { limits: Limits; close: () => void }) {
  const { t } = useTranslation();
  const { shown, refresh, reading } = limits;
  const [busy, setBusy] = useState(false);
  const go = (to: string) => {
    close();
    settingsWindow.open(to);
  };
  return (
    <>
      <div className="small__head">
        <h3>{t("statusbar.limits")}</h3>
        <Button
          className="iconbtn sbar__spin"
          aria-label={t("statusbar.refresh")}
          data-busy={busy || reading || undefined}
          onPress={async () => {
            if (busy || reading) return;
            setBusy(true);
            await refresh();
            setBusy(false);
          }}
        >
          <Icon name="refresh" />
        </Button>
        <span className="sr-only" role="status">
          {(busy || reading) && t("region.loading")}
        </span>
      </div>
      {shown.map((p) => {
        const stale = p.state === "unavailable";
        return (
          <section key={p.provider} className="small-limit" data-stale={stale || undefined}>
            <h3>
              <Mark provider={p} />
              {p.name}
            </h3>
            {p.windows.map((w) => {
              const high = !stale && w.percent >= LIMIT_WARNING;
              const time = !stale && untilReset(t, w.resets_at);
              return (
                <div key={`${w.kind}:${w.scope}:${w.minutes}`} className="small-limit__window">
                  <span>{windowName(t, w)}</span>
                  <Meter percent={w.percent} high={high} />
                  <span data-high={high || undefined}>
                    <Swap>{percent(w.percent)}</Swap>
                  </span>
                  {time && <small>{t("statusbar.resets_in", { time })}</small>}
                </div>
              );
            })}
            {stale && <small>{lastRead(t, p)}</small>}
          </section>
        );
      })}
      <hr />
      <Row name={t("statusbar.costs")} go={() => go("keeper/usage")} />
      <Row name={t("statusbar.accounts")} go={() => go("keeper/accounts")} />
    </>
  );
}
