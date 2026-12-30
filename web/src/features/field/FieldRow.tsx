import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { Focusable } from "react-aria-components";
import { q } from "../../api/queries";
import { Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { DictationButton } from "../speech/DictationButton";
import { useEnterKey } from "./keys";
import type { FieldSpeech } from "./useFieldSpeech";
import "./field.css";

function subscribe(change: () => void) {
  window.addEventListener("online", change);
  window.addEventListener("offline", change);
  return () => {
    window.removeEventListener("online", change);
    window.removeEventListener("offline", change);
  };
}

export function FieldRow({
  add,
  target,
  speech,
  label,
  ready,
  sending,
  disabled,
  stop,
  onRefuse,
}: {
  add?: ReactNode;
  target?: ReactNode;
  speech: FieldSpeech;
  label: string;
  ready: boolean;
  sending: boolean;
  disabled?: boolean;
  /** Something runs and there is nothing to send: the round button ends it. quiet: it only waits. */
  stop?: { label: string; quiet?: boolean; press: () => void };
  /** A press on the grey arrow: the field says why nothing goes. */
  onRefuse?: () => void;
}) {
  const { data } = useQuery({ ...q.session(), enabled: false });
  const enter = useEnterKey() === "send";
  const mic = data?.owner && data.can_write && !data.role && !data.off?.includes("speech");
  const online = useSyncExternalStore(subscribe, () => navigator.onLine);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!sending) {
      setWaiting(false);
      return;
    }
    const timer = setTimeout(() => setWaiting(true), 300);
    return () => clearTimeout(timer);
  }, [sending]);
  const spin = (sending && waiting) || speech.phase === "transcribing";
  const blocked = disabled || sending || speech.busy || (!ready && !speech.recording);
  const ends = speech.active ? undefined : stop;
  const name = ends?.label ?? label;
  return (
    <div className="field-row">
      {add}
      {target}
      {mic && (
        <DictationButton
          key={speech.button.resumeKey}
          {...speech.button}
          disabled={disabled || sending || (!online && !data?.local)}
        />
      )}
      <Tip text={enter && !ends ? `${label}  Enter` : name} placement="top">
        <Focusable>
          <button
            type="button"
            className="iconbtn field-row__send"
            aria-label={name}
            aria-keyshortcuts={
              ends ? undefined : enter ? "Enter Control+Enter Meta+Enter" : "Control+Enter Meta+Enter"
            }
            aria-disabled={(!ends && blocked) || undefined}
            aria-busy={sending || speech.phase === "transcribing" || undefined}
            data-quiet={ends?.quiet || undefined}
            onClick={() => (ends ? ends.press() : blocked ? onRefuse?.() : speech.send())}
          >
            {spin ? (
              <span className="field-row__wheel" aria-hidden="true" />
            ) : (
              <Icon name={ends ? "stop" : "sendUp"} />
            )}
          </button>
        </Focusable>
      </Tip>
    </div>
  );
}
