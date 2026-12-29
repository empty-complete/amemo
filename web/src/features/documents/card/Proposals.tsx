// A proposal can cover several fields. Its two buttons act on all of them together (literature, lit-18).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText } from "../../../api/errors";
import type { components } from "../../../api/schema";
import { IconButton } from "../../../ui/IconButton";
import { FactRow } from "../../record/Facts";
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

function ProposalBlock({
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
  const origin = t(`docs.proposal.origin.${item.origin}`, { defaultValue: item.origin });
  const rows = item.fields.map((f) => ({
    key: f.name,
    name: t(`docs.field.${fieldKey(f.name, code)}`, { defaultValue: f.name }),
    was: said(f.name, f.current, lang),
    value: said(f.name, f.value, lang),
  }));
  if (item.tags?.length)
    rows.push({ key: "tags", name: t("docs.proposal.tags"), was: "", value: item.tags.join(", ") });
  const fields = rows.map((row) => row.name).join(", ");
  const accept = t("docs.proposal.do.accept", { fields });
  const no = t("docs.proposal.do.no", { fields });
  return (
    <div className="card-proposal" data-proposal={item.id}>
      <dt className="sr-only">{t("docs.proposal.title")}</dt>
      <dd>
        <dl>
          {rows.map(({ key, name, was, value }) => (
            <FactRow key={key} name={name}>
              <span>
                {was && <del>{was}</del>} {value}
              </span>
            </FactRow>
          ))}
        </dl>
        <span className="card-proposal__actions">
          <span className="muted">{origin}</span>
          <IconButton icon="check" label={accept} isDisabled={busy} onPress={onAccept} />
          <IconButton icon="cross" label={no} isDisabled={busy} onPress={onDecline} />
        </span>
      </dd>
    </div>
  );
}

export function Proposals({ card, code, file }: { card: string; code: string; file?: ReactNode }) {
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
  if (!file && !items.length && !err) return null;
  const busy = accept.isPending || decline.isPending;
  return (
    <>
      <dl className="facts">
        {file}
        {items.map((p) => (
          <ProposalBlock
            key={p.id}
            item={p}
            code={code}
            busy={busy}
            onAccept={() => accept.mutate([p.id])}
            onDecline={() => decline.mutate([p.id])}
          />
        ))}
        {items.length > 1 && (
          <FactRow name="">
            <button
              type="button"
              className="smallbtn"
              disabled={busy}
              onClick={() => accept.mutate(items.map((p) => p.id))}
            >
              {t("docs.proposal.do.all")}
            </button>
          </FactRow>
        )}
      </dl>
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
    </>
  );
}
