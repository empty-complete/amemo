import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import "../record/record.css";
import { Body } from "../record/Body";
import { recordPath, wikiTarget } from "../record/ref";
import { Bubble } from "./Bubble";
import { pagesOf, type Row, restOf, type Source, type Turn, tied, wide } from "./rows";
import { isMine } from "./sent";
import { useAnswer } from "./useAnswer";
import { timeOf } from "./when";

/** Long answers the person has opened: they stay whole while the window lives. */
const whole = new Set<string>();

/** The records he read that no word of the answer leads to. */
function Rest({ items }: { items: readonly Source[] }) {
  return (
    <ul>
      {items.map((source) => (
        <li key={source.ref}>
          <Link className="tbub__row" {...recordPath(source.ref)}>
            <Icon name="file" />
            <span>{source.label}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

const nothing: readonly Source[] = [];

/** An answer: the text of a record, with the same links, lists and tables. grows: he still writes it. */
export function His({
  row,
  turn,
  text,
  last,
  menu,
  children,
}: {
  row: Row;
  /** null — it is not ready yet. */
  turn: Turn | null;
  text: string;
  last: boolean;
  menu: boolean;
  /** A table of numbers under the words. */
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const grows = !turn;
  // it came while one looked: its last piece grows like the others, and it is never cut
  const live = useRef(grows);
  live.current ||= grows;
  const sources = turn?.sources ?? nothing;
  const words = tied(text, sources);
  const { rest, all } = restOf(words, sources);
  const { cut, open } = useAnswer(box, {
    grows: live.current,
    folds: !last && !live.current && !isMine(row.id) && !whole.has(row.id),
    read: () => whole.add(row.id),
  });
  const [shown, setShown] = useState(false);
  const pages = pagesOf(turn?.files);
  // quiet words under the answer: what of a file was not read, and that his model could not look into the records
  const aside = [
    pages?.name,
    pages && t("talk.pages", { read: pages.read, total: pages.total }),
    turn?.without_search && t("talk.without_search"),
  ]
    .filter(Boolean)
    .join(" · ");
  const said = turn && (
    <time className="tbub__time">
      {turn.cut ? t("talk.stopped") : timeOf(turn.answered_at ?? turn.created_at, i18n.language)}
    </time>
  );
  const foot = cut !== null || rest.length > 0 || !!aside;
  return (
    <Bubble row={row} wide={wide(words)} busy={grows} menu={menu && !grows}>
      <div
        ref={box}
        className="tbub__text"
        data-cut={cut !== null || undefined}
        data-alone={(!foot && !children) || undefined}
        data-stopped={turn?.cut || undefined}
        style={cut === null ? undefined : { maxHeight: cut }}
      >
        <Body text={words} target={wikiTarget} />
      </div>
      {children}
      {aside && rest.length > 0 && cut === null && <p className="tbub__pages">{aside}</p>}
      {foot ? (
        <div className="tbub__foot">
          {cut !== null ? (
            <button type="button" className="tbub__on" onClick={open}>
              {t("talk.read_on")}
              <Icon name="down" size={12} />
            </button>
          ) : rest.length > 0 ? (
            <button
              type="button"
              className="tbub__read"
              aria-expanded={shown}
              onClick={() => setShown(!shown)}
            >
              {t(all ? "talk.records" : "talk.more", { count: rest.length })}
              <Icon name="down" size={12} />
            </button>
          ) : (
            aside && <p className="tbub__pages">{aside}</p>
          )}
          {said}
        </div>
      ) : (
        said
      )}
      {rest.length > 0 && cut === null && (
        <div className="tbub__rows" data-open={shown || undefined}>
          <Rest items={rest} />
        </div>
      )}
    </Bubble>
  );
}

/** It may no longer be shown. */
export function Hidden({ row }: { row: Row }) {
  const { t } = useTranslation();
  return (
    <Bubble row={row} menu={false} muted>
      <p>{t("talk.hidden")}</p>
    </Bubble>
  );
}
