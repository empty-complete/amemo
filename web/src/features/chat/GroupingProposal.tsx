import { Button } from "@heroui/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import type { ChatSlot, Turn } from "./api";
import { Acts, Card } from "./Card";

type Props = {
  turn: Turn;
  group: NonNullable<Turn["grouping"]>;
  slot: ChatSlot;
  profile: string;
  onApplied: (turn: Turn) => void;
};

export function GroupingProposal({ turn, group, slot, profile, onApplied }: Props) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const apply = useMutation({
    mutationFn: async () =>
      data(
        await api.POST("/chat/conversations/{slot}/turns/{turn_id}/apply", {
          params: { path: { slot, turn_id: turn.id } },
          body: { profile, proposal_id: group.id, confirm: true },
        }),
      ),
    onSuccess: (updated) => {
      onApplied(updated);
      setConfirming(false);
      qc.invalidateQueries({ queryKey: ["derived"] });
      qc.invalidateQueries({ queryKey: ["changes"] });
    },
  });
  const error = apply.error;
  return (
    <Card title={group.name} label={t("chat.group.proposal")} className="chat-group">
      <p>{group.rationale}</p>
      <ul>
        {group.members.map((member) => {
          const source = turn.sources.find((s) => s.ref === member.ref);
          return (
            <li key={member.ref}>
              <Link to="/atom/$ref" params={{ ref: member.ref }} search={{ view: "human" }}>
                {source?.label ?? member.ref}
              </Link>{" "}
              <small>{t("chat.group.revision", { n: member.revision })}</small>
              {confirming && source?.snippet && <blockquote>{source.snippet}</blockquote>}
            </li>
          );
        })}
      </ul>
      {group.molecule_id ? (
        <p role="status">
          {t("chat.group.created")}{" "}
          <Link to="/" search={{ molecule: group.molecule_id, center: group.members[0]?.ref }}>
            {t("chat.group.open")}
          </Link>
        </p>
      ) : confirming ? (
        <>
          <p>{t("chat.group.confirm")}</p>
          <Acts>
            <Button size="sm" isDisabled={apply.isPending} onPress={() => apply.mutate()}>
              {t("chat.group.create")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              isDisabled={apply.isPending}
              onPress={() => {
                setConfirming(false);
                apply.reset();
              }}
            >
              {t("chat.cancel")}
            </Button>
          </Acts>
        </>
      ) : (
        <Acts>
          <Button size="sm" variant="outline" onPress={() => setConfirming(true)}>
            {t("chat.group.review")}
          </Button>
        </Acts>
      )}
      {error && (
        <p role="alert">
          {error instanceof ApiError
            ? t(`chat.errors.${error.code}`, { defaultValue: errorText(error, t("chat.offline")) })
            : errorText(error, t("chat.offline"))}
        </p>
      )}
    </Card>
  );
}
