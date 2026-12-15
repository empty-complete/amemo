import { useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { Icon } from "../../ui/icons";
import { canWave, playSaveWave, stopSaveWave } from "../../ui/motion/saveWave";
import { useProfileName } from "../settings/profile";
import { DictationButton } from "../speech/DictationButton";
import { QuickWrite } from "../write/QuickWrite";
import { ThoughtSuggestions } from "./ThoughtSuggestions";
import "./capture.css";

const searchInput = '[role="search"] input';
const returnFocus = new Map<number, { key: string; selector: string; noteRef?: string }>();

function greeting(hour: number) {
  if (hour < 5) return "capture.night";
  if (hour < 12) return "capture.morning";
  if (hour < 18) return "capture.afternoon";
  return "capture.evening";
}

export function CaptureHome({ mapEnabled }: { mapEnabled: boolean }) {
  const { t } = useTranslation();
  const { name } = useProfileName();
  const session = useQuery(q.session());
  const scope = JSON.stringify([session.data?.base, session.data?.agent]);
  const canWrite = session.data?.can_write;
  const [receipt, setReceipt] = useState<{ scope: string; ref: string; wave?: boolean } | null>(null);
  useEffect(() => stopSaveWave, []);
  const saved = receipt?.scope === scope ? receipt.ref : undefined;
  useEffect(() => {
    if (canWrite && window.matchMedia("(pointer: fine)").matches && document.activeElement === document.body)
      document
        .querySelector<HTMLTextAreaElement>("textarea[data-home-input]")
        ?.focus({ preventScroll: true });
  }, [canWrite]);
  const router = useRouter();
  useLayoutEffect(() => {
    const entry = router.state.location.state;
    const previous = returnFocus.get(entry.__TSR_index);
    if (previous?.key && previous.key === entry.__TSR_key) {
      const source =
        previous.noteRef &&
        Array.from(document.querySelectorAll<HTMLElement>("[data-thought-ref]")).find(
          (link) => link.dataset.thoughtRef === previous.noteRef,
        );
      (source || document.querySelector<HTMLElement>(previous.selector))?.focus({ preventScroll: true });
    }
    return router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
      const state = fromLocation?.state;
      if (!state?.__TSR_key || state.__TSR_index === toLocation.state.__TSR_index) return;
      const active = document.activeElement;
      const noteRef = active instanceof HTMLElement ? active.dataset.thoughtRef : undefined;
      const selector = noteRef
        ? ".thought-suggestions h2"
        : [searchInput, ".map-entry"].find((candidate) => active?.closest(candidate));
      if (selector) returnFocus.set(state.__TSR_index, { key: state.__TSR_key, selector, noteRef });
      else returnFocus.delete(state.__TSR_index);
    });
  }, [router]);
  return (
    <div className="capture-home">
      {mapEnabled && (
        <Link to="/" search={{ view: "map" }} className="map-entry">
          <Icon name="mapNodes" />
          {t("map.name")}
        </Link>
      )}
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
            focusSearch={() => document.querySelector<HTMLInputElement>(searchInput)?.focus()}
            home={{
              scope,
              belowComposer: (text) => (
                <>
                  {saved && (
                    <div key={saved} className="capture-receipt" role="status">
                      {!receipt?.wave && (
                        <span className="capture-flight" aria-hidden="true">
                          ✦
                        </span>
                      )}
                      <Icon name="check" />
                      <span>{t("capture.saved")}</span>
                      <Link to="/atom/$ref" params={{ ref: saved }} search={{ view: "human" }}>
                        {t("capture.open")}
                      </Link>
                    </div>
                  )}
                  <ThoughtSuggestions text={text} scope={scope} />
                </>
              ),
              onSaved: (ref) => {
                // the wave starts at the save button, read now: the button goes once the field is empty
                const button = document.querySelector<HTMLElement>(".thought-submit");
                const root = button?.closest("main");
                const content = root?.firstElementChild;
                const wave = !!button && !!root && content instanceof HTMLElement && canWave();
                setReceipt({ scope, ref, wave });
                if (wave) void playSaveWave(root, content, button.getBoundingClientRect());
              },
              // dictation belongs to the device of a local service: off on a team server (Session.off)
              dictation: (onTranscript, disabled, onBusyChange) =>
                session.data?.off?.includes("speech") ? null : (
                  <DictationButton
                    onTranscript={onTranscript}
                    disabled={disabled}
                    onBusyChange={onBusyChange}
                  />
                ),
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
