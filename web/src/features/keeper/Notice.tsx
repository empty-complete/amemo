// What Catalyst says beside the talk: one card over it, «Ещё 2 ›» shows the next one. An answered card stays with the
// way back until it is passed by or the panel closes.
import { Button } from "@heroui/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { modelTitle } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { play } from "../../ui/motion/chips";
import { fadeIn, travels } from "../../ui/motion/slide";
import { providerOfAgent } from "../../ui/ProviderMark";
import { heldOf, useMaintenance } from "../maintenance/api";
import { settingsWindow } from "../settings/store";
import { useUsage } from "../statusbar/limits";
import type { Notice } from "./api";
import { type Answered, noticeText, refusedText, useAnswers } from "./notices";
import { untilDay } from "./words";
import "../settings/rows.css";
import "./notice.css";

type Card = { id: string; notice?: Notice; word?: Answered["word"] };

export function NoticeCard() {
  const { t } = useTranslation();
  const { data: status } = useMaintenance();
  const { open, said, faultOf, say, back, pass, seen } = useAnswers();
  const [at, setAt] = useState<string>();
  const box = useRef<HTMLElement>(null);
  const stood = useRef<{ key: string; height: number }>(undefined);
  const pressed = useRef(false);
  const told = useRef<string>(undefined);
  // the panel is open: his circle needs no longer be full
  useEffect(() => {
    if (!open || open.seen || told.current === open.id) return;
    told.current = open.id;
    seen(open.id);
  }, [open, seen]);

  // the limit is no question: it stands first, as long as the background work waits for it
  const held = heldOf(status);
  const cards: Card[] = [
    ...(held?.reason === "week_full" ? [{ id: "limit" }] : []),
    ...said.map(({ notice, word }) => ({ id: notice.id, notice, word })),
    ...(open ? [{ id: open.id, notice: open }] : []),
  ];
  const found = cards.findIndex((one) => one.id === at);
  const card = cards[found] ?? cards[0];
  const key = `${card?.id} ${card?.word}`;
  // the next card and the answer come into the same place: it takes their height, and after a press the cursor
  useLayoutEffect(() => {
    const el = box.current;
    const was = stood.current;
    const height = el?.offsetHeight ?? 0;
    stood.current = { key, height };
    if (!el || !was || was.key === key) return;
    if (pressed.current) el.focus({ preventScroll: true });
    pressed.current = false;
    if (!travels() || was.height === height) fadeIn(el, 140);
    else
      play(
        el,
        [
          { height: `${was.height}px`, opacity: 0.4, overflow: "clip" },
          { height: `${height}px`, opacity: 1, overflow: "clip" },
        ],
        220,
        "--sp-size",
      );
  }, [key]);
  if (!card) return null;

  const { id, notice, word } = card;
  const rest = cards.length - 1;
  const show = (one?: string) => {
    pressed.current = true;
    setAt(one);
  };
  return (
    <section
      ref={box}
      className="catalyst__note"
      tabIndex={-1}
      aria-label={t("keeper.notice.label")}
      data-tone={notice ? undefined : "limit"}
      data-said={word}
    >
      <p role={word ? "status" : undefined}>
        <i aria-hidden="true" />
        {notice ? (
          <Words notice={notice} word={word} fault={faultOf(id)} />
        ) : (
          held && <Limit until={held.until} />
        )}
      </p>
      <div className="catalyst__acts">
        {notice ? (
          <Acts
            notice={notice}
            word={word}
            say={(answer) => {
              show(id);
              void (answer === "back" ? back(notice) : say(notice, answer));
            }}
          />
        ) : (
          <Button size="sm" variant="outline" onPress={() => settingsWindow.open("keeper/usage")}>
            {t("statusbar.costs")}
          </Button>
        )}
        {rest > 0 && (
          <button
            type="button"
            className="catalyst__more"
            onClick={() => {
              show(cards[(cards.indexOf(card) + 1) % cards.length]?.id);
              if (word) pass(id);
            }}
          >
            {t("keeper.notice.next", { n: rest })}
            <Icon name="chev" />
          </button>
        )}
      </div>
    </section>
  );
}

function Words({ notice, word, fault }: { notice: Notice; word?: Answered["word"]; fault?: string }) {
  const { t } = useTranslation();
  const { data } = useMaintenance();
  const { ask, why, done } = noticeText(t, notice, modelTitle(data?.executors.linker.model));
  const answered = word && (word === "yes" ? done : refusedText(t, notice));
  return (
    <>
      <b>{answered || ask}</b>
      {!word && why && <small>{why}</small>}
      {fault && (
        <span className="fielderr" role="alert">
          {fault}
        </span>
      )}
    </>
  );
}

/** «Как раньше» stands where the way he works was changed, «Вернуть» where only an answer is taken back. */
function Acts({
  notice: { kind },
  word,
  say,
}: {
  notice: Notice;
  word?: Answered["word"];
  say: (answer: Answered["word"] | "back") => void;
}) {
  const { t } = useTranslation();
  const calm = kind === "defaults";
  const button = (label: string, answer: Answered["word"] | "back") => (
    <Button size="sm" variant="outline" onPress={() => say(answer)}>
      {t(label)}
    </Button>
  );
  if (word) return button(word === "yes" && !calm ? "keeper.notice.back" : "keeper.undo", "back");
  return (
    <>
      {calm ? button("keeper.notice.back", "undo") : button("keeper.notice.no", "no")}
      {button(calm ? "keeper.notice.fine" : "keeper.notice.yes", "yes")}
    </>
  );
}

/** «Неделя: 92 %»; how much is gone was not read — then only that it is near its end. */
function Limit({ until }: { until: string }) {
  const { t, i18n } = useTranslation();
  const { data } = useMaintenance();
  const { slots } = useUsage();
  const client = providerOfAgent(`model:${data?.executors.linker.client}`);
  const week = slots.find((p) => p.provider === client)?.windows.find((w) => w.kind === "week");
  return (
    <>
      <b>{week ? t("keeper.notice.week", { n: week.percent }) : t("statusbar.near")}</b>
      <small>{t("keeper.usage.cap_waits", { day: untilDay(t, i18n.language, until) })}</small>
    </>
  );
}

/** The same question in his small window over the status bar. */
export function NoticeLine({ notice }: { notice: Notice }) {
  const { t } = useTranslation();
  const { data } = useMaintenance();
  return noticeText(t, notice, modelTitle(data?.executors.linker.model)).ask;
}
