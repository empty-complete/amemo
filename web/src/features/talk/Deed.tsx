// What the person asked for in words and what is no note: a check of the base, a search in the net, kinds of records.
// He has said in his bubble what it is; here is what it takes, and nothing runs before the press.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { IconButton } from "../../ui/IconButton";
import { langOf } from "../../ui/lang";
import type { RevisionOffer } from "../chat/jobState";
import { ResearchOffer } from "../chat/ResearchOffer";
import { RevisionStart } from "../chat/RevisionStart";
import { followJob } from "../chat/results";
import { useTarget } from "../crystals/choice";
import { remark } from "../write/submitQueue";
import { useAutoGrow } from "../write/useAutoGrow";
import { jobsKey, leaveNote } from "./api";
import { comes } from "./cards";
import { useArrival, useTall } from "./edge";
import { calledIn } from "./names";
import { Old } from "./Old";
import { Place } from "./Place";
import type { Offer, Turn } from "./rows";
import { Refused } from "./Trouble";
import { useTools } from "./tools";

type Way = { offer: NonNullable<Offer>; thread: string; onStart: () => void; onCancel: () => void };

/** The base is looked through first: how many records, how long, how dear. All the crystals he may read, or the ones
 * the person has called by name. */
function Check({ offer, thread, onStart, onCancel }: Way) {
  const { t, i18n } = useTranslation();
  const { person } = useTools();
  const crystals = useQuery(q.crystals());
  const look = async (mode: RevisionOffer["mode"]): Promise<RevisionOffer> => {
    const called = calledIn(offer.text, crystals.data?.crystals ?? []).map(({ id }) => id);
    const scope = called.length ? { crystals: called, atoms: null } : null;
    return data(
      await api.POST("/catalyst/revision/preview", {
        body: { mode, language: langOf(i18n.language), scope, sources: [] },
      }),
    );
  };
  const first = useQuery({
    queryKey: ["talk-check", offer.id],
    queryFn: () => look("incremental"),
    enabled: crystals.isFetched,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (first.error)
    return (
      <p className="tnote__old">
        <Refused text={errorText(first.error, t("chat.offline"))}>
          <IconButton
            className="tic"
            icon="refresh"
            label={t("talk.retry")}
            placement="top"
            onPress={() => void first.refetch()}
          />
        </Refused>
      </p>
    );
  if (!first.data) return null;
  return (
    <RevisionStart
      owner={person}
      thread={thread}
      first={first.data}
      again={look}
      onStart={onStart}
      onCancel={onCancel}
    />
  );
}

/** Words of the person about the kinds of their records, and the crystal these are for. */
function Kinds({ offer, thread, onStart, onCancel }: Way) {
  const { t, i18n } = useTranslation();
  const { person } = useTools();
  const own = useTarget().crystals.filter((c) => !c.remote && c.purpose !== "catalyst");
  const [text, setText] = useState(offer.text);
  const [to, setTo] = useState(offer.crystal);
  const crystal = own.find((c) => c.id === to) ?? own[0];
  const field = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(field, text, 1, 12);
  // the same words for the same crystal are one job, however often they are sent
  const [keys] = useState(() => new Map<string, string>());
  const start = useMutation({
    mutationKey: ["keeper-work", "dialogue", person],
    mutationFn: async (id: string) => {
      const what = JSON.stringify([id, text]);
      const key = keys.get(what) ?? crypto.randomUUID();
      keys.set(what, key);
      return data(
        await api.POST("/catalyst/dialogue", {
          body: {
            intent: "ontology",
            thread,
            client_key: key,
            context: {
              message: text.trim(),
              scope: { crystals: [id], atoms: null },
              sources: [],
              ui_language: langOf(i18n.language),
            },
          },
        }),
      );
    },
    onSuccess: (job) => {
      followJob(person, job, text);
      onStart();
    },
  });
  const title = t("dialogue.deeds.ontology");
  return (
    <section className="tnote" aria-label={title}>
      <p className="tnote__t">{title}</p>
      <span className="tnote__top">
        <IconButton
          icon="close"
          label={t("chat.cancel")}
          placement="top"
          isDisabled={start.isPending}
          onPress={onCancel}
        />
      </span>
      <textarea
        ref={field}
        className="tnote__words"
        rows={1}
        maxLength={4000}
        aria-label={title}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {start.error && (
        <p className="tnote__bad" role="alert">
          {errorText(start.error, t("chat.offline"))}
        </p>
      )}
      <div className="tnote__foot">
        {crystal && (
          <span className="tnote__to">
            <Place
              crystal={crystal}
              folder={null}
              whole
              crystals={own}
              busy={start.isPending}
              change={(id) => setTo(id)}
            />
          </span>
        )}
        <IconButton
          className="tnote__yes"
          icon="sendUp"
          label={t("talk.kinds")}
          placement="top"
          isDisabled={!crystal || !text.trim()}
          isPending={start.isPending}
          onPress={() => crystal && start.mutate(crystal.id)}
        />
      </div>
    </section>
  );
}

function Research(way: Way) {
  const { offer, thread, onStart, onCancel } = way;
  const [topic, setTopic] = useState(offer.text);
  return (
    <ResearchOffer
      action={offer.how === "research" ? "develop" : "literature_review"}
      topic={topic}
      onTopic={setTopic}
      thread={thread}
      onStart={onStart}
      onCancel={onCancel}
    />
  );
}

/** The card, which tells how high it was when it goes. */
function Box({
  box,
  tall,
  children,
}: {
  box: RefObject<HTMLDivElement | null>;
  tall: RefObject<number>;
  children: ReactNode;
}) {
  useTall(box, tall);
  return (
    <div ref={box} className="tdeed">
      {children}
    </div>
  );
}

/** begun: the work stands in the list below, its card has done its part. */
export function Deed({ turn, begun }: { turn: Turn; begun: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const tools = useTools();
  const box = useRef<HTMLDivElement>(null);
  const tall = useRef(0);
  const [started, setStarted] = useState(false);
  useArrival(turn.id, box);
  const { offer } = turn;
  if (!offer || begun || started) return null;
  const leave = async (left: boolean) => tools.put(await leaveNote(turn.id, left));
  const sorry = (error: unknown) => remark(errorText(error, t("region.offline")), true);
  if (offer.state !== "offered")
    return (
      <Old
        words={t("talk.cancelled")}
        tall={tall}
        back={() => {
          comes(turn.id);
          leave(false).catch(sorry);
        }}
      />
    );
  const way: Way = {
    offer,
    thread: turn.thread,
    onStart: () => {
      setStarted(true);
      // the job stands in the talk now: a card that could not be put away is hidden by it
      leave(true).catch(() => undefined);
      void qc.invalidateQueries({ queryKey: jobsKey(tools.person, turn.thread) });
      tools.field();
    },
    onCancel: () => {
      leave(true).then(tools.field, sorry);
    },
  };
  let card: ReactNode;
  if (offer.how === "check") card = <Check {...way} />;
  else if (offer.how === "kinds") card = <Kinds {...way} />;
  else card = <Research {...way} />;
  return (
    <Box box={box} tall={tall}>
      {card}
    </Box>
  );
}
