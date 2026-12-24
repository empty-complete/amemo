import { Button } from "@heroui/react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import type { components } from "../../api/schema";
import { Check } from "../../ui/Check";
import { usd } from "../../ui/format";
import "../keeper/catalyst-ui.css";
import "./dialogue-i18n/CatalystTexts";
import { useCatalystSession } from "./session";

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
  const { t, i18n } = useTranslation();
  const session = useCatalystSession();
  const [action, setAction] = useState<"develop" | "literature_review" | null>(
    null,
  );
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
    refetchInterval: (query) =>
      query.state.data?.dynamic === null ? 2000 : false,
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
          body: {
            topic: subject,
            thread,
            context,
            finding,
            words: "",
            cost: 0,
            action: "develop",
          },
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
          body: {
            id: offer.id,
            fingerprint: offer.fingerprint,
            decision,
            client_key: key,
          },
        }),
      );
    },
    onSuccess: (result) => {
      setStatus(result.status ?? "started");
      if (result.thread) onStart(result.thread);
    },
  });
  const err = choose.error ?? preview.error ?? skip.error;
  if (status === "skipped" || status === "started")
    return <p>{t("research." + status)}</p>;
  // the decisions in one order: the main one first, the wider permission next, «Изменить» and «Пропустить» last and plain
  const decisions = (
    status === "permitted" ? ["once", "auto", "revoke"] : ["once", "permit_day"]
  ) as ("once" | "auto" | "revoke" | "permit_day")[];
  return (
    <section className="cat-ui cat-card" aria-label={t("research.title")}>
      {!action && (
        <div className="cat-finding__buttons">
          {(["develop", "literature_review"] as const).map((a) => (
            <Button
              key={a}
              size="sm"
              variant="outline"
              onPress={() => setAction(a)}
            >
              {t("research." + a)}
            </Button>
          ))}
          {finding && (
            <Button
              size="sm"
              variant="ghost"
              isDisabled={skip.isPending}
              onPress={() => skip.mutate()}
            >
              {t("research.skip")}
            </Button>
          )}
        </div>
      )}
      {action && !offer && (
        <>
          <label>
            {t("research.topic")}
            <input
              value={subject}
              maxLength={500}
              onChange={(e) => setSubject(e.target.value)}
            />
          </label>
          <label>
            {t("research.words")}
            <input
              value={words}
              maxLength={160}
              onChange={(e) => setWords(e.target.value)}
            />
          </label>
          <label>
            {t("research.url")}
            <input
              value={url}
              type="url"
              onChange={(e) => setUrl(e.target.value)}
            />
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
            {/* dollars on the screen, cents in the request */}
            <input
              type="number"
              min={0}
              step={0.01}
              max={100}
              value={cost / 100}
              onChange={(e) =>
                setCost(Math.round(Number(e.target.value) * 100))
              }
            />
          </label>
          <div className="cat-finding__buttons">
            <Button
              size="sm"
              isDisabled={preview.isPending}
              onPress={() => preview.mutate(action)}
            >
              {t("research.preview")}
            </Button>
          </div>
        </>
      )}
      {offer && (
        <>
          <strong>
            {t("research." + offer.action)} · {offer.topic}
          </strong>
          <p>
            {t("research.budget", { cost: usd(offer.cost, i18n.language) })}
          </p>
          <p className="muted">
            {offer.words || offer.url
              ? [offer.words, offer.url, offer.dynamic && t("research.dynamic")]
                  .filter(Boolean)
                  .join(" · ")
              : t("research.internal")}
          </p>
          <p className="muted">{t("research.model")}</p>
          {session === false && (
            <p className="muted">{t("dialogue.no_session")}</p>
          )}
          {offer.sources.length + offer.documents.length > 0 && (
            <ul className="cat-finding__sources">
              {offer.sources.map((src) => (
                <li key={JSON.stringify(src)}>
                  <q>{src.quote}</q>
                </li>
              ))}
              {offer.documents.map((doc) => (
                <li key={doc.object}>
                  <Link
                    className="chat-source"
                    to="/object/$id"
                    params={{ id: doc.object }}
                  >
                    {t("dialogue.revision_document")}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="cat-finding__buttons">
            {decisions.map((d, i) => (
              <Button
                key={d}
                size="sm"
                variant={
                  i === 0 ? "primary" : d === "revoke" ? "ghost" : "outline"
                }
                isDisabled={choose.isPending}
                onPress={() => choose.mutate(d)}
              >
                {t("research." + d)}
              </Button>
            ))}
            <Button
              size="sm"
              variant="ghost"
              isDisabled={choose.isPending}
              onPress={() => setOffer(null)}
            >
              {t("research.change")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              isDisabled={choose.isPending}
              onPress={() => choose.mutate("skip")}
            >
              {t("research.skip")}
            </Button>
          </div>
        </>
      )}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </section>
  );
}
