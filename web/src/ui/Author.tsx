// The one way an author is shown: the name; an agent's work gets a small raised «агент» bubble at the right of the name
// (“agent” in English); its tooltip is only the model with its effort («Opus 5.6 XHigh»), and an
// unknown model gives no tooltip — never the program's name; screen readers hear «Анна, агент» (and the model when it is
// known). A model with no known person is named by its model, else by its client, with the same bubble. The Catalyst
// keeps its outline mark and its name, without the bubble. Plain text (tooltips, aria, search) uses agentName in
// format.ts. PersonName is the part with the name (net-4): the number among equal names, «Имя у меня», and a press
// that opens the page of the person — only for the person of their own app.

import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../api/queries";
import type { components } from "../api/schema";
import { personPage, usePeopleOn } from "../features/people/store";
import {
  agentName,
  agentTitle,
  creditName,
  formatDate,
  isAmemo,
  isCatalyst,
  isKeeper,
  programOf,
  writerLine,
  writerTitle,
} from "./format";
import { AuthorMark } from "./ProviderMark";
import "./ui.css";

type Person =
  | { uid?: string; name?: string | null; num?: number | null; label?: string | null }
  | null
  | undefined;

/** «Анна (2)»: the number is part of the name; «Имя у меня» wins over both. */
export function personText(person: Person, name?: string | null): string {
  if (person?.label) return person.label;
  const shown = name?.trim() || person?.name?.trim() || "";
  return shown && person?.num && person.num > 1 ? `${shown} (${person.num})` : shown;
}

/** The name of a person; pressed, it opens their page (only in the own app, where «Люди» exist). */
export function PersonName({ person, name }: { person: Person; name?: string | null }) {
  const on = usePeopleOn();
  const text = personText(person, name);
  const uid = person?.uid;
  if (!on || !uid || !text) return <>{text}</>;
  return (
    <button
      type="button"
      className="author__person"
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        personPage.open(uid);
      }}
    >
      {text}
    </button>
  );
}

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
  if (isCatalyst(agent))
    return (
      <span className={cls}>
        {mark && <AuthorMark agent={agent} lang={lang} />}
        {agentName(agent, lang)}
      </span>
    );
  // the program itself is no agent of somebody: its name without the bubble
  if (isAmemo(agent)) return <span className={cls}>{agentName(agent, lang)}</span>;
  const client = agent?.startsWith("model:") ? programOf(agent).slice("model:".length) : null;
  const shown = name?.trim() || person?.name?.trim() || "";
  if (!client) {
    if (shown)
      return (
        <span className={cls}>
          <PersonName person={person} name={shown} />
        </span>
      );
    const plain = agentName(agent, lang, person ? { uid: person.uid ?? "", name: person.name } : undefined);
    return <span className={cls}>{plain}</span>;
  }
  // only the model and its effort; an unknown model gives no tooltip (never the program's name)
  const what = model ? writerTitle(agent, model, effort) : "";
  const word = lang.startsWith("ru") ? "агент" : "agent";
  // screen readers hear «Анна, агент» and the model when it is known; the bubble itself is only for the eye
  return (
    <span className={cls}>
      {mark && <AuthorMark agent={agent} lang={lang} />}
      {shown ? <PersonName person={person} name={shown} /> : what || agentTitle(client)}
      <span className="author__ai" data-tip={what || undefined} aria-hidden="true">
        {word}
      </span>
      <span className="sr-only">
        , {word}
        {shown && what ? `, ${what}` : ""}
      </span>
    </span>
  );
}

/** Who wrote, as grey words of a line (a record, a version): «Анна Белова», «Claude Code (Михаил)», «Каталист». */
export function Writer({ agent, person }: { agent?: string | null; person?: Person }) {
  const { i18n } = useTranslation();
  const me = useQuery(q.session()).data?.person?.uid;
  const name = personText(person);
  const { text, hint } = writerLine(agent, name ? { uid: person?.uid ?? "", name } : null, me, i18n.language);
  return <span data-tip={hint}>{text}</span>;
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

/** The writer of a revision (RevisionCredit): a person by name; a model with the «агент» bubble, named by the person it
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
  // a person known by uid: the name with its number and «Имя у меня», pressed — their page
  if (writer?.startsWith("person:") && credit?.person)
    return <Author agent={writer} person={credit.person} lang={i18n.language} />;
  // an unknown writer and the Catalyst (its specialist and model, no bubble) are plain words
  if (!writer?.startsWith("model:") || isKeeper(writer)) return <>{creditName(credit, t)}</>;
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

/** net-11: the one mark at the name — «Автор не подтверждён» or «Новый номер · 24 декабря»; a right signature shows
 * nothing. The reason is in «Версии». */
export function AuthorCheck({ check }: { check: components["schemas"]["AuthorCheck"] | undefined | null }) {
  const { t, i18n } = useTranslation();
  if (!check) return null;
  const text =
    check.mark === "new_id"
      ? t("author.new_id", { date: check.date ? formatDate(check.date, i18n.language) : "" })
      : t("author.unconfirmed");
  return <span className="author__check">{text}</span>;
}
