// Папка и сканы. В браузере без системного окна путь по-прежнему можно набрать.
import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { ChipField } from "../../ui/ChipField";
import { useFolderPicker } from "../../ui/pickFolder";
import { RegionState } from "../../ui/RegionState";
import { say } from "../write/submitQueue";
import { Gray, Row, Switch } from "./Row";
import { useDocumentSave, useDocumentSettings } from "./useDocumentSettings";
import "./settings.css";
import "./i18n/load";
import "../documents/i18n/load";

// коды tessdata, у которых нет тега языка BCP 47 напрямую (chi_sim, chi_tra); остальные — ISO 639 (rus, eng, deu)
const TESSDATA_TAG: Record<string, string> = { chi_sim: "zh-Hans", chi_tra: "zh-Hant" };

/** Имя языка распознавания на языке интерфейса (C12, C18): из Intl, а не из словаря на два языка; не нашлось —
 * сам код, но никогда не ключ словаря. */
export function ocrLanguageName(code: string, uiLang: string): string {
  const tag = TESSDATA_TAG[code] ?? code.split("_")[0] ?? code;
  try {
    const name = new Intl.DisplayNames([uiLang], { type: "language" }).of(tag);
    if (name && name !== tag) return name.charAt(0).toLocaleUpperCase(uiLang) + name.slice(1);
  } catch {
    // неизвестный тег — код
  }
  return code;
}

export function DocumentSettings({ scans }: { scans?: boolean }) {
  const { t, i18n } = useTranslation();
  const langName = (code: string) => ocrLanguageName(code, i18n.language);
  const { view, save } = useDocumentSettings();
  const folder = useDocumentSave();
  const [path, setPath] = useState("");
  const picker = useFolderPicker();
  const shown = view.data?.docs.path ?? "";
  useEffect(() => setPath(shown), [shown]);
  const v = view.data;
  const loaded = !!v;
  const switchRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (scans && loaded) switchRow.current?.querySelector("input")?.focus();
  }, [scans, loaded]);
  if (!v && view.error)
    return (
      <RegionState
        state="error"
        message={errorText(view.error, t("region.offline"))}
        retry={() => void view.refetch()}
      />
    );
  if (!v)
    return (
      <>
        <Row label={t("docset.docs")}>
          <Gray />
        </Row>
        <Row label={t("docset.ocr")}>
          <Gray of="switch" />
        </Row>
      </>
    );
  const choose = (next: string) => {
    if (next === shown || folder.isPending) return;
    folder.mutate(
      { docs: next || null },
      {
        onSuccess: () => {
          if (next)
            say("documents-folder", t("docset.docs_done"), t("write.undo"), () =>
              folder.mutate({ docs: shown || null }),
            );
        },
      },
    );
  };
  const error = save.error && errorText(save.error, t("region.offline"));
  const change = save.variables;
  const folderError =
    folder.error instanceof ApiError && folder.error.code === "not_a_folder"
      ? t("docset.docs_not_found", { path: folder.variables?.docs })
      : folder.error && errorText(folder.error, t("region.offline"));
  const native = picker.available && !picker.failed && !v.docs.locked;
  const { ocr } = v;
  const on = ocr.mode !== "none" || (save.isPending && change?.ocr === "tesseract");
  const ticked = ocr.languages.filter((l) => ocr.installed.includes(l));
  const asked = change?.ocr_languages ?? (change?.ocr === "tesseract" ? ocr.languages : []);
  const missing = asked.filter((l) => !ocr.installed.includes(l));
  const picked = save.isPending && asked.length ? asked : ticked;
  const options = [...new Set([...ocr.choices, ...picked])].map((id) => ({
    id,
    text: langName(id),
    chip: save.isPending && missing.includes(id) ? t("docset.fetching", { langs: langName(id) }) : undefined,
  }));
  return (
    <>
      <Row
        label={t("docset.docs")}
        info={t("docset.docs_info")}
        value={native && shown ? <span className="docs-path">{shown}</span> : undefined}
        fault={folderError || (shown && !v.docs.exists && t("docset.docs_missing"))}
        why={shown && !v.docs.exists && t("docset.docs_why")}
        hint={v.docs.locked && t("docset.env")}
      >
        {native ? (
          <Button
            size="sm"
            variant="outline"
            isDisabled={picker.open || folder.isPending}
            onPress={async () => {
              const next = await picker.pick(shown);
              if (next) choose(next);
            }}
          >
            {t("docs.do.choose")}
          </Button>
        ) : (
          <input
            className="fld"
            aria-label={t("docset.docs")}
            value={path}
            placeholder={t("docset.docs_none")}
            spellCheck={false}
            disabled={v.docs.locked || folder.isPending}
            onChange={(e) => setPath(e.target.value)}
            onBlur={() => choose(path.trim())}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
          />
        )}
      </Row>
      <Row
        ref={switchRow}
        label={t("docset.ocr")}
        info={t("docset.ocr_info")}
        hint={ocr.locked && t("docset.env")}
        fault={change?.ocr && !missing.length && error}
      >
        <Switch
          label={t("docset.ocr")}
          checked={on}
          disabled={ocr.locked || (save.isPending && !missing.length)}
          onChange={(active) => save.mutate({ ocr: active ? "tesseract" : "none" })}
        />
      </Row>
      {on && (
        <Row
          label={t("docset.ocr_langs")}
          info={!picked.length && t("docset.ocr_no_language")}
          tone="warning"
          fault={change?.ocr_languages && !missing.length && error}
        >
          <ChipField
            label={t("docset.ocr_langs")}
            groups={[{ id: "langs", options }]}
            value={picked}
            onChange={(next) => save.mutate({ ocr_languages: next })}
            allLabel={t("docset.ocr_pick")}
            disabled={ocr.locked || save.isPending}
            required
          />
        </Row>
      )}
      {save.isError &&
        missing.map((id) => (
          <Row key={id} label={langName(id)} fault={t("docset.failed")} why={t("docset.why_failed")}>
            <Button size="sm" variant="outline" onPress={() => change && save.mutate(change)}>
              {t("docset.retry")}
            </Button>
          </Row>
        ))}
    </>
  );
}
