// What a program or a registry proposes for the bibliography (literature, lit-18; design 5.4): a line for each, with the
// value it stands in the place of and where it comes from. «Принять» writes a revision of the card and keeps the origin
// of the value; another value is typed in its field. «Нет» closes the proposal: the same value from the same source is
// not offered again. «Принять все» takes every one at once.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";
import { landOwnSaves } from "../../write/afterOwnSaves";
import { DATES, dateText, fieldKey, languageName, NAMES, names, nameText, plainText } from "./bib";
import { cardKey } from "./query";
import "../i18n/load";
import "./card.css";

type Proposal = components["schemas"]["CardProposal"];

export const proposalsKey = (card: string) => ["card-proposals", card] as const;

function said(name: string, value: unknown, lang: string): string {
  if (NAMES.has(name)) return names(value).map(nameText).filter(Boolean).join(", ");
  if (name === "language") return languageName(value, lang);
  return DATES.has(name) ? dateText(value) : plainText(value);
}

function Line({
  item,
  code,
  busy,
  onAccept,
  onDecline,
}: {
  item: Proposal;
  code: string;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { tags, fields } = item;
  return (
    <li className="rec__from card-line" data-proposal={item.id}>
      <span className="card-line__what" data-tip="">
        {fields.map((f, i) => {
          const was = said(f.name, f.current, lang);
          return (
            <span key={f.name}>
              {i > 0 && ", "}
              <span className="muted">
                {t(`docs.field.${fieldKey(f.name, code)}`, { defaultValue: f.name })}:
              </span>{" "}
              {was && <del>{was}</del>} {said(f.name, f.value, lang)}
            </span>
          );
        })}
        {!!tags?.length && (
          <span>
            {fields.length > 0 && ", "}
            <span className="muted">{t("docs.proposal.tags")}:</span> {tags.join(", ")}
          </span>
        )}
      </span>
      <span className="muted">{t(`docs.proposal.origin.${item.origin}`, { defaultValue: item.origin })}</span>
      <button type="button" className="smallbtn" disabled={busy} onClick={onAccept}>
        {t("docs.proposal.do.accept")}
      </button>
      <button type="button" className="smallbtn" disabled={busy} onClick={onDecline}>
        {t("docs.proposal.do.no")}
      </button>
    </li>
  );
}

export function Proposals({ card, code }: { card: string; code: string }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const list = useQuery({
    queryKey: proposalsKey(card),
    queryFn: async () => data(await api.GET("/documents/{id}/proposals", { params: { path: { id: card } } })),
  });
  const onSuccess = () => {
    for (const key of [proposalsKey(card), ["record", `atm:${card}`], cardKey(card), ["documents"]])
      void client.invalidateQueries({ queryKey: key });
  };
  const accept = useMutation({
    mutationFn: async (ids: string[]) => {
      await landOwnSaves(`atm:${card}`);
      return data(
        await api.POST("/documents/proposals/accept", { body: { items: ids.map((id) => ({ id })) } }),
      );
    },
    onSuccess,
  });
  const decline = useMutation({
    mutationFn: async (ids: string[]) =>
      data(await api.POST("/documents/proposals/decline", { body: { ids } })),
    onSuccess,
  });
  const items = list.data?.items ?? [];
  const err = list.error ?? accept.error ?? decline.error;
  if (!items.length && !err) return null;
  const busy = accept.isPending || decline.isPending;
  return (
    <>
      <ul className="card-lines" aria-label={t("docs.proposal.title")}>
        {items.map((p) => (
          <Line
            key={p.id}
            item={p}
            code={code}
            busy={busy}
            onAccept={() => accept.mutate([p.id])}
            onDecline={() => decline.mutate([p.id])}
          />
        ))}
      </ul>
      {items.length > 1 && (
        <button
          type="button"
          className="smallbtn"
          disabled={busy}
          onClick={() => accept.mutate(items.map((p) => p.id))}
        >
          {t("docs.proposal.do.all")}
        </button>
      )}
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </>
  );
}
