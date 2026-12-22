import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import "../keeper/catalyst-ui.css";

type S = components["schemas"];
export function ResearchOffer({
  topic,
  thread,
  context,
  finding,
  onStart,
}: {
  topic: string;
  thread: string | null;
  context?: S["DialogueContext"];
  finding?: S["ResearchRequest"]["finding"];
  onStart: (thread: string) => void;
}) {
  const { t } = useTranslation();
  const [action, setAction] = useState<"develop" | "literature_review" | null>(null);
  const [subject, setSubject] = useState(topic);
  const [words, setWords] = useState("");
  const [url, setUrl] = useState("");
  const [dynamic, setDynamic] = useState(false);
  const [cost, setCost] = useState(0);
  const [offer, setOffer] = useState<S["ResearchOffer"] | null>(null);
  const [status, setStatus] = useState("");
  const [key, setKey] = useState("");
  // whether this device can render dynamic pages, known before the person starts
  const browser = useQuery({
    queryKey: ["research-browser", "offer"],
    queryFn: async () => data(await api.GET("/catalyst/research/browser")),
    enabled: !!url,
    // null: the trial render still runs; ask again until it says yes or no
    refetchInterval: (query) => (query.state.data?.dynamic === null ? 2000 : false),
  });
  const known = browser.data?.dynamic;
  const noDynamic = known !== true;
  const preview = useMutation({
    mutationFn: async (chosen: "develop" | "literature_review") =>
      data(
        await api.POST("/catalyst/research/offers", {
          body: {
            topic: subject.trim(),
            thread,
            context,
            finding,
            words: words.trim(),
            cost,
            action: chosen,
            url: url.trim(),
            dynamic: dynamic && !noDynamic,
          },
        }),
      ),
    onSuccess: (value) => {
      setOffer(value);
      setKey(crypto.randomUUID());
      setStatus(value.status);
    },
  });
  const skip = useMutation({
    mutationFn: async () => {
      const proposal = data(
        await api.POST("/catalyst/research/offers", {
          body: { topic: subject, thread, context, finding, words: "", cost: 0, action: "develop" },
        }),
      );
      if (proposal.status !== "skipped")
        data(
          await api.POST("/catalyst/research/decisions", {
            body: {
              id: proposal.id,
              fingerprint: proposal.fingerprint,
              decision: "skip",
              client_key: crypto.randomUUID(),
            },
          }),
        );
    },
    onSuccess: () => setStatus("skipped"),
  });
  const choose = useMutation({
    // starting research queues a Catalyst job: the crystal thinks and then follows it
    mutationKey: ["keeper-work", "dialogue"],
    mutationFn: async (decision: S["ResearchDecision"]["decision"]) => {
      if (!offer) throw Error();
      return data(
        await api.POST("/catalyst/research/decisions", {
          body: { id: offer.id, fingerprint: offer.fingerprint, decision, client_key: key },
        }),
      );
    },
    onSuccess: (result) => {
      setStatus(result.status ?? "started");
      if (result.thread) onStart(result.thread);
    },
  });
  const err = choose.error ?? preview.error ?? skip.error;
  if (status === "skipped" || status === "started") return <p>{t("research." + status)}</p>;
  return (
    <section className="cat-ui cat-card" aria-label={t("research.title")}>
      {!action && (
        <>
          {(["develop", "literature_review"] as const).map((a) => (
            <button type="button" key={a} onClick={() => setAction(a)}>
              {t("research." + a)}
            </button>
          ))}
          {finding && (
            <button type="button" disabled={skip.isPending} onClick={() => skip.mutate()}>
              {t("research.skip")}
            </button>
          )}
        </>
      )}
      {action && !offer && (
        <>
          <label>
            {t("research.topic")}
            <input value={subject} maxLength={500} onChange={(e) => setSubject(e.target.value)} />
          </label>
          <label>
            {t("research.words")}
            <input value={words} maxLength={160} onChange={(e) => setWords(e.target.value)} />
          </label>
          <label>
            {t("research.url")}
            <input value={url} type="url" onChange={(e) => setUrl(e.target.value)} />
          </label>
          {url &&
            (known === false ? (
              <p className="muted">{t("research.no_dynamic")}</p>
            ) : (
              known === true && (
                <label>
                  <input type="checkbox" checked={dynamic} onChange={(e) => setDynamic(e.target.checked)} />
                  {t("research.dynamic")}
                </label>
              )
            ))}
          <label>
            {t("research.cost")}
            <input
              type="number"
              min={0}
              step={1}
              max={10000}
              value={cost}
              onChange={(e) => setCost(Number(e.target.value))}
            />
          </label>
          <button type="button" disabled={preview.isPending} onClick={() => preview.mutate(action)}>
            {t("research.preview")}
          </button>
        </>
      )}
      {offer && (
        <>
          <strong>
            {t("research." + offer.action)} · {offer.topic}
          </strong>
          <p>{t("research.budget", { cost: offer.cost })}</p>
          <p>
            {offer.words || offer.url
              ? [offer.words, offer.url, offer.dynamic && t("research.dynamic")].filter(Boolean).join(" · ")
              : t("research.internal")}
          </p>
          <p>{t("research.model")}</p>
          <ul>
            {offer.sources.map((src) => (
              <li key={JSON.stringify(src)}>
                {src.quote} · v{src.number}
              </li>
            ))}
            {offer.documents.map((doc) => (
              <li key={doc.object}>
                {doc.object} · v{doc.version}
              </li>
            ))}
          </ul>
          {(
            [
              "once",
              "skip",
              ...(status === "permitted" ? (["auto", "revoke"] as const) : (["permit_day"] as const)),
            ] as const
          ).map((d) => (
            <button key={d} type="button" disabled={choose.isPending} onClick={() => choose.mutate(d)}>
              {t("research." + d)}
            </button>
          ))}
          <button type="button" disabled={choose.isPending} onClick={() => setOffer(null)}>
            {t("research.change")}
          </button>
        </>
      )}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </section>
  );
}
