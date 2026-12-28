// Research: one card filled in from the person's own words. The words that leave the computer stand in a field and are
// seen before they go; one press asks the service for the offer and accepts it. Under a finding the same card opens
// from a quiet button.
import { Button } from "@heroui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { Fold } from "../../ui/Fold";
import { usd } from "../../ui/format";
import { langOf } from "../../ui/lang";
import { useAutoGrow } from "../write/useAutoGrow";
import { Acts, Card } from "./Card";
import { contextPayload, type Entry, renewed } from "./context";
import { followJob, ownerKey } from "./results";
import { useCatalystSession } from "./session";

type S = components["schemas"];
export type ResearchHandle = { find: () => void };
/** What a research was, as the talk keeps it. */
export type Researched = NonNullable<S["DialogueHistory"]["items"][number]["research"]>;

// what the service takes: a question of 5–500 characters and up to 160 characters of words for the search
const QUESTION = { min: 5, max: 500 };
const WORDS = 160;
const MOST = 10_000; // cents
/** The words for the search made from a question: one line of them. */
const wordsOf = (question: string) => question.trim().replace(/\s+/g, " ").slice(0, WORDS);

export function ResearchOffer({
  action = "develop",
  topic,
  onTopic,
  thread,
  read = [],
  finding,
  again,
  onStart,
  onCancel,
  ref,
}: {
  action?: S["ResearchRequest"]["action"];
  topic: string;
  onTopic: (text: string) => void;
  thread: string | null;
  /** What goes along with the question; a finding brings its own. */
  read?: readonly Entry[];
  finding?: S["ResearchRequest"]["finding"];
  /** A finished research asked once more: what went along with it goes again, its words and address stand here. */
  again?: Researched & { job: string };
  /** What was asked comes back with it: the field may hold something else by then. */
  onStart: (thread: string, topic: string) => void;
  onCancel?: () => void;
  /** The arrow of the message field does what the button of the card does. */
  ref?: Ref<ResearchHandle>;
}) {
  const { t, i18n } = useTranslation();
  const language = langOf(i18n.language);
  const person = useQuery(q.session()).data;
  const session = useCatalystSession();
  const question = topic.trim();
  // the words follow the question until the person writes their own
  const [own, setOwn] = useState(again && again.words !== wordsOf(topic) ? again.words : null);
  const words = own ?? wordsOf(topic);
  // everything that leaves is in sight: the field is as tall as its words
  const field = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(field, words);
  const [url, setUrl] = useState(again?.url ?? "");
  const [dynamic, setDynamic] = useState(false);
  // the limit as it is typed («0.» is on its way to «0.75»); cents in the request
  const [limit, setLimit] = useState("0");
  const cost = Math.min(MOST, Math.max(0, Math.round(Number(limit) * 100)));
  const [pressed, setPressed] = useState(false);
  // whether this device can render dynamic pages, known before the person starts
  const browser = useQuery({
    queryKey: ["research-browser", "offer"],
    queryFn: async () => data(await api.GET("/catalyst/research/browser")),
    enabled: !!url,
    // null: the trial render still runs; ask again until it says yes or no
    refetchInterval: (query) => (query.state.data?.dynamic === null ? 2000 : false),
  });
  const known = browser.data?.dynamic;
  // a press repeated after a lost answer names the same offer and starts nothing twice
  const [keys] = useState(() => new Map<string, string>());
  const find = useMutation({
    // research is a Catalyst job: the crystal thinks and then follows it
    mutationKey: ["keeper-work", "dialogue"],
    mutationFn: async (asked: string) => {
      const offer = data(
        await api.POST("/catalyst/research/offers", {
          body: {
            topic: asked.trim(),
            thread,
            ...(again
              ? { again: again.job }
              : finding
                ? { finding }
                : { context: contextPayload(asked, await renewed(read, language)) }),
            words: words.trim(),
            cost,
            action,
            url: url.trim(),
            dynamic: dynamic && known === true,
          },
        }),
      );
      const key = keys.get(offer.id) ?? crypto.randomUUID();
      keys.set(offer.id, key);
      return data(
        await api.POST("/catalyst/research/decisions", {
          body: { id: offer.id, fingerprint: offer.fingerprint, decision: "once", client_key: key },
        }),
      );
    },
    onSuccess: (started, asked) => {
      if (started.id && started.thread)
        followJob(ownerKey(person?.base, person?.agent), { id: started.id, thread: started.thread }, asked);
      if (started.thread) onStart(started.thread, asked);
    },
  });
  // a refusal the person can prevent stands under its own field
  const unasked =
    question.length < QUESTION.min
      ? t("research.what")
      : question.length > QUESTION.max
        ? t("dialogue.codes.too_long")
        : null;
  const inside = !!finding || !!again || read.length > 0;
  const nowhere = !words.trim() && !url.trim() && !inside ? t("research.what") : null;
  const go = () => {
    setPressed(true);
    if (!find.isPending && !unasked && !nowhere) find.mutate(topic);
  };
  useImperativeHandle(ref, () => ({ find: go }));
  // a refusal stands under the form, which may run below the visible part of the preview: bring it into view
  const refusal = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (find.error) refusal.current?.scrollIntoView?.({ block: "nearest" });
  }, [find.error]);
  const title = t(`dialogue.commands.${action === "develop" ? "research" : "literature_review"}`);
  const act = t("research.find");
  return (
    <Card title={title} label={title}>
      <form
        className="cat-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <label>
          {t("research.topic")}
          <input
            value={topic}
            maxLength={QUESTION.max}
            aria-invalid={(pressed && !!unasked) || undefined}
            onChange={(e) => onTopic(e.target.value)}
          />
        </label>
        {pressed && unasked && <p role="alert">{unasked}</p>}
        <label>
          {t("research.words")}
          <textarea
            ref={field}
            rows={1}
            value={words}
            maxLength={WORDS}
            aria-invalid={(pressed && !!nowhere) || undefined}
            onChange={(e) => setOwn(e.target.value.replace(/\s*\n\s*/g, " "))}
            onKeyDown={(e) => {
              // one line of words in several rows: Enter searches, as in the field above
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              go();
            }}
          />
        </label>
        {pressed && !unasked && nowhere && <p role="alert">{nowhere}</p>}
        <Fold summary={t("research.more")} level={4} defaultOpen={!!again?.url}>
          <label>
            {t("research.url")}
            <input value={url} type="url" onChange={(e) => setUrl(e.target.value)} />
          </label>
          {url &&
            (known === false ? (
              <p className="muted">{t("research.no_dynamic")}</p>
            ) : (
              known === true && (
                <Check checked={dynamic} onChange={setDynamic}>
                  {t("research.dynamic")}
                </Check>
              )
            ))}
          <label>
            {t("research.cost")}
            <input
              type="number"
              min={0}
              step={0.01}
              max={MOST / 100}
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
            />
          </label>
        </Fold>
        {session === false && <p className="muted">{t("dialogue.no_session")}</p>}
        {find.error && (
          <p ref={refusal} role="alert">
            {errorText(find.error, t("chat.offline"))}
          </p>
        )}
        <Acts>
          <Button size="sm" type="submit" isDisabled={find.isPending}>
            {cost > 0 ? t("dialogue.up_to", { act, cost: usd(cost, i18n.language) }) : act}
          </Button>
          {onCancel && (
            <Button size="sm" variant="ghost" onPress={onCancel}>
              {t("chat.cancel")}
            </Button>
          )}
        </Acts>
      </form>
    </Card>
  );
}

/** Under a finding: a quiet button, and in its place the card with the words of the finding. Without one the question
 *  itself is asked again as it was, and the button says so. */
export function ResearchFinding({
  claim,
  thread,
  finding,
  again,
  onStart,
}: {
  claim: string;
  thread: string | null;
  finding?: S["ResearchRequest"]["finding"];
  again?: Researched & { job: string };
  onStart: (thread: string) => void;
}) {
  const { t } = useTranslation();
  const [topic, setTopic] = useState<string | null>(null);
  if (topic === null)
    return (
      <Button
        size="sm"
        variant={finding ? "ghost" : "primary"}
        onPress={() => setTopic(claim.slice(0, QUESTION.max))}
      >
        {t(finding ? "dialogue.commands.research" : "chat.retry_send")}
      </Button>
    );
  return (
    <ResearchOffer
      action={again?.action}
      topic={topic}
      onTopic={setTopic}
      thread={thread}
      finding={finding}
      again={again}
      onStart={(id) => {
        setTopic(null);
        onStart(id);
      }}
      onCancel={() => setTopic(null)}
    />
  );
}
