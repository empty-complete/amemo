import { Button } from "@heroui/react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { textLang } from "../ui/lang";
import { MovingRows } from "../ui/motion/RowsMove";
import type { Bridge, DeviceEntry, Lang } from "./bridge";

/** States whose draft is edited in place (same ID, same vault); anything else opens as a new draft. */
const IN_PLACE = new Set(["pending", "typing", "private", "unbound", "other_vault"]);

type Saving =
  | { state: "idle" }
  | { state: "saving" }
  | { state: "saved" }
  | { state: "failed"; message: string };

const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

/** Start screen while amemo is stopped, paused or failed: an independent place to write and read quick-capture
 * drafts. Each draft keeps its ID; "Saved on device" appears only after the shell wrote it with fsync, and the
 * service delivers it to the base once at its next start (amemo/drafts.py). */
export function OfflineDrafts({ bridge, lang }: { bridge: Bridge; lang: Lang }) {
  const { t } = useTranslation();
  const titleId = useId();
  const [drafts, setDrafts] = useState<DeviceEntry[]>([]);
  const [id, setId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [original, setOriginal] = useState<DeviceEntry | null>(null);
  const [openingLang, setOpeningLang] = useState(lang);
  const generation = useRef(0);
  const [writing, setWriting] = useState(false);
  const [saving, setSaving] = useState<Saving>({ state: "idle" });

  useEffect(() => {
    let live = true;
    bridge.drafts.list().then(
      (found) => live && setDrafts(found),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bridge]);
  const reload = () =>
    bridge.drafts.list().then(
      (found) => setDrafts(found),
      () => {},
    );

  async function save() {
    if (!text.trim() || writing) return;
    const draftId = id ?? newId();
    const sent = generation.current;
    setId(draftId);
    setWriting(true);
    setSaving({ state: "saving" });
    try {
      await bridge.drafts.save({
        id: draftId,
        text,
        slot: original?.slot ?? textLang(text, openingLang),
        about: original?.about ?? null,
      });
      if (sent === generation.current) setSaving({ state: "saved" });
      void reload();
    } catch (e) {
      if (sent === generation.current) {
        setSaving({ state: "failed", message: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      setWriting(false);
    }
  }

  function open(d: DeviceEntry | null) {
    // a held or delivering generation is recovered as a new thought: its own key is already taken
    generation.current++;
    setOpeningLang(lang);
    setOriginal(d);
    setId(d && IN_PLACE.has(d.state) ? d.id : null);
    setText(d?.text ?? "");
    setSaving({ state: "idle" });
  }

  return (
    <section className="st__card st__drafts" aria-labelledby={titleId}>
      <h2 id={titleId}>{t("start.drafts.title")}</h2>
      <p className="wz__lead">{t("start.drafts.lead")}</p>
      <textarea
        className="fld"
        aria-label={t("start.drafts.text")}
        rows={5}
        value={text}
        onChange={(e) => {
          generation.current++;
          setText(e.target.value);
          setSaving({ state: "idle" });
        }}
      />
      {saving.state === "failed" ? (
        <p className="wz__error" role="alert">
          {t("start.drafts.failed", { message: saving.message })}{" "}
          <button type="button" onClick={() => void save()}>
            {t("start.retry_short")}
          </button>
        </p>
      ) : (
        <p role="status">
          {saving.state === "saving"
            ? t("start.drafts.saving")
            : saving.state === "saved"
              ? t("start.drafts.saved")
              : ""}
        </p>
      )}
      <div className="st__actions">
        <Button className="wz__primary" isDisabled={!text.trim() || writing} onPress={() => void save()}>
          {t("start.drafts.save")}
        </Button>
        <Button variant="outline" onPress={() => open(null)}>
          {t("start.drafts.new")}
        </Button>
      </div>
      {drafts.length > 0 && (
        <MovingRows
          aria-label={t("start.drafts.list")}
          className="st__list"
          order={drafts.map((d) => d.file).join(" ")}
        >
          {drafts.map((d) => (
            <li key={d.file}>
              <button type="button" aria-current={d.id === id || undefined} onClick={() => open(d)}>
                {d.text.trim().split("\n")[0]?.slice(0, 80)}
              </button>{" "}
              <span className="st__state">
                {t(`start.drafts.state.${d.state}`, { defaultValue: t("start.drafts.state.held") })}
              </span>
            </li>
          ))}
        </MovingRows>
      )}
    </section>
  );
}
