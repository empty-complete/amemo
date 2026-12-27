// One line about Zotero (literature design 9.1): what the service saw when it asked the local Zotero. Ready says
// nothing. A refusal of a press (409 zotero_closed and others) is shown by the same line.
import { useTranslation } from "react-i18next";
import "./i18n/load";

export type ZoteroLine = "ready" | "closed" | "silent" | "forbidden" | "version" | "wsl";

const KEYS: Record<Exclude<ZoteroLine, "ready">, string> = {
  closed: "zotero.closed",
  silent: "zotero.silent",
  forbidden: "zotero.allow",
  version: "zotero.version",
  wsl: "zotero.wsl",
};

/** The kind of a refusal of the service (error code zotero_closed …) as a line of this section, or null. */
export function lineOfCode(code: string | undefined): ZoteroLine | null {
  const kind = code?.startsWith("zotero_") ? code.slice("zotero_".length) : "";
  return kind in KEYS ? (kind as ZoteroLine) : null;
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
