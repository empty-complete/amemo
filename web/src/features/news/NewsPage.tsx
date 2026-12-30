import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { covered } from "../../app/covered";
import { Icon } from "../../ui/icons";
import { MovingRows } from "../../ui/motion/RowsMove";
import { keeperOf, useConnections } from "../chat/api";
import { RightsNotice } from "../rights/RightsNotice";
import { useRightsNotice } from "../rights/rights";
import { DoorCode } from "../settings/identity/KeyWindows";
import { useSettingsWindow } from "../settings/store";
import { Done } from "./Done";
import { HOLD } from "./guard";
import { describeNeed, type Need, outcome } from "./kinds";
import { NeedRow } from "./NeedRow";
import { Failed, Loading } from "./parts";
import {
  flat,
  isValueQuestion,
  mark,
  needs,
  openItems,
  reconcile,
  useQuestions,
  useVisit,
  type Visit,
} from "./state";
import "./news.css";

const questions = () => [...document.querySelectorAll<HTMLElement>(".needs [data-question]")];
const find = (key: string) => questions().find((el) => el.dataset.question === key);

function reveal(visit: Visit, key: string, undo = false) {
  const group = visit.rows.find((row) => row.items.some((i) => i.key === key));
  if (group && !visit.open.has(group.key)) visit.toggle(group.key);
  if (group && group.items.findIndex((i) => i.key === key) >= 8) visit.all(group.key);
  requestAnimationFrame(() => {
    if (document.querySelector(".news-page .news-document > footer")) return;
    const el = find(key);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView?.({ block: "nearest" });
    if (undo)
      el?.querySelector<HTMLElement>(':scope > .need-actions [aria-keyshortcuts="Control+Z"]')?.click();
  });
}

function useKeys(visit: Visit) {
  useEffect(() => {
    let last = 0;
    let at: Element | null = null;
    const focus = (e: FocusEvent) => {
      const row = e.target instanceof Element ? e.target.closest("[data-question]") : null;
      if (row !== at) last = Date.now();
      at = row;
    };
    const press = (e: KeyboardEvent) => {
      if (covered() || e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return;
      if (document.querySelector(".news-page .news-document > footer")) return;
      const el = document.activeElement;
      if (el?.closest("input,textarea,select,[contenteditable=true],[role=menu],.news-document")) return;
      if (el && el !== document.body && !el.closest(".news-page")) return;
      if (e.ctrlKey || e.metaKey) {
        const key = visit.stack.at(-1);
        if (key && e.code === "KeyZ" && !e.repeat) {
          e.preventDefault();
          reveal(visit, key, true);
        }
        return;
      }
      const row = el?.closest<HTMLElement>("[data-question]");
      if (["KeyJ", "KeyK", "ArrowUp", "ArrowDown"].includes(e.code)) {
        if (!row && el !== document.body && el?.id !== "news-head") return;
        const all = questions();
        const n = row ? all.indexOf(row) : -1;
        const by = e.code === "KeyK" || e.code === "ArrowUp" ? -1 : 1;
        const target = all[n < 0 ? 0 : n + by];
        if (!target) return;
        e.preventDefault();
        target.focus();
        return;
      }
      if (!row) return;
      const buttons = row.querySelectorAll<HTMLElement>(":scope > .need-actions button");
      const two = ["Digit1", "Digit2", "Numpad1", "Numpad2"].includes(e.code);
      if (!two && e.code !== "Enter") return;
      if (e.repeat || (two && Date.now() - last < HOLD)) return e.preventDefault();
      if (!two && el !== row) return;
      const title = row.querySelector<HTMLElement>(":scope > .need-text h2 :is(button,a)");
      // a lone stop cannot be taken back: neither Enter nor the key that goes on in other rows presses it
      const lone =
        buttons.length === 1 && buttons[0]?.getAttribute("aria-keyshortcuts") !== "1" ? buttons[0] : null;
      const target = two ? buttons[lone || e.code.endsWith("1") ? 0 : 1] : (title ?? lone);
      if (target) {
        e.preventDefault();
        target.click();
      }
    };
    document.addEventListener("focusin", focus);
    document.addEventListener("keydown", press);
    return () => {
      document.removeEventListener("focusin", focus);
      document.removeEventListener("keydown", press);
    };
  }, [visit]);
}

/** did — what Catalyst did is asked for: that part is open and in view. */
export function NewsPage({ item, did }: { item?: string; did?: boolean }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const { visit, id } = useVisit();
  const { list, gone } = useQuestions(visit);
  const { query } = useConnections();
  const settings = useSettingsWindow();
  const previous = useRef(settings);
  const notice = useRightsNotice();
  const [announcement, say] = useState("");
  const first = useRef(true);
  const title = useRef<HTMLHeadingElement>(null);
  const missing = useRef<HTMLParagraphElement>(null);
  const recent = useRef(visit.change);
  const lines = useRef<HTMLDivElement>(null);
  const resolved = list.isSuccess
    ? visit.rows.find(
        (row) =>
          row.kind === "refused" &&
          !visit.answers[row.key] &&
          !list.data.items.some((r) => r.key === row.key) &&
          list.data.crystals.some((c) => c.id === row.crystal?.id && !c.offline),
      )
    : undefined;
  const rows = list.data
    ? reconcile(visit.rows, list.data.items, visit.answers, new Set([...visit.holding, resolved?.key ?? ""]))
    : visit.rows;
  const count = list.data?.count ?? 0;
  // Keep the open document mounted across a replacement, but never share it with a completed answer.
  const current = new Map(rows.filter(isValueQuestion).map((r) => [mark(r.key), r]));
  const rowKey = (row: Need) => (current.get(mark(row.key)) === row ? `value/${mark(row.key)}` : row.key);
  useKeys(visit);
  useLayoutEffect(() => {
    if (gone) missing.current?.focus();
  }, [gone]);
  useLayoutEffect(() => {
    if (!list.data) return;
    const before = visit.rows;
    visit.rows = rows;
    if (first.current) {
      first.current = false;
      const old = item ? flat(rows).find((r) => r.key.includes(`:${item}`)) : undefined;
      if (old || visit.focus) reveal(visit, old?.key || visit.focus);
      else title.current?.focus({ preventScroll: true });
    } else {
      const added = rows.find(
        (r) =>
          !before.some(
            (old) =>
              old.key === r.key ||
              (isValueQuestion(r) && !visit.answers[old.key] && mark(old.key) === mark(r.key)),
          ),
      );
      if (added) say(t("news.new", { q: describeNeed(added, t, i18n.language).question }));
    }
    if (resolved) visit.answer(resolved, { action: "right" });
    const latest = visit.change;
    if (latest && latest !== recent.current) {
      recent.current = latest;
      const { key, answer } = latest;
      const current = flat(rows).find((r) => r.key === key);
      const group = rows.find((r) => r.items.some((i) => i.key === key));
      const n =
        (group && openItems(group, visit.answers).length) ||
        rows.filter((r) => openItems(r, visit.answers).length).length;
      if (current && answer) {
        const word = outcome(current, answer.action, t, i18n.language, answer.wait);
        say(`${word}. ${n ? t("news.left", { n }) : t("news.none")}`);
      } else if (!answer) say(`${t("news.undone")}. ${t("nav.wait", { n })}`);
    }
  }, [rows, visit, list.data, i18n.language, item, t, resolved]);
  useEffect(() => {
    if (previous.current && !settings) void client.invalidateQueries({ queryKey: needs.queryKey });
    previous.current = settings;
  }, [client, settings]);
  useEffect(() => {
    if (!did || !list.isSuccess) return;
    if (!visit.open.has("done")) visit.toggle("done");
    lines.current?.scrollIntoView?.({ block: "start" });
  }, [did, list.isSuccess, visit]);
  const done = list.data?.done;
  const kept = [...visit.receipts.values()].some((r) => r.taken);
  const showDone = !!keeperOf(query.data) && (done?.any || visit.open.has("done") || kept);
  return (
    <section className="news-page" aria-labelledby="news-head">
      <div className="sheet-head">
        <h1 id="news-head" tabIndex={-1} ref={title}>
          {t("nav.news")}
        </h1>
      </div>
      <RightsNotice />
      {gone && (
        <p className="need-error" role="alert" tabIndex={-1} ref={missing}>
          {t("news.questionGone")}
        </p>
      )}
      {list.isPending ? (
        <Loading count={Math.min(3, count || 1)} />
      ) : list.isError && !rows.length ? (
        <Failed retry={() => void list.refetch()} />
      ) : !rows.length && !notice && !gone ? (
        <p className="news-empty">{t("news.empty")}</p>
      ) : (
        <MovingRows
          className="needs"
          aria-label={t("nav.wait", { n: count })}
          order={rows.map(rowKey).join(" ")}
        >
          {rows.map((row) => (
            <NeedRow
              key={rowKey(row)}
              row={row}
              id={id}
              visit={visit}
              retry={list.isError && visit.checking.has(row.key)}
            />
          ))}
        </MovingRows>
      )}
      <div role="status" className="sr-only">
        {announcement}
      </div>
      <div ref={lines} className="news-lines">
        {showDone && <Done visit={visit} fresh={done?.fresh ?? 0} />}
        <Link className="news-line" to="/changes" search={{ fromNews: id }}>
          {t("changes.title")} <Icon name="chev" size={14} />
        </Link>
      </div>
      <DoorCode />
    </section>
  );
}
