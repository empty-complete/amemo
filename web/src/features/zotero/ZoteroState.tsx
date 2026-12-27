// One line about Zotero (literature design 9.1): what the service saw when it asked the local Zotero. Ready says
// nothing. A refusal of a press (409 zotero_closed and others) and a reading that failed are shown by the same line.
import { useTranslation } from "react-i18next";
import "./i18n/load";

export type ZoteroLine =
  | "ready"
  | "closed"
  | "silent"
  | "forbidden"
  | "version"
  | "wsl"
  | "other_zotero"
  | "unread";

const KEYS: Record<Exclude<ZoteroLine, "ready">, string> = {
  closed: "zotero.closed",
  silent: "zotero.silent",
  forbidden: "zotero.allow",
  version: "zotero.version",
  wsl: "zotero.wsl",
  other_zotero: "zotero.send.other",
  unread: "zotero.unread",
};

/** The kind of a refusal of the service (error code zotero_closed …) as a line of this section, or null. */
export function lineOfCode(code: string | undefined): ZoteroLine | null {
  const kind = code?.startsWith("zotero_") ? code.slice("zotero_".length) : "";
  return kind in KEYS ? (kind as ZoteroLine) : null;
}

/** The line of a reading that failed earlier (job.result.error) while Zotero answers now: always one, so a failure is
 *  never silent. What still stands in the way (closed, forbidden) is said by the state of Zotero itself. */
export function lineOfFailure(error: string | undefined): ZoteroLine {
  return error === "silent" || error === "other_zotero" ? error : "unread";
}

export function ZoteroState({ line }: { line: ZoteroLine | null | undefined }) {
  const { t } = useTranslation();
  if (!line || line === "ready") return null;
  return (
    <p className="zotero__state" role="status">
      {t(KEYS[line])}
      {line === "forbidden" && <span className="muted"> {t("zotero.allow_note")}</span>}
    </p>
  );
}
