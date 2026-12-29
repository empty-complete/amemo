// The panel of the talk with Catalyst: whose it is, which talk is open and where the cursor goes. It can be folded at
// any time: the questions on their way, the words of the field and the open talk live outside of it (sent.ts).
import { useQueryClient } from "@tanstack/react-query";
import { lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { profileOf, useStarters, useThreads } from "../chat/api";
import { draft, draftKey } from "../chat/context";
import { openedJob, ownerKey, takeRequest, useRequest, useResult } from "../chat/results";
import { useNotices } from "../keeper/api";
import { useKeeper } from "../keeper/power";
import { heldOf, useMaintenance } from "../maintenance/api";
import { useSettingsWindow } from "../settings/store";
import { NOBODY } from "./api";
import { Head, Top } from "./Head";
import { historyKey, look, openTalk, SLOT, useFiles, useGone, useSent, useTalk } from "./sent";
import { Talk } from "./Talk";
import type { FieldHandle } from "./TalkField";
import { Trouble } from "./Trouble";
import { coarse } from "./tools";
import "../chat/file-i18n/FileTexts";
import "../chat/i18n/load";
import "./i18n/load";
import "./talk.css";

// his message is rare, and it brings its words with it
const NoticeCard = lazy(() => import("../keeper/Notice").then((m) => ({ default: m.NoticeCard })));

/** The settings have left the screen by then, and have given the focus back. */
const GONE = 400;

export default function TalkPanel({ onClose, pressed }: { onClose: () => void; pressed: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { connections, keeper: agent, power } = useKeeper(false);
  const { query, scope: parts, owner, session } = connections;
  const [base, identity] = parts;
  const scope = useMemo(() => [base, identity], [base, identity]);
  const person = ownerKey(session.data?.base, session.data?.agent);
  const list = useThreads(SLOT, scope, owner);
  const gone = useGone();
  const threads = useMemo(
    () => (list.query.data?.threads ?? []).filter((one) => !gone.has(one.id)),
    [list.query.data, gone],
  );
  const talk = useTalk(person);
  const bare = !!useStarters(scope, owner).data?.starters.includes("kinds");
  const panel = useRef<HTMLElement>(null);
  const named = useRef<HTMLButtonElement>(null);
  const handle = useRef<FieldHandle>(null);

  // the talk one was in; a finished answer nobody has seen wins, words that were not sent keep their new talk
  const result = useResult(person);
  const [opened, setOpened] = useState<{ thread: string; row: string }>();
  const chosen = useRef(false);
  const unsent = useFiles(draftKey(person, null)).length > 0 || !!draft(draftKey(person, null)).text;
  const known = list.query.isSuccess;
  // after a new load of the page the words wait in the field of the talk they were typed in
  const typed = threads.find((one) => draft(draftKey(person, one.id)).text);
  const first = (typed ?? threads[0])?.id ?? null;
  useEffect(() => {
    if (!owner || chosen.current) return;
    if (result) {
      setOpened({ thread: result.thread, row: result.id });
      openTalk(person, result.thread);
    } else if (!talk) {
      if (!known) return;
      openTalk(person, unsent ? null : first);
    }
    chosen.current = true;
  }, [owner, person, result, talk, known, unsent, first]);
  const thread = talk?.thread ?? null;
  const shown = !!talk;
  useEffect(() => (shown ? look(person, thread) : undefined), [shown, person, thread]);
  // seen: the blue circle at his name goes
  useEffect(() => {
    if (result && result.thread === thread) openedJob(result.id);
  }, [result, thread]);

  // an answered message stays until the panel closes
  const [says, setSays] = useState(false);
  const { data: notices } = useNotices().query;
  const { data: work } = useMaintenance();
  if (!says && (notices?.open || heldOf(work)?.reason === "week_full")) setSays(true);

  const ready = !session.isPending && owner && power.state !== "reading" && !!talk;
  // opened by a press the talk takes the cursor, and so does a new one a question from a full talk goes on in
  const takes = useRef(pressed);
  const room = talk?.room;
  const stood = useRef(room);
  if (stood.current !== room) {
    stood.current = room;
    if (panel.current?.contains(document.activeElement)) takes.current = true;
  }
  const [, draw] = useState(0);
  // asked for from another place: that talk, and the cursor in its field
  const request = useRequest(person);
  useEffect(() => {
    if (!request || !ready) return;
    if (request.thread) {
      openTalk(person, request.thread);
      void qc.invalidateQueries({ queryKey: historyKey(scope, request.thread) });
    }
    takes.current = true;
    takeRequest(request);
  }, [request, ready, person, qc, scope]);
  // the settings lead back here: to the button that opened them, or to the field that has come in its place
  const settings = useSettingsWindow() !== null;
  const off = !agent?.available || power.state !== "on";
  const were = useRef(settings);
  useEffect(() => {
    const closed = were.current && !settings;
    were.current = settings;
    if (!closed) return;
    const timer = setTimeout(() => {
      if (document.activeElement === document.body && !coarse()) handle.current?.focus();
    }, GONE);
    return () => clearTimeout(timer);
  }, [settings]);
  const absent = useRef(off);
  useEffect(() => {
    const came = absent.current && !off;
    absent.current = off;
    if (came && !settings && document.activeElement === document.body && !coarse()) handle.current?.focus();
  }, [off, settings]);

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const page = document.documentElement.style;
    const say = () => page.setProperty("--talk-width", `${el.offsetWidth}px`);
    const watch = new ResizeObserver(say);
    watch.observe(el);
    say();
    return () => {
      watch.disconnect();
      page.removeProperty("--talk-width");
    };
  }, []);

  const trouble = (error: unknown, again: () => void) => (
    <Trouble
      text={errorText(error, t("chat.offline"))}
      icon="refresh"
      label={t("talk.retry")}
      press={again}
    />
  );
  const asked = useSent().some((one) => one.owner === person && one.room === talk?.room);
  let body: ReactNode;
  if (session.isError) body = trouble(session.error, () => void session.refetch());
  else if (session.data && !owner) body = <p className="talk__wait">{t("chat.owner")}</p>;
  else if (query.error && !query.data) body = trouble(query.error, () => void query.refetch());
  else if (list.query.error && !talk) body = trouble(list.query.error, () => void list.query.refetch());
  else if (!ready || !talk)
    body = (
      <p className="talk__wait waits" role="status">
        {t("chat.loading")}
      </p>
    );
  else
    body = (
      <Talk
        key={`${person} ${talk.room}`}
        panel={panel}
        handle={handle}
        person={person}
        scope={scope}
        agent={agent}
        power={power}
        profile={agent ? profileOf(agent) : NOBODY}
        connections={query.data}
        thread={thread}
        room={talk.room}
        opened={opened && opened.thread === thread ? opened.row : null}
        bare={bare}
        takes={takes}
      />
    );
  return (
    <section
      ref={panel}
      className="talk"
      aria-label={t("chat.title")}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || e.repeat || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      {ready ? (
        <Head
          scope={scope}
          threads={threads}
          thread={thread}
          named={named}
          empty={!thread && !asked}
          open={(id) => {
            takes.current = true;
            setOpened(undefined);
            openTalk(person, id);
            // the same talk again: only the cursor goes
            draw((n) => n + 1);
          }}
          onFold={onClose}
        />
      ) : (
        <Top onFold={onClose} />
      )}
      {ready && says && (
        <Suspense fallback={null}>
          <NoticeCard />
        </Suspense>
      )}
      {body}
    </section>
  );
}
