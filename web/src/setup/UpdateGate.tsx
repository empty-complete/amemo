import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Bridge, Defaults, UpdateProgress } from "./bridge";
import { size } from "./format";
import { TitleBar } from "./Wizard";

/** Первый запуск: окно показано сразу, и пока приложение проверяет и ставит новую версию, оно говорит об этом —
 * «Проверяем обновление…», затем «Обновляем amemo…» с ходом загрузки. Ответ null (новой нет, нет сети, загрузка
 * замолчала) — мастер. Нашлась и ставится — приложение завершится, и мастер покажет уже новая версия. */
export function UpdateGate({
  bridge,
  defaults,
  children,
}: {
  bridge: Bridge;
  defaults: Defaults;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const [update, setUpdate] = useState<UpdateProgress | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    let timer = 0;
    const poll = () =>
      bridge.update().then(
        (u) => {
          if (!live) return;
          setUpdate(u);
          if (u) timer = window.setTimeout(poll, 300);
        },
        () => live && setUpdate(null),
      );
    void poll();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [bridge]);

  if (update === null) return children;
  const phase = update?.phase ?? "checking";
  return (
    <div className="wz st" data-state="updating">
      {bridge.inApp && <TitleBar bridge={bridge} title="amemo" />}
      <main className="st__main" aria-busy="true">
        <div className="st__card">
          <div className="wz__brand st__brand">
            <img src="./favicon.svg" alt="" width={36} height={36} />
            <span className="brand">amemo</span>
            <span className="wz__ver">{defaults.version}</span>
          </div>
          <h1 aria-live="polite">{t(`update.${phase}`)}</h1>
          {phase === "updating" && update?.total ? (
            <div className="st__progress">
              <progress value={update.done} max={update.total} aria-label={t("update.updating")} />
              <p className="wz__meta wz__num">
                {t("update.bytes", {
                  done: size(update.done, t, i18n.language),
                  total: size(update.total, t, i18n.language),
                })}
              </p>
            </div>
          ) : (
            <span className="wz__mark st__spin" data-state="running" aria-hidden="true" />
          )}
        </div>
      </main>
    </div>
  );
}
