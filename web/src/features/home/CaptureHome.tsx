import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { findWindow } from "../../app/shell/find";
import { tabs } from "../../app/tabs/store";
import { Icon } from "../../ui/icons";
import { playSaveWave, stopSaveWave, warmSaveWave } from "../../ui/motion/saveWave";
import { useProfileName } from "../settings/profile";
import { QuickWrite } from "../write/QuickWrite";
import { failed, UNDO_MS } from "../write/submitQueue";
import { ThoughtSuggestions } from "./ThoughtSuggestions";
import "./capture.css";

// where the focus stood, by the key of the history entry
const returnFocus = new Map<string, { selector: string; noteRef?: string }>();

function greeting(hour: number) {
  if (hour < 5) return "capture.night";
  if (hour < 12) return "capture.morning";
  if (hour < 18) return "capture.afternoon";
  return "capture.evening";
}

interface Receipt {
  scope: string;
  ref: string;
  title: string;
  wave: boolean;
  undo?: () => Promise<void>;
}

export function CaptureHome() {
  const { t } = useTranslation();
  const { name } = useProfileName();
  const session = useQuery(q.session());
  const scope = JSON.stringify([session.data?.base, session.data?.agent]);
  const canWrite = session.data?.can_write;
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  useEffect(() => {
    if (!receipt?.undo) return;
    const timer = setTimeout(() => {
      setReceipt((now) => (now === receipt ? { ...receipt, undo: undefined } : now));
    }, UNDO_MS);
    return () => clearTimeout(timer);
  }, [receipt]);
  const undo = async (saved: Receipt) => {
    if (!saved.undo) return;
    setReceipt({ ...saved, undo: undefined });
    try {
      await saved.undo();
      setReceipt((now) => (now?.ref === saved.ref ? null : now));
    } catch (error) {
      failed(errorText(error, t("write.not_undone")));
    }
  };
  useEffect(() => {
    if (!canWrite) return;
    const idle = window.setTimeout(warmSaveWave, 600);
    return () => {
      window.clearTimeout(idle);
      stopSaveWave();
    };
  }, [canWrite]);
  const saved = receipt?.scope === scope ? receipt : undefined;
  useEffect(() => {
    const at = document.activeElement;
    // nobody has the focus yet; after the search window the page itself has it
    const free = at === document.body || at?.id === "main";
    if (canWrite && free && window.matchMedia("(pointer: fine)").matches)
      document
        .querySelector<HTMLTextAreaElement>("textarea[data-home-input]")
        ?.focus({ preventScroll: true });
  }, [canWrite]);
  const router = useRouter();
  useLayoutEffect(() => {
    const previous = returnFocus.get(router.state.location.state.__TSR_key ?? "");
    if (previous) {
      const source =
        previous.noteRef &&
        Array.from(document.querySelectorAll<HTMLElement>("[data-thought-ref]")).find(
          (link) => link.dataset.thoughtRef === previous.noteRef,
        );
      (source || document.querySelector<HTMLElement>(previous.selector))?.focus({ preventScroll: true });
    }
    return router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
      const state = fromLocation?.state;
      if (!state?.__TSR_key || tabs.stays(state, toLocation.state)) return;
      const active = document.activeElement;
      const noteRef = active instanceof HTMLElement ? active.dataset.thoughtRef : undefined;
      if (noteRef) returnFocus.set(state.__TSR_key, { selector: ".thought-suggestions h2", noteRef });
      else returnFocus.delete(state.__TSR_key);
    });
  }, [router]);
  return (
    <div className="capture-home">
      <section className="capture-center" aria-labelledby="capture-greeting">
        <h1 id="capture-greeting">
          {name
            ? t("capture.greetByName", { greeting: t(greeting(new Date().getHours())), name })
            : t(greeting(new Date().getHours()))}
        </h1>
        {session.data?.can_write ? (
          <QuickWrite
            key={scope}
            about={null}
            focusSearch={findWindow.open}
            home={{
              scope,
              belowComposer: (text) => (
                <>
                  {saved && (
                    <div key={saved.ref} className="capture-receipt" role="status">
                      {!saved.wave && (
                        <span className="capture-flight" aria-hidden="true">
                          ✦
                        </span>
                      )}
                      <Icon name="tick" />
                      <Link to="/atom/$ref" params={{ ref: saved.ref }}>
                        {saved.title}
                      </Link>
                      {saved.undo && (
                        <>
                          <span aria-hidden="true">·</span>
                          <button type="button" className="navlink" onClick={() => void undo(saved)}>
                            {t("write.undo")}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  <ThoughtSuggestions text={text} scope={scope} />
                </>
              ),
              onSaved: (ref, title, undo) => {
                // the wave leaves the text field itself, whichever way the thought was sent
                const field = document.querySelector<HTMLElement>(".thought-composer");
                const root = field?.closest("main");
                const wave = !!field && !!root && playSaveWave(root, field);
                setReceipt({ scope, ref, title, wave, undo });
              },
            }}
          />
        ) : session.isPending ? (
          <div className="capture-loading" aria-busy="true" />
        ) : (
          <p className="capture-unavailable">
            {session.isError ? (
              <button type="button" className="navlink" onClick={() => void session.refetch()}>
                {t("capture.reconnect")}
              </button>
            ) : (
              <Link to="/records">{t("capture.readOnly")}</Link>
            )}
          </p>
        )}
        {session.data && !canWrite && <ThoughtSuggestions text="" scope={scope} />}
      </section>
    </div>
  );
}
