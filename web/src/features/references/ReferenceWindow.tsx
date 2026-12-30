// The window «Список» (literature 8.4, lit-23b and lit-24): the cards of the chosen records, a folder, a tag or the
// labels of a pasted text as a reference list. The style opens on the last choice (Elsevier at first); the order, the
// language and «Латиницей» are remembered on this computer (ui/remember). A style that sorts itself has no order; a
// style with its own language has no language; «Латиницей» is there for a CSL style when a card is not in Latin
// script. A long list is a job: «Готово 1 200 из 5 000» and «Стоп». One button copies; for LaTeX, into a file and the
// text of an article are in ⋯. A card without a year leads to its field.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import {
  type ReferenceJob,
  type ReferenceList,
  type ReferenceSource,
  referenceApi,
} from "../../api/references";
import { Check } from "../../ui/Check";
import type { Deed } from "../../ui/ChoiceBar";
import { More } from "../../ui/More";
import { Radios } from "../../ui/Radios";
import { keep, recall } from "../../ui/remember";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";
import { Group, Row } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { FromText } from "./FromText";
import { Lines } from "./Lines";
import { StyleSelect } from "./StyleSelect";
import "./i18n/load";
import "./references.css";

const ORDERS = ["cited", "alpha"] as const;
const LANGUAGES = ["en", "ru"] as const;
type Order = (typeof ORDERS)[number];
type Language = (typeof LANGUAGES)[number];
const LATIN = ["no", "yes"] as const;

/** What goes to the clipboard: the lines without marks, as formatted text and as plain text. */
export async function copyList(list: ReferenceList): Promise<void> {
  const Item = (globalThis as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (Item && navigator.clipboard?.write) {
    await navigator.clipboard.write([
      new Item({
        "text/html": new Blob([list.html], { type: "text/html" }),
        "text/plain": new Blob([list.text], { type: "text/plain" }),
      }),
    ]);
    return;
  }
  await navigator.clipboard.writeText(list.text);
}

function save(list: ReferenceList) {
  const href = URL.createObjectURL(new Blob([`${list.text}\n`], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = href;
  a.download = "references.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export default function ReferenceWindow({
  source: given,
  documents,
  left = [],
  onClose,
}: {
  source: ReferenceSource;
  documents?: number;
  /** Names of what was chosen and has no card (references/open.tsx). */
  left?: string[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const styles = useQuery({ queryKey: ["reference-styles"], queryFn: referenceApi.styles });
  const [style, setStyle] = useState<string | null>(null);
  const [order, setOrder] = useState<Order>(() => recall("refs-order", ORDERS, "cited"));
  const [language, setLanguage] = useState<Language>(() => recall("refs-language", LANGUAGES, "en"));
  const [latin, setLatin] = useState(() => recall("refs-latin", LATIN, "no") === "yes");
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (style === null && styles.data) setStyle(styles.data.last);
  }, [style, styles.data]);
  const picked = styles.data?.styles.find((s) => s.id === style);
  const gost = !!picked && picked.origin === "shipped" && picked.id.startsWith("gost-");
  const source: ReferenceSource = text?.trim() ? { text } : given;
  const options =
    documents == null
      ? { style: style ?? "", order, language, latin: latin && !gost }
      : { style: style ?? "", order: "cited" as const, language: "en" as const, latin: false };
  // a long list still printing with other options is stopped first: one list job runs at a time
  const printing = useRef<string | null>(null);
  const answer = useQuery({
    queryKey: ["reference-list", source, options],
    queryFn: async () => {
      const before = printing.current;
      printing.current = null;
      if (before) await referenceApi.stop(before).catch(() => undefined);
      return referenceApi.list(source, options);
    },
    enabled: style !== null,
    retry: false,
  });
  const jobId = answer.data && "job" in answer.data ? answer.data.job.id : null;
  const job = useQuery({
    queryKey: ["reference-job", jobId],
    queryFn: () => referenceApi.job(jobId ?? ""),
    enabled: jobId !== null,
    refetchInterval: (q) => (q.state.data?.job.state === "running" || !q.state.data ? 1000 : false),
  });
  const list: ReferenceList | undefined =
    answer.data && "lines" in answer.data ? answer.data : job.data?.list;
  const state = job.data?.job.state;
  const running: ReferenceJob["job"] | null =
    jobId && !job.data?.list && state !== "failed" && state !== "stopped" ? (job.data?.job ?? null) : null;
  // stopped by «Стоп» or by a restart of the service: the count stays, «Продолжить» asks for the list again
  const stopped = jobId && !job.data?.list && state === "stopped" ? (job.data?.job ?? null) : null;
  const runningId = running?.id ?? null;
  useEffect(() => {
    printing.current = runningId;
  }, [runningId]);
  const failed =
    (answer.error instanceof ApiError && answer.error.code === "style_broken") ||
    job.data?.failed === "style_broken";
  const [message, setMessage] = useState("");
  const copied = (work: Promise<void>) =>
    work.then(
      () =>
        setMessage(
          documents == null ? t("record.copied") : t("docs.page.copied", { count: list?.lines.length ?? 0 }),
        ),
      () => setMessage(t("record.copy_failed")),
    );
  const count = (n: number | null | undefined) => (n ?? 0).toLocaleString(i18n.language);
  const error = answer.error ?? job.error;
  const rest: Deed[] = [];
  if (list?.lines.length)
    rest.push(
      {
        id: "latex",
        label: t("refs.do.latex"),
        run: () => void copied(navigator.clipboard.writeText(list.latex)),
      },
      { id: "save", label: t("refs.do.save"), run: () => save(list) },
    );
  if (text === null) rest.push({ id: "text", label: t("refs.from_text"), run: () => setText("") });
  return (
    <Window
      title={t("refs.title")}
      className={documents == null ? "modal" : "modal docs-references"}
      onOpenChange={(open) => !open && onClose()}
    >
      {documents != null ? (
        <Group dense>
          <Row label={t("refs.style")}>
            {styles.data && style && (
              <StyleSelect styles={styles.data.styles} value={style} onChange={setStyle} />
            )}
          </Row>
          {list && (
            <Row
              label={t("docs.page.included")}
              value={t("docs.care.progress", { done: list.lines.length, total: documents })}
              info={list.lines.length < documents && t("docs.page.incomplete")}
            />
          )}
        </Group>
      ) : (
        <div className="refs__controls">
          {styles.data && style && (
            <StyleSelect styles={styles.data.styles} value={style} onChange={setStyle} />
          )}
          {picked && !picked.sorts && (
            <Radios
              row
              label={`${t("refs.do.cited")} / ${t("refs.do.alphabet")}`}
              value={order}
              onChange={(v) => {
                setOrder(v as Order);
                keep("refs-order", v);
              }}
              options={[
                { value: "cited", label: t("refs.do.cited") },
                { value: "alpha", label: t("refs.do.alphabet") },
              ]}
            />
          )}
          {picked && !picked.own_locale && !gost && (
            <Select
              label={t("refs.language")}
              value={language}
              onChange={(v) => {
                setLanguage(v as Language);
                keep("refs-language", v);
              }}
            >
              <option value="en">{t("refs.languages.en")}</option>
              <option value="ru">{t("refs.languages.ru")}</option>
            </Select>
          )}
          {picked && !gost && list?.cyrillic && (
            <Check
              checked={latin}
              onChange={(on) => {
                setLatin(on);
                keep("refs-latin", on ? "yes" : "no");
              }}
            >
              {t("refs.latin")}
            </Check>
          )}
          {text !== null && <FromText value={text} onChange={setText} />}
        </div>
      )}
      <div
        className="refs__body"
        aria-busy={answer.isFetching || !!running || undefined}
        lang={i18n.language}
      >
        {failed ? (
          <p className="refs__failed" role="alert">
            {t("refs.failed")}
          </p>
        ) : list ? (
          <Lines
            lines={list.lines}
            compact={documents != null}
            missing={list.missing}
            left={[...(text?.trim() ? [] : left), ...(list.left ?? [])]}
            onLeave={() => {
              // the list of a tag is opened over the settings: they go too
              settingsWindow.close();
              onClose();
            }}
          />
        ) : running ? (
          <p className="refs__progress" role="status">
            <span>{t("refs.done", { done: count(running.done), total: count(running.total) })}</span>
            <Button
              size="sm"
              variant="ghost"
              onPress={() => void referenceApi.stop(running.id).then(() => job.refetch())}
            >
              {t("refs.do.stop")}
            </Button>
          </p>
        ) : stopped ? (
          <p className="refs__progress" role="status">
            <span>{t("refs.done", { done: count(stopped.done), total: count(stopped.total) })}</span>
            <Button size="sm" variant="ghost" onPress={() => void answer.refetch().then(() => job.refetch())}>
              {t("refs.do.continue")}
            </Button>
          </p>
        ) : error ? (
          <p className="refs__failed" role="alert">
            {error instanceof ApiError ? t(`error.code.${error.code}`, error.title) : String(error)}
          </p>
        ) : null}
      </div>
      <WindowFoot>
        <span className="refs__note" aria-live="polite">
          {message}
        </span>
        {documents == null && rest.length > 0 && <More deeds={rest} />}
        <Button size="sm" isDisabled={!list?.lines.length} onPress={() => list && copied(copyList(list))}>
          {t("refs.do.copy")}
        </Button>
      </WindowFoot>
    </Window>
  );
}
