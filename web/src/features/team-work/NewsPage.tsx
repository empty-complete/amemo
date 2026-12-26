// Экран «Новое» (спецификация 2026-12-14-amemo-team-screens-design, раздел 1): события от других людей и их моделей
// после отметки «прочитано», по дням, новые сверху. «Отметить всё прочитанным» и долистывание до конца двигают
// отметку сервера; открытая строка приглушается в этом окне.
import { Button, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { markRead, NEWS_MAX, NEWS_PAGE, tw } from "../../api/queries/teamWork";
import { Author } from "../../ui/Author";
import { CrystalLabel } from "../../ui/CrystalLabel";
import { agentName, formatDate, formatTime } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { groupByDay } from "../changes/group";
import { CrystalSelect } from "../crystals/CrystalSelect";
import { useCrystal } from "../crystals/choice";
import { kindLabel, recordPath } from "../records/RecordList";
import {
  eventKind,
  explicitly,
  markable,
  markDate,
  mergeNews,
  type NewsRow,
  notShown,
  openedRows,
  relatedWord,
  rememberOpened,
} from "./news";
import "./parts.css";
import "./team-work.css";
import { useKindVocab } from "../crystals/kindVocab";

function Row({ row, labels, crystalName }: { row: NewsRow; labels: boolean; crystalName?: string }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const vocab = useKindVocab(row.crystal);
  const [opened, setOpened] = useState(() => openedRows().has(row.key));
  const { word, icon } = eventKind(row);
  const what = word === "record" ? kindLabel(vocab.data, row.kind, lang) : t(`teamwork.news.event.${word}`);
  const second = relatedWord(row);
  const who =
    row.by.name && !row.by.agent?.startsWith("model:")
      ? row.by.name
      : agentName(row.by.agent, lang, row.by.uid ? { uid: row.by.uid, name: row.by.name } : undefined) ||
        row.by.name ||
        t("teamwork.news.someone");
  const open = () => {
    rememberOpened(row.key);
    setOpened(true);
  };
  return (
    <li className="tw-news__row" data-opened={opened || undefined} data-event={row.event}>
      <span className="tw-news__icon" aria-hidden="true">
        <Icon name={icon} />
      </span>
      <span className="tw-news__body">
        <Link
          className="tw-news__title"
          {...recordPath(row.ref)}
          aria-label={`${what} · ${row.label || row.ref}`}
          onClick={open}
        >
          <span className="tw-news__what">{what}</span>
          <span aria-hidden="true"> · </span>
          <span className="tw-news__label">{row.label || row.ref}</span>
        </Link>
        {second && row.related && (
          <span className="tw-news__second">
            {t(`teamwork.news.${second}`)}{" "}
            <Link {...recordPath(row.related.ref)}>{row.related.label || row.related.ref}</Link>
          </span>
        )}
        <span className="tw-news__meta">
          {row.by.agent?.startsWith("model:") ? (
            <Author
              agent={row.by.agent}
              person={row.by.uid ? { uid: row.by.uid, name: row.by.name } : undefined}
              lang={lang}
            />
          ) : row.by.uid && row.by.name ? (
            <Author
              agent={row.by.agent}
              person={{ uid: row.by.uid, name: row.by.name, num: row.by.num, label: row.by.label }}
              lang={lang}
            />
          ) : (
            <span>{who}</span>
          )}
          <span aria-hidden="true">·</span>
          <time dateTime={row.at}>{formatTime(row.at, lang)}</time>
          {labels && crystalName && <CrystalLabel name={crystalName} />}
        </span>
      </span>
      {row.event === "divergence" && (
        <Button
          size="sm"
          variant="secondary"
          className="tw-news__act"
          onPress={() => {
            open();
            void navigate(recordPath(row.ref));
          }}
        >
          {t("teamwork.news.resolve")}
        </Button>
      )}
    </li>
  );
}

/** «Новое»: все кристаллы или выбранный в переключателе. */
export function NewsPage({ all = false }: { all?: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { id, crystals, labels } = useCrystal();
  // a crystal kept in brief (or disconnected) is never asked in the background: no news query for it (far-6)
  const shown = useMemo(
    () => (id ? crystals.filter((c) => c.id === id) : crystals).filter((c) => !c.remote || c.remote.sync),
    [id, crystals],
  );
  const [limit, setLimit] = useState(NEWS_PAGE);
  const answers = useQueries({
    queries: shown.map((c) => tw.news(c.id, all, limit)),
  });
  const rows = useMemo(
    () => mergeNews(answers.map((a, i) => ({ crystal: shown[i]?.id ?? "", data: a.data }))),
    [answers, shown],
  );
  const names = useMemo(() => new Map(crystals.map((c) => [c.id, c.name])), [crystals]);
  const groups = useMemo(
    () =>
      groupByDay(rows, new Date(), lang, {
        today: t("changes.today"),
        yesterday: t("changes.yesterday"),
      }),
    [rows, lang, t],
  );
  const offline = answers.some((a) => a.data?.offline);
  const pending = shown.length === 0 || answers.some((a) => a.isPending);
  const failed = answers.find((a) => a.isError);
  const [note, setNote] = useState("");

  // отметка «прочитано»: по каждому ответу до его cursor; без связи не двигается
  const marked = useRef(new Set<string>());
  const mark = async (refetch: boolean) => {
    const jobs = answers
      .map((a, i) => ({ crystal: shown[i]?.id, data: a.data }))
      // кнопка — по любому кристаллу с непрочитанным (человек сам решил); при долистывании — только где показано всё
      .filter((x) => x.crystal && (refetch ? explicitly(x.data) : markable(x.data)))
      .filter((x) => refetch || !marked.current.has(`${x.crystal}|${x.data?.cursor}`));
    for (const x of jobs) marked.current.add(`${x.crystal}|${x.data?.cursor}`);
    try {
      await Promise.all(jobs.map((x) => markRead(x.crystal as string, x.data?.cursor ?? "")));
      if (refetch) setNote(t("teamwork.news.marked"));
    } catch {
      if (refetch) setNote(t("teamwork.news.mark_failed"));
    }
    void qc.invalidateQueries({ queryKey: ["crystals"] });
    if (refetch) void qc.invalidateQueries({ queryKey: ["news"] });
  };
  // долистал до конца — отметка сдвигается (список остаётся до следующего открытия)
  const end = useRef<HTMLDivElement>(null);
  const markRef = useRef(mark);
  markRef.current = mark;
  useEffect(() => {
    const el = end.current;
    if (!el || !rows.length || typeof IntersectionObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new IntersectionObserver(([entry]) => {
      if (timer) clearTimeout(timer);
      if (entry?.isIntersecting) timer = setTimeout(() => void markRef.current(false), 800);
    });
    seen.observe(el);
    return () => {
      seen.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [rows.length]);

  // кнопка отмечает и непоказанное, но сперва называет, сколько его; долистывание — только показанное (markable)
  const canMark = answers.some((a) => explicitly(a.data));
  const unseen = answers.reduce((n, a) => n + (explicitly(a.data) ? notShown(a.data) : 0), 0);
  const [asking, setAsking] = useState(false);
  const more = limit < NEWS_MAX && answers.some((a) => a.data && a.data.events.length < a.data.unread);
  const hiddenRest =
    !all && answers.some((a) => a.data && (a.data.unread_all ?? a.data.unread) > a.data.unread);
  const lastMark = answers
    .map((a) => markDate(a.data?.mark))
    .filter((x): x is string => !!x)
    .sort()
    .pop();
  const fetched = answers
    .map((a) => a.data?.fetched_at)
    .filter((x): x is string => !!x)
    .sort()[0];

  return (
    <section className="tw-news" aria-labelledby="news-title">
      <div className="page-head tw-news__head">
        <h1 id="news-title">{t("teamwork.news.title")}</h1>
        <IconButton
          icon="checks"
          label={t("teamwork.news.mark_all")}
          isDisabled={!canMark}
          onPress={() => (unseen > 0 ? setAsking(true) : void mark(true))}
        />
      </div>
      {asking && (
        <div className="tw-band tw-band--warn" role="alertdialog" aria-labelledby="news-ask">
          <span id="news-ask">{t("teamwork.news.unseen_ask", { count: unseen })}</span>
          <Button
            size="sm"
            onPress={() => {
              setAsking(false);
              void mark(true);
            }}
          >
            {t("teamwork.news.unseen_yes")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => setAsking(false)}>
            {t("teamwork.news.unseen_no")}
          </Button>
        </div>
      )}
      <div className="tw-news__filters">
        <ToggleButtonGroup
          size="sm"
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={new Set([all ? "all" : "main"])}
          onSelectionChange={(keys) => {
            const k = [...keys][0];
            void navigate({
              to: "/news",
              search: (s: object) => ({ ...s, all: k === "all" ? true : undefined }) as never,
              replace: true,
            });
          }}
          aria-label={t("teamwork.news.filter")}
        >
          <ToggleButton id="main">{t("teamwork.news.main")}</ToggleButton>
          <ToggleButton id="all" isDisabled={offline && !all}>
            <ToggleButtonGroup.Separator />
            {t("teamwork.news.all")}
          </ToggleButton>
        </ToggleButtonGroup>
        <CrystalSelect />
      </div>
      <span role="status" aria-live="polite" className={note ? "tw-news__note" : "sr-only"}>
        {note}
      </span>
      {offline && (
        <p className="tw-band tw-band--warn" role="status">
          <Icon name="cloudOff" />
          <span>
            {t("teamwork.news.offline")}
            {all && <span className="tw-band__sub">{t("teamwork.news.offline_all")}</span>}
            {fetched && (
              <span className="tw-band__sub">
                {t("teamwork.news.fetched", { when: formatDate(fetched, lang, true) })}
              </span>
            )}
          </span>
        </p>
      )}
      {!pending &&
        rows.length > 0 &&
        answers.map((a, i) =>
          a.isError && shown[i] ? (
            <p key={shown[i].id} className="tw-band tw-band--warn" role="alert">
              <Icon name="warn" />
              <span>
                {t("teamwork.news.crystal_failed", { name: shown[i].name })}
                <span className="tw-band__sub">{errorText(a.error, t("region.offline"))}</span>
              </span>
              <Button size="sm" variant="ghost" onPress={() => void a.refetch()}>
                {t("teamwork.news.retry")}
              </Button>
            </p>
          ) : null,
        )}
      {pending ? (
        <RegionState state="loading" />
      ) : failed && !rows.length ? (
        <RegionState
          state="error"
          message={errorText(failed.error, t("region.offline"))}
          retry={() => void failed.refetch()}
        />
      ) : !rows.length ? (
        <div className="region-msg tw-news__empty">
          <p>{t("teamwork.news.empty")}</p>
          {lastMark && (
            <p className="muted">
              {t("teamwork.news.last_mark", { when: formatDate(lastMark, lang, true) })}
            </p>
          )}
        </div>
      ) : (
        <>
          {groups.map((g) => (
            <section key={g.key} className="tw-news__day" aria-label={g.title}>
              <h2>{g.title}</h2>
              <ol>
                {g.events.map((row) => (
                  <Row key={row.key} row={row} labels={labels} crystalName={names.get(row.crystal)} />
                ))}
              </ol>
            </section>
          ))}
          {more && (
            <Button
              variant="secondary"
              className="tw-news__more"
              onPress={() => setLimit((n) => Math.min(NEWS_MAX, n + NEWS_PAGE))}
            >
              {t("teamwork.news.more")}
            </Button>
          )}
          {hiddenRest && <p className="tw-news__hint">{t("teamwork.news.hidden_rest")}</p>}
          <div ref={end} className="tw-news__end" aria-hidden="true" />
        </>
      )}
    </section>
  );
}
