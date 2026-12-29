import { Button } from "@heroui/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { InfoTip } from "../ui/InfoTip";
import {
  type AgentId,
  type Bridge,
  type Choices,
  type Defaults,
  type FolderCheck,
  type FoundBackup,
  type Lang,
  type OrcaInstall,
  PROGRAMS,
  type Progress,
  REFUSALS,
  type Refusal,
  STAGES,
  type Stage,
} from "./bridge";
import { Carousel } from "./Carousel";
import { left, moment, size } from "./format";
import { setLang } from "./i18n";
import { OrcaSetup } from "./OrcaSetup";

export const STEPS = ["lang", "data", "docs", "agents", "install", "orca", "done"] as const;
export type Step = (typeof STEPS)[number];

type InstallState = "idle" | "running" | "failed" | "done";

const isRefusal = (reason: string): reason is Refusal => (REFUSALS as readonly string[]).includes(reason);

function startStep(bridge: Bridge): Step {
  if (bridge.inApp) return "lang";
  const s = new URLSearchParams(window.location.search).get("step");
  return (STEPS as readonly string[]).includes(s ?? "") ? (s as Step) : "lang";
}

/** Мастер первого запуска (спецификация приложения для Windows, п. 4–5 и 10): язык → папка данных → документы →
 * подключение → установка → Orca IDE, если выбрана → готово. Всё, что касается машины, — через мост (`bridge.ts`). */
export function Wizard({ bridge, defaults }: { bridge: Bridge; defaults: Defaults }) {
  const { t, i18n } = useTranslation();
  const [step, setStep] = useState<Step>(() => startStep(bridge));
  const [lang, setLangState] = useState<Lang>(defaults.lang);
  const [dataDir, setDataDir] = useState(defaults.dataDir);
  const [check, setCheck] = useState<FolderCheck | null>(null);
  // бэкап, с которого начнётся кристалл, или почему его не взяли; looking — папку выбирают или смотрят
  const [backup, setBackup] = useState<(FoundBackup & { folder: string }) | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [looking, setLooking] = useState(false);
  const [docsDir, setDocsDir] = useState<string | null>(defaults.docsDir);
  // и те, где amemo уже есть: свою запись установка обновит, описание человека и плагин оставит
  const [agents, setAgents] = useState<AgentId[]>(() => defaults.agents.map((a) => a.id));
  const [progress, setProgress] = useState<Partial<Record<Stage, Progress>>>({});
  const [installState, setInstallState] = useState<InstallState>("idle");
  const [orca, setOrca] = useState<OrcaInstall | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autostart, setAutostart] = useState(true);
  const [opening, setOpening] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let live = true;
    setCheck(null);
    setRefusal(null); // отказ мог быть о прежней папке
    bridge.checkFolder(dataDir).then((c) => live && setCheck(c));
    return () => {
      live = false;
    };
  }, [bridge, dataDir]);

  // фокус — на заголовок нового шага: программа чтения экрана объявляет, где человек
  // biome-ignore lint/correctness/useExhaustiveDependencies: эффект — по смене шага, заголовок тот же ref
  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  const chooseLang = (l: Lang) => {
    setLangState(l);
    void setLang(l);
  };

  const choices = useCallback(
    (): Choices => ({ lang, dataDir, docsDir, restore: backup?.folder ?? null, agents }),
    [lang, dataDir, docsDir, backup, agents],
  );

  // установка начинается при входе на шаг (и в снимках, открытых сразу на нём)
  const started = useRef(false);

  const run = useCallback(async () => {
    setInstallState("running");
    setError(null);
    setProgress({});
    const selected = choices();
    try {
      await bridge.install(selected, (p) => setProgress((all) => ({ ...all, [p.stage]: p })));
      setInstallState("done");
      setStep(selected.agents.includes("orca") ? "orca" : "done");
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (selected.restore && isRefusal(reason)) {
        // копию не взяли, и ничего не изменилось: причина — там, где её выбирали
        started.current = false;
        setStep("data");
        setInstallState("idle");
        setBackup(null);
        setRefusal(reason);
        return;
      }
      setInstallState("failed");
      setError(reason);
    }
  }, [bridge, choices]);

  useEffect(() => {
    if (step === "install" && !started.current) {
      started.current = true;
      void run();
    }
  }, [step, run]);

  const findBackup = async () => {
    setLooking(true); // и пока открыт выбор папки: «Дальше» без ответа начал бы новый кристалл молча
    try {
      const folder = await bridge.pickFolder(null);
      if (!folder) return;
      setRefusal(null);
      setBackup({ folder, ...(await bridge.checkBackup(folder)) });
    } catch (e) {
      const reason = String(e);
      setRefusal(isRefusal(reason) ? reason : "check");
    } finally {
      setLooking(false);
    }
  };

  const steps = STEPS.filter((s) => s !== "orca" || agents.includes("orca"));
  const index = steps.indexOf(step);
  const need = (check?.need ?? 0) + (backup?.size ?? 0);
  // папка не годится, и какая вместо неё
  const wrong = check?.installed ? "installed" : check && !check.ansiSafe ? "ansi" : null;
  const instead = check?.installed ?? check?.fallback;
  const dataOk = !!check && !wrong && check.free >= need && !looking;
  // что вышло с приложениями: какие не подключились и подключилось ли хоть одно
  const appName = (id: AgentId) => t(`agents.name.${id}`, { defaultValue: PROGRAMS[id] });
  const refused = progress.agents?.left ?? [];
  const connectedNow =
    progress.agents?.state === "done" && agents.some((a) => a !== "orca" && !refused.includes(a));
  const canNext = step !== "data" || dataOk;
  const skipOrca = step === "orca" && orca?.status !== "installed";
  const next = () => setStep(steps[index + 1] ?? step);
  const back = () => setStep(steps[index - 1] ?? step);

  let body: ReactNode;
  if (step === "lang") {
    body = (
      <fieldset className="wz__choices">
        <legend className="sr-only">{t("lang.title")}</legend>
        {(["ru", "en"] as const).map((l) => (
          <label key={l} className="wz__card" data-checked={lang === l || undefined}>
            <input type="radio" name="lang" checked={lang === l} onChange={() => chooseLang(l)} />
            <span className="wz__card-title" lang={l}>
              {t(`lang.${l}`)}
            </span>
          </label>
        ))}
      </fieldset>
    );
  } else if (step === "data") {
    body = (
      <>
        <Folder
          path={dataDir}
          choose={t("data.choose")}
          onChoose={async () => {
            const p = await bridge.pickFolder(dataDir);
            if (p) setDataDir(p);
          }}
        />
        {check && (
          <p className="wz__meta" data-state={check.free < need ? "danger" : undefined}>
            {t(check.free < need ? "data.low" : "data.space", {
              free: size(check.free, t, i18n.language),
              need: size(need, t, i18n.language),
            })}
          </p>
        )}
        {wrong && (
          <div className="wz__note" data-state="danger" role="alert">
            <p>{t(`data.${wrong}`)}</p>
            {instead && (
              <Button variant="outline" onPress={() => setDataDir(instead)}>
                {t("data.useFallback", { path: instead })}
              </Button>
            )}
          </div>
        )}
        {check?.notEmpty && (
          <p className="wz__note" data-state="warning">
            {t("data.notEmpty")}
          </p>
        )}
        {backup && (
          <p className="wz__backup" role="status">
            <StageMark state="done" />
            {t("data.backup", { at: moment(backup.at, lang) })}
          </p>
        )}
        <Button
          variant="outline"
          className="wz__link"
          isPending={looking}
          onPress={() => (backup ? setBackup(null) : void findBackup())}
        >
          {t(backup ? "data.noRestore" : "data.restore")}
        </Button>
        {refusal && (
          <p className="wz__backup wz__error" role="alert">
            <StageMark state="failed" />
            {t(`data.refusal.${refusal}`)}
          </p>
        )}
      </>
    );
  } else if (step === "docs") {
    body = (
      <>
        {docsDir ? (
          <Folder
            path={docsDir}
            choose={t("docs.choose")}
            onChoose={async () => {
              const p = await bridge.pickFolder(docsDir);
              if (p) setDocsDir(p);
            }}
          />
        ) : (
          <div className="wz__folder">
            <span className="wz__path muted">{t("docs.none")}</span>
            <Button
              variant="outline"
              onPress={async () => {
                const p = await bridge.pickFolder(defaults.docsDir);
                if (p) setDocsDir(p);
              }}
            >
              {t("docs.choose")}
            </Button>
          </div>
        )}
        {docsDir && (
          <Button variant="outline" className="wz__link" onPress={() => setDocsDir(null)}>
            {t("docs.clear")}
          </Button>
        )}
      </>
    );
  } else if (step === "agents") {
    body = defaults.agents.length > 0 && (
      <ul className="wz__list">
        {defaults.agents.map(({ id, connected }) => (
          <li key={id} className="wz__row">
            <input
              id={`agent-${id}`}
              type="checkbox"
              checked={agents.includes(id)}
              disabled={connected}
              onChange={(e) =>
                setAgents((list) => (e.target.checked ? [...list, id] : list.filter((x) => x !== id)))
              }
            />
            <label htmlFor={`agent-${id}`} className="wz__row-title">
              {appName(id)} {connected && <span className="wz__found">{t("agents.connected")}</span>}
            </label>
          </li>
        ))}
      </ul>
    );
  } else if (step === "install") {
    body = (
      <div className="wz__install">
        <ol className="wz__stages" aria-label={t("install.title")}>
          {STAGES.filter((s) => s !== "restore" || backup).map((s) => {
            const p = progress[s];
            const state = p?.state ?? "waiting";
            return (
              <li key={s} className="wz__stage" data-state={state}>
                <StageMark state={state} />
                <div>
                  <p className="wz__row-title">{t(`install.stages.${s}`)}</p>
                  <p className={state === "failed" || state === "skipped" ? "wz__meta" : "sr-only"}>
                    {t(`install.state.${state}`)}
                  </p>
                  {!!p?.total && state === "running" && (
                    <p className="wz__meta">
                      <progress value={p.received ?? 0} max={p.total} aria-label={t(`install.stages.${s}`)} />
                      <span className="wz__num">
                        {t("install.bytes", {
                          received: size(p.received ?? 0, t, i18n.language),
                          total: size(p.total, t, i18n.language),
                          left: left(p.rate ? (p.total - (p.received ?? 0)) / p.rate : 0, t),
                        })}
                      </span>
                      <span className="sr-only">
                        {t("install.rate", { rate: size(p.rate ?? 0, t, i18n.language) })}
                      </span>
                    </p>
                  )}
                  {state === "failed" && p?.message && <p className="wz__error">{p.message}</p>}
                </div>
              </li>
            );
          })}
        </ol>
        <Carousel lang={lang} />
      </div>
    );
  } else if (step === "orca") {
    body = <OrcaSetup bridge={bridge} result={orca} onResult={setOrca} />;
  } else {
    body = (
      <>
        <span className="wz__check">
          <label className="wz__check">
            <input type="checkbox" checked={autostart} onChange={(e) => setAutostart(e.target.checked)} />
            {t("done.autostart")}
          </label>
          <InfoTip label={t("hint")}>{t("done.autostartInfo")}</InfoTip>
        </span>
        {refused.length > 0 && (
          <p className="wz__note" data-state="warning">
            {t("done.left", { names: refused.map(appName).join(", ") })}
          </p>
        )}
      </>
    );
  }

  const lead: Partial<Record<Step, string>> = {
    lang: t("lang.lead"),
    data: t("data.lead"),
    docs: t("docs.lead"),
    agents: t(defaults.agents.length ? "agents.lead" : "agents.none"),
    install: t("install.lead"),
    orca: t("orca.lead"),
    done: connectedNow ? t("done.restart") : undefined,
  };
  const title: Record<Step, string> = {
    lang: t("lang.title"),
    data: t("data.title"),
    docs: t("docs.title"),
    agents: t("agents.title"),
    install: installState === "failed" ? t("install.failed") : t("install.title"),
    orca: t("orca.title"),
    done: t("done.title"),
  };

  return (
    <div className="wz" data-step={step}>
      {bridge.inApp && <TitleBar bridge={bridge} title={t("title")} />}
      <div className="wz__body">
        <nav className="wz__rail" aria-label={t("steps.label")}>
          <div className="wz__brand">
            <img src="./favicon.svg" alt="" width={28} height={28} />
            <span className="brand">amemo</span>
            <span className="wz__ver">{defaults.version}</span>
          </div>
          <ol>
            {steps.map((s, i) => (
              <li
                key={s}
                aria-current={s === step ? "step" : undefined}
                data-state={i < index ? "done" : s === step ? "current" : "next"}
              >
                <span className="wz__num-dot" aria-hidden="true">
                  {i < index ? (
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                      <path d="m3.5 8.5 3 3 6-7" />
                    </svg>
                  ) : (
                    i + 1
                  )}
                </span>
                {t(`steps.${s}`)}
              </li>
            ))}
          </ol>
        </nav>
        <main className="wz__main">
          <div className="wz__content" key={step}>
            <h1 ref={heading} tabIndex={-1}>
              {title[step]}
            </h1>
            {lead[step] && (
              <p className="wz__lead">
                {lead[step]}
                {step === "agents" && defaults.agents.length > 0 && (
                  <InfoTip label={t("hint")}>{t("agents.info")}</InfoTip>
                )}
              </p>
            )}
            {body}
            {((step === "install" && installState === "failed") || step === "done") && error && (
              <p className="wz__error" role="alert">
                {error}
              </p>
            )}
          </div>
          <footer className="wz__foot">
            {index > 0 && step !== "install" && step !== "orca" && step !== "done" && (
              <Button variant="outline" onPress={back}>
                {t("nav.back")}
              </Button>
            )}
            <span className="wz__spacer" />
            {((step === "docs" && !docsDir) || skipOrca) && (
              <Button variant="outline" onPress={next}>
                {t("nav.skip")}
              </Button>
            )}
            {step === "install" && installState === "failed" && (
              <Button className="wz__primary" onPress={() => void run()}>
                {t("install.retry")}
              </Button>
            )}
            {step === "done" && (
              <Button
                className="wz__primary"
                isPending={opening}
                onPress={async () => {
                  setOpening(true);
                  setError(null);
                  try {
                    await bridge.finish({ autostart });
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  } finally {
                    setOpening(false);
                  }
                }}
              >
                {t("done.open")}
              </Button>
            )}
            {step !== "install" && step !== "done" && !skipOrca && (
              <Button className="wz__primary" isDisabled={!canNext} onPress={next}>
                {step === "agents" ? t("nav.install") : t("nav.next")}
              </Button>
            )}
          </footer>
        </main>
      </div>
    </div>
  );
}

function Folder({ path, choose, onChoose }: { path: string; choose: string; onChoose: () => void }) {
  return (
    <div className="wz__folder">
      <span className="wz__path" data-tip="">
        {path}
      </span>
      <Button variant="outline" onPress={onChoose}>
        {choose}
      </Button>
    </div>
  );
}

function StageMark({ state }: { state: Progress["state"] }) {
  return (
    <span className="wz__mark" data-state={state} aria-hidden="true">
      {state === "done" && (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="m3.5 8.5 3 3 6-7" />
        </svg>
      )}
      {state === "failed" && (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 4v5M8 11.5v.5" />
        </svg>
      )}
      {state === "skipped" && (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4 8h8" />
        </svg>
      )}
    </span>
  );
}

export function TitleBar({ bridge, title }: { bridge: Bridge; title: string }) {
  const { t } = useTranslation();
  return (
    <header className="wz__bar" data-tauri-drag-region>
      <span className="wz__bar-title" data-tauri-drag-region>
        {title}
      </span>
      <div className="wz__bar-buttons">
        <button type="button" aria-label={t("window.minimize")} onClick={() => bridge.window.minimize()}>
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1 5h8" />
          </svg>
        </button>
        <button
          type="button"
          aria-label={t("window.maximize")}
          onClick={() => bridge.window.toggleMaximize()}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <rect x="1.5" y="1.5" width="7" height="7" />
          </svg>
        </button>
        <button
          type="button"
          className="wz__bar-close"
          aria-label={t("window.close")}
          onClick={() => bridge.window.close()}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 2l6 6M8 2l-6 6" />
          </svg>
        </button>
      </div>
    </header>
  );
}
