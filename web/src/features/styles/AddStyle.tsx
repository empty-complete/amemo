// «Из файла» (literature 8.7): a .csl file is checked by the service and joins the table. The same file — «Уже
// есть.»; another file with the same name — «Заменить стиль?» and «Заменить»; a dependent style without its parent —
// «Нужен стиль: Nature.» and «Скачать», which brings the parent and adds the file again.
import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { type StyleTable, styleApi } from "../../api/references";
import { FileButton } from "../../ui/FileButton";
import { Fault, Row } from "../settings/Row";

type Ask = { kind: "replace"; body: string } | { kind: "parent"; body: string; parent: string; name: string };

export function AddStyle({
  onAdded,
  disabled,
}: {
  onAdded: (table: StyleTable) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [fileName, setFileName] = useState("");
  const [bad, setBad] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (bad) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [bad]);
  const [line, setLine] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  async function send(body: string, replace = false) {
    setBusy(true);
    setLine("");
    setAsk(null);
    try {
      onAdded(await styleApi.add(body, replace));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "";
      const extra = e instanceof ApiError ? e.extra : {};
      if (code === "style_known") setLine(t("styles.known"));
      else if (code === "style_replace") setAsk({ kind: "replace", body });
      else if (code === "style_parent")
        setAsk({
          kind: "parent",
          body,
          parent: String(extra.parent ?? ""),
          name: String(extra.name ?? extra.parent),
        });
      else if (code === "style_broken") setBad(true);
      else setLine(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
    }
  }
  async function read(file: File) {
    setBusy(true);
    setFileName(file.name);
    setBad(false);
    setLine("");
    setAsk(null);
    try {
      const body = await file.text();
      if (body.trim()) await send(body);
      else setBad(true);
    } catch {
      setBad(true);
    } finally {
      setBusy(false);
    }
  }
  async function parentThenFile(a: Extract<Ask, { kind: "parent" }>) {
    setBusy(true);
    try {
      await styleApi.fetch(a.parent);
    } catch (e) {
      setLine(
        e instanceof ApiError && e.code === "style_offline" ? t("styles.offline") : t("styles.nothing"),
      );
      setBusy(false);
      return;
    }
    await send(a.body);
  }
  return (
    <>
      <Row
        ref={row}
        label={t("styles.file")}
        info={t("styles.file_info")}
        value={
          bad ? (
            <span className="styles-set__fault">
              <Fault role="alert">{t("styles.bad", { file: fileName })}</Fault>
            </span>
          ) : undefined
        }
      >
        <FileButton
          accept={[".csl"]}
          disabled={disabled || busy}
          onFiles={([file]) => file && void read(file)}
        >
          {t("styles.do.file")}
        </FileButton>
      </Row>
      {(line || ask) && (
        <p className="styles-set__line" role="status">
          {line}
          {ask?.kind === "replace" && (
            <>
              {t("styles.replace")}
              <Button size="sm" variant="outline" isDisabled={busy} onPress={() => void send(ask.body, true)}>
                {t("styles.do.replace")}
              </Button>
            </>
          )}
          {ask?.kind === "parent" && (
            <>
              {t("styles.parent", { name: ask.name })}
              <Button size="sm" variant="outline" isDisabled={busy} onPress={() => void parentThenFile(ask)}>
                {t("styles.do.download")}
              </Button>
            </>
          )}
        </p>
      )}
    </>
  );
}
