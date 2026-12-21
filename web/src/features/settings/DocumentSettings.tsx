// «Документы и поиск» (G25; спецификация приложения для Windows: папку документов и смысловой поиск «можно задать и
// выключить потом в Настройках»): папка документов, смысловой поиск и распознавание сканов. Пишет те же ключи
// amemo.toml, что мастер и команды; заданное окружением службы не меняется и так и подписано.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { PillSelect } from "../../ui/PillSelect";
import { RegionState } from "../../ui/RegionState";
import { Row, Switch } from "./Row";
import "./settings.css";

type View = components["schemas"]["DocumentSettings"];
type Change = {
  docs?: string | null;
  semantic?: boolean;
  ocr?: View["ocr"]["mode"];
  ocr_languages?: string[];
};

const KEY = ["settings-documents"];

export function DocumentSettings() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: KEY,
    queryFn: async () => data(await api.GET("/settings/documents")),
  });
  const save = useMutation({
    mutationFn: async (body: Change) => data(await api.PUT("/settings/documents", { body: body as never })),
    onSuccess: (fresh) => qc.setQueryData(KEY, fresh),
  });
  const [path, setPath] = useState("");
  const shown = view.data?.docs.path ?? "";
  useEffect(() => setPath(shown), [shown]);
  if (view.error)
    return (
      <RegionState
        state="error"
        message={errorText(view.error, t("region.offline"))}
        retry={() => void view.refetch()}
      />
    );
  const v = view.data;
  if (!v) return <RegionState state="loading" />;
  const env = t("docset.env");
  const putDocs = () => {
    const next = path.trim();
    if (next !== shown) save.mutate({ docs: next || null });
  };
  const langs = v.ocr.languages;
  const toggle = (lang: string, on: boolean) => {
    const rest = langs.filter((l) => l !== lang && v.ocr.choices.includes(l));
    const next = on ? [...rest, lang] : rest;
    if (next.length) save.mutate({ ocr_languages: next });
  };
  const searchHint = v.search.locked
    ? env
    : v.search.semantic === "used"
      ? t("docset.search_used")
      : v.search.on
        ? t("docset.search_preparing")
        : t("docset.search_off");
  const ocrHint = v.ocr.locked
    ? env
    : v.ocr.working.length
      ? t("docset.ocr_working", { langs: v.ocr.working.map((l) => t(`docset.lang.${l}`)).join(", ") })
      : t("docset.ocr_off");
  return (
    <>
      <Row
        label={t("docset.docs")}
        info={t("docset.docs_info")}
        hint={v.docs.locked ? env : v.docs.path && !v.docs.exists ? t("docset.docs_missing") : undefined}
      >
        <input
          className="fld"
          aria-label={t("docset.docs")}
          value={path}
          placeholder={t("docset.docs_none")}
          spellCheck={false}
          disabled={v.docs.locked || save.isPending}
          onChange={(e) => setPath(e.target.value)}
          onBlur={putDocs}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              putDocs();
            }
          }}
        />
      </Row>
      <Row label={t("docset.search")} info={t("docset.search_info")} hint={searchHint}>
        <Switch
          label={t("docset.search")}
          checked={v.search.on}
          disabled={v.search.locked || save.isPending}
          onChange={(on) => save.mutate({ semantic: on })}
        />
      </Row>
      <Row label={t("docset.ocr")} info={t("docset.ocr_info")} hint={ocrHint}>
        <span className="docset__ocr">
          {v.ocr.locked ? (
            <span>{t(`docset.ocr_${v.ocr.mode === "tesseract" ? "on" : v.ocr.mode}`)}</span>
          ) : (
            <PillSelect
              label={t("docset.ocr")}
              value={v.ocr.mode}
              onChange={(mode) => save.mutate({ ocr: mode as View["ocr"]["mode"] })}
            >
              <option value="auto">{t("docset.ocr_auto")}</option>
              <option value="tesseract">{t("docset.ocr_on")}</option>
              <option value="none">{t("docset.ocr_none")}</option>
            </PillSelect>
          )}
          {v.ocr.mode !== "none" &&
            v.ocr.choices.map((lang) => (
              <label key={lang} className="docset__lang">
                <input
                  type="checkbox"
                  checked={langs.includes(lang)}
                  disabled={v.ocr.locked || save.isPending || (langs.length === 1 && langs.includes(lang))}
                  onChange={(e) => toggle(lang, e.target.checked)}
                />
                {t(`docset.lang.${lang}`)}
              </label>
            ))}
        </span>
      </Row>
      {save.isPending && (
        <p className="muted" role="status">
          {t("docset.saving")}
        </p>
      )}
      {save.error && (
        <p className="fielderr" role="alert">
          {errorText(save.error, t("region.offline"))}
        </p>
      )}
    </>
  );
}
