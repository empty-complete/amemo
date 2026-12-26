// The one way an author is shown: the name; an agent's work gets a small raised «AI» bubble at the right of the name
// (the same letters in Russian and English); its tooltip is the model with its effort («Opus 5.6 XHigh»), or the client
// when the model is not known («Claude Code»); screen readers hear «Анна, Opus 5.6 XHigh». A model with no known person keeps its own name with the same bubble. The Catalyst keeps its outline
// mark and its name, without the bubble. Plain text (tooltips, aria, search) uses agentName in format.ts.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../api/schema";
import { agentName, agentTitle, creditName, KEEPER_AGENT, writerTitle } from "./format";
import { AuthorMark } from "./ProviderMark";
import "./ui.css";

type Person = { uid?: string; name?: string | null } | null | undefined;

export function Author({
  agent,
  person,
  name,
  lang = "ru",
  mark = false,
  model,
  effort,
  className,
}: {
  /** «person:anna», «model:claude-code», «model:keeper»; absent — a person known only by name */
  agent?: string | null;
  /** The person the change belongs to: for a model, the person it worked for */
  person?: Person;
  /** The name as the caller already says it («вы», «Анна»); wins over person.name */
  name?: string | null;
  lang?: string;
  /** The model that wrote and its effort (claude-opus-5-6, xhigh): the bubble's tooltip; the client when absent */
  model?: string | null;
  effort?: string | null;
  /** The provider's mark (or the Catalyst's outline) before the name */
  mark?: boolean;
  className?: string;
}) {
  const cls = className ? `author ${className}` : "author";
  if (agent === KEEPER_AGENT)
    return (
      <span className={cls}>
        {mark && <AuthorMark agent={agent} lang={lang} />}
        {agentName(agent, lang)}
      </span>
    );
  const client = agent?.startsWith("model:") ? agent.slice("model:".length) : null;
  const shown = name?.trim() || person?.name?.trim() || "";
  if (!client) {
    const plain =
      shown || agentName(agent, lang, person ? { uid: person.uid ?? "", name: person.name } : undefined);
    return <span className={cls}>{plain}</span>;
  }
  const label = shown || agentTitle(client);
  // only the model and its effort; an unknown model gives no tooltip (never the program's name)
  const what = model ? writerTitle(agent, model, effort) : "";
  // screen readers hear «Анна, Opus 5.6 XHigh»; the bubble itself is only for the eye
  return (
    <span className={cls}>
      {mark && <AuthorMark agent={agent} lang={lang} />}
      {label}
      <span className="author__ai" title={what || undefined} aria-hidden="true">
        AI
      </span>
      {what && what !== label && <span className="sr-only">, {what}</span>}
    </span>
  );
}

/** A placeholder for the author inside a translated sentence: t(key, { who: AUTHOR_SLOT }) and then WithAuthor. */
export const AUTHOR_SLOT = "\u2063";

/** A translated sentence with its author put where AUTHOR_SLOT stands; without the slot, the text as it is. */
export function WithAuthor({ text, author }: { text: string; author: ReactNode }) {
  const at = text.indexOf(AUTHOR_SLOT);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      {author}
      {text.slice(at + AUTHOR_SLOT.length).replaceAll(AUTHOR_SLOT, "")}
    </>
  );
}

/** The writer of a revision (RevisionCredit): a person by name; a model with the «AI» bubble, named by the person it
 * wrote for or, alone, by its client; the Catalyst by its specialist and model, without the bubble. */
export function CreditAuthor({
  credit,
  mark = false,
}: {
  credit: components["schemas"]["RevisionCredit"] | undefined;
  mark?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const writer = credit?.writer;
  // a person, an unknown writer and the Catalyst (its specialist and model, no bubble) are plain words
  if (!writer?.startsWith("model:") || writer === KEEPER_AGENT) return <>{creditName(credit, t)}</>;
  return (
    <Author
      agent={writer}
      person={credit?.person}
      name={credit?.person?.name || null}
      model={credit?.observed_model}
      effort={credit?.effort}
      lang={i18n.language}
      mark={mark}
    />
  );
}
