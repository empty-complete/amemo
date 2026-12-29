// What can be done with a version (FINAL 6.6): the service decides (node.can, line.can), here are the words, the calls
// and their way back. Every deed writes over the true head of its line: a technical revision may lie above the version
// one reads.
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LocalError } from "../../api/errors";
import { q } from "../../api/queries";
import {
  refreshVersions,
  type VersionActionResult,
  type VersionGraph,
  type VersionNode,
  type VersionUndo,
  versionsApi,
  versionsQ,
} from "../../api/queries/versions";
import type { components } from "../../api/schema";
import type { MenuRow } from "../../ui/StepMenu";
import { useCrystal } from "../crystals/choice";
import { arriveOwn } from "../record/arrival";
import { copyText } from "../record/copyText";
import { afterOwnSaves, landOwnSaves } from "../write/afterOwnSaves";
import { deed } from "../write/deed";
import { failed, remark, say } from "../write/submitQueue";
import { underDeed } from "../write/underDeed";
import { useSubmit } from "../write/useSubmit";
import { Exposure, needsExposure } from "./Exposure";
import type { Settle } from "./kept";
import { ownLine, visible } from "./tree";
import type { JoinAim } from "./useJoin";
import { lineName, personName, versionError } from "./words";

type View = components["schemas"]["RecordView"];
/** A deed as a button: what it does with the text, and what stays. */
export type VersionDeed = { id: string; label: string; hint: string; disabled: boolean; run: () => void };
/** A joining in the place of the text. crystal: where the other text lies. */
export type JoinOf = { node: VersionNode; aim: JoinAim; crystal: string };

const undoOf = (made: VersionActionResult): VersionUndo | undefined =>
  made.changeset_id ? { changeset: made.changeset_id } : undefined;
/** The same for a deed that wrote no text, only what the person said of the two. */
const answerOf = (made: VersionActionResult): VersionUndo | undefined =>
  made.answer ? { answer: made.answer } : undefined;

export function useDeeds({
  recordRef,
  view,
  graph,
  legacy,
  onShow,
  onJoin,
}: {
  recordRef: string;
  /** The stored record. */
  view: View;
  graph: VersionGraph;
  legacy: boolean;
  /** The version a deed has left on top, or the one it was done with, when it was taken back. */
  onShow: (id: string) => void;
  onJoin: (what: JoinOf) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const submit = useSubmit();
  const { crystals } = useCrystal();
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<{ node: VersionNode; run: () => void } | null>(null);
  // a deed is taken back from its toast also after the versions were closed
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const mine = ownLine(graph, recordRef);
  const own = graph.versions.find((l) => l.kind === "own");
  const ownRef = own?.ref ?? recordRef;
  const lineOf = (node: VersionNode) => graph.versions.find((l) => l.id === node.line);
  /** The line of the crystal a version belongs to: that of a proposal is the one it goes to. */
  const cloudOf = (node: VersionNode) => {
    const line = lineOf(node);
    if (line?.kind !== "branch") return line;
    return graph.versions.find((l) => l.kind === "cloud" && l.crystal?.id === line.crystal?.id) ?? line;
  };
  const proposalRef = (node: VersionNode) => {
    const line = lineOf(node);
    return (line?.kind === "own" ? null : line?.ref) ?? cloudOf(node)?.ref ?? recordRef;
  };
  const read = (ref: string, revision?: string) =>
    qc.fetchQuery({ ...versionsQ.graph(ref, revision), staleTime: 0 });

  const refused = (e: unknown) => {
    failed(versionError(e, t));
    refreshVersions(qc, recordRef);
  };

  /** Done at once, taken back from its toast, and done again. over: the record that gets another text by it. settle: a
   * joining is begun and not finished again once it is taken back. */
  const put = (
    node: VersionNode,
    toast: string,
    run: (again: boolean) => Promise<VersionActionResult>,
    undo: (made: VersionActionResult) => VersionUndo | undefined,
    { over, once = false, settle }: { over?: string; once?: boolean; settle?: Settle } = {},
  ) => {
    let made: VersionActionResult | undefined;
    let typedBack: (() => Promise<void>) | undefined;
    let done = false;
    let fault: unknown;
    const guard = async (work: () => Promise<void>) => {
      setBusy(true);
      try {
        await work();
      } catch (e) {
        fault = e;
        throw e;
      } finally {
        setBusy(false);
      }
    };
    deed({
      ref: ownRef,
      toast,
      once,
      run: () =>
        guard(async () => {
          made = await run(!!made);
          // what is typed over the text of before is not lost with it
          if (over) typedBack = underDeed(qc, over);
          done = true;
          settle?.(true);
        }),
      back: () =>
        guard(async () => {
          const by = made && undo(made);
          const { undone } = by ? await versionsApi.undo(by) : { undone: 0 };
          // somebody has written since: nothing was taken back
          if (!undone) throw new LocalError(t("versions.done.not_undone"));
          await typedBack?.();
          done = false;
          settle?.(false);
        }),
      onDone: () => {
        refreshVersions(qc, recordRef);
        if (here.current) onShow((done && made?.revision_id) || node.id);
      },
      onFail: () => refused(fault),
    });
  };

  const take = (node: VersionNode, toast: string) =>
    put(
      node,
      toast,
      async (again) => {
        let head = own?.head ?? "";
        // my save that waited has just made another head: the taken text goes over that one
        if ((await landOwnSaves(ownRef)) || again)
          head = (await read(ownRef)).versions.find((l) => l.kind === "own")?.head ?? head;
        return versionsApi.take(ownRef, node.id, head);
      },
      undoOf,
      { over: ownRef },
    );

  /** An older version of the opened record itself becomes its text: an ordinary save, with its time to undo. */
  const restore = async (node: VersionNode) => {
    const ref = lineOf(node)?.ref ?? recordRef;
    setBusy(true);
    try {
      const [now, old] = await Promise.all([afterOwnSaves(qc, ref), qc.fetchQuery(q.recordAt(ref, node.n))]);
      const reason = t("record.restored", { n: node.n });
      submit(
        {
          proposals: [
            {
              target: now.target,
              payload: old.payload as never,
              record_id: ref.replace(/^(atm|ent):/, ""),
              base_revision: now.revision,
              restore_revision: node.n,
            },
          ],
          reason,
        },
        {
          label: ref,
          what: reason,
          toast: t("versions.done.restore"),
          kind: "revert",
          about: [],
          onDone: () => {
            underDeed(qc, ref);
            refreshVersions(qc, ref);
            if (here.current) onShow("");
          },
          onIssues: (_, message) => {
            failed(message);
            refreshVersions(qc, ref);
          },
          onUndo: () => say(ref, t("session.undone"), t("session.back"), () => void restore(node)),
        },
      );
    } catch (e) {
      refused(e);
    } finally {
      setBusy(false);
    }
  };

  /** accept: the text of the proposal becomes that of its crystal; branch: it stays with its author. */
  const answer = (node: VersionNode, how: "accept" | "branch") => {
    const ref = proposalRef(node);
    const crystal = cloudOf(node)?.crystal?.name ?? "";
    let item = node.proposal ?? "";
    const accepted = own ? "accept_mine" : "accept";
    put(
      node,
      t(`versions.done.${how === "accept" ? accepted : "decline"}`, { crystal }),
      async (again) => {
        // a proposal that waits again waits under another number
        if (again) {
          const { nodes } = await read(recordRef, node.id);
          item = nodes.find((n) => n.id === node.id)?.proposal ?? item;
        }
        return versionsApi.answer(ref, item, how);
      },
      (made) => {
        if (how === "branch") return { declined: { ref, item } };
        return made.changeset_id ? { accepted: made.changeset_id } : undefined;
      },
      { over: how === "accept" ? ref : undefined },
    );
  };

  const plainly = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      refreshVersions(qc, recordRef);
    } catch (e) {
      refused(e);
    } finally {
      setBusy(false);
    }
  };
  const withdraw = (node: VersionNode) =>
    plainly(async () => {
      await versionsApi.answer(proposalRef(node), node.proposal ?? "", "withdraw");
      remark(t("versions.done.withdraw"));
    });
  /** The text becomes a record of one's own, whose page opens with its editor. */
  const keepOwn = (node: VersionNode) =>
    plainly(async () => {
      const made = await versionsApi.own(lineOf(node)?.ref ?? recordRef, node.id);
      const words = [
        t(made.created === false ? "version.own_existing" : "version.own_made"),
        made.kind_changed ? t("version.own_note") : "",
      ];
      arriveOwn(made.ref);
      remark(words.filter(Boolean).join(" "));
      void navigate({ to: "/atom/$ref", params: { ref: made.ref }, search: {} as never });
    });

  /** The text of another crystal goes into mine: who else will read it is asked first. */
  const exposing = (node: VersionNode, run: () => void) => {
    const line = lineOf(node);
    const exposes = line?.exposes ?? view.versions?.exposes;
    if (line?.kind !== "own" && needsExposure(exposes)) setAsked({ node, run });
    else run();
  };

  /** A proposal is joined with the present text of its crystal, any other version with mine. */
  const join = (node: VersionNode, base?: "taken") => {
    const cloud = cloudOf(node);
    const into = node.proposal ? cloud : (own ?? mine);
    const crystal = cloud?.crystal?.name ?? "";
    const my = personName(t, visible(graph.nodes, into?.head)?.who) || t("versions.you");
    const who = personName(t, node.who);
    const both = {
      page: recordRef,
      // two texts of one person are told apart by where they lie
      names: { mine: my, other: who && who !== my ? who : lineName(t, lineOf(node)) || who },
      into: into?.kind === "own" ? undefined : into?.crystal?.name,
    };
    const aim: JoinAim = node.proposal
      ? { ...both, kind: "proposal", recordRef: proposalRef(node), item: node.proposal }
      : { ...both, kind: "merge", recordRef: ownRef, other: node.id, base };
    onJoin({ node, aim, crystal });
  };
  /** The joined text is written: its toast, and the way back. */
  const joined = ({ node, aim, crystal }: JoinOf, made: VersionActionResult, settle?: Settle) => {
    if (aim.kind === "merge")
      return put(
        node,
        t("versions.done.merge"),
        async (again) => {
          if (!again) return made;
          const head = (await read(ownRef)).versions.find((l) => l.kind === "own")?.head ?? "";
          return versionsApi.take(ownRef, made.revision_id ?? "", head);
        },
        undoOf,
        { over: ownRef, settle },
      );
    // the choices were made in the joining: they cannot be sent a second time from a toast
    put(
      node,
      t(own ? "versions.done.accept_mine" : "versions.done.accept", { crystal }),
      async () => made,
      (x) => (x.changeset_id ? { accepted: x.changeset_id } : undefined),
      { over: aim.recordRef, once: true, settle },
    );
  };

  const closed = !!view.merge?.into || !!view.away_at;
  /** The true head of the text the grey line speaks of, while mine may stay beside it without a word. */
  const keepable = (node: VersionNode) => {
    const { other, can } = view.versions ?? {};
    if (closed || !can?.keep || !other || other.kept || other.mine) return undefined;
    const line = lineOf(node);
    if (line?.kind !== "cloud" || line.crystal?.id !== other.crystal.id) return undefined;
    return visible(graph.nodes, line.head)?.id === node.id ? line.head : undefined;
  };
  const deedsOf = (node: VersionNode, unreadable = false): { named: VersionDeed[]; rows: MenuRow[] } => {
    const line = lineOf(node);
    const can = new Set(closed ? [] : node.can);
    if (unreadable) {
      can.delete("take");
      can.delete("restore");
      can.delete("accept");
      can.delete("own");
    }
    const crystal = cloudOf(node)?.crystal;
    const offline = cloudOf(node)?.connection === "offline";
    const named: VersionDeed[] = [];
    const rows: MenuRow[] = [];
    const name = (id: string, hint: string, run: () => void, net = false) =>
      named.push({
        id,
        label: t(`versions.act.${id}`),
        hint: net && offline ? t("versions.error.needs_connection") : hint,
        disabled: busy || (net && offline),
        run,
      });
    const row = (id: string, run: () => void, net = false, label = t(`versions.act.${id}`)) =>
      rows.push({ id, label, disabled: busy || (net && offline), run });
    const replaced = t("versions.done.take");
    const taken = () => exposing(node, () => take(node, replaced));

    if (node.proposal) {
      if (can.has("branch"))
        name(
          "decline",
          t("versions.hint.decline", { who: personName(t, node.who) }),
          () => answer(node, "branch"),
          true,
        );
      const hint = { crystal: crystal?.name ?? "" };
      if (can.has("accept"))
        name("accept", t("versions.hint.accept", hint), () => answer(node, "accept"), true);
      else if (can.has("merge")) name("merge", t("versions.hint.merge", hint), () => join(node), true);
      if (can.has("take")) row("take", taken);
      if (can.has("withdraw")) row("withdraw", () => void withdraw(node), true);
    } else {
      const present = t("versions.hint.present");
      if (line?.id === mine?.id && can.has("restore"))
        name("restore", present, () => void restore(node), line?.kind === "cloud");
      if (can.has("take")) {
        if (legacy) name("restore", present, () => void restore(node));
        else if (node.event?.kind === "declined") name("take", present, taken);
        else if (line?.kind === "own") name("restore", present, () => take(node, t("versions.done.restore")));
        // an older text of the opened record comes back into it first
        else if (named.length) row("take", taken);
        else name("take", t("versions.hint.yours"), taken);
      }
      if (can.has("merge")) row("merge_mine", () => join(node));
      const seen = keepable(node);
      if (seen)
        row("keep", () => put(node, t("versions.done.keep"), () => versionsApi.keep(ownRef, seen), answerOf));
    }
    if (can.has("own") && line?.id !== mine?.id) {
      const label = t("page.copy_to", { name: crystals.find((c) => c.main)?.name });
      row("own", () => exposing(node, () => void keepOwn(node)), false, label);
    }
    const cloud = line?.crystal?.id;
    if (!closed && cloud && node.current && line.state === "unknown" && line.can.includes("different"))
      row("different", () =>
        put(node, t("versions.done.different"), () => versionsApi.different(ownRef, cloud), answerOf),
      );
    return { named, rows };
  };

  /** The address that opens this very version, on any computer that has the record. */
  const link = ({ wire, id }: VersionNode) => {
    const search = { view: "versions", at: wire ?? id } as never;
    const to = router.buildLocation({ to: "/atom/$ref", params: { ref: recordRef }, search });
    return `${window.location.origin}${to.publicHref}`;
  };
  const copyLink = (node: VersionNode) => void copyText(link(node), t("page.link_copied"));

  const question = asked && (
    <Exposure
      exposes={lineOf(asked.node)?.exposes ?? view.versions?.exposes}
      crystal={cloudOf(asked.node)?.crystal?.name ?? ""}
      busy={busy}
      onCancel={() => setAsked(null)}
      onOk={() => {
        setAsked(null);
        asked.run();
      }}
    />
  );
  return { deedsOf, copyLink, join, joined, question, forget: () => setAsked(null) };
}
