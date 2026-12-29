// One talk: what is in it, what he does with it and what can be asked next. The list draws it (TalkList), the field asks
// (TalkField); here is what they need to know of each other.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type RefObject,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { auth } from "../../api/auth";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { FrameMenu, type MenuPlace, type MenuRows } from "../../app/shell/FrameMenu";
import type { Agent, Connections } from "../chat/api";
import { draftKey, recordsOf, selectedOf, spendSelected } from "../chat/context";
import { useTarget } from "../crystals/choice";
import type { Power } from "../keeper/power";
import { remark } from "../write/submitQueue";
import { Asks } from "./Asks";
import { endJob, GOING, jobsKey, useGrowth, useHistory, useJobs, useNext } from "./api";
import { writeAnswer, writeMine } from "./atOnce";
import { overOf } from "./cards";
import { useDrop } from "./drop";
import { Him, type Look, Off } from "./Him";
import { filesOf } from "./Mine";
import { questionOf, type Row, rowsOf, spoken, type Turn, tied } from "./rows";
import {
  aboutOf,
  addFiles,
  ask,
  askedOf,
  type History,
  historyKey,
  isMine,
  lostFile,
  openTalk,
  SEEN,
  stop,
  type To,
  told,
  useSent,
} from "./sent";
import { stateOf } from "./states";
import { type FieldHandle, type Held, LONGEST, type Question, TalkField } from "./TalkField";
import { TalkList } from "./TalkList";
import { Trouble } from "./Trouble";
import { bubbleOf, coarse, TalkTools, type Tools } from "./tools";
import { takeWaitBack, useWait } from "./wait";

const none: never[] = [];
const FIRST = ["week", "open", "conflicts"] as const;
const FIELDS = 'input, textarea, [contenteditable="true"]';

/** A question as it was asked: its words, its files, the records it was about. */
const sameOf = (row: Row) => ({ text: questionOf(row), files: filesOf(row), ...aboutOf(row.id) });

export function Talk({
  panel,
  handle,
  person,
  scope,
  agent,
  power,
  profile,
  connections,
  thread,
  room,
  opened,
  bare,
  takes,
}: {
  panel: RefObject<HTMLElement | null>;
  /** The cursor goes to the field, or to what stands in its place. */
  handle: RefObject<FieldHandle | null>;
  person: string;
  scope: readonly unknown[];
  /** Nobody is connected — undefined. */
  agent?: Agent;
  power: Power;
  profile: string;
  connections?: Connections;
  thread: string | null;
  room: number;
  /** The question the talk was opened for. */
  opened: string | null;
  /** The base has no records yet. */
  bare: boolean;
  /** The panel was opened by a press: the cursor goes to the field, on touch to the last bubble, for a cursor in the
   * field would bring the keyboard over the answer. */
  takes: RefObject<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const session = useQuery(q.session());
  const { usual } = useTarget();
  const field = useRef<FieldHandle>(null);
  const foot = useRef<HTMLDivElement>(null);
  const show = useRef<((el: HTMLElement) => void) | null>(null);
  const [menu, setMenu] = useState<{ row: Row; mine: boolean; place: MenuPlace } | null>(null);
  const off = !agent?.available || power.state !== "on";
  const key = draftKey(person, thread);
  const to: To = { owner: person, scope, profile, pictures: !!agent?.pictures };

  const history = useHistory(scope, profile, thread);
  const work = useJobs(person, thread);
  const all = useSent();
  const sent = useMemo(
    () => all.filter((one) => one.owner === person && (thread ? one.thread === thread : one.room === room)),
    [all, person, thread, room],
  );
  const jobs = work.data?.items ?? none;
  const rows = useMemo(
    () => rowsOf(history.data?.turns ?? none, history.data?.unanswered ?? none, jobs, sent),
    [history.data, jobs, sent],
  );
  // what the service tells about itself is not kept here as well
  const read = history.data;
  useEffect(() => {
    if (read) told([...read.turns, ...(read.unanswered ?? none)].map((row) => row.id));
  }, [read]);
  // a new talk that has got its name stands as it is, whatever is still being read about it
  const drawn = useRef(false);
  drawn.current ||= !thread || (!!history.data && !work.isPending);

  const last = rows.at(-1);
  const state = last ? stateOf(last) : null;
  const thinks = state?.is === "thinks";
  const job = last?.kind === "job" ? last.job : null;
  const works = !!job && GOING.includes(job.job.state) && thinks;
  const asks = thinks && !job;
  const known = last?.kind === "asked" || (last?.kind === "sent" && !!last.sent.posted);
  const grown = useGrowth(last?.id ?? "", asks && known);
  const activity = connections?.activity;
  const stage = grown?.stage ?? (activity?.thread === thread ? activity?.state : null);
  const text = asks ? grown?.text || undefined : undefined;
  const limit = useWait(person);
  const wait = limit && limit.id === last?.id ? limit : undefined;

  // asked in another window of this very talk: it belongs to the list
  const asking = connections?.asking;
  const stands = rows.some((row) => row.id === asking?.id);
  const unread = !!asking && !!thread && asking.thread === thread && !stands;
  useEffect(() => {
    if (unread) void qc.invalidateQueries({ queryKey: historyKey(scope, thread ?? "") });
  }, [unread, qc, scope, thread]);

  // he takes one question at a time, in whatever talk or window it was asked
  const elsewhere =
    all.find((one) => one.owner === person && one.state === "sending" && !sent.includes(one)) ??
    (asking && asking.thread !== thread && !stands ? asking : undefined);
  // his question in this talk, also while the list does not show him at work: its answer may be in the list before it
  // comes to this window, and one of another window may not have been read yet
  const here =
    (asks && last) ||
    sent.find((one) => one.state === "sending") ||
    (asking && unread && !isMine(asking.id) ? asking : undefined);
  const halt = () => {
    if (here) void stop(qc, scope, here.id, thread);
  };
  const held = ((): Held | null => {
    if (here) return { why: "answers", press: halt };
    if (limit) return { why: "limit", until: limit.until };
    if (!elsewhere) return null;
    const other = elsewhere.thread;
    return { why: "other", press: other ? () => openTalk(person, other) : undefined };
  })();
  const ends = asks
    ? { press: halt }
    : works && job
      ? {
          press: () => {
            endJob(job)
              .catch((e) => remark(errorText(e, t("region.offline")), true))
              .finally(() => qc.invalidateQueries({ queryKey: jobsKey(person, thread) }));
          },
        }
      : wait && { quiet: true, press: () => takeWaitBack(wait.id) };

  const free = !off && !held && drawn.current;
  const cursor = () => {
    if (!coarse()) field.current?.focus();
  };
  const go = (question: Partial<Question> & { text: string }, id?: string) =>
    ask(qc, to, { ...question, id, thread, room });
  const again = (row: Row) => {
    if (!free) return;
    // where no answer came it is the same question, else a new one
    go(sameOf(row), row.kind === "turn" ? undefined : row.id);
    cursor();
  };
  const press = (words: string) => {
    if (!free) return;
    const seen = recordsOf(person, { text: words, named: [] }, SEEN);
    const selected = selectedOf(person, LONGEST);
    if (go({ text: words, seen, selected }) && selected) spendSelected(person);
    cursor();
  };
  const copy = (words: string) => {
    navigator.clipboard.writeText(words).then(
      () => remark(t("talk.copied"), true),
      () => remark(t("talk.copy_failed"), true),
    );
  };
  const put = (turn: Turn) =>
    qc.setQueryData<History>(
      historyKey(scope, turn.thread),
      (old) => old && { ...old, turns: old.turns.map((row) => (row.id === turn.id ? turn : row)) },
    );
  // the parts of the list are drawn again only when something they show is another thing
  const now = useRef({ again, copy, put, cursor });
  now.current = { again, copy, put, cursor };
  const spokenOf = menu && bubbleOf(menu.row.id, menu.mine);
  const tools = useMemo<Tools>(
    () => ({
      person,
      scope,
      profile,
      thread,
      free,
      off,
      again: (row) => now.current.again(row),
      put: (turn) => now.current.put(turn),
      menu: (row, mine, place) => setMenu({ row, mine, place }),
      opened: spokenOf,
      copy: (words) => now.current.copy(words),
      reveal: (el) => show.current?.(el),
      field: () => now.current.cursor(),
    }),
    [person, scope, profile, thread, free, off, spokenOf],
  );

  const answer = last?.kind === "turn" && !last.turn.withheld ? last.turn : null;
  const over = !!answer && overOf(answer);
  const original = last?.kind === "asked" ? last.asked.client : undefined;
  const askedClient = original ?? (last && askedOf(last.id)?.split(":")[0]);
  const client = askedClient || profile.split(":")[0] || undefined;
  const writes = session.data?.can_write !== false;
  const answerOf = (turn: Turn) => spoken(tied(turn.answer, turn.sources));
  const lost = !!last && lostFile(filesOf(last));
  // «Записать»: the words have just been read, so they are written at once
  const who = { qc, t, crystal: usual };
  const written = ({ offer }: Turn) => offer?.how === "answer" && offer.state === "written";
  const note = (turn: Turn) => {
    void writeAnswer(turn, put, who);
    cursor();
  };
  const rest: Parameters<typeof Him>[0]["rest"] = [];
  if (answer && !over) {
    rest.push({ icon: "copy", label: t("talk.copy"), press: () => copy(answerOf(answer)) });
    if (written(answer)) rest.push({ icon: "tick", label: t("talk.note.written") });
    else if (writes) rest.push({ icon: "note", label: t("talk.note.yes"), press: () => note(answer) });
  }
  if (last?.kind === "turn" && !over && !lost && !off)
    rest.push({ icon: "refresh", label: t("talk.again"), press: () => again(last) });

  const look: Look = { state, writes: !!text, stage, wait, off, told: !!job?.job.report };
  const quiet = !!last && state?.is === "done" && !held && !off;
  const next = useNext(
    quiet && answer && !over
      ? {
          id: answer.id,
          thread: answer.thread,
          questions: answer.followups,
          pending: !!answer.followups_pending,
        }
      : quiet && job && thread
        ? { id: job.job.id, thread, questions: job.followups ?? none, pending: !!job.followups_pending }
        : null,
  );

  const hangs = useDrop(panel, off || auth.token() ? undefined : (files) => addFiles(key, files));
  useImperativeHandle(handle, () => ({
    focus: () => {
      if (field.current) field.current.focus();
      else panel.current?.querySelector<HTMLElement>(".talk__off button")?.focus({ preventScroll: true });
    },
  }));
  // The accounts can be read for seconds: a cursor the person has put elsewhere meanwhile, or types with, stays there.
  const stood = useRef<Element | null>(null);
  useEffect(() => {
    if (!takes.current) return;
    if (power.state === "reading") {
      stood.current ??= document.activeElement;
      return;
    }
    if (coarse() && !drawn.current) return;
    takes.current = false;
    const [was, at] = [stood.current, document.activeElement];
    stood.current = null;
    if (was && at && at !== document.body && (at !== was || at.matches(FIELDS))) return;
    const bubbles = panel.current?.querySelectorAll<HTMLElement>("[data-bubble]");
    if (coarse() && !off) bubbles?.[bubbles.length - 1]?.focus({ preventScroll: true });
    else handle.current?.focus();
  });
  // the messages of the panel stand over its field (write.css)
  useLayoutEffect(() => {
    const el = foot.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const page = document.documentElement.style;
    const say = () => page.setProperty("--talk-field", `${el.offsetHeight}px`);
    const watch = new ResizeObserver(say);
    watch.observe(el);
    say();
    return () => {
      watch.disconnect();
      page.removeProperty("--talk-field");
    };
  }, []);

  const about = (row: Row, mine: boolean): MenuRows => {
    const turn = row.kind === "turn" ? row.turn : null;
    const words = mine ? spoken(questionOf(row)) : turn ? answerOf(turn) : "";
    const list: MenuRows = [{ id: "copy", label: t("talk.copy"), run: () => copy(words) }];
    // what stands on a card under it, or is written already, is not written once more
    const mayWrite = mine ? turn?.offer?.how !== "said" : !!turn && !overOf(turn) && !written(turn);
    if (writes && mayWrite)
      list.push({
        id: "write",
        label: t("talk.note.yes"),
        run: () => {
          if (mine) void writeMine(questionOf(row), i18n.language, who);
          else if (turn) note(turn);
        },
      });
    return list;
  };
  const gone = history.error instanceof ApiError && history.error.code === "no_thread";
  return (
    <TalkTools.Provider value={tools}>
      {history.error && !history.data && !sent.length ? (
        <Trouble
          text={gone ? t("talk.gone") : errorText(history.error, t("chat.offline"))}
          icon={gone ? "chatNew" : "refresh"}
          label={t(gone ? "talk.new" : "talk.retry")}
          press={() => (gone ? openTalk(person, null) : void history.refetch())}
        />
      ) : drawn.current ? (
        <TalkList
          rows={rows}
          jobs={jobs}
          text={text}
          asked={sent.findLast((one) => one.state === "sending")}
          opened={opened ?? (thinks ? (last?.id ?? null) : null)}
          off={off}
          way={last ? `${last.id} ${text || last.kind === "turn" ? "said" : "asked"}` : "empty"}
          show={show}
          him={
            <Him
              look={look}
              tell={
                off ? (
                  <Off power={power} reason={agent?.reason} client={client} />
                ) : (
                  <>
                    <p className="talk__hello">
                      {t("talk.hello")}
                      <br />
                      {t(bare ? "talk.tell" : "talk.ask")}
                    </p>
                    {!bare && (
                      <Asks
                        label={t("talk.ask")}
                        items={FIRST.map((id) => t(`talk.first.${id}`))}
                        disabled={!free}
                        press={press}
                      />
                    )}
                  </>
                )
              }
              rest={rest}
              again={last && !lost && !off ? () => again(last) : undefined}
              client={askedClient}
            />
          }
          next={quiet && <Asks label={t("talk.next")} items={next} disabled={!free} press={press} />}
        />
      ) : (
        <p className="talk__wait waits" role="status">
          {t("chat.loading")}
        </p>
      )}
      <div ref={foot} className="talk__foot">
        {off ? (
          rows.length > 0 && <Off power={power} reason={agent?.reason} client={client} />
        ) : (
          <TalkField
            ref={field}
            person={person}
            thread={thread}
            pictures={to.pictures}
            first={bare && !rows.length}
            last={last && questionOf(last)}
            held={held}
            stop={ends}
            send={(question) => go(question)}
          />
        )}
      </div>
      <div className="talk__drop" data-on={hangs || undefined} aria-hidden="true">
        {t("chat.file.drop")}
      </div>
      <FrameMenu
        place={menu?.place ?? null}
        label={t("talk.actions")}
        rows={menu ? about(menu.row, menu.mine) : none}
        placement={menu?.mine ? "bottom end" : "bottom start"}
        onClose={() => setMenu(null)}
        className="fmenu--bubble"
      />
    </TalkTools.Provider>
  );
}
