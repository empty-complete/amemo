// What goes on with the questions while nobody looks at the panel: an answer that came is told by the blue circle, and a
// question that ran into a limit is asked again when the limit is back. It draws nothing and lives with the shell.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { clientName, keeperOf, profileOf, useConnections } from "../chat/api";
import { ownerKey, readyAnswer } from "../chat/results";
import { providerOf, useProviders } from "../keeper/api";
import { useUsage } from "../statusbar/limits";
import { NOBODY, readHistory, useHistory } from "./api";
import {
  adopt,
  ask,
  askedOf,
  historyKey,
  isMine,
  isShown,
  joined,
  lostFile,
  seenFiles,
  threadsKey,
  useSent,
} from "./sent";
import { isTaken, limitOf, setWait, useWait } from "./wait";

/** The client counts its limit by its own clock. */
const LATE = 5_000;
const LONGEST = 2 ** 31 - 1;

export default function Watch() {
  const qc = useQueryClient();
  const { query, scope, owner, session } = useConnections();
  const person = ownerKey(session.data?.base, session.data?.agent);
  const agent = keeperOf(query.data);
  const profile = agent ? profileOf(agent) : NOBODY;
  const asking = query.data?.asking ?? null;

  const before = useRef<typeof asking>(null);
  useEffect(() => {
    if (!query.data) return;
    if (asking) adopt(person, asking.id, asking.thread);
    const old = before.current;
    before.current = asking;
    // an answer to a question of this window comes to it by itself
    if (!old || old.id === asking?.id || isMine(old.id)) return;
    void qc.invalidateQueries({ queryKey: threadsKey(scope) });
    joined(qc, old.question);
    void qc
      .fetchQuery({
        queryKey: historyKey(scope, old.thread),
        queryFn: () => readHistory(profile, old.thread),
        staleTime: 0,
      })
      .then((history) => {
        if (history.turns.some((turn) => turn.id === old.id) && !isShown(person, old.thread))
          readyAnswer(person, { id: old.id, thread: old.thread, title: old.question });
      })
      .catch(() => undefined);
  }, [query.data, asking, person, scope, profile, qc]);

  const activity = query.data?.activity;
  const limited = activity?.state === "error" && !!activity.reason?.startsWith("usage_limit");
  const history = useHistory(scope, profile, (limited && activity?.thread) || null);
  const last = limited ? history.data?.unanswered?.findLast((q) => q.state === "failed") : undefined;
  const busy = useSent().some((q) => q.owner === person && q.state === "sending");
  const files = seenFiles(last?.files);
  // a picture nobody keeps cannot go again: that question is only told to have failed
  const stuck =
    last?.reason?.startsWith("usage_limit") && !busy && !isTaken(last.id) && !lostFile(files)
      ? last
      : undefined;
  const wait = useWait(person);
  const usage = useUsage();
  const providers = useProviders(owner && !!stuck);
  const refresh = useRef(usage.refresh);
  refresh.current = usage.refresh;
  const id = stuck?.id;
  useEffect(() => {
    if (id) void refresh.current();
  }, [id]);

  const account = (of: string) => {
    const provider = providerOf(providers.data?.providers, of.split(":")[0] ?? "");
    return JSON.stringify([of, provider?.account.label, provider?.accounts.find((a) => a.active)?.id]);
  };
  const now = account(profile);
  useEffect(() => {
    if (!stuck) {
      setWait(undefined);
      return;
    }
    if (wait?.id === stuck.id || !providers.isFetched) return;
    const sent = askedOf(stuck.id);
    const client = stuck.client ?? sent?.split(":")[0];
    const asked = sent ?? profile;
    if (!client || asked.split(":")[0] !== client) return;
    const limit = limitOf(usage.query.data?.providers, client);
    if (limit)
      setWait({
        ...limit,
        owner: person,
        id: stuck.id,
        thread: stuck.thread,
        text: stuck.question,
        files,
        name: clientName(client),
        who: account(asked),
      });
  });

  const available = !!agent?.available;
  const pictures = !!agent?.pictures;
  useEffect(() => {
    if (!wait || !available) return;
    const again = () => {
      setWait(undefined);
      ask(
        qc,
        { owner: person, scope, profile, pictures },
        { id: wait.id, text: wait.text, thread: wait.thread, room: 0, files: wait.files },
      );
    };
    if (now !== wait.who) return again();
    const left = Math.max(0, Date.parse(wait.until) - Date.now()) + LATE;
    const timer = setTimeout(again, Math.min(left, LONGEST));
    return () => clearTimeout(timer);
  }, [wait, available, pictures, now, person, scope, profile, qc]);
  return null;
}
