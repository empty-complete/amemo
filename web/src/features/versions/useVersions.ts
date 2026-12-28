// Which version of a record is chosen, what it is compared with, and the texts of the two. The address leads (at=, an
// old ?revision=n), then the choices in the list, which the address follows.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { type VersionGraph, type VersionNode, versionsApi, versionsQ } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { agentName, creditName } from "../../ui/format";
import { useHeld } from "../../ui/motion/useHeld";
import { samePage } from "../record/ref";
import { failed } from "../write/submitQueue";
import { legacyGraph, legacyId } from "./legacy";
import { baseOf, ownLine, visible } from "./tree";
import { codeOf, versionError } from "./words";

type View = components["schemas"]["RecordView"];

/** The address follows the choice when the arrows have stopped. */
const SETTLES = 250;

/** The text of a version: that of today is the stored record itself. */
function useText(
  recordRef: string,
  graph: VersionGraph | undefined,
  node: VersionNode | undefined,
  now: View | undefined,
) {
  const line = graph?.versions.find((l) => l.id === node?.line);
  const asks = !!node?.has_text && !now;
  const asked = useQuery({ ...q.recordAt(line?.ref ?? recordRef, node?.n ?? 0), enabled: asks });
  return {
    view: asks ? asked.data : now,
    pending: asks && asked.isPending,
    failed: asks && asked.isError,
    retry: () => void asked.refetch(),
  };
}

function useGraph(recordRef: string, wanted: string | undefined, today: View | undefined) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const asked = useQuery({ ...versionsQ.graph(recordRef, wanted), placeholderData: keepPreviousData });
  // a service of before the versions: the revisions of the record itself, from its history
  const legacy = codeOf(asked.error) === "not_ready";
  const history = useQuery({ ...q.history(recordRef), enabled: legacy });
  const me = useQuery(q.session()).data?.agent;
  // the answer holds the newest ones; the earlier pages are read by a press
  const [more, setMore] = useState<{ nodes: VersionNode[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const graph = useMemo((): VersionGraph | undefined => {
    if (legacy)
      return today && history.data
        ? legacyGraph(today, history.data.events, me, (e) =>
            e.credit ? creditName(e.credit, t) : agentName(e.agent, lang, e.person),
          )
        : undefined;
    const data = asked.data;
    if (!data || !more) return data;
    const there = new Set(data.nodes.map((n) => n.id));
    const older = more.nodes.filter((n) => !there.has(n.id));
    return { ...data, nodes: [...data.nodes, ...older], next: more.next };
  }, [legacy, today, history.data, me, t, lang, asked.data, more]);
  const earlier = async () => {
    if (!graph?.next) return;
    setBusy(true);
    try {
      const page = await versionsApi.page(recordRef, graph.next);
      setMore((was) => ({ nodes: [...(was?.nodes ?? []), ...page.nodes], next: page.next }));
    } catch (e) {
      failed(versionError(e, t));
    } finally {
      setBusy(false);
    }
  };
  return {
    graph,
    legacy,
    busy,
    earlier: graph?.next ? () => void earlier() : undefined,
    /** What the address names is being asked for: the answer on the screen is of the one before. */
    asking: legacy ? history.isPending : asked.isPending || asked.isPlaceholderData,
    /** The answer is being read again: a version written just now comes with it. */
    again: legacy ? history.isFetching : asked.isFetching,
    error: legacy ? history.error : asked.error,
    retry: () => void (legacy ? history : asked).refetch(),
  };
}

const NOTHING = { node: undefined, view: undefined, base: undefined, was: undefined, failed: false };

export function useVersions(
  /** The stored record. */
  today: View,
  /** What the address says; page: the record as it names it, asked: it names the versions at all. */
  { page, at, atN, asked }: { page: string; at?: string; atN?: number; asked: boolean },
  /** Only the rows: no version is chosen, and no text is read. */
  clean: boolean,
) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { ref } = today;
  const named = at ?? (atN ? String(atN) : undefined);
  const [wanted, setWanted] = useState(named);
  const [picked, setPicked] = useState<string>();
  // «Сравнить с этой»: until another version is chosen
  const [compared, setCompared] = useState<string>();
  const [shown, setShown] = useState<ReadonlySet<string>>(() => new Set());
  const read = useGraph(ref, wanted, today);
  const { graph } = read;
  const forget = () => {
    setWanted(undefined);
    setPicked(undefined);
    setCompared(undefined);
  };

  // the address this screen wrote itself: it says what is chosen already
  const written = useRef(named);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another address, and nothing else
  useEffect(() => {
    if (named === written.current) return;
    written.current = named;
    forget();
    setWanted(named);
  }, [named]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the choice is over; the page clears the address
  useEffect(() => {
    if (clean) forget();
  }, [clean]);

  const nodes = graph?.nodes ?? [];
  const now = graph && visible(nodes, ownLine(graph, ref)?.head);
  const plain = () => {
    written.current = undefined;
    if (asked) void navigate(samePage(page));
  };
  /** The text of today: an address without a version. */
  const toNow = () => {
    forget();
    plain();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice, when the arrows have stopped at it
  useEffect(() => {
    if (!picked) return;
    const id = setTimeout(() => {
      // what a deed has written is the text of today: the newest one stays chosen
      if (picked === now?.id) {
        setWanted(undefined);
        setPicked(undefined);
        return plain();
      }
      if (picked === written.current) return;
      written.current = picked;
      void navigate(samePage(page, { view: "versions", at: picked }));
    }, SETTLES);
    return () => clearTimeout(id);
  }, [picked, now?.id]);

  const byName = read.legacy
    ? wanted && (/^\d+$/.test(wanted) ? legacyId(Number(wanted)) : wanted)
    : graph?.wanted?.id;
  const id = picked ?? (wanted ? (byName ?? undefined) : now?.id);
  const found = visible(nodes, id);
  // a version that has just been written comes with the next answer
  const node = clean ? undefined : (found ?? (picked && !read.again ? now : undefined));
  const missing = !clean && !picked && !!wanted && !!graph && !read.asking && !found;
  const other = compared && compared !== node?.id ? visible(nodes, compared) : undefined;
  const before = graph && node ? (other ?? baseOf(graph, nodes, node)) : undefined;
  const base = before?.has_text && before.id !== node?.id ? before : undefined;

  // the record and its versions are two answers: after a deed one of them may come first
  const head = graph && ownLine(graph, ref)?.head;
  const one = read.legacy || !today.revision_id || today.revision_id === head;
  const stored = (n: VersionNode | undefined) => (one && n && n.id === now?.id ? today : undefined);
  const text = useText(ref, graph, node, stored(node));
  const old = useText(ref, graph, base, stored(base));
  const ready = clean || (!!node && !text.pending && !old.pending);
  /** What the column shows: the version before stays until the chosen one is here. */
  const drawn = useHeld(
    clean || !ready ? NOTHING : { node, view: text.view, base, was: old.view, failed: text.failed },
    ready,
  );

  const seen = useMemo(() => (node ? new Set(shown).add(node.id) : shown), [shown, node]);
  const pick = (next: string) => {
    setPicked(next);
    setCompared(undefined);
    setShown((was) => (was.has(next) ? was : new Set(was).add(next)));
  };
  return {
    ...read,
    /** The text of today: the stored record. */
    now,
    node,
    /** It is the one the address names, not the one of before. */
    arrived: !!node && (picked ?? wanted) === named && !read.asking,
    base,
    missing,
    drawn: !missing && drawn.node ? drawn : undefined,
    retryText: text.retry,
    shown: seen,
    unfold: (ids: readonly string[]) => setShown((was) => new Set([...was, ...ids])),
    pick,
    toNow,
    /** The version one compares with by choice. */
    compared: other?.id,
    compare: setCompared,
    failure: read.error,
    failureText: () => versionError(read.error, t),
  };
}
export type Versions = ReturnType<typeof useVersions>;
