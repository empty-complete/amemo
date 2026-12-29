import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SelectionPill } from "../../../ui/amorph/SelectionPill";
import { IconButton } from "../../../ui/IconButton";
import { play } from "../../../ui/motion/chips";
import { fadeBehind, fadeIn, travels } from "../../../ui/motion/slide";
import type { useDictation } from "../../speech/DictationButton";
import type { Proposal } from "./text";
import "./voice.css";

type Mode = "insert" | "change";
type Props = {
  speech: ReturnType<typeof useDictation>;
  start: () => void;
  mode?: Mode;
  canChange: boolean;
  toggle: () => void;
  busy?: boolean;
  order?: string;
  warning?: string;
  offer?: Proposal;
  error?: string;
  enter: () => void;
  close: () => void;
};

function Time() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const at = Date.now();
    const id = setInterval(() => setSeconds(Math.floor((Date.now() - at) / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="voice__time">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </span>
  );
}

function Working({ close }: Pick<Props, "close">) {
  const { t } = useTranslation();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <span className="voice__words" role="status">
        {t("voice.editing")}
      </span>
      {slow && (
        <button type="button" className="smallbtn" onClick={close}>
          {t("voice.stop")}
        </button>
      )}
    </>
  );
}

function Summary({ offer, enter, close }: Pick<Props, "enter" | "close"> & { offer: Proposal }) {
  const { t } = useTranslation();
  const warnings = [...offer.numbers, ...offer.negations.map((n) => t(`voice.${n}`))];
  return (
    <>
      <div role="status" className="voice__words">
        {t("voice.changed", { count: offer.changes.length })}
        {warnings.length > 0 && <strong>{warnings.join(" · ")}</strong>}
      </div>
      <button type="button" className="smallbtn" onClick={close}>
        {t("speech.cancel")}
      </button>
      <button type="button" className="pillbtn" onClick={enter}>
        {t("voice.accept")}
      </button>
    </>
  );
}

export function Strip({
  speech,
  start,
  mode,
  canChange,
  toggle,
  busy,
  order,
  warning,
  offer,
  error,
  enter,
  close,
}: Props) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const open = !!mode;
  useLayoutEffect(() => {
    if (!open) return;
    const el = box.current;
    const column = el?.parentElement;
    if (!el || !column) return;
    // The column can move when the panel or the history opens. On a phone the whole page scrolls.
    const place = () => {
      const { left, width } = column.getBoundingClientRect();
      el.style.left = `${left + width / 2}px`;
      el.style.setProperty("--column", `${width}px`);
      const screen = window.visualViewport;
      const bottom = screen ? Math.max(0, window.innerHeight - screen.offsetTop - screen.height) : 0;
      el.style.setProperty("--keyboard", `${bottom}px`);
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(column);
    if (column.parentElement) size.observe(column.parentElement);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    if (!column.closest(".rec__page")?.contains(document.activeElement)) el.focus({ preventScroll: true });
    if (travels())
      play(
        el,
        [
          { scale: "0.96", opacity: 0 },
          { scale: "1", opacity: 1 },
        ],
        300,
        "--sp-size",
      );
    else fadeIn(el);
    return () => {
      size.disconnect();
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
      fadeBehind(el, 200);
    };
  }, [open]);
  const listening = speech.phase === "recording";
  const prompt = listening ? speech.interim || t(`voice.${mode}_prompt`) : t("voice.recognising");
  const choice = (what: Mode) => (
    <button
      type="button"
      data-pill-key={what}
      aria-pressed={mode === what}
      disabled={!listening}
      onClick={() => mode !== what && toggle()}
    >
      {t(`voice.${what}`)}
    </button>
  );
  if (!open)
    return (
      <div className="voice-start">
        <IconButton icon="mic" label={t("speech.idle")} placement="top" onPress={start} />
      </div>
    );
  return (
    <div key="open" ref={box} className="voice-anchor voice" tabIndex={-1}>
      {offer ? (
        <Summary offer={offer} enter={enter} close={close} />
      ) : (
        <>
          {error ? (
            <>
              <span className="voice__words" role="alert">
                {error}
              </span>
              <button type="button" className="smallbtn" onClick={enter}>
                {t("speech.retry")}
              </button>
            </>
          ) : order ? (
            <>
              <span className="voice__words" role="status">
                {order}
                {warning && <strong>{warning}</strong>}
              </span>
              <button type="button" className="pillbtn" onClick={enter}>
                {t("voice.change")}
              </button>
            </>
          ) : busy ? (
            <Working close={close} />
          ) : (
            <>
              {speech.microphone}
              <div className="voice__words">
                <span role="status">
                  {speech.phase === "starting" ? t("speech.status_starting") : prompt}
                </span>
                {canChange && listening && (
                  <div className="voice__modes">
                    <SelectionPill className="chosen-mark" selected={mode} />
                    {choice("insert")}
                    {choice("change")}
                  </div>
                )}
              </div>
              {listening && <Time />}
            </>
          )}
          <IconButton icon="cross" label={t("window.close")} placement="top" onPress={close} />
        </>
      )}
    </div>
  );
}
