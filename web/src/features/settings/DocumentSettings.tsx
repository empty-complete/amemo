// «Документы и поиск» (G25; спецификация приложения для Windows: папку документов и смысловой поиск «можно задать и
// выключить потом в Настройках»): папка документов, смысловой поиск и распознавание сканов. Пишет те же ключи
// amemo.toml, что мастер и команды; заданное окружением службы не меняется и так и подписано.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { IconButton } from "../../ui/IconButton";
import { useFolderPicker } from "../../ui/pickFolder";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Row, Switch } from "./Row";
import "./settings.css";
import "./i18n/load";

type View = components["schemas"]["DocumentSettings"];
type Change = {
  docs?: string | null;
  semantic?: boolean;
  ocr?: View["ocr"]["mode"];
  ocr_languages?: string[];
};

const KEY = ["settings-documents"];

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

export function DocumentSettings() {
  const { t, i18n } = useTranslation();
  const langName = (code: string) => ocrLanguageName(code, i18n.language);
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: KEY,
    queryFn: async () => data(await api.GET("/settings/documents")),
    // пока модель считает вектора, строка поиска обновляется сама
    refetchInterval: (query) => (query.state.data?.search.state === "loading" ? 5_000 : false),
  });
  const save = useMutation({
    mutationFn: async (body: Change) => data(await api.PUT("/settings/documents", { body: body as never })),
    onSuccess: (fresh) => qc.setQueryData(KEY, fresh),
    // отказ (например, язык не скачался) — строка показывает то, что действует на самом деле (D6)
    onError: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const [path, setPath] = useState("");
  const picker = useFolderPicker();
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
  // папки нет или путь не полный — своя строка под полем, а не общий заголовок ошибки (C17, C20)
  const noFolder =
    save.error instanceof ApiError && save.error.code === "not_a_folder"
      ? (save.variables?.docs ?? path)
      : null;
  const putDocs = () => {
    const next = path.trim();
    if (next !== shown) save.mutate({ docs: next || null });
  };
  const langs = v.ocr.languages;
  // галочка — язык задан и есть на устройстве (C15): заданный, но не скачанный язык не выглядит включённым
  const ticked = langs.filter((l) => v.ocr.installed.includes(l));
  const toggle = (lang: string, on: boolean) => {
    // уже заданные языки, которых нет в списке выбора, не теряются (C12)
    const rest = ticked.filter((l) => l !== lang);
    const next = on ? [...rest, lang] : rest;
    if (next.length) save.mutate({ ocr_languages: next });
  };
  // что скачивается этим сохранением: показывается, пока оно идёт (C11)
  const pending = save.variables;
  const fetching = !save.isPending
    ? []
    : pending?.ocr_languages
      ? pending.ocr_languages.filter((l) => !v.ocr.installed.includes(l))
      : pending?.ocr === "tesseract"
        ? langs.filter((l) => !v.ocr.installed.includes(l))
        : [];
  // настоящее состояние, а не «включается» навсегда (C13, C16)
  const search = v.search;
  const searchState =
    search.state === "works"
      ? t("docset.search_used")
      : search.state === "off"
        ? t("docset.search_off")
        : search.state === "loading"
          ? search.missing
            ? t("docset.search_loading_left", { count: search.missing })
            : t("docset.search_preparing")
          : t("docset.search_cannot", { why: t(`docset.why.${search.why ?? "failed"}`) });
  const searchHint = search.locked ? `${env} · ${searchState}` : searchState;
  const ocrHint = v.ocr.locked
    ? env
    : v.ocr.working.length
      ? t("docset.ocr_working", { langs: v.ocr.working.map(langName).join(", ") })
      : t("docset.ocr_off");
  return (
    <>
      <Row
        wide
        label={t("docset.docs")}
        info={t("docset.docs_info")}
        hint={v.docs.locked ? env : v.docs.path && !v.docs.exists ? t("docset.docs_missing") : undefined}
      >
        {/* the folder dialog of the desktop app, as for a project folder; a browser keeps the typed path */}
        <span className="projbind__path">
          <input
            className="fld"
            aria-label={t("docset.docs")}
            value={path}
            placeholder={t("docset.docs_none")}
            title={path || undefined}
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
          {picker.available && !v.docs.locked && (
            <IconButton
              icon="folder"
              label={t("crystals.project_folder_browse")}
              isDisabled={picker.open || save.isPending}
              onPress={async () => {
                const picked = await picker.pick(path || shown);
                if (!picked) return;
                setPath(picked);
                if (picked !== shown) save.mutate({ docs: picked });
              }}
            />
          )}
        </span>
        {picker.failed && <span className="muted">{t("crystals.project_folder_typed")}</span>}
        {noFolder && (
          <span className="fielderr" role="alert">
            {t("docset.docs_not_found", { path: noFolder })}
          </span>
        )}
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
        {v.ocr.locked ? (
          <span>{t(`docset.ocr_${v.ocr.mode === "tesseract" ? "on" : v.ocr.mode}`)}</span>
        ) : (
          <Select
            label={t("docset.ocr")}
            value={v.ocr.mode}
            disabled={save.isPending}
            onChange={(mode) => save.mutate({ ocr: mode as View["ocr"]["mode"] })}
          >
            <option value="auto">{t("docset.ocr_auto")}</option>
            <option value="tesseract">{t("docset.ocr_on")}</option>
            <option value="none">{t("docset.ocr_none")}</option>
          </Select>
        )}
      </Row>
      {/* the languages of recognition: chips under the row, the whole width */}
      {v.ocr.mode !== "none" && v.ocr.choices.length > 0 && (
        <fieldset className="docset__langs" aria-label={t("docset.ocr")}>
          {v.ocr.choices.map((lang) => (
            <Check
              key={lang}
              look="chip"
              checked={ticked.includes(lang)}
              disabled={v.ocr.locked || save.isPending || (ticked.length === 1 && ticked.includes(lang))}
              onChange={(on) => toggle(lang, on)}
            >
              {langName(lang)}
            </Check>
          ))}
        </fieldset>
      )}
      {save.isPending && (
        <p className="muted" role="status">
          {fetching.length
            ? t("docset.fetching", { langs: fetching.map(langName).join(", ") })
            : t("docset.saving")}
        </p>
      )}
      {save.error && !noFolder && (
        <p className="fielderr" role="alert">
          {errorText(save.error, t("region.offline"))}
        </p>
      )}
    </>
  );
}
