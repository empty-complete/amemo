// «Документы и поиск» (G25; спецификация приложения для Windows: папку документов и смысловой поиск «можно задать и
// выключить потом в Настройках»): папка документов, смысловой поиск и распознавание сканов. Пишет те же ключи
// amemo.toml, что мастер и команды; заданное окружением службы не меняется и так и подписано.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { formatSize } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { useFolderPicker } from "../../ui/pickFolder";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { Row, Switch } from "./Row";
import "./settings.css";
import "./i18n/load";
import "../documents/i18n/load";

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

/** Байты — в мегабайтах для строки «Скачано 120 из 250 МБ». */
const MB = (bytes: number | undefined) => Math.round((bytes ?? 0) / 1048576);

export function DocumentSettings() {
  const { t, i18n } = useTranslation();
  const langName = (code: string) => ocrLanguageName(code, i18n.language);
  const qc = useQueryClient();
  const view = useQuery({
    queryKey: KEY,
    queryFn: async () => data(await api.GET("/settings/documents")),
    // пока модель считает вектора, строка поиска обновляется сама
    // пока модель считает вектора, строка поиска обновляется сама; пока качается модель — полоса раз в секунду
    refetchInterval: (query) => {
      const s = query.state.data?.search;
      if (s?.download && ["downloading", "preparing"].includes(s.download.state)) return 1_000;
      return s?.state === "loading" ? 5_000 : false;
    },
  });
  // «Скачать» модель поиска (G25b): только по нажатию; служба качает в фоне и отдаёт, сколько уже скачано
  const download = useMutation({
    mutationFn: async () => data(await api.POST("/settings/documents/model")),
    onSuccess: (fresh) => qc.setQueryData(KEY, fresh),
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
  const got = search.download;
  const busy = !!got && (got.state === "downloading" || got.state === "preparing");
  const fetchable =
    !search.locked &&
    search.state === "unavailable" &&
    (search.why === "no_model" || search.why === "other_model");
  // the ticked chips under the row already name the languages: no second line of them
  const chips = v.ocr.mode !== "none" && v.ocr.choices.length > 0;
  // switched on and nothing works: no chosen language is on this computer (a chip below downloads it)
  const ocrHint = v.ocr.locked
    ? env
    : !v.ocr.working.length
      ? t(v.ocr.mode === "none" ? "docset.ocr_off" : "docset.ocr_no_language")
      : chips
        ? undefined
        : t("docset.ocr_working", { langs: v.ocr.working.map(langName).join(", ") });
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
      {(fetchable || busy || got?.state === "failed") && (
        <Row
          label={t("docset.model")}
          hint={busy ? undefined : t("docset.model_size", { mb: MB(got?.total) })}
        >
          {busy && got ? (
            <span className="docset__progress">
              <progress
                aria-label={t("docset.model")}
                max={got.total || 1}
                value={got.state === "preparing" ? got.total : got.bytes}
              />
              <span className="muted" role="status">
                {got.state === "preparing"
                  ? t("docset.search_preparing")
                  : t("docset.model_progress", { done: MB(got.bytes), total: MB(got.total) })}
              </span>
            </span>
          ) : (
            <>
              <Button
                size="sm"
                variant="secondary"
                isDisabled={download.isPending}
                onPress={() => download.mutate()}
              >
                <Icon name="download" />
                {t("docset.model_download")}
              </Button>
              {(got?.state === "failed" || download.isError) && (
                <span className="fielderr" role="alert">
                  {download.isError
                    ? errorText(download.error, t("region.offline"))
                    : t("docset.model_failed")}
                </span>
              )}
            </>
          )}
        </Row>
      )}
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
      {chips && (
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
      <PageText />
      <Copies />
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

/** «Текст документов: 1,2 ГБ» and «Очистить» (lit-11): the text of versions no record cites that are not the newest. */
function PageText() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const size = useQuery({
    queryKey: ["documents", "text"],
    queryFn: async () => data(await api.GET("/documents/text")),
  });
  const unused = useMutation({
    mutationFn: async () => data(await api.POST("/documents/text/forget-unused")),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["documents", "text"] }),
  });
  if (!size.data) return null;
  return (
    <Row
      label={t("docset.text_size", { size: formatSize(size.data.size, i18n.language) })}
      info={t("docset.text_info")}
    >
      <Button size="sm" variant="secondary" isDisabled={unused.isPending} onPress={() => unused.mutate()}>
        <Icon name="trash" />
        {t("docset.text_clear")}
      </Button>
      {unused.error && (
        <span className="fielderr" role="alert">
          {errorText(unused.error, t("region.offline"))}
        </span>
      )}
    </Row>
  );
}

/** «Копии: 214 файлов, 3,1 ГБ» and «Убрать копии» (lit-10b): first how many go, how many exist nowhere else and the
 * drives the files stay on, then «Убрать» starts the work with a count and «Стоп». */
function Copies() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const counts = useQuery({
    queryKey: ["documents", "copies"],
    queryFn: async () => data(await api.GET("/documents/copies")),
  });
  const preview = useQuery({
    queryKey: ["documents", "copies", "preview"],
    queryFn: async () => data(await api.GET("/documents/copies/preview")),
    enabled: asking,
  });
  const remove = useMutation({
    mutationFn: async () => data(await api.POST("/documents/copies/remove", { body: { all: true } })),
    onSuccess: () => {
      setAsking(false);
      void qc.invalidateQueries({ queryKey: ["documents"] });
    },
  });
  if (!counts.data?.files) return null;
  const p = preview.data;
  const err = preview.error ?? remove.error;
  return (
    <Row
      label={t("docs.copies.count", {
        count: counts.data.files,
        size: formatSize(counts.data.bytes, i18n.language),
      })}
    >
      {asking && p ? (
        <span className="docset__ask">
          <span>
            {t("docs.copies.will", { count: p.will })}
            {p.nowhere > 0 && ` ${t("docs.copies.nowhere", { count: p.nowhere })}`}
          </span>
          {p.drives.length > 0 && (
            <small className="muted">{t("docs.copies.drives", { drives: p.drives.join(", ") })}</small>
          )}
          <span className="docset__do">
            <Button size="sm" variant="ghost" isDisabled={remove.isPending} onPress={() => setAsking(false)}>
              {t("docs.copies.do.cancel")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              isDisabled={remove.isPending || p.will === 0}
              onPress={() => remove.mutate()}
            >
              {t("docs.copies.do.confirm")}
            </Button>
          </span>
        </span>
      ) : (
        <Button
          size="sm"
          variant="secondary"
          isPending={asking && !err}
          onPress={() => (asking ? void preview.refetch() : setAsking(true))}
        >
          <Icon name="trash" />
          {t("docs.copies.do.remove")}
        </Button>
      )}
      {err && (
        <span className="fielderr" role="alert">
          {errorText(err, t("region.offline"))}
        </span>
      )}
    </Row>
  );
}
