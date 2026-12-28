// Proposals of a card (literature, lit-18; design 5.4 and 5.10): each shows the field, the value now, the new value and
// where it comes from. «Принять» writes a revision of the card and keeps the origin of the proposal; a value the
// person changed before «Принять» goes as an edit and becomes theirs (П5.4). «Нет» closes the proposal: the same value
// from the same source is not offered again. «Принять все» takes every open proposal of the card at once.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";
import { IconButton } from "../../../ui/IconButton";
import { Icon } from "../../../ui/icons";
import { landOwnSaves } from "../../write/afterOwnSaves";
import { DATES, dateText, fieldKey, languageName, NAMES, names, parseField, plainText } from "./bib";
import { NamesView } from "./Names";
import "../i18n/load";

type Proposal = components["schemas"]["CardProposal"];
type Accept = components["schemas"]["ProposalAccept"]["items"][number];

export const proposalsKey = (card: string) => ["card-proposals", card] as const;

function Value({ name, value }: { name: string; value: unknown }) {
  const { i18n } = useTranslation();
  if (NAMES.has(name)) return <NamesView list={names(value)} />;
  if (name === "language") return <>{languageName(value, i18n.language)}</>;
  return <>{DATES.has(name) ? dateText(value) : plainText(value)}</>;
}

/** The text of a proposed value that the person may change before «Принять»; names are taken as they are. */
const editable = (name: string, value: unknown) =>
  !NAMES.has(name) && (value == null || typeof value !== "object" || DATES.has(name));

export function ProposalItem({
  item,
  code,
  busy,
  onAccept,
  onDecline,
}: {
  item: Proposal;
  code: string;
  busy: boolean;
  onAccept: (accept: Accept) => void;
  onDecline: () => void;
}) {
  const { t } = useTranslation();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const text = (name: string, value: unknown) => (DATES.has(name) ? dateText(value) : plainText(value));
  const accept = () => {
    const edit: Record<string, unknown> = {};
    for (const f of item.fields) {
      const typed = edits[f.name];
      if (typed !== undefined && typed !== text(f.name, f.value))
        edit[f.name] = parseField(f.name, typed, f.value);
    }
    onAccept(Object.keys(edit).length ? { id: item.id, edit } : { id: item.id });
  };
  return (
    <li className="card-proposal" data-proposal={item.id}>
      <p className="card-proposal__head">
        <strong>{t("docs.proposal.title")}</strong>
        <span className="muted">
          {t(`docs.proposal.origin.${item.origin}`, { defaultValue: item.origin })}
        </span>
      </p>
      <dl className="card-proposal__fields">
        {item.fields.map((f) => (
          <div key={f.name} className="card-proposal__field" data-field={f.name}>
            <dt>{t(`docs.field.${fieldKey(f.name, code)}`, { defaultValue: f.name })}</dt>
            <dd>
              {f.current != null && f.current !== "" && (
                <>
                  <s className="muted">
                    <Value name={f.name} value={f.current} />
                  </s>{" "}
                  <Icon name="chev" size={12} />{" "}
                </>
              )}
              {edits[f.name] !== undefined ? (
                <input
                  className="fld"
                  aria-label={t(`docs.field.${fieldKey(f.name, code)}`, { defaultValue: f.name })}
                  value={edits[f.name]}
                  onChange={(e) => setEdits({ ...edits, [f.name]: e.target.value })}
                />
              ) : (
                <>
                  <Value name={f.name} value={f.value} />
                  {editable(f.name, f.value) && (
                    <IconButton
                      icon="pencil"
                      label={t("docs.card.do.edit")}
                      onPress={() => setEdits({ ...edits, [f.name]: text(f.name, f.value) })}
                    />
                  )}
                </>
              )}
            </dd>
          </div>
        ))}
        {!!item.tags?.length && (
          <div className="card-proposal__field" data-field="tags" data-tip={item.tags.join(", ")}>
            <dt>{t("docs.proposal.tags", { count: item.tags.length })}</dt>
          </div>
        )}
      </dl>
      <div className="card-proposal__do">
        <Button size="sm" variant="secondary" onPress={accept} isDisabled={busy}>
          {t("docs.proposal.do.accept")}
        </Button>
        <Button size="sm" variant="ghost" onPress={onDecline} isDisabled={busy}>
          {t("docs.proposal.do.no")}
        </Button>
      </div>
    </li>
  );
}

export function Proposals({ card, code, onChanged }: { card: string; code: string; onChanged: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const list = useQuery({
    queryKey: proposalsKey(card),
    queryFn: async () => data(await api.GET("/documents/{id}/proposals", { params: { path: { id: card } } })),
  });
  const done = () => {
    void client.invalidateQueries({ queryKey: proposalsKey(card) });
    onChanged();
  };
  const accept = useMutation({
    mutationFn: async (items: Accept[]) => {
      await landOwnSaves(`atm:${card}`);
      return data(await api.POST("/documents/proposals/accept", { body: { items } }));
    },
    onSuccess: done,
  });
  const decline = useMutation({
    mutationFn: async (ids: string[]) =>
      data(await api.POST("/documents/proposals/decline", { body: { ids } })),
    onSuccess: done,
  });
  const items = list.data?.items ?? [];
  if (!items.length && !list.error) return null;
  const busy = accept.isPending || decline.isPending;
  const err = list.error ?? accept.error ?? decline.error;
  return (
    <section className="widget card-proposals" aria-label={t("docs.proposal.title")}>
      {items.length > 1 && (
        <Button
          size="sm"
          variant="secondary"
          className="card-proposals__all"
          isDisabled={busy}
          onPress={() => accept.mutate(items.map((p) => ({ id: p.id })))}
        >
          {t("docs.proposal.do.all")}
        </Button>
      )}
      <ul className="card-proposals__list">
        {items.map((p) => (
          <ProposalItem
            key={p.id}
            item={p}
            code={code}
            busy={busy}
            onAccept={(one) => accept.mutate([one])}
            onDecline={() => decline.mutate([p.id])}
          />
        ))}
      </ul>
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </section>
  );
}
