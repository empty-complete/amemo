// What a press in «Подключения» did, in one sentence: connected, updated, already so, or not. The service's reason
// in another language stands behind «Подробнее», never inside the sentence.
import { useTranslation } from "react-i18next";
import { RawDetails } from "../team/RawDetails";
import { readable } from "../team/words";
import type { ConnectionResult } from "./connections";
import "./i18n/load";

type Refused = "not_connected" | "not_updated" | "not_disconnected" | "check_failed";

export function Refusal({ said, reason }: { said: Refused; reason: string | null }) {
  const { t } = useTranslation();
  const why = reason && readable(reason) ? `: ${reason.replace(/\.$/, "")}` : "";
  return (
    <>
      <p className="conn__check" role="status" data-ok={false}>
        {t(`connections.${said}`, { why })}
      </p>
      <RawDetails text={reason} />
    </>
  );
}

/** `update` — the press was «Обновить плагин»: the answer is about the plugin, not the connection. */
export function Outcome({ done, update }: { done: ConnectionResult; update: boolean }) {
  const { t } = useTranslation();
  if (!done.ok) return <Refusal said={update ? "not_updated" : "not_connected"} reason={done.error} />;
  if (done.left)
    return (
      <>
        <p className="conn__check" role="status" data-ok>
          {t(`connections.left.${done.left}`)}
        </p>
        {/* the plugin file the person uploads: where it lies */}
        {done.left === "upload_plugin" && done.notes[0] && (
          <p className="conn__detail muted">{done.notes[0]}</p>
        )}
      </>
    );
  const said = update ? (done.changed ? "updated" : "newest") : done.changed ? "done" : "already";
  return (
    <p className="conn__check" role="status" data-ok>
      {t(`connections.${said}`)}
    </p>
  );
}
